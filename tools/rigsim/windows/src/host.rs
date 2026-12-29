//! Windows WinRT `GattServiceProvider` peripheral host and pure-Rust GATT planner.
//!
//! - [`plan_winrt_gatt_registration`] and [`plan_winrt_gatt_registration_for_host`] are
//!   100% platform-agnostic and unit-tested on every OS, mapping [`GattServerSpec`] into
//!   WinRT service/characteristic descriptors, marking `0x180A` (DIS) and `0x180F` (BAS)
//!   as best-effort optional services so OS reservation never blocks `0x1826`/`0x180D`,
//!   and estimating 31-byte legacy BLE advertising budget with the actual Windows hostname.
//! - [`WinRtPeripheralHost`] runs live WinRT `GattServiceProvider` hosting on Windows
//!   inside a dedicated [`MtaWorker`] thread with bounded [`BleBackpressureQueue`] dispatch,
//!   and compiles cleanly with [`WinRtPeripheralHost::new_unsupported_on_this_os`] on
//!   macOS and Linux.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use rigsim_core::uuids::{
    BAS_SERVICE_SHORT, DIS_SERVICE_SHORT, canonical_uuid, parse_short_uuid_u16, short_uuid,
};
use rigsim_core::{
    DEFAULT_MAX_CRITICAL_DEPTH, DEFAULT_MAX_NON_CRITICAL_DEPTH, GattCharProperties, GattServerSpec,
    MAX_ADV_NAME_BYTES, PeripheralEffect, PeripheralEngine,
};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::mta::MtaError;
use crate::preflight::{PeripheralPreflightReport, WindowsBleAdapterInfo};

#[cfg(target_os = "windows")]
use std::collections::{HashMap, HashSet};
#[cfg(target_os = "windows")]
use std::thread;
#[cfg(target_os = "windows")]
use std::time::Duration;

#[cfg(target_os = "windows")]
use rigsim_core::{BleBackpressureQueue, QueuedBleUpdate, ReadOutcome};

#[cfg(target_os = "windows")]
use crate::mta::MtaWorker;
#[cfg(target_os = "windows")]
use crate::preflight::{
    WinRtAdvertisementStatus, classify_advertisement_status, evaluate_peripheral_preflight,
};

/// Maximum payload size of a legacy BLE 4.x advertising packet (Bluetooth Core Spec).
pub const LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES: usize = 31;

/// Flags AD structure (`[len=2, type=0x01, flags=0x06]`) overhead in legacy BLE advertising.
const ADV_FLAGS_OVERHEAD_BYTES: usize = 3;

/// Windows WinRT BLE stack commonly appends a 3-byte Tx Power Level AD structure (`0x0A`).
const WINRT_TX_POWER_OVERHEAD_BYTES: usize = 3;

/// Errors returned by [`WinRtPeripheralHost`] operations.
#[derive(Debug, Error)]
pub enum WinRtHostError {
    #[error(
        "WinRtPeripheralHost is only supported on Windows (current OS: {current_os}). Use the platform-native BLE host for this OS."
    )]
    UnsupportedOs { current_os: String },
    #[error("Windows BLE peripheral preflight blocked:\n{}", report.format_banner())]
    PreflightBlocked {
        report: Box<PeripheralPreflightReport>,
    },
    #[error("WinRT MTA error: {0}")]
    Mta(#[from] MtaError),
    #[error("invalid GATT UUID '{uuid}'")]
    InvalidUuid { uuid: String },
    #[error("failed to register WinRT GATT service {service_uuid}: {message}")]
    ServiceRegistrationFailed {
        service_uuid: String,
        message: String,
    },
    #[error("failed to register WinRT GATT characteristic {char_uuid}: {message}")]
    CharacteristicRegistrationFailed { char_uuid: String, message: String },
    #[error("failed to start WinRT advertising for service {service_uuid}: {message}")]
    AdvertisingFailed {
        service_uuid: String,
        message: String,
    },
    #[error("WinRT host runtime error: {0}")]
    Runtime(String),
}

/// Configuration for [`WinRtPeripheralHost`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WinRtHostConfig {
    pub max_non_critical_queue_depth: usize,
    pub max_critical_queue_depth: usize,
    /// When `true`, `0x180A` (DIS) and `0x180F` (BAS) are registered best-effort and skipped
    /// with a warning if Windows reserves them.
    pub include_optional_services: bool,
    /// When `true`, `StartedWithoutAllAdvertisementData` surfaces a prominent warning instead
    /// of failing startup.
    pub allow_truncated_advertising: bool,
}

impl Default for WinRtHostConfig {
    fn default() -> Self {
        Self {
            max_non_critical_queue_depth: DEFAULT_MAX_NON_CRITICAL_DEPTH,
            max_critical_queue_depth: DEFAULT_MAX_CRITICAL_DEPTH,
            include_optional_services: true,
            allow_truncated_advertising: true,
        }
    }
}

/// Live diagnostic status snapshot of [`WinRtPeripheralHost`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WinRtHostStatus {
    pub actual_broadcast_name: String,
    pub peripheral_role_supported: bool,
    pub is_advertising: bool,
    pub advertisement_truncated: bool,
    pub registered_services: Vec<String>,
    pub skipped_optional_services: Vec<String>,
    pub subscribed_client_count: usize,
    pub warnings: Vec<String>,
}

/// WinRT `GattCharacteristicProperties` bitmask mirror (pure Rust, platform-agnostic).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct WinRtCharFlags {
    bits: u32,
}

impl WinRtCharFlags {
    pub const NONE: u32 = 0;
    pub const READ: u32 = 1 << 1; // 2
    pub const WRITE_WITHOUT_RESPONSE: u32 = 1 << 2; // 4
    pub const WRITE: u32 = 1 << 3; // 8
    pub const NOTIFY: u32 = 1 << 4; // 16
    pub const INDICATE: u32 = 1 << 5; // 32

    pub const fn from_spec(props: GattCharProperties) -> Self {
        let mut bits = Self::NONE;
        if props.read {
            bits |= Self::READ;
        }
        if props.write_without_response {
            bits |= Self::WRITE_WITHOUT_RESPONSE;
        }
        if props.write {
            bits |= Self::WRITE;
        }
        if props.notify {
            bits |= Self::NOTIFY;
        }
        if props.indicate {
            bits |= Self::INDICATE;
        }
        Self { bits }
    }

    pub const fn bits(self) -> u32 {
        self.bits
    }

    pub const fn read(self) -> bool {
        self.bits & Self::READ != 0
    }

    pub const fn write(self) -> bool {
        self.bits & Self::WRITE != 0
    }

    pub const fn write_without_response(self) -> bool {
        self.bits & Self::WRITE_WITHOUT_RESPONSE != 0
    }

