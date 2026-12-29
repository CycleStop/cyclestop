//! UniFFI surface exported to Android (Kotlin JNA) and iPadOS/iOS (Swift).
//!
//! All callbacks on [`CycleKitMobileSession`] (`on_*`) are strictly non-blocking:
//! host GATT callback threads enqueue inbound events onto an unbounded MPSC channel
//! and NEVER touch engine state or locks.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::MobileRuntimeInner;
use crate::quirk_registry::TrainerQuirkProfile;

/// Error returned by the thin platform BLE transport (`AndroidGattTransport` / `CoreBluetooth`).
///
/// NOTE: Variant fields intentionally use `detail` (not `message`) because UniFFI 0.33 Kotlin
/// codegen emits `override val message: String` on every generated `Exception` subclass.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum MobileBleIoError {
    #[error("bluetooth permission denied: {detail}")]
    PermissionDenied { detail: String },

    #[error("bluetooth adapter unavailable: {detail}")]
    AdapterUnavailable { detail: String },

    #[error("BLE device not found: {device_id}")]
    DeviceNotFound { device_id: String },

    #[error("GATT transport busy: {detail}")]
    Busy { detail: String },

    #[error("GATT operation failed (status={status_code}): {detail}")]
    GattFailed { status_code: i32, detail: String },

    #[error("BLE I/O timeout during {operation}")]
    Timeout { operation: String },

    #[error("unsupported BLE I/O operation: {detail}")]
    Unsupported { detail: String },
}

impl MobileBleIoError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::PermissionDenied { .. } => "BLUETOOTH_PERMISSION_DENIED",
            Self::AdapterUnavailable { .. } => "BLUETOOTH_ADAPTER_UNAVAILABLE",
            Self::DeviceNotFound { .. } => "DEVICE_NOT_FOUND",
            Self::Busy { .. } => "BLE_GATT_BUSY",
            Self::GattFailed { .. } => "BLE_GATT_FAILED",
            Self::Timeout { .. } => "BLE_TIMEOUT",
            Self::Unsupported { .. } => "BLE_UNSUPPORTED",
        }
    }
}

impl From<uniffi::UnexpectedUniFFICallbackError> for MobileBleIoError {
    fn from(err: uniffi::UnexpectedUniFFICallbackError) -> Self {
        Self::GattFailed {
            status_code: -1,
            detail: format!("unexpected foreign BLE callback error: {}", err.reason),
        }
    }
}

/// Typed runtime error projected across the UniFFI boundary to Kotlin / Swift.
///
/// NOTE: Variant fields intentionally use `detail` (not `message`) to avoid clashing with
/// `Throwable.message` / UniFFI's generated `override val message` in Kotlin bindings.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum CycleKitMobileError {
    #[error("invalid runtime config: {detail}")]
    InvalidConfig { detail: String },

    #[error("invalid input: {detail}")]
    InvalidInput { detail: String },

    #[error("invalid state: {detail}")]
    InvalidState { detail: String },

    #[error("control blocked ({code}): {detail}")]
    ControlBlocked { code: String, detail: String },

    #[error("invalid characteristic capability: {detail}")]
    InvalidCharacteristicCapability { detail: String },

    #[error("BLE I/O error ({code}): {detail}")]
    BleIo { code: String, detail: String },

    #[error("operation timed out: {operation}")]
    Timeout { operation: String },

    #[error("mobile runtime already stopped: {detail}")]
    RuntimeStopped { detail: String },

    #[error("internal panic recovered: {detail}")]
    InternalPanic { detail: String },
}

impl CycleKitMobileError {
    pub fn from_core(err: cyclekit_core::error::CycleKitCoreError) -> Self {
        use cyclekit_core::error::CycleKitCoreError;
        match err {
            CycleKitCoreError::InvalidConfig { message } => Self::InvalidConfig { detail: message },
            CycleKitCoreError::InvalidInput { message } => Self::InvalidInput { detail: message },
            CycleKitCoreError::InvalidState { message } => Self::InvalidState { detail: message },
            CycleKitCoreError::ControlBlocked { code, message } => Self::ControlBlocked {
                code,
                detail: message,
            },
            CycleKitCoreError::Unsupported { code, message } => Self::ControlBlocked {
                code,
                detail: message,
            },
            CycleKitCoreError::FitEncoding { message } => Self::InvalidState { detail: message },
            CycleKitCoreError::Io { message } => Self::InvalidState { detail: message },
        }
    }

