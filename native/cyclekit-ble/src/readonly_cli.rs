//! Read-only FTMS hardware preflight CLI logic (`VS-01`, `WP-M2-01`).
//!
//! Safety invariants:
//! - Refuses to execute unless `--confirm HUMAN_CONFIRMED_RUST_M2_READONLY_READY` is provided.
//! - Discovers FTMS trainers (including connected-peripheral recovery), reads `0x2ACC` / `0x2AD8` / `0x2AD6`,
//!   verifies `0x2AD9` advertises `properties.indicate == true` (Guard #4), subscribes to `0x2AD2`
//!   for `--duration-secs` (default 15s), and explicitly unsubscribes + disconnects.
//! - **ZERO GATT write calls** (never writes to `0x2AD9` or any other characteristic).

use std::ffi::c_void;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use cyclekit_core::domain::{DeviceKind, DeviceProtocol, PowerRange, ResistanceRange};
use cyclekit_core::protocols::ftms::{
    FtmsFeatures, parse_ftms_features, parse_indoor_bike_data, parse_supported_power_range,
    parse_supported_resistance_range,
};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::btleplug_backend::validate_characteristic_subscribe_properties;
use crate::transport::{
    BleAdapterState, BleDeviceInfo, BleError, BleTransport, TransportEvent, uuids,
};

/// Mandatory Human confirmation token required before `cyclekit-ble-readonly` touches BLE hardware.
pub const READONLY_CONFIRM_TOKEN: &str = "HUMAN_CONFIRMED_RUST_M2_READONLY_READY";

/// Default telemetry observation window in seconds (`VS-01`).
pub const DEFAULT_READONLY_DURATION_SECS: u64 = 15;
/// Default discovery scan window in seconds.
pub const DEFAULT_SCAN_SECS: u64 = 5;
/// Default bounded timeout (milliseconds) for individual GATT/adapter calls in read-only CLI.
pub const DEFAULT_READONLY_GATT_TIMEOUT_MS: u64 = 2_000;
/// Default bounded timeout (milliseconds) for connecting to the selected FTMS peripheral.
pub const DEFAULT_READONLY_CONNECT_TIMEOUT_MS: u64 = 10_000;

const SIGINT: i32 = 2;
static CTRL_C_RECEIVED: AtomicBool = AtomicBool::new(false);

extern "C" fn handle_sigint(_sig: i32) {
    CTRL_C_RECEIVED.store(true, Ordering::SeqCst);
}

unsafe extern "C" {
    fn signal(sig: i32, handler: *const c_void) -> *const c_void;
}

/// RAII guard that installs an async-signal-safe `SIGINT` (`Ctrl+C`) handler and restores the
/// previous signal disposition on drop.
pub struct CtrlCHandlerGuard {
    previous: *const c_void,
}

// SAFETY: `previous` is an opaque C signal disposition token restored via `signal(SIGINT, previous)`.
unsafe impl Send for CtrlCHandlerGuard {}

impl Drop for CtrlCHandlerGuard {
    fn drop(&mut self) {
        // SAFETY: restores the exact disposition returned by `signal(SIGINT, ...)` during install.
        unsafe {
            let _ = signal(SIGINT, self.previous);
        }
    }
}

/// Installs the `SIGINT` (`Ctrl+C`) handler for `cyclekit-ble-readonly`.
pub fn install_ctrl_c_handler() -> CtrlCHandlerGuard {
    CTRL_C_RECEIVED.store(false, Ordering::SeqCst);
    // SAFETY: `handle_sigint` only performs an async-signal-safe atomic store.
    let previous = unsafe { signal(SIGINT, handle_sigint as *const c_void) };
    CtrlCHandlerGuard { previous }
}