    pub const fn notify(self) -> bool {
        self.bits & Self::NOTIFY != 0
    }

    pub const fn indicate(self) -> bool {
        self.bits & Self::INDICATE != 0
    }
}

/// Planned WinRT `GattLocalCharacteristic` descriptor derived from [`rigsim_core::GattCharSpec`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WinRtCharPlan {
    pub uuid: String,
    pub short_uuid: String,
    pub short_id: Option<u16>,
    pub properties: GattCharProperties,
    pub winrt_flags: WinRtCharFlags,
    pub initial_value: Option<Vec<u8>>,
}

/// Planned WinRT `GattServiceProvider` descriptor derived from [`rigsim_core::GattServiceSpec`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WinRtServicePlan {
    pub uuid: String,
    pub short_uuid: String,
    pub short_id: Option<u16>,
    pub advertise: bool,
    /// `true` for `0x180A` (DIS) and `0x180F` (BAS) so WinRT service reservation never
    /// blocks primary fitness/heart-rate services (`0x1826` / `0x180D`).
    pub optional_best_effort: bool,
    pub characteristics: Vec<WinRtCharPlan>,
}

/// Complete WinRT GATT registration and advertising budget plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WinRtGattPlan {
    pub broadcast_name_used_for_budget: String,
    pub services: Vec<WinRtServicePlan>,
    pub advertised_service_short_uuids: Vec<String>,
    pub estimated_adv_bytes: usize,
    pub adv_budget_bytes: usize,
    pub adv_budget_exceeded: bool,
    pub warnings: Vec<String>,
}

/// Returns `true` when `service_short_uuid` is an optional auxiliary service (`0x180A` DIS or
/// `0x180F` BAS) that may be reserved by Windows and must be registered best-effort.
pub fn is_winrt_optional_service(service_short_uuid: &str) -> bool {
    matches!(
        short_uuid(service_short_uuid).as_str(),
        DIS_SERVICE_SHORT | BAS_SERVICE_SHORT
    )
}

/// Converts a [`GattServerSpec`] into a WinRT registration plan using `spec.advertising_name`
/// for the 31-byte legacy advertising budget estimate.
pub fn plan_winrt_gatt_registration(spec: &GattServerSpec) -> WinRtGattPlan {
    plan_winrt_gatt_registration_for_host(spec, &spec.advertising_name)
}

/// Converts a [`GattServerSpec`] into a WinRT registration plan using `actual_broadcast_name`
/// (the Windows hostname / Bluetooth radio name) for the 31-byte legacy advertising budget check.
pub fn plan_winrt_gatt_registration_for_host(
    spec: &GattServerSpec,
    actual_broadcast_name: &str,
) -> WinRtGattPlan {
    let mut services = Vec::with_capacity(spec.services.len());
    let mut advertised_service_short_uuids = Vec::new();
    let mut adv_16bit_count = 0usize;
    let mut adv_128bit_count = 0usize;

    for svc in &spec.services {
        let short = short_uuid(&svc.uuid);
        let short_id = parse_short_uuid_u16(&svc.uuid);
        let optional_best_effort = is_winrt_optional_service(&short);

        if svc.advertise {
            advertised_service_short_uuids.push(short.clone());
            if short_id.is_some() {
                adv_16bit_count += 1;
            } else {
                adv_128bit_count += 1;
            }
        }

        let characteristics = svc
            .characteristics
            .iter()
            .map(|ch| WinRtCharPlan {
                uuid: canonical_uuid(&ch.uuid),
                short_uuid: short_uuid(&ch.uuid),
                short_id: parse_short_uuid_u16(&ch.uuid),
                properties: ch.properties,
                winrt_flags: WinRtCharFlags::from_spec(ch.properties),
                initial_value: ch.initial_value.clone(),
            })
            .collect();

        services.push(WinRtServicePlan {
            uuid: canonical_uuid(&svc.uuid),
            short_uuid: short,
            short_id,
            advertise: svc.advertise,
            optional_best_effort,
            characteristics,
        });
    }

    let mut estimated_adv_bytes = ADV_FLAGS_OVERHEAD_BYTES + WINRT_TX_POWER_OVERHEAD_BYTES;
    if adv_16bit_count > 0 {
        estimated_adv_bytes += 2 + (2 * adv_16bit_count);
    }
    if adv_128bit_count > 0 {
        estimated_adv_bytes += 2 + (16 * adv_128bit_count);
    }
    let name_bytes = actual_broadcast_name.len();
    if name_bytes > 0 {
        estimated_adv_bytes += 2 + name_bytes;
    }

    let adv_budget_exceeded = estimated_adv_bytes > LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES;
    let mut warnings = Vec::new();

    if adv_budget_exceeded {
        warnings.push(format!(
            "Estimated legacy BLE advertising payload is {} bytes (> {} bytes budget) for Windows hostname '{}' ({} bytes) with {} advertised service(s). Windows may report StartedWithoutAllAdvertisementData; shorten the PC/Bluetooth name to <= {} bytes or use single-role mode (--role trainer or --role hr).",
            estimated_adv_bytes,
            LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES,
            actual_broadcast_name,
            name_bytes,
            advertised_service_short_uuids.len(),
            MAX_ADV_NAME_BYTES
        ));
    } else if name_bytes > MAX_ADV_NAME_BYTES && advertised_service_short_uuids.len() > 1 {
        warnings.push(format!(
            "Windows hostname '{}' ({} bytes > {} bytes) combined with {} advertised services leaves minimal headroom inside the {}-byte legacy BLE advertising budget (estimated {} bytes). Consider shortening the hostname or switching to single-role mode.",
            actual_broadcast_name,
            name_bytes,
            MAX_ADV_NAME_BYTES,
            advertised_service_short_uuids.len(),
            LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES,
            estimated_adv_bytes
        ));
    }

    WinRtGattPlan {
        broadcast_name_used_for_budget: actual_broadcast_name.to_string(),
        services,
        advertised_service_short_uuids,
        estimated_adv_bytes,
        adv_budget_bytes: LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES,
        adv_budget_exceeded,
        warnings,
    }
}

/// Parses a standard hyphenated or compact 128-bit UUID string into a `u128`.
pub fn parse_uuid_u128(uuid: &str) -> Option<u128> {
    let compact: String = uuid.chars().filter(|&ch| ch != '-').collect();
    if compact.len() != 32 || !compact.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u128::from_str_radix(&compact, 16).ok()
}

/// Platform-neutral lifecycle guard deciding whether a delayed post-disconnect resume
/// timer is still valid to rebuild and re-advertise WinRT GATT services.
///
/// Returns `true` only while the host has not been stopped and no newer stop/rebuild
/// generation has superseded `expected_gen`.
pub fn should_resume_after_disconnect(
    stopped: &AtomicBool,
    generation: &AtomicU64,
    expected_gen: u64,
) -> bool {
    !stopped.load(Ordering::SeqCst) && generation.load(Ordering::SeqCst) == expected_gen
}