    pub fn from_ble_io(err: MobileBleIoError) -> Self {
        let code = err.code().to_string();
        let detail = err.to_string();
        match err {
            MobileBleIoError::Timeout { operation } => Self::Timeout { operation },
            _ => Self::BleIo { code, detail },
        }
    }
}

/// Configurable trainer safety limits projected across the UniFFI boundary.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct MobileSafetyLimits {
    pub max_erg_watts: i32,
    pub min_sim_grade_percent: f64,
    pub max_sim_grade_percent: f64,
}

impl MobileSafetyLimits {
    /// Validates safety limits strictly (fail-closed) and converts to `cyclekit_core::BleSafetyLimits`.
    pub fn to_core_validated(self) -> Result<cyclekit_core::BleSafetyLimits, CycleKitMobileError> {
        use cyclekit_core::ble_limits::{
            DEFAULT_MAX_ERG_WATTS, DEFAULT_MAX_SIM_GRADE_PERCENT, DEFAULT_MIN_SIM_GRADE_PERCENT,
        };
        if !(1..=DEFAULT_MAX_ERG_WATTS).contains(&self.max_erg_watts) {
            return Err(CycleKitMobileError::InvalidConfig {
                detail: format!(
                    "safety_limits.max_erg_watts must be in 1..={DEFAULT_MAX_ERG_WATTS}, got {}",
                    self.max_erg_watts
                ),
            });
        }
        if !self.min_sim_grade_percent.is_finite()
            || !(DEFAULT_MIN_SIM_GRADE_PERCENT..=DEFAULT_MAX_SIM_GRADE_PERCENT)
                .contains(&self.min_sim_grade_percent)
        {
            return Err(CycleKitMobileError::InvalidConfig {
                detail: format!(
                    "safety_limits.min_sim_grade_percent must be finite and in {DEFAULT_MIN_SIM_GRADE_PERCENT}..={DEFAULT_MAX_SIM_GRADE_PERCENT}, got {}",
                    self.min_sim_grade_percent
                ),
            });
        }
        if !self.max_sim_grade_percent.is_finite()
            || !(DEFAULT_MIN_SIM_GRADE_PERCENT..=DEFAULT_MAX_SIM_GRADE_PERCENT)
                .contains(&self.max_sim_grade_percent)
        {
            return Err(CycleKitMobileError::InvalidConfig {
                detail: format!(
                    "safety_limits.max_sim_grade_percent must be finite and in {DEFAULT_MIN_SIM_GRADE_PERCENT}..={DEFAULT_MAX_SIM_GRADE_PERCENT}, got {}",
                    self.max_sim_grade_percent
                ),
            });
        }
        if self.min_sim_grade_percent > self.max_sim_grade_percent {
            return Err(CycleKitMobileError::InvalidConfig {
                detail: format!(
                    "safety_limits.min_sim_grade_percent ({}) must be <= max_sim_grade_percent ({})",
                    self.min_sim_grade_percent, self.max_sim_grade_percent
                ),
            });
        }
        Ok(cyclekit_core::BleSafetyLimits {
            max_erg_watts: self.max_erg_watts,
            min_sim_grade_percent: self.min_sim_grade_percent,
            max_sim_grade_percent: self.max_sim_grade_percent,
        })
    }
}

impl From<cyclekit_core::BleSafetyLimits> for MobileSafetyLimits {
    fn from(limits: cyclekit_core::BleSafetyLimits) -> Self {
        Self {
            max_erg_watts: limits.max_erg_watts,
            min_sim_grade_percent: limits.min_sim_grade_percent,
            max_sim_grade_percent: limits.max_sim_grade_percent,
        }
    }
}

/// Discovered GATT characteristic descriptor supplied by host service discovery.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct MobileDiscoveredCharacteristic {
    pub service_uuid: String,
    pub characteristic_uuid: String,
    pub can_read: bool,
    pub can_write: bool,
    pub can_write_without_response: bool,
    pub can_notify: bool,
    pub can_indicate: bool,
}

/// Engine 20Hz tick latency telemetry (microseconds) for observing Android f2fs WAL `fsync` jitter.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct MobileTickMetrics {
    pub sample_count: u64,
    pub p50_us: u64,
    pub p95_us: u64,
    pub p99_us: u64,
    pub max_us: u64,
    pub last_tick_us: u64,
    pub over_budget_count: u64,
}