/// Resolves once `SIGINT` (`Ctrl+C`) has been observed by [`install_ctrl_c_handler`].
pub async fn wait_for_ctrl_c() {
    while !CTRL_C_RECEIVED.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Returns `true` only when `info` represents an FTMS smart trainer peripheral.
pub fn is_ftms_trainer_device(info: &BleDeviceInfo) -> bool {
    info.kind == DeviceKind::Trainer && info.protocol == Some(DeviceProtocol::Ftms)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadonlyPreflightConfig {
    pub duration_secs: u64,
    pub scan_secs: u64,
    pub device_id: Option<String>,
}

impl Default for ReadonlyPreflightConfig {
    fn default() -> Self {
        Self {
            duration_secs: DEFAULT_READONLY_DURATION_SECS,
            scan_secs: DEFAULT_SCAN_SECS,
            device_id: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedCliCommand {
    Help,
    Run(ReadonlyPreflightConfig),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadonlyPreflightReport {
    pub adapter_state: BleAdapterState,
    pub discovered_count: usize,
    pub selected_device_label: String,
    pub already_connected: bool,
    pub control_point_has_indicate: bool,
    pub features: Option<FtmsFeatures>,
    pub power_range: Option<PowerRange>,
    pub resistance_range: Option<ResistanceRange>,
    pub telemetry_packets: u64,
    pub last_power_watts: Option<i16>,
    pub last_cadence_rpm: Option<f64>,
    pub last_speed_kmh: Option<f64>,
    pub unsubscribed_cleanly: bool,
    pub disconnected_cleanly: bool,
    pub gatt_writes_performed: u64,
}

pub fn usage_text() -> String {
    format!(
        "CycleStop M2 Read-Only FTMS Preflight (VS-01)\n\
         \n\
         SAFETY GATE: Refuses to touch BLE hardware without the exact Human confirmation token.\n\
         Performs ZERO writes to FTMS Control Point (0x2AD9) or any GATT characteristic.\n\
         \n\
         USAGE:\n\
           cyclekit-ble-readonly --confirm {READONLY_CONFIRM_TOKEN} [OPTIONS]\n\
         \n\
         OPTIONS:\n\
           --confirm <TOKEN>        Required safety token ({READONLY_CONFIRM_TOKEN})\n\
           --duration-secs <1..60>  Telemetry observation duration on 0x2AD2 (default: {DEFAULT_READONLY_DURATION_SECS})\n\
           --scan-secs <1..30>      Discovery scan window in seconds (default: {DEFAULT_SCAN_SECS})\n\
           --device-id <ID>         Optional target peripheral identifier\n\
           -h, --help               Print this help message without touching BLE\n"
    )
}

/// Parses CLI arguments and strictly enforces `--confirm HUMAN_CONFIRMED_RUST_M2_READONLY_READY`
/// BEFORE any Bluetooth adapter initialization occurs.
pub fn parse_readonly_args<I, S>(args: I) -> Result<ParsedCliCommand, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut confirm: Option<String> = None;
    let mut config = ReadonlyPreflightConfig::default();

    let mut i = 0usize;
    while i < items.len() {
        match items[i].as_str() {
            "-h" | "--help" => return Ok(ParsedCliCommand::Help),
            "--confirm" => {
                i += 1;
                let val = items
                    .get(i)
                    .ok_or_else(|| "missing value for --confirm".to_string())?;
                confirm = Some(val.clone());
            }
            "--duration-secs" => {
                i += 1;
                let raw = items
                    .get(i)
                    .ok_or_else(|| "missing value for --duration-secs".to_string())?;
                let secs: u64 = raw
                    .parse()
                    .map_err(|_| format!("invalid --duration-secs value: {raw}"))?;
                if !(1..=60).contains(&secs) {
                    return Err("--duration-secs must be in 1..=60".to_string());
                }
                config.duration_secs = secs;
            }
            "--scan-secs" => {
                i += 1;
                let raw = items
                    .get(i)
                    .ok_or_else(|| "missing value for --scan-secs".to_string())?;
                let secs: u64 = raw
                    .parse()
                    .map_err(|_| format!("invalid --scan-secs value: {raw}"))?;
                if !(1..=30).contains(&secs) {
                    return Err("--scan-secs must be in 1..=30".to_string());
                }
                config.scan_secs = secs;
            }
            "--device-id" => {
                i += 1;
                let raw = items
                    .get(i)
                    .ok_or_else(|| "missing value for --device-id".to_string())?;
                if raw.trim().is_empty() {
                    return Err("--device-id must be non-empty".to_string());
                }
                config.device_id = Some(raw.clone());
            }
            other => {
                return Err(format!("unknown argument: {other}"));
            }
        }
        i += 1;
    }

    match confirm.as_deref() {
        Some(token) if token == READONLY_CONFIRM_TOKEN => Ok(ParsedCliCommand::Run(config)),
        Some(_) => Err(format!(
            "SAFETY GATE BLOCKED: invalid --confirm token (expected {READONLY_CONFIRM_TOKEN}); zero BLE calls made"
        )),
        None => Err(format!(
            "SAFETY GATE BLOCKED: --confirm {READONLY_CONFIRM_TOKEN} is required before accessing BLE hardware; zero BLE calls made"
        )),
    }
}

/// Executes the strictly read-only FTMS preflight (`VS-01`) over any [`BleTransport`].
///
/// Guarantees ZERO calls to `write_characteristic` and always attempts bounded explicit
/// `unsubscribe` and `disconnect` before returning.
pub async fn run_readonly_preflight<T: BleTransport>(
    transport: &T,
    event_rx: &mut mpsc::Receiver<TransportEvent>,
    config: &ReadonlyPreflightConfig,
) -> Result<ReadonlyPreflightReport, BleError> {
    run_readonly_preflight_with_cancel(transport, event_rx, config, std::future::pending()).await
}

/// Executes the strictly read-only FTMS preflight (`VS-01`) with a cancellation future
/// (such as [`wait_for_ctrl_c`]) so `Ctrl+C` cleanly stops scanning or unsubscribes and
/// disconnects the peripheral without leaving leaked BLE handles.
pub async fn run_readonly_preflight_with_cancel<T, C>(
    transport: &T,
    event_rx: &mut mpsc::Receiver<TransportEvent>,
    config: &ReadonlyPreflightConfig,
    cancel: C,
) -> Result<ReadonlyPreflightReport, BleError>
where
    T: BleTransport,
    C: Future<Output = ()>,
{
    let gatt_timeout = Duration::from_millis(DEFAULT_READONLY_GATT_TIMEOUT_MS);
    let connect_timeout = Duration::from_millis(DEFAULT_READONLY_CONNECT_TIMEOUT_MS);
    let mut cancel = std::pin::pin!(cancel);

    let adapter_state = tokio::time::timeout(gatt_timeout, transport.adapter_state())
        .await
        .map_err(|_| BleError::Timeout {
            operation: "adapter_state".to_string(),
        })??;
    match adapter_state {
        BleAdapterState::PoweredOn => {}
        BleAdapterState::Unauthorized => {
            return Err(BleError::PermissionDenied {
                message: "Bluetooth permission denied (Unauthorized)".to_string(),
            });
        }
        other => {
            return Err(BleError::AdapterUnavailable {
                message: format!("Bluetooth adapter is not PoweredOn (state={other:?})"),
            });
        }
    }

    let ftms_filter = vec![uuids::FTMS_SERVICE.to_string()];
    let mut discovered: Vec<BleDeviceInfo> = tokio::time::timeout(
        gatt_timeout,
        transport.retrieve_connected(ftms_filter.clone()),
    )
    .await
    .ok()
    .and_then(|res| res.ok())
    .unwrap_or_default()
    .into_iter()
    .filter(is_ftms_trainer_device)
    .collect();

    let scan_needed = config
        .device_id
        .as_deref()
        .map(|target| !discovered.iter().any(|d| d.id == target))
        .unwrap_or(discovered.is_empty());

    if scan_needed {
        tokio::time::timeout(
            gatt_timeout,
            transport.start_scan(ftms_filter, config.scan_secs * 1_000),
        )
        .await
        .map_err(|_| BleError::Timeout {
            operation: "start_scan".to_string(),
        })??;

        let scan_deadline = Instant::now() + Duration::from_secs(config.scan_secs);
        let mut interrupted_during_scan = false;
        loop {
            let remaining = scan_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            tokio::select! {
                biased;
                _ = cancel.as_mut() => {
                    interrupted_during_scan = true;
                    break;
                }
                recv = tokio::time::timeout(remaining, event_rx.recv()) => {
                    match recv {
                        Ok(Some(TransportEvent::DeviceDiscovered(info))) => {
                            // Strictly filter to FTMS trainer peripherals; ignore unrelated BLE devices.
                            if !is_ftms_trainer_device(&info) {
                                continue;
                            }
                            if !discovered.iter().any(|d| d.id == info.id) {
                                let matched_target = config
                                    .device_id
                                    .as_deref()
                                    .is_none_or(|target| target == info.id);
                                discovered.push(info);
                                if matched_target {
                                    break;
                                }
                            }
                        }
                        Ok(Some(_)) => {}
                        Ok(None) | Err(_) => break,
                    }
                }
            }
        }
        let _ = tokio::time::timeout(gatt_timeout, transport.stop_scan()).await;
        if interrupted_during_scan {
            return Err(BleError::GattFailed {
                message: "read-only FTMS preflight interrupted during scan (Ctrl+C)".to_string(),
            });
        }
    }

    let selected = if let Some(ref target_id) = config.device_id {
        discovered
            .iter()
            .find(|d| d.id == *target_id)
            .cloned()
            .ok_or_else(|| BleError::DeviceNotFound {
                device_id: target_id.clone(),
            })?
    } else {
        discovered
            .first()
            .cloned()
            .ok_or_else(|| BleError::DeviceNotFound {
                device_id: "no FTMS trainer discovered".to_string(),
            })?
    };

    let chars = tokio::time::timeout(
        connect_timeout,
        transport.connect(&selected.id, DEFAULT_READONLY_CONNECT_TIMEOUT_MS),
    )
    .await
    .map_err(|_| BleError::Timeout {
        operation: format!("connect({})", selected.id),
    })??;

    // Guard #4: verify 0x2AD9 exists and advertises `properties.indicate == true` (WITHOUT writing or subscribing!).
    let cp_char = chars.iter().find(|c| {
        c.characteristic_uuid
            .eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
    });
    let cp_check_result = match cp_char {
        Some(c) => {
            validate_characteristic_subscribe_properties(uuids::FTMS_CONTROL_POINT, c.properties)
        }
        None => Err(BleError::InvalidCharacteristicCapability {
            message: format!(
                "FTMS Control Point ({}) not found on peripheral",
                uuids::FTMS_CONTROL_POINT
            ),
        }),
    };
    if let Err(err) = cp_check_result {
        let _ = tokio::time::timeout(gatt_timeout, transport.disconnect(&selected.id)).await;
        return Err(err);
    }

    // Read-only GATT reads with bounded timeouts: 0x2ACC (Feature), 0x2AD8 (Power Range), 0x2AD6 (Resistance Range).
    let features = match tokio::time::timeout(
        gatt_timeout,
        transport.read_characteristic(&selected.id, uuids::FTMS_FEATURE),
    )
    .await
    {
        Ok(Ok(bytes)) => parse_ftms_features(&bytes).ok(),
        _ => None,
    };
    let power_range = match tokio::time::timeout(
        gatt_timeout,
        transport.read_characteristic(&selected.id, uuids::FTMS_POWER_RANGE),
    )
    .await
    {
        Ok(Ok(bytes)) => parse_supported_power_range(&bytes).ok(),
        _ => None,
    };
    let resistance_range = match tokio::time::timeout(
        gatt_timeout,
        transport.read_characteristic(&selected.id, uuids::FTMS_RESISTANCE_RANGE),
    )
    .await
    {
        Ok(Ok(bytes)) => parse_supported_resistance_range(&bytes).ok(),
        _ => None,
    };

    // Subscribe ONLY to 0x2AD2 (Indoor Bike Data) for telemetry observation.
    let ibd_char = chars.iter().find(|c| {
        c.characteristic_uuid
            .eq_ignore_ascii_case(uuids::FTMS_INDOOR_BIKE_DATA)
    });
    if let Some(c) = ibd_char
        && let Err(err) =
            validate_characteristic_subscribe_properties(uuids::FTMS_INDOOR_BIKE_DATA, c.properties)
    {
        let _ = tokio::time::timeout(gatt_timeout, transport.disconnect(&selected.id)).await;
        return Err(err);
    }
    let subscribe_res = tokio::time::timeout(
        gatt_timeout,
        transport.subscribe(&selected.id, uuids::FTMS_INDOOR_BIKE_DATA),
    )
    .await
    .map_err(|_| BleError::Timeout {
        operation: format!("subscribe({})", uuids::FTMS_INDOOR_BIKE_DATA),
    })
    .and_then(|res| res);
    if let Err(err) = subscribe_res {
        let _ = tokio::time::timeout(gatt_timeout, transport.disconnect(&selected.id)).await;
        return Err(err);
    }

    let mut telemetry_packets = 0u64;
    let mut last_power_watts = None;
    let mut last_cadence_rpm = None;
    let mut last_speed_kmh = None;

    let observe_deadline = Instant::now() + Duration::from_secs(config.duration_secs);
    loop {
        let remaining = observe_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        tokio::select! {
            biased;
            _ = cancel.as_mut() => {
                // Clean Ctrl+C exit: fall through to bounded unsubscribe + disconnect.
                break;
            }
            recv = tokio::time::timeout(remaining, event_rx.recv()) => {
                match recv {
                    Ok(Some(TransportEvent::CharacteristicValue {
                        device_id,
                        characteristic_uuid,
                        payload,
                        ..
                    })) if device_id == selected.id
                        && characteristic_uuid.eq_ignore_ascii_case(uuids::FTMS_INDOOR_BIKE_DATA) =>
                    {
                        if let Ok(parsed) = parse_indoor_bike_data(&payload) {
                            telemetry_packets += 1;
                            if parsed.instant_power.is_some() {
                                last_power_watts = parsed.instant_power;
                            }
                            if parsed.instant_cadence.is_some() {
                                last_cadence_rpm = parsed.instant_cadence;
                            }
                            if parsed.instant_speed.is_some() {
                                last_speed_kmh = parsed.instant_speed;
                            }
                        }
                    }
                    Ok(Some(TransportEvent::Disconnected { device_id, .. }))
                        if device_id == selected.id =>
                    {
                        break;
                    }
                    Ok(Some(_)) => {}
                    Ok(None) | Err(_) => break,
                }
            }
        }
    }

    let unsubscribed_cleanly = tokio::time::timeout(
        gatt_timeout,
        transport.unsubscribe(&selected.id, uuids::FTMS_INDOOR_BIKE_DATA),
    )
    .await
    .is_ok_and(|res| res.is_ok());
    let disconnected_cleanly =
        tokio::time::timeout(gatt_timeout, transport.disconnect(&selected.id))
            .await
            .is_ok_and(|res| res.is_ok());

    Ok(ReadonlyPreflightReport {
        adapter_state,
        discovered_count: discovered.len(),
        selected_device_label: selected.label,
        already_connected: selected.already_connected,
        control_point_has_indicate: true,
        features,
        power_range,
        resistance_range,
        telemetry_packets,
        last_power_watts,
        last_cadence_rpm,
        last_speed_kmh,
        unsubscribed_cleanly,
        disconnected_cleanly,
        gatt_writes_performed: 0,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use cyclekit_core::domain::{DeviceKind, DeviceProtocol};

    use super::*;
    use crate::transport::{
        BoxFuture, GattCharacteristicInfo, GattCharacteristicProperties, GattWriteMode,
    };

    struct MockReadonlyTransport {
        adapter_state: BleAdapterState,
        connected_devices: Vec<BleDeviceInfo>,
        characteristics: Vec<GattCharacteristicInfo>,
        reads: Vec<(String, Vec<u8>)>,
        write_calls: Arc<AtomicUsize>,
        subscribed: Arc<Mutex<Vec<String>>>,
        unsubscribed: Arc<Mutex<Vec<String>>>,
        disconnected: Arc<Mutex<Vec<String>>>,
    }

    impl MockReadonlyTransport {
        fn ftms_happy(control_point_indicate: bool) -> Self {
            Self {
                adapter_state: BleAdapterState::PoweredOn,
                connected_devices: vec![BleDeviceInfo {
                    id: "mock-ftms-1".to_string(),
                    kind: DeviceKind::Trainer,
                    label: "Mock FTMS Trainer".to_string(),
                    protocol: Some(DeviceProtocol::Ftms),
                    already_connected: true,
                }],
                characteristics: vec![
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_FEATURE.to_string(),
                        properties: GattCharacteristicProperties {
                            read: true,
                            ..Default::default()
                        },
                    },
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_POWER_RANGE.to_string(),
                        properties: GattCharacteristicProperties {
                            read: true,
                            ..Default::default()
                        },
                    },
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_RESISTANCE_RANGE.to_string(),
                        properties: GattCharacteristicProperties {
                            read: true,
                            ..Default::default()
                        },
                    },
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    },
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                        properties: GattCharacteristicProperties {
                            write: true,
                            indicate: control_point_indicate,
                            ..Default::default()
                        },
                    },
                ],
                reads: vec![
                    // 0x2ACC: cadence + power supported (bits 1,14) + power/sim targets (bits 3,13)
                    (
                        uuids::FTMS_FEATURE.to_string(),
                        vec![0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00],
                    ),
                    // 0x2AD8: min=0, max=2000, inc=1
                    (
                        uuids::FTMS_POWER_RANGE.to_string(),
                        vec![0x00, 0x00, 0xD0, 0x07, 0x01, 0x00],
                    ),
                    // 0x2AD6: min=0, max=100, inc=1
                    (
                        uuids::FTMS_RESISTANCE_RANGE.to_string(),
                        vec![0x00, 0x00, 0x64, 0x00, 0x01, 0x00],
                    ),
                ],
                write_calls: Arc::new(AtomicUsize::new(0)),
                subscribed: Arc::new(Mutex::new(Vec::new())),
                unsubscribed: Arc::new(Mutex::new(Vec::new())),
                disconnected: Arc::new(Mutex::new(Vec::new())),
            }
        }
    }

    impl BleTransport for MockReadonlyTransport {
        fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
            let st = self.adapter_state;
            Box::pin(async move { Ok(st) })
        }

        fn start_scan(
            &self,
            _service_uuids: Vec<String>,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn retrieve_connected(
            &self,
            _service_uuids: Vec<String>,
        ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
            let list = self.connected_devices.clone();
            Box::pin(async move { Ok(list) })
        }

        fn connect(
            &self,
            _device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
            let chars = self.characteristics.clone();
            Box::pin(async move { Ok(chars) })
        }

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            self.disconnected
                .lock()
                .unwrap()
                .push(device_id.to_string());
            Box::pin(async { Ok(()) })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            let found = self
                .reads
                .iter()
                .find(|(u, _)| u.eq_ignore_ascii_case(char_uuid))
                .map(|(_, b)| b.clone());
            Box::pin(async move {
                found.ok_or_else(|| BleError::GattFailed {
                    message: "char not mocked".to_string(),
                })
            })
        }

        fn write_characteristic(
            &self,
            _device_id: &str,
            _char_uuid: &str,
            _data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.write_calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Err(BleError::Unsupported {
                    message: "write MUST NEVER be called in readonly preflight".to_string(),
                })
            })
        }

        fn subscribe(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.subscribed.lock().unwrap().push(char_uuid.to_string());
            Box::pin(async { Ok(()) })
        }

        fn unsubscribe(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.unsubscribed
                .lock()
                .unwrap()
                .push(char_uuid.to_string());
            Box::pin(async { Ok(()) })
        }
    }

    #[test]
    fn cli_arg_parser_refuses_missing_or_wrong_confirm_token() {
        assert!(parse_readonly_args::<_, &str>([]).is_err());
        assert!(parse_readonly_args(["--confirm", "WRONG_TOKEN"]).is_err());
        assert_eq!(
            parse_readonly_args(["--help"]).unwrap(),
            ParsedCliCommand::Help
        );

        let ok = parse_readonly_args([
            "--confirm",
            READONLY_CONFIRM_TOKEN,
            "--duration-secs",
            "5",
            "--scan-secs",
            "2",
        ])
        .expect("valid confirm token");
        assert_eq!(
            ok,
            ParsedCliCommand::Run(ReadonlyPreflightConfig {
                duration_secs: 5,
                scan_secs: 2,
                device_id: None,
            })
        );
    }

    #[tokio::test]
    async fn readonly_preflight_reads_ftms_parses_telemetry_and_makes_zero_writes() {
        let transport = MockReadonlyTransport::ftms_happy(true);
        let (tx, mut rx) = mpsc::channel(16);

        // Push a valid 0x2AD2 Indoor Bike Data packet: flags=0x0044 (speed + cadence + power)
        // speed=30.00 km/h (3000 = 0x0BB8), cadence=90.0 rpm (180 = 0x00B4), power=215W (0x00D7)
        let ibd_payload = vec![0x44, 0x00, 0xB8, 0x0B, 0xB4, 0x00, 0xD7, 0x00];
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "mock-ftms-1".to_string(),
            characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
            payload: ibd_payload,
            received_mono_ms: 100,
        })
        .await
        .unwrap();
        // Close sender after delivering telemetry so observe loop exits immediately without sleeping 1s.
        drop(tx);

        let report = run_readonly_preflight(
            &transport,
            &mut rx,
            &ReadonlyPreflightConfig {
                duration_secs: 1,
                scan_secs: 1,
                device_id: None,
            },
        )
        .await
        .expect("readonly preflight should succeed");

        assert_eq!(
            transport.write_calls.load(Ordering::SeqCst),
            0,
            "ZERO GATT writes permitted during readonly preflight!"
        );
        assert_eq!(report.gatt_writes_performed, 0);
        assert!(report.control_point_has_indicate);
        assert!(report.already_connected);
        assert_eq!(report.telemetry_packets, 1);
        assert_eq!(report.last_power_watts, Some(215));
        assert_eq!(report.last_cadence_rpm, Some(90.0));
        assert_eq!(report.last_speed_kmh, Some(30.0));
        assert!(report.unsubscribed_cleanly);
        assert!(report.disconnected_cleanly);
        assert_eq!(
            transport.subscribed.lock().unwrap().as_slice(),
            &[uuids::FTMS_INDOOR_BIKE_DATA.to_string()]
        );
        assert_eq!(
            transport.unsubscribed.lock().unwrap().as_slice(),
            &[uuids::FTMS_INDOOR_BIKE_DATA.to_string()]
        );
        assert_eq!(
            transport.disconnected.lock().unwrap().as_slice(),
            &["mock-ftms-1".to_string()]
        );
    }

    #[tokio::test]
    async fn readonly_preflight_fails_closed_when_control_point_lacks_indicate() {
        let transport = MockReadonlyTransport::ftms_happy(false);
        let (_tx, mut rx) = mpsc::channel(4);

        let err = run_readonly_preflight(
            &transport,
            &mut rx,
            &ReadonlyPreflightConfig {
                duration_secs: 1,
                scan_secs: 1,
                device_id: None,
            },
        )
        .await
        .expect_err("missing 0x2AD9 Indicate must fail closed");

        assert!(matches!(
            err,
            BleError::InvalidCharacteristicCapability { .. }
        ));
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(
            transport.disconnected.lock().unwrap().as_slice(),
            &["mock-ftms-1".to_string()]
        );
    }

    #[tokio::test]
    async fn readonly_preflight_filters_discovery_strictly_to_ftms_peripherals() {
        let mut transport = MockReadonlyTransport::ftms_happy(true);
        // Simulate non-FTMS already-connected HR strap and empty FTMS cache -> must scan!
        transport.connected_devices = vec![BleDeviceInfo {
            id: "hr-connected-1".to_string(),
            kind: DeviceKind::HeartRate,
            label: "Polar H10".to_string(),
            protocol: None,
            already_connected: true,
        }];

        let (tx, mut rx) = mpsc::channel(16);
        // Push non-FTMS devices first (HR, CPS, FE-C), then an actual FTMS trainer!
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "hr-1".to_string(),
            kind: DeviceKind::HeartRate,
            label: "Wahoo TICKR".to_string(),
            protocol: None,
            already_connected: false,
        }))
        .await
        .unwrap();
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "pm-1".to_string(),
            kind: DeviceKind::PowerMeter,
            label: "Assioma Duo".to_string(),
            protocol: None,
            already_connected: false,
        }))
        .await
        .unwrap();
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "fec-1".to_string(),
            kind: DeviceKind::Trainer,
            label: "Tacx FE-C".to_string(),
            protocol: Some(DeviceProtocol::Fec),
            already_connected: false,
        }))
        .await
        .unwrap();
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "ftms-real-1".to_string(),
            kind: DeviceKind::Trainer,
            label: "KICKR CORE FTMS".to_string(),
            protocol: Some(DeviceProtocol::Ftms),
            already_connected: false,
        }))
        .await
        .unwrap();
        drop(tx);

        let report = run_readonly_preflight(
            &transport,
            &mut rx,
            &ReadonlyPreflightConfig {
                duration_secs: 1,
                scan_secs: 1,
                device_id: None,
            },
        )
        .await
        .expect("should ignore unrelated BLE devices and connect to FTMS trainer");

        assert_eq!(report.discovered_count, 1);
        assert_eq!(report.selected_device_label, "KICKR CORE FTMS");
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(
            transport.disconnected.lock().unwrap().as_slice(),
            &["ftms-real-1".to_string()]
        );
    }

    #[tokio::test]
    async fn readonly_preflight_ctrl_c_cancel_unsubscribes_and_disconnects_cleanly() {
        let transport = MockReadonlyTransport::ftms_happy(true);
        let (_tx, mut rx) = mpsc::channel(16);
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();

        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            let _ = cancel_tx.send(());
        });

        let started = Instant::now();
        let report = run_readonly_preflight_with_cancel(
            &transport,
            &mut rx,
            &ReadonlyPreflightConfig {
                duration_secs: 30, // Would run 30s without Ctrl+C cancellation!
                scan_secs: 1,
                device_id: None,
            },
            async move {
                let _ = cancel_rx.await;
            },
        )
        .await
        .expect("Ctrl+C during observe must exit cleanly with unsubscribe + disconnect");

        assert!(
            started.elapsed() < Duration::from_secs(2),
            "Ctrl+C must interrupt observation promptly"
        );
        assert!(report.unsubscribed_cleanly);
        assert!(report.disconnected_cleanly);
        assert_eq!(report.gatt_writes_performed, 0);
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(
            transport.unsubscribed.lock().unwrap().as_slice(),
            &[uuids::FTMS_INDOOR_BIKE_DATA.to_string()]
        );
        assert_eq!(
            transport.disconnected.lock().unwrap().as_slice(),
            &["mock-ftms-1".to_string()]
        );
    }

    #[tokio::test]
    async fn readonly_preflight_rejects_when_only_non_ftms_devices_are_discovered() {
        let mut transport = MockReadonlyTransport::ftms_happy(true);
        transport.connected_devices.clear();

        let (tx, mut rx) = mpsc::channel(8);
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "hr-only".to_string(),
            kind: DeviceKind::HeartRate,
            label: "Polar H10".to_string(),
            protocol: None,
            already_connected: false,
        }))
        .await
        .unwrap();
        tx.send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
            id: "csc-only".to_string(),
            kind: DeviceKind::CadenceSpeed,
            label: "Wahoo RPM".to_string(),
            protocol: None,
            already_connected: false,
        }))
        .await
        .unwrap();
        drop(tx);

        let err = run_readonly_preflight(
            &transport,
            &mut rx,
            &ReadonlyPreflightConfig {
                duration_secs: 1,
                scan_secs: 1,
                device_id: None,
            },
        )
        .await
        .expect_err("only non-FTMS devices must result in DeviceNotFound");
        assert!(matches!(err, BleError::DeviceNotFound { .. }));
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
        assert!(transport.subscribed.lock().unwrap().is_empty());
        assert!(transport.disconnected.lock().unwrap().is_empty());
    }
}