// ===========================================================================
// Windows WinRT live implementation (`#[cfg(target_os = "windows")]`)
// ===========================================================================

#[cfg(target_os = "windows")]
struct RegisteredCharacteristic {
    characteristic: windows::Devices::Bluetooth::GenericAttributeProfile::GattLocalCharacteristic,
    read_token: Option<i64>,
    write_token: Option<i64>,
    subscribed_token: Option<i64>,
    subscribers: HashSet<String>,
}

#[cfg(target_os = "windows")]
struct RegisteredService {
    provider: windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProvider,
    status_token: i64,
    characteristics: HashMap<String, RegisteredCharacteristic>,
}

#[cfg(target_os = "windows")]
#[derive(Default)]
struct WinRtRuntimeState {
    services: Vec<RegisteredService>,
    char_lookup: HashMap<
        String,
        windows::Devices::Bluetooth::GenericAttributeProfile::GattLocalCharacteristic,
    >,
}

#[cfg(target_os = "windows")]
struct DeferralGuard(Option<windows::Foundation::Deferral>);

#[cfg(target_os = "windows")]
impl DeferralGuard {
    fn new(deferral: windows::Foundation::Deferral) -> Self {
        Self(Some(deferral))
    }

    fn complete(mut self) {
        if let Some(d) = self.0.take() {
            let _ = d.Complete();
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for DeferralGuard {
    fn drop(&mut self) {
        if let Some(d) = self.0.take() {
            let _ = d.Complete();
        }
    }
}

#[cfg(target_os = "windows")]
struct WinRtSharedState {
    config: WinRtHostConfig,
    engine: Arc<Mutex<PeripheralEngine>>,
    status: Arc<Mutex<WinRtHostStatus>>,
    backpressure: Arc<Mutex<BleBackpressureQueue<String>>>,
    runtime: Arc<Mutex<WinRtRuntimeState>>,
    mta_worker: Arc<MtaWorker>,
    generation: AtomicU64,
    stopped: AtomicBool,
}

#[cfg(target_os = "windows")]
impl WinRtSharedState {
    fn push_warning_dedup(&self, warning: String) {
        let mut status = self.status.lock().unwrap_or_else(|e| e.into_inner());
        if !status.warnings.iter().any(|existing| existing == &warning) {
            status.warnings.push(warning);
        }
    }

    fn dispatch_effects(
        self: &Arc<Self>,
        effects: Vec<PeripheralEffect>,
    ) -> Result<(), WinRtHostError> {
        let mut needs_flush = false;
        let mut needs_rebuild = false;
        let mut disconnect_resume: Option<Option<u64>> = None;

        for effect in effects {
            match effect {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid,
                    payload,
                    is_control_critical,
                    target_central_id,
                    log_label,
                    ..
                } => {
                    let targets = target_central_id.map(|id| vec![id]);
                    let update = QueuedBleUpdate::new(
                        char_uuid,
                        payload,
                        targets,
                        is_control_critical,
                        log_label,
                    );
                    let mut queue = self.backpressure.lock().unwrap_or_else(|e| e.into_inner());
                    queue.enqueue(update);
                    needs_flush = true;
                }
                PeripheralEffect::RebuildGattAndAdvertise { .. } => {
                    needs_rebuild = true;
                }
                PeripheralEffect::DisconnectAll {
                    resume_after_ms, ..
                } => {
                    disconnect_resume = Some(resume_after_ms);
                }
            }
        }

        if let Some(resume_after_ms) = disconnect_resume {
            let shared = Arc::clone(self);
            let expected_gen = self.mta_worker.run(move || shared.stop_services_on_mta())?;
            if let Some(delay_ms) = resume_after_ms {
                let shared_resume = Arc::clone(self);
                let _ = thread::Builder::new()
                    .name("rigsim-winrt-resume".to_string())
                    .spawn(move || {
                        thread::sleep(Duration::from_millis(delay_ms));
                        if !should_resume_after_disconnect(
                            &shared_resume.stopped,
                            &shared_resume.generation,
                            expected_gen,
                        ) {
                            return;
                        }
                        let shared_for_mta = Arc::clone(&shared_resume);
                        let _ = shared_resume.mta_worker.dispatch(move || {
                            if !should_resume_after_disconnect(
                                &shared_for_mta.stopped,
                                &shared_for_mta.generation,
                                expected_gen,
                            ) {
                                return;
                            }
                            if let Err(err) = shared_for_mta.rebuild_and_advertise_on_mta() {
                                shared_for_mta.push_warning_dedup(format!(
                                    "Failed to resume WinRT advertising after drop: {err}"
                                ));
                            }
                        });
                    });
            }
            return Ok(());
        }

        if needs_rebuild {
            let shared = Arc::clone(self);
            self.mta_worker
                .run(move || shared.rebuild_and_advertise_on_mta())??;
            return Ok(());
        }

        if needs_flush {
            let shared = Arc::clone(self);
            self.mta_worker.dispatch(move || {
                shared.flush_backpressure_on_mta();
            })?;
        }

        Ok(())
    }

    fn stop_services_on_mta(&self) -> u64 {
        let next_gen = self
            .generation
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        {
            let mut queue = self.backpressure.lock().unwrap_or_else(|e| e.into_inner());
            queue.clear();
        }
        let services = {
            let mut rt = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            rt.char_lookup.clear();
            std::mem::take(&mut rt.services)
        };
        for svc in services {
            let _ = svc
                .provider
                .RemoveAdvertisementStatusChanged(svc.status_token);
            let _ = svc.provider.StopAdvertising();
            for ch in svc.characteristics.into_values() {
                if let Some(tok) = ch.read_token {
                    let _ = ch.characteristic.RemoveReadRequested(tok);
                }
                if let Some(tok) = ch.write_token {
                    let _ = ch.characteristic.RemoveWriteRequested(tok);
                }
                if let Some(tok) = ch.subscribed_token {
                    let _ = ch.characteristic.RemoveSubscribedClientsChanged(tok);
                }
            }
        }
        let mut status = self.status.lock().unwrap_or_else(|e| e.into_inner());
        status.is_advertising = false;
        status.subscribed_client_count = 0;
        status.registered_services.clear();
        next_gen
    }

    fn rebuild_and_advertise_on_mta(self: &Arc<Self>) -> Result<(), WinRtHostError> {
        use windows::Devices::Bluetooth::BluetoothError;
        use windows::Devices::Bluetooth::GenericAttributeProfile::{
            GattCharacteristicProperties, GattLocalCharacteristic,
            GattLocalCharacteristicParameters, GattProtectionLevel, GattReadRequestedEventArgs,
            GattServiceProvider, GattServiceProviderAdvertisementStatusChangedEventArgs,
            GattServiceProviderAdvertisingParameters, GattWriteOption, GattWriteRequestedEventArgs,
        };
        use windows::Foundation::TypedEventHandler;
        use windows::core::IInspectable;

        let _ = self.stop_services_on_mta();
        let _ = self.generation.fetch_add(1, Ordering::SeqCst);

        let (gatt_spec, actual_broadcast_name) = {
            let eng = self.engine.lock().unwrap_or_else(|e| e.into_inner());
            let st = self.status.lock().unwrap_or_else(|e| e.into_inner());
            (eng.gatt_spec(), st.actual_broadcast_name.clone())
        };

        let plan = plan_winrt_gatt_registration_for_host(&gatt_spec, &actual_broadcast_name);
        let advertised_service_count = plan.advertised_service_short_uuids.len();

        {
            let mut status = self.status.lock().unwrap_or_else(|e| e.into_inner());
            status.advertisement_truncated = false;
            status.skipped_optional_services.clear();
            status.registered_services.clear();
            for warning in &plan.warnings {
                if !status.warnings.contains(warning) {
                    status.warnings.push(warning.clone());
                }
            }
        }

        let mut registered_services = Vec::new();
        let mut char_lookup = HashMap::new();
        let mut registered_short_uuids = Vec::new();
        let mut skipped_optional = Vec::new();

        for svc_plan in &plan.services {
            if svc_plan.optional_best_effort && !self.config.include_optional_services {
                skipped_optional.push(svc_plan.short_uuid.clone());
                continue;
            }

            let svc_guid = winrt_guid_from_plan(svc_plan.short_id, &svc_plan.uuid)?;
            let create_res = GattServiceProvider::CreateAsync(svc_guid)
                .and_then(|op| op.join())
                .map_err(|err| err.to_string());

            let provider_result = match create_res {
                Ok(res) => res,
                Err(message) if svc_plan.optional_best_effort => {
                    skipped_optional.push(svc_plan.short_uuid.clone());
                    self.push_warning_dedup(format!(
                        "Skipped optional Windows GATT service {} (CreateAsync failed: {message})",
                        svc_plan.short_uuid
                    ));
                    continue;
                }
                Err(message) => {
                    return Err(WinRtHostError::ServiceRegistrationFailed {
                        service_uuid: svc_plan.short_uuid.clone(),
                        message,
                    });
                }
            };

            let bt_err = provider_result
                .Error()
                .unwrap_or(BluetoothError::OtherError);
            if bt_err != BluetoothError::Success {
                let message = format!("WinRT BluetoothError({:?})", bt_err.0);
                if svc_plan.optional_best_effort {
                    skipped_optional.push(svc_plan.short_uuid.clone());
                    self.push_warning_dedup(format!(
                        "Skipped optional Windows GATT service {} ({message})",
                        svc_plan.short_uuid
                    ));
                    continue;
                }
                return Err(WinRtHostError::ServiceRegistrationFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message,
                });
            }

            let provider = provider_result.ServiceProvider().map_err(|err| {
                WinRtHostError::ServiceRegistrationFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: err.to_string(),
                }
            })?;
            let local_service =
                provider
                    .Service()
                    .map_err(|err| WinRtHostError::ServiceRegistrationFailed {
                        service_uuid: svc_plan.short_uuid.clone(),
                        message: err.to_string(),
                    })?;

            let shared_status = Arc::clone(self);
            let broadcast_name_status = actual_broadcast_name.clone();
            let status_handler = TypedEventHandler::<
                GattServiceProvider,
                GattServiceProviderAdvertisementStatusChangedEventArgs,
            >::new(move |_sender, args| {
                if let Some(args) = args.as_ref()
                    && let Ok(raw_status) = args.Status()
                {
                    let assessment = classify_advertisement_status(
                        WinRtAdvertisementStatus::from(raw_status),
                        &broadcast_name_status,
                        advertised_service_count,
                    );
                    let mut st = shared_status
                        .status
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    st.is_advertising = assessment.is_advertising;
                    if assessment.is_truncated {
                        st.advertisement_truncated = true;
                    }
                    if let Some(warning) = assessment.warning
                        && !st.warnings.contains(&warning)
                    {
                        st.warnings.push(warning);
                    }
                    if let Some(error) = assessment.error
                        && !st.warnings.contains(&error)
                    {
                        st.warnings.push(error);
                    }
                }
                Ok(())
            });
            let status_token = provider
                .AdvertisementStatusChanged(&status_handler)
                .map_err(|err| WinRtHostError::ServiceRegistrationFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: format!("failed to wire AdvertisementStatusChanged: {err}"),
                })?;

            let mut service_chars = HashMap::new();
            for ch_plan in &svc_plan.characteristics {
                let ch_guid = winrt_guid_from_plan(ch_plan.short_id, &ch_plan.uuid)?;
                let params = GattLocalCharacteristicParameters::new().map_err(|err| {
                    WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    }
                })?;
                params
                    .SetCharacteristicProperties(GattCharacteristicProperties(
                        ch_plan.winrt_flags.bits(),
                    ))
                    .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    })?;
                params
                    .SetReadProtectionLevel(GattProtectionLevel::Plain)
                    .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    })?;
                params
                    .SetWriteProtectionLevel(GattProtectionLevel::Plain)
                    .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    })?;

                let ch_res = local_service
                    .CreateCharacteristicAsync(ch_guid, &params)
                    .and_then(|op| op.join())
                    .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    })?;

                let ch_err = ch_res.Error().unwrap_or(BluetoothError::OtherError);
                if ch_err != BluetoothError::Success {
                    return Err(WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: format!("WinRT BluetoothError({:?})", ch_err.0),
                    });
                }

                let characteristic = ch_res.Characteristic().map_err(|err| {
                    WinRtHostError::CharacteristicRegistrationFailed {
                        char_uuid: ch_plan.short_uuid.clone(),
                        message: err.to_string(),
                    }
                })?;

                let read_token = if ch_plan.properties.read {
                    let engine_read = Arc::clone(&self.engine);
                    let char_short_read = ch_plan.short_uuid.clone();
                    let read_handler = TypedEventHandler::<
                        GattLocalCharacteristic,
                        GattReadRequestedEventArgs,
                    >::new(move |_sender, args| {
                        let Some(args) = args.as_ref() else {
                            return Ok(());
                        };
                        let deferral = DeferralGuard::new(args.GetDeferral()?);
                        let request = args.GetRequestAsync()?.join()?;
                        let outcome = {
                            let mut eng = engine_read.lock().unwrap_or_else(|e| e.into_inner());
                            eng.on_read_request(&char_short_read)
                        };
                        match outcome {
                            ReadOutcome::Value { data } => {
                                let buf = bytes_to_ibuffer(&data)?;
                                request.RespondWithValue(&buf)?;
                            }
                            ReadOutcome::AttError { code, .. } => {
                                request.RespondWithProtocolError(code)?;
                            }
                        }
                        deferral.complete();
                        Ok(())
                    });
                    Some(characteristic.ReadRequested(&read_handler).map_err(|err| {
                        WinRtHostError::CharacteristicRegistrationFailed {
                            char_uuid: ch_plan.short_uuid.clone(),
                            message: format!("failed to wire ReadRequested: {err}"),
                        }
                    })?)
                } else {
                    None
                };

                let write_token = if ch_plan.properties.write
                    || ch_plan.properties.write_without_response
                {
                    let shared_write = Arc::clone(self);
                    let char_short_write = ch_plan.short_uuid.clone();
                    let write_handler = TypedEventHandler::<
                        GattLocalCharacteristic,
                        GattWriteRequestedEventArgs,
                    >::new(move |_sender, args| {
                        let Some(args) = args.as_ref() else {
                            return Ok(());
                        };
                        let deferral = DeferralGuard::new(args.GetDeferral()?);
                        let central_id = args
                            .Session()
                            .and_then(|s| s.DeviceId())
                            .and_then(|d| d.Id())
                            .map(|id| id.to_string())
                            .unwrap_or_else(|_| "winrt-central".to_string());
                        let request = args.GetRequestAsync()?.join()?;
                        let value_buf = request.Value()?;
                        let payload = ibuffer_to_bytes(&value_buf)?;
                        let needs_response = request
                            .Option()
                            .map(|opt| opt == GattWriteOption::WriteWithResponse)
                            .unwrap_or(true);
                        let effects = {
                            let mut eng = shared_write
                                .engine
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            eng.on_write_request(&central_id, &char_short_write, &payload)
                        };
                        if needs_response {
                            let _ = request.Respond();
                        }
                        deferral.complete();
                        if !effects.is_empty() {
                            let _ = shared_write.dispatch_effects(effects);
                        }
                        Ok(())
                    });
                    Some(
                        characteristic
                            .WriteRequested(&write_handler)
                            .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                                char_uuid: ch_plan.short_uuid.clone(),
                                message: format!("failed to wire WriteRequested: {err}"),
                            })?,
                    )
                } else {
                    None
                };

                let subscribed_token = if ch_plan.properties.notify || ch_plan.properties.indicate {
                    let shared_sub = Arc::clone(self);
                    let char_short_sub = ch_plan.short_uuid.clone();
                    let sub_handler =
                        TypedEventHandler::<GattLocalCharacteristic, IInspectable>::new(
                            move |sender, _args| {
                                let Some(ch) = sender.as_ref() else {
                                    return Ok(());
                                };
                                let clients = ch.SubscribedClients()?;
                                let count = clients.Size()?;
                                let mut current_ids = HashSet::with_capacity(count as usize);
                                for idx in 0..count {
                                    if let Ok(client) = clients.GetAt(idx) {
                                        let id = client
                                            .Session()
                                            .and_then(|s| s.DeviceId())
                                            .and_then(|d| d.Id())
                                            .map(|s| s.to_string())
                                            .unwrap_or_else(|_| format!("winrt-client-{idx}"));
                                        current_ids.insert(id);
                                    }
                                }
                                shared_sub.reconcile_subscribers(&char_short_sub, current_ids);
                                Ok(())
                            },
                        );
                    Some(
                        characteristic
                            .SubscribedClientsChanged(&sub_handler)
                            .map_err(|err| WinRtHostError::CharacteristicRegistrationFailed {
                                char_uuid: ch_plan.short_uuid.clone(),
                                message: format!("failed to wire SubscribedClientsChanged: {err}"),
                            })?,
                    )
                } else {
                    None
                };

                char_lookup.insert(ch_plan.short_uuid.clone(), characteristic.clone());
                service_chars.insert(
                    ch_plan.short_uuid.clone(),
                    RegisteredCharacteristic {
                        characteristic,
                        read_token,
                        write_token,
                        subscribed_token,
                        subscribers: HashSet::new(),
                    },
                );
            }

            let adv_params = GattServiceProviderAdvertisingParameters::new().map_err(|err| {
                WinRtHostError::AdvertisingFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: err.to_string(),
                }
            })?;
            adv_params
                .SetIsConnectable(true)
                .map_err(|err| WinRtHostError::AdvertisingFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: err.to_string(),
                })?;
            adv_params
                .SetIsDiscoverable(svc_plan.advertise)
                .map_err(|err| WinRtHostError::AdvertisingFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: err.to_string(),
                })?;

            provider
                .StartAdvertisingWithParameters(&adv_params)
                .map_err(|err| WinRtHostError::AdvertisingFailed {
                    service_uuid: svc_plan.short_uuid.clone(),
                    message: err.to_string(),
                })?;

            if let Ok(raw_status) = provider.AdvertisementStatus() {
                let assessment = classify_advertisement_status(
                    WinRtAdvertisementStatus::from(raw_status),
                    &actual_broadcast_name,
                    advertised_service_count,
                );
                if assessment.is_truncated {
                    let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
                    st.advertisement_truncated = true;
                    if let Some(warning) = assessment.warning
                        && !st.warnings.contains(&warning)
                    {
                        st.warnings.push(warning);
                    }
                    if !self.config.allow_truncated_advertising {
                        return Err(WinRtHostError::AdvertisingFailed {
                            service_uuid: svc_plan.short_uuid.clone(),
                            message: "WinRT advertising payload truncated (StartedWithoutAllAdvertisementData)"
                                .to_string(),
                        });
                    }
                }
            }

            registered_short_uuids.push(svc_plan.short_uuid.clone());
            registered_services.push(RegisteredService {
                provider,
                status_token,
                characteristics: service_chars,
            });
        }

        {
            let mut rt = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            rt.services = registered_services;
            rt.char_lookup = char_lookup;
        }
        {
            let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
            st.is_advertising = !registered_short_uuids.is_empty();
            st.registered_services = registered_short_uuids;
            st.skipped_optional_services = skipped_optional;
        }

        Ok(())
    }

    fn reconcile_subscribers(&self, char_short_uuid: &str, current_ids: HashSet<String>) {
        let (added, removed, remaining, all_unique) = {
            let mut rt = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            let mut added = Vec::new();
            let mut removed = Vec::new();
            let mut remaining = current_ids.len();

            for svc in &mut rt.services {
                if let Some(ch) = svc.characteristics.get_mut(char_short_uuid) {
                    for id in &current_ids {
                        if !ch.subscribers.contains(id) {
                            added.push(id.clone());
                        }
                    }
                    for id in &ch.subscribers {
                        if !current_ids.contains(id) {
                            removed.push(id.clone());
                        }
                    }
                    ch.subscribers = current_ids.clone();
                    remaining = ch.subscribers.len();
                    break;
                }
            }

            let mut all_unique = HashSet::new();
            for svc in &rt.services {
                for ch in svc.characteristics.values() {
                    for id in &ch.subscribers {
                        all_unique.insert(id.clone());
                    }
                }
            }
            (added, removed, remaining, all_unique)
        };
        let total_unique = all_unique.len();

        {
            let mut eng = self.engine.lock().unwrap_or_else(|e| e.into_inner());
            for id in &added {
                eng.on_subscription_changed(id, char_short_uuid, true);
            }
            for id in &removed {
                eng.on_subscription_changed(id, char_short_uuid, false);
                if !all_unique.contains(id) {
                    eng.on_central_disconnected(id);
                }
            }
        }

        if !removed.is_empty() {
            let mut queue = self.backpressure.lock().unwrap_or_else(|e| e.into_inner());
            for id in &removed {
                queue.prune_unsubscribed_id(char_short_uuid, id, remaining);
            }
        }

        let mut st = self.status.lock().unwrap_or_else(|e| e.into_inner());
        st.subscribed_client_count = total_unique;
    }

    fn flush_backpressure_on_mta(&self) {
        use windows::Devices::Bluetooth::GenericAttributeProfile::GattCommunicationStatus;

        loop {
            let next_update = {
                let mut queue = self.backpressure.lock().unwrap_or_else(|e| e.into_inner());
                queue.pop_front()
            };
            let Some(update) = next_update else {
                break;
            };

            let characteristic = {
                let rt = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
                rt.char_lookup.get(&update.characteristic_uuid).cloned()
            };
            let Some(characteristic) = characteristic else {
                continue;
            };

            let Ok(buffer) = bytes_to_ibuffer(&update.payload) else {
                continue;
            };

            if let Some(target_ids) = update.targets {
                let Ok(clients) = characteristic.SubscribedClients() else {
                    continue;
                };
                let Ok(count) = clients.Size() else {
                    continue;
                };
                for idx in 0..count {
                    let Ok(client) = clients.GetAt(idx) else {
                        continue;
                    };
                    let id = client
                        .Session()
                        .and_then(|s| s.DeviceId())
                        .and_then(|d| d.Id())
                        .map(|s| s.to_string())
                        .unwrap_or_default();
                    if target_ids.iter().any(|target| target == &id)
                        && let Ok(op) =
                            characteristic.NotifyValueForSubscribedClientAsync(&buffer, &client)
                        && let Ok(res) = op.join()
                        && let Ok(GattCommunicationStatus::Unreachable) = res.Status()
                    {
                        self.push_warning_dedup(format!(
                            "WinRT notification target {id} unreachable for {} ({})",
                            update.characteristic_uuid, update.log_label
                        ));
                    }
                }
            } else if let Ok(op) = characteristic.NotifyValueAsync(&buffer) {
                let _ = op.join();
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn winrt_guid_from_plan(
    short_id: Option<u16>,
    canonical: &str,
) -> Result<windows::core::GUID, WinRtHostError> {
    use windows::Devices::Bluetooth::BluetoothUuidHelper;
    use windows::core::GUID;

    if let Some(id) = short_id {
        BluetoothUuidHelper::FromShortId(u32::from(id)).map_err(|_| WinRtHostError::InvalidUuid {
            uuid: canonical.to_string(),
        })
    } else {
        let value = parse_uuid_u128(canonical).ok_or_else(|| WinRtHostError::InvalidUuid {
            uuid: canonical.to_string(),
        })?;
        Ok(GUID::from_u128(value))
    }
}

#[cfg(target_os = "windows")]
fn bytes_to_ibuffer(bytes: &[u8]) -> windows::core::Result<windows::Storage::Streams::IBuffer> {
    use windows::Storage::Streams::DataWriter;

    let writer = DataWriter::new()?;
    writer.WriteBytes(bytes)?;
    writer.DetachBuffer()
}

#[cfg(target_os = "windows")]
fn ibuffer_to_bytes(buffer: &windows::Storage::Streams::IBuffer) -> windows::core::Result<Vec<u8>> {
    use windows::Storage::Streams::DataReader;

    let reader = DataReader::FromBuffer(buffer)?;
    let len = reader.UnconsumedBufferLength()? as usize;
    let mut out = vec![0u8; len];
    if len > 0 {
        reader.ReadBytes(&mut out)?;
    }
    Ok(out)
}

#[cfg(target_os = "windows")]
fn query_default_adapter_on_mta() -> Option<WindowsBleAdapterInfo> {
    use windows::Devices::Bluetooth::BluetoothAdapter;
    use windows::Devices::Radios::RadioState;

    let computer_name = std::env::var("COMPUTERNAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let adapter = BluetoothAdapter::GetDefaultAsync()
        .and_then(|op| op.join())
        .ok()?;

    let device_id = adapter.DeviceId().ok().map(|s| s.to_string());
    let bluetooth_address = adapter.BluetoothAddress().ok();
    let low_energy_supported = adapter.IsLowEnergySupported().unwrap_or(false);
    let peripheral_role_supported = adapter.IsPeripheralRoleSupported().unwrap_or(false);
    let central_role_supported = adapter.IsCentralRoleSupported().unwrap_or(false);
    let advertisement_offload_supported =
        adapter.IsAdvertisementOffloadSupported().unwrap_or(false);

    let (radio_name, radio_on) = match adapter.GetRadioAsync().and_then(|op| op.join()) {
        Ok(radio) => {
            let name = radio
                .Name()
                .ok()
                .map(|s| s.to_string().trim().to_string())
                .filter(|s| !s.is_empty());
            let on = radio.State().ok().map(|state| state == RadioState::On);
            (name, on)
        }
        Err(_) => (None, None),
    };

    Some(WindowsBleAdapterInfo {
        adapter_present: true,
        device_id,
        bluetooth_address,
        radio_name,
        computer_name,
        radio_on,
        low_energy_supported,
        peripheral_role_supported,
        central_role_supported,
        advertisement_offload_supported,
    })
}

/// Live Windows WinRT BLE peripheral host (`GattServiceProvider`) backed by a dedicated
/// [`MtaWorker`] thread.
///
/// On non-Windows targets, [`Self::new_unsupported_on_this_os`] and [`Self::start`] fail
/// cleanly with [`WinRtHostError::UnsupportedOs`].
pub struct WinRtPeripheralHost {
    #[cfg(target_os = "windows")]
    shared: Arc<WinRtSharedState>,
    #[cfg(not(target_os = "windows"))]
    _private: (),
}

impl WinRtPeripheralHost {
    /// Queries the default Windows Bluetooth adapter on an MTA thread and returns the
    /// structured preflight report.
    #[cfg(target_os = "windows")]
    pub fn probe_preflight()
    -> Result<(Option<WindowsBleAdapterInfo>, PeripheralPreflightReport), WinRtHostError> {
        let worker = MtaWorker::new()?;
        let adapter_info = worker.run(query_default_adapter_on_mta)?;
        worker.shutdown();
        let report = evaluate_peripheral_preflight(adapter_info.as_ref());
        Ok((adapter_info, report))
    }

    /// On non-Windows platforms, returns [`WinRtHostError::UnsupportedOs`].
    #[cfg(not(target_os = "windows"))]
    pub fn probe_preflight()
    -> Result<(Option<WindowsBleAdapterInfo>, PeripheralPreflightReport), WinRtHostError> {
        Err(WinRtHostError::UnsupportedOs {
            current_os: std::env::consts::OS.to_string(),
        })
    }

    /// Explicit cross-platform constructor that fails cleanly with [`WinRtHostError::UnsupportedOs`]
    /// on macOS/Linux so workspace builds and tests pass everywhere.
    #[cfg(not(target_os = "windows"))]
    pub fn new_unsupported_on_this_os() -> Result<Self, WinRtHostError> {
        Err(WinRtHostError::UnsupportedOs {
            current_os: std::env::consts::OS.to_string(),
        })
    }

    /// Runs hardware preflight (`IsPeripheralRoleSupported`), registers the GATT topology
    /// from `engine`, and starts WinRT BLE advertising on the dedicated MTA worker thread.
    #[cfg(target_os = "windows")]
    pub fn start(
        config: WinRtHostConfig,
        engine: Arc<Mutex<PeripheralEngine>>,
    ) -> Result<Self, WinRtHostError> {
        let mta_worker = Arc::new(MtaWorker::new()?);
        let adapter_info = mta_worker.run(query_default_adapter_on_mta)?;
        let report = evaluate_peripheral_preflight(adapter_info.as_ref());
        if !report.ready {
            return Err(WinRtHostError::PreflightBlocked {
                report: Box::new(report),
            });
        }

        let initial_status = WinRtHostStatus {
            actual_broadcast_name: report.actual_broadcast_name.clone(),
            peripheral_role_supported: report.peripheral_role_supported,
            is_advertising: false,
            advertisement_truncated: false,
            registered_services: Vec::new(),
            skipped_optional_services: Vec::new(),
            subscribed_client_count: 0,
            warnings: report.warnings.clone(),
        };

        let backpressure = BleBackpressureQueue::new(
            config.max_non_critical_queue_depth,
            config.max_critical_queue_depth,
        );

        let shared = Arc::new(WinRtSharedState {
            config,
            engine,
            status: Arc::new(Mutex::new(initial_status)),
            backpressure: Arc::new(Mutex::new(backpressure)),
            runtime: Arc::new(Mutex::new(WinRtRuntimeState::default())),
            mta_worker: Arc::clone(&mta_worker),
            generation: AtomicU64::new(0),
            stopped: AtomicBool::new(false),
        });
        shared.stopped.store(false, Ordering::SeqCst);

        let shared_init = Arc::clone(&shared);
        mta_worker.run(move || shared_init.rebuild_and_advertise_on_mta())??;

        Ok(Self { shared })
    }

    /// On non-Windows platforms, fails fast with [`WinRtHostError::UnsupportedOs`].
    #[cfg(not(target_os = "windows"))]
    pub fn start(
        _config: WinRtHostConfig,
        _engine: Arc<Mutex<PeripheralEngine>>,
    ) -> Result<Self, WinRtHostError> {
        Self::new_unsupported_on_this_os()
    }

    /// Returns a snapshot of the current WinRT host status (including actual broadcast name
    /// and any `StartedWithoutAllAdvertisementData` warnings).
    pub fn status(&self) -> WinRtHostStatus {
        #[cfg(target_os = "windows")]
        {
            self.shared
                .status
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }
        #[cfg(not(target_os = "windows"))]
        {
            unreachable!("WinRtPeripheralHost cannot be constructed on non-Windows OS")
        }
    }

    /// Executes declarative [`PeripheralEffect`]s emitted by [`PeripheralEngine`].
    pub fn apply_effects(&self, effects: Vec<PeripheralEffect>) -> Result<(), WinRtHostError> {
        #[cfg(target_os = "windows")]
        {
            if effects.is_empty() {
                return Ok(());
            }
            self.shared.dispatch_effects(effects)
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = effects;
            Err(WinRtHostError::UnsupportedOs {
                current_os: std::env::consts::OS.to_string(),
            })
        }
    }

    /// Stops advertising, unregisters WinRT event handlers, and shuts down the host cleanly.
    pub fn stop(&self) {
        #[cfg(target_os = "windows")]
        {
            self.shared.stopped.store(true, Ordering::SeqCst);
            let shared = Arc::clone(&self.shared);
            let _ = self.shared.mta_worker.run(move || {
                let _ = shared.stop_services_on_mta();
            });
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for WinRtPeripheralHost {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rigsim_core::uuids::{
        BAS_SERVICE_SHORT, DIS_SERVICE_SHORT, FTMS_CONTROL_POINT_SHORT,
        FTMS_INDOOR_BIKE_DATA_SHORT, FTMS_SERVICE_SHORT, HR_MEASUREMENT_SHORT, HRS_SERVICE_SHORT,
    };
    use rigsim_core::{DeviceRole, EngineConfig, PeripheralEngine, SimProfile};

    #[test]
    fn plans_trainer_only_with_dis_bas_marked_optional_and_indicate_enabled() {
        let engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Standard,
            ..EngineConfig::default()
        });
        let spec = engine.gatt_spec();
        let plan = plan_winrt_gatt_registration(&spec);

        assert_eq!(
            plan.advertised_service_short_uuids,
            vec![FTMS_SERVICE_SHORT]
        );
        assert!(!plan.adv_budget_exceeded);
        assert!(plan.warnings.is_empty());

        let ftms = plan
            .services
            .iter()
            .find(|s| s.short_uuid == FTMS_SERVICE_SHORT)
            .expect("FTMS service must be present");
        assert!(!ftms.optional_best_effort);
        assert!(ftms.advertise);
        assert_eq!(ftms.short_id, Some(0x1826));

        let cp = ftms
            .characteristics
            .iter()
            .find(|c| c.short_uuid == FTMS_CONTROL_POINT_SHORT)
            .expect("FTMS Control Point 0x2AD9 must be present");
        assert!(cp.winrt_flags.write());
        assert!(cp.winrt_flags.indicate());
        assert!(!cp.winrt_flags.notify());
        assert_eq!(
            cp.winrt_flags.bits(),
            WinRtCharFlags::WRITE | WinRtCharFlags::INDICATE
        );

        let ibd = ftms
            .characteristics
            .iter()
            .find(|c| c.short_uuid == FTMS_INDOOR_BIKE_DATA_SHORT)
            .expect("FTMS IBD 0x2AD2 must be present");
        assert!(ibd.winrt_flags.notify());
        assert!(!ibd.winrt_flags.indicate());

        let dis = plan
            .services
            .iter()
            .find(|s| s.short_uuid == DIS_SERVICE_SHORT)
            .expect("DIS 0x180A should be included in plan");
        assert!(dis.optional_best_effort);
        assert!(!dis.advertise);

        let bas = plan
            .services
            .iter()
            .find(|s| s.short_uuid == BAS_SERVICE_SHORT)
            .expect("BAS 0x180F should be included in plan");
        assert!(bas.optional_best_effort);
        assert!(!bas.advertise);
    }

    #[test]
    fn plans_hr_only_and_composite_roles_accurately() {
        let hr_engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::HrOnly,
            profile: SimProfile::PolarH10,
            ..EngineConfig::default()
        });
        let hr_plan = plan_winrt_gatt_registration(&hr_engine.gatt_spec());
        assert_eq!(
            hr_plan.advertised_service_short_uuids,
            vec![HRS_SERVICE_SHORT]
        );
        let hrs = hr_plan
            .services
            .iter()
            .find(|s| s.short_uuid == HRS_SERVICE_SHORT)
            .expect("HRS service must be present");
        assert!(!hrs.optional_best_effort);
        assert!(hrs.advertise);
        let hrm = hrs
            .characteristics
            .iter()
            .find(|c| c.short_uuid == HR_MEASUREMENT_SHORT)
            .expect("HR Measurement 0x2A37 must be present");
        assert!(hrm.winrt_flags.notify());

        let composite_engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::Composite,
            profile: SimProfile::Standard,
            ..EngineConfig::default()
        });
        let comp_plan = plan_winrt_gatt_registration(&composite_engine.gatt_spec());
        assert_eq!(
            comp_plan.advertised_service_short_uuids,
            vec![FTMS_SERVICE_SHORT, HRS_SERVICE_SHORT]
        );
        assert!(
            comp_plan
                .services
                .iter()
                .any(|s| s.short_uuid == FTMS_SERVICE_SHORT && !s.optional_best_effort)
        );
        assert!(
            comp_plan
                .services
                .iter()
                .any(|s| s.short_uuid == HRS_SERVICE_SHORT && !s.optional_best_effort)
        );
    }

    #[test]
    fn plans_guard4_bad_with_control_point_indicate_false() {
        let engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Guard4Bad,
            ..EngineConfig::default()
        });
        let plan = plan_winrt_gatt_registration(&engine.gatt_spec());
        let ftms = plan
            .services
            .iter()
            .find(|s| s.short_uuid == FTMS_SERVICE_SHORT)
            .expect("FTMS service must exist");
        let cp = ftms
            .characteristics
            .iter()
            .find(|c| c.short_uuid == FTMS_CONTROL_POINT_SHORT)
            .expect("Control Point 0x2AD9 must exist");

        assert!(!cp.properties.indicate);
        assert!(!cp.winrt_flags.indicate());
        assert!(cp.winrt_flags.notify());
        assert!(cp.winrt_flags.write());
        assert_eq!(
            cp.winrt_flags.bits(),
            WinRtCharFlags::WRITE | WinRtCharFlags::NOTIFY
        );
    }

    #[test]
    fn warns_on_31_byte_budget_when_hostname_exceeds_16_bytes_with_multiple_services() {
        let engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::Composite,
            profile: SimProfile::Standard,
            ..EngineConfig::default()
        });
        let spec = engine.gatt_spec();

        let short_name_plan = plan_winrt_gatt_registration_for_host(&spec, "WIN-RIG-01");
        assert!(!short_name_plan.adv_budget_exceeded);
        assert!(short_name_plan.warnings.is_empty());

        let tight_17b_plan = plan_winrt_gatt_registration_for_host(&spec, "DESKTOP-123456789");
        assert!(
            !tight_17b_plan.warnings.is_empty(),
            "17-byte hostname + 2 services must emit budget warning"
        );

        let over_budget_plan =
            plan_winrt_gatt_registration_for_host(&spec, "DESKTOP-VERY-LONG-WORKSTATION");
        assert!(over_budget_plan.adv_budget_exceeded);
        assert!(over_budget_plan.estimated_adv_bytes > LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES);
        assert!(
            over_budget_plan
                .warnings
                .iter()
                .any(|w| w.contains("StartedWithoutAllAdvertisementData"))
        );
    }

    #[test]
    fn parses_128_bit_uuids_for_custom_services() {
        assert_eq!(
            parse_uuid_u128("00001826-0000-1000-8000-00805f9b34fb"),
            Some(0x00001826_0000_1000_8000_00805f9b34fb)
        );
        assert_eq!(parse_uuid_u128("not-a-uuid"), None);
    }

    #[test]
    fn resume_guard_aborts_when_stopped_or_generation_superseded() {
        let stopped = AtomicBool::new(false);
        let generation = AtomicU64::new(1);

        // Matching generation and running -> allowed to resume.
        assert!(should_resume_after_disconnect(&stopped, &generation, 1));

        // Bumping generation (e.g. another disconnect/rebuild) -> stale timer aborts.
        let new_gen = generation.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
        assert_eq!(new_gen, 2);
        assert!(!should_resume_after_disconnect(&stopped, &generation, 1));
        assert!(should_resume_after_disconnect(
            &stopped,
            &generation,
            new_gen
        ));

        // Marking host stopped -> even matching generation aborts immediately.
        stopped.store(true, Ordering::SeqCst);
        assert!(!should_resume_after_disconnect(
            &stopped,
            &generation,
            new_gen
        ));

        // Restart clears stopped flag and allows the active generation.
        stopped.store(false, Ordering::SeqCst);
        assert!(should_resume_after_disconnect(
            &stopped,
            &generation,
            new_gen
        ));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn non_windows_host_returns_clear_unsupported_os_error() {
        let err = WinRtPeripheralHost::new_unsupported_on_this_os()
            .err()
            .expect("non-Windows build must return UnsupportedOs");
        assert!(matches!(err, WinRtHostError::UnsupportedOs { .. }));
        assert!(err.to_string().contains("only supported on Windows"));
    }
}