/// Ultra-thin platform BLE I/O port implemented in Kotlin (`AndroidGattTransport`) or Swift (`CoreBluetooth`).
///
/// Every method MUST trigger the asynchronous OS GATT call (or enqueue onto the dedicated GATT thread)
/// and return promptly; completions arrive asynchronously via `CycleKitMobileSession::on_*`.
#[uniffi::export(with_foreign)]
pub trait MobileBleIoPort: Send + Sync {
    fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError>;
    fn stop_scan(&self) -> Result<(), MobileBleIoError>;
    fn connect(&self, device_id: String) -> Result<(), MobileBleIoError>;
    fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError>;
    fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError>;
    fn read_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError>;
    fn write_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
        payload: Vec<u8>,
        with_response: bool,
    ) -> Result<(), MobileBleIoError>;
    fn subscribe_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
        use_indication: bool,
    ) -> Result<(), MobileBleIoError>;
    fn unsubscribe_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError>;
    fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError>;
}

/// Push listener implemented by the host `:ride` service / Swift coordinator.
#[uniffi::export(with_foreign)]
pub trait MobileRuntimeListener: Send + Sync {
    fn on_telemetry_delta_json(&self, delta_json: String);
    fn on_runtime_error(&self, code: String, message: String);
}

/// Primary UniFFI session handle owning the dedicated Engine thread and BLE Orchestrator thread.
#[derive(uniffi::Object)]
pub struct CycleKitMobileSession {
    pub(crate) inner: Arc<MobileRuntimeInner>,
}

#[uniffi::export]
impl CycleKitMobileSession {
    /// Starts the dedicated engine thread (with WAL startup recovery) and BLE orchestrator thread.
    #[uniffi::constructor]
    pub fn start(
        config_json: String,
        user_data_dir: Option<String>,
        ble_io: Arc<dyn MobileBleIoPort>,
        listener: Option<Arc<dyn MobileRuntimeListener>>,
    ) -> Result<Self, CycleKitMobileError> {
        let inner = MobileRuntimeInner::start(
            config_json,
            user_data_dir,
            ble_io,
            listener,
            crate::MobileRuntimeOptions::default(),
        )?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }

    /// Starts the session with explicit, strictly validated BLE safety limits (fail-closed).
    #[uniffi::constructor]
    pub fn start_with_limits(
        config_json: String,
        user_data_dir: Option<String>,
        safety_limits: MobileSafetyLimits,
        ble_io: Arc<dyn MobileBleIoPort>,
        listener: Option<Arc<dyn MobileRuntimeListener>>,
    ) -> Result<Self, CycleKitMobileError> {
        let validated = safety_limits.to_core_validated()?;
        let inner = MobileRuntimeInner::start(
            config_json,
            user_data_dir,
            ble_io,
            listener,
            crate::MobileRuntimeOptions::default().with_safety_limits(validated),
        )?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }

    /// Returns the active BLE safety limits enforced by this session.
    pub fn safety_limits(&self) -> MobileSafetyLimits {
        self.inner.safety_limits()
    }

    // -----------------------------------------------------------------------
    // Non-blocking host GATT callbacks (safe to invoke from GATT HandlerThread)
    // -----------------------------------------------------------------------

    pub fn on_scan_result(
        &self,
        device_id: String,
        name: Option<String>,
        rssi: i32,
        service_uuids: Vec<String>,
    ) {
        self.inner
            .on_scan_result(device_id, name, rssi, service_uuids);
    }

    pub fn on_connected(&self, device_id: String) {
        self.inner.on_connected(device_id);
    }

    pub fn on_mtu_changed(&self, device_id: String, mtu: u32, ok: bool) {
        self.inner.on_mtu_changed(device_id, mtu, ok);
    }

    pub fn on_services_discovered(
        &self,
        device_id: String,
        characteristics: Vec<MobileDiscoveredCharacteristic>,
    ) {
        self.inner.on_services_discovered(device_id, characteristics);
    }

    pub fn on_characteristic_read(
        &self,
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
        ok: bool,
        error: Option<String>,
    ) {
        self.inner
            .on_characteristic_read(device_id, characteristic_uuid, value, ok, error);
    }

    pub fn on_characteristic_write(
        &self,
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    ) {
        self.inner
            .on_characteristic_write(device_id, characteristic_uuid, ok, error);
    }

    pub fn on_characteristic_changed(
        &self,
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
    ) {
        self.inner
            .on_characteristic_changed(device_id, characteristic_uuid, value);
    }

    pub fn on_subscribe_result(
        &self,
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    ) {
        self.inner
            .on_subscribe_result(device_id, characteristic_uuid, ok, error);
    }

    pub fn on_disconnected(&self, device_id: String, status_code: i32) {
        self.inner.on_disconnected(device_id, status_code);
    }

    // -----------------------------------------------------------------------
    // Runtime commands, M0 FTMS ERG / HR vertical slice, metrics & shutdown
    // -----------------------------------------------------------------------

    pub fn dispatch_command_json(
        &self,
        method: String,
        params_json: String,
        request_id: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.inner
            .dispatch_command_json(method, params_json, request_id)
    }

    pub fn connect_ftms_trainer(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.connect_ftms_trainer(device_id, label)
    }

    pub fn connect_hr_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.connect_hr_sensor(device_id, label)
    }

    pub fn connect_cps_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.connect_cps_sensor(device_id, label)
    }

    pub fn connect_csc_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.connect_csc_sensor(device_id, label)
    }

    pub fn advance_control_epoch(&self, min_epoch: u64) -> u64 {
        self.inner.advance_control_epoch(min_epoch)
    }

    pub fn current_control_epoch(&self) -> u64 {
        self.inner.current_control_epoch()
    }

    pub fn set_erg_target_watts_guarded(
        &self,
        target_watts: i32,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.inner
            .set_erg_target_watts_guarded(target_watts, control_epoch)
    }

    pub fn set_erg_target_watts(&self, watts: i32) -> Result<String, CycleKitMobileError> {
        self.inner.set_erg_target_watts(watts)
    }

    pub fn set_sim_grade_percent_guarded(
        &self,
        grade_percent: f64,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.inner
            .set_sim_grade_percent_guarded(grade_percent, control_epoch)
    }

    pub fn set_sim_grade_percent(&self, grade_percent: f64) -> Result<String, CycleKitMobileError> {
        self.inner.set_sim_grade_percent(grade_percent)
    }

    pub fn set_manual_level_guarded(
        &self,
        level: i32,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.set_manual_level_guarded(level, control_epoch)
    }

    pub fn set_manual_level(&self, level: i32) -> Result<String, CycleKitMobileError> {
        self.inner.set_manual_level(level)
    }

    pub fn set_scan_active(&self, active: bool) {
        self.inner.set_scan_active(active);
    }

    pub fn set_controllable_enabled(&self, enabled: bool) -> bool {
        self.inner.set_controllable_enabled(enabled)
    }

    pub fn is_controllable_enabled(&self) -> bool {
        self.inner.is_controllable_enabled()
    }

    pub fn set_safety_max_erg_watts(
        &self,
        watts: i32,
    ) -> Result<MobileSafetyLimits, CycleKitMobileError> {
        self.inner.set_safety_max_erg_watts(watts)
    }

    pub fn trainer_quirk_profile(&self) -> Option<TrainerQuirkProfile> {
        self.inner.trainer_quirk_profile()
    }

    pub fn get_engine_snapshot_json(&self) -> Result<String, CycleKitMobileError> {
        self.inner.get_engine_snapshot_json()
    }

    pub fn recover_pending_wal_json(&self) -> Result<String, CycleKitMobileError> {
        self.inner.recover_pending_wal_json()
    }

    pub fn release_trainer_control_graceful(
        &self,
        budget_ms: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.inner.release_trainer_control_graceful(budget_ms)
    }

    pub fn poll_telemetry_delta_json(&self) -> Result<Option<String>, CycleKitMobileError> {
        self.inner.poll_telemetry_delta_json()
    }

    pub fn tick_metrics_snapshot(&self) -> MobileTickMetrics {
        self.inner.tick_metrics_snapshot()
    }

    pub fn health_summary_json(&self) -> Result<String, CycleKitMobileError> {
        self.inner.health_summary_json()
    }

    pub fn shutdown(&self, budget_ms: u64) -> Result<String, CycleKitMobileError> {
        self.inner.shutdown(budget_ms)
    }
}
