//! Unified BLE runtime host inside `cyclekit-napi` (`WP-M2-07b`).
//!
//! Generic over `T: BleTransport + 'static` so the entire BLE control, multi-sensor
//! (CPS/CSC/HR), `#11` in-activity reconnect, and 3-step safe release flow is 100%
//! verifiable with a mock `BleTransport` without touching OS Bluetooth hardware.
//!
//! In production (`LazyBleHost`), `BtleplugBackend::new()` is initialized **lazily** on
//! the first explicit `devices.scan` / `devices.connect` / `devices.reconnect` call so
//! `init({ adapter: "ble" })`, `ping()`, `health()`, and idle `shutdown()` NEVER touch
//! CoreBluetooth/WinRT or trigger macOS TCC dialogs.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use cyclekit_ble::btleplug_backend::{
    BtleplugBackend, validate_characteristic_subscribe_properties,
};
use cyclekit_ble::reconnect::{BleReconnectExecutor, BleReconnectOutcome};
use cyclekit_ble::rigsim_transport::{RigSimBleTransport, RigSimTransportOptions};
use cyclekit_ble::sensor_session::{SensorSession, SensorSessionConfig, SensorSessionEvent};
use cyclekit_ble::transport::{
    BleAdapterState, BleDeviceInfo, BleError, BleTransport, BoxFuture, GattCharacteristicInfo,
    GattWriteMode, TransportEvent, uuids,
};
use cyclekit_core::control_session::{
    ControlCommandOutcome, ControlIoEffect, ControlIoEvent, ReleaseConfirmationLevel,
    ReleaseSummary, TrainerControlCapabilities, TrainerControlSession,
};
use cyclekit_core::domain::{
    CapabilitySummary, DeviceKind, DeviceProtocol, DiscoveredDevice, TelemetryMetric,
};
use cyclekit_core::engine::{EngineTime, CycleKitCoreEngine};
use cyclekit_core::protocols::cps::{
    CPS_FEATURE_UUID, CPS_MEASUREMENT_UUID, CpsFeatures, parse_cps_features,
};
use cyclekit_core::protocols::csc::{
    CSC_FEATURE_UUID, CSC_MEASUREMENT_UUID, CscFeatures, parse_csc_features,
};
use cyclekit_core::protocols::fec::{
    FEC_PAGE_GENERAL_FE_DATA, FEC_PAGE_SPECIFIC_TRAINER_DATA, FEC_POWER_RANGE, FEC_RX_UUID,
    FEC_TX_UUID, FecDecodedPage, FecStreamFramer, parse_fec_page,
};
use cyclekit_core::protocols::ftms::{
    DEFAULT_FTMS_POWER_RANGE, FTMS_CONTROL_POINT_UUID, FTMS_FEATURE_UUID,
    FTMS_INDOOR_BIKE_DATA_UUID, FTMS_SUPPORTED_POWER_RANGE_UUID,
    FTMS_SUPPORTED_RESISTANCE_RANGE_UUID, FtmsControlOpCode, FtmsControlResultCode,
    parse_ftms_features, parse_indoor_bike_data, parse_supported_power_range,
    parse_supported_resistance_range, snap_target_power_to_range,
};
use cyclekit_core::protocols::hr::HR_MEASUREMENT_UUID;
use cyclekit_core::reconnect::{
    ReconnectEffect, ReconnectPhase, ReconnectPolicy, ReconnectStateMachine, ReconnectStopReason,
};
use serde_json::{Value, json};
use tokio::sync::{Mutex as TokioMutex, mpsc, watch};

use crate::runtime_log;

/// Shared per-device serialized BLE I/O lock map (`R3-01`, `R3-02`).
type DeviceIoLockMap = Arc<StdMutex<HashMap<String, Arc<TokioMutex<()>>>>>;

/// Default per-GATT write/disconnect timeout inside `cyclekit-napi` so hung peripherals never stall (`P0-3`).
pub const DEFAULT_GATT_OP_TIMEOUT_MS: u64 = 1_500;

/// Default FTMS control response indication timeout (`2.5s`) to tolerate Windows WinRT BLE jitter
/// without falsely quarantining opcodes.
pub const DEFAULT_CONTROL_RESPONSE_TIMEOUT_MS: u64 = 2_500;

/// Default maximum bounded auto-reconnect window for auxiliary sensors (HR / CPS / CSC: `60s`).
pub const AUX_SENSOR_MAX_RECONNECT_WINDOW_MS: u64 = 60_000;

/// Reserved tail budget (out of 3,800ms) guaranteed for `CycleKitCoreEngine` FIT WAL finalization (`P0-3`).
pub const WAL_FINALIZE_RESERVE_MS: u64 = 350;

/// Hard ceiling for `CYCLEKIT_BLE_MAX_ERG_WATTS` (`R2-01`).
pub use cyclekit_core::ble_limits::DEFAULT_MAX_ERG_WATTS;

/// Desktop wrapper around pure-data [`cyclekit_core::BleSafetyLimits`] adding process-env loading (`from_env`).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct BleSafetyLimits(pub cyclekit_core::BleSafetyLimits);

impl std::ops::Deref for BleSafetyLimits {
    type Target = cyclekit_core::BleSafetyLimits;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::DerefMut for BleSafetyLimits {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl From<cyclekit_core::BleSafetyLimits> for BleSafetyLimits {
    fn from(inner: cyclekit_core::BleSafetyLimits) -> Self {
        Self(inner)
    }
}

impl BleSafetyLimits {
    /// Parses `CYCLEKIT_BLE_MAX_ERG_WATTS` strictly (`R2-01`), delegating validation to `cyclekit-core`:
    /// - Unset or whitespace-only -> `Ok(2000)`.
    /// - Non-empty -> MUST consist solely of ASCII digits (`^\d+$`) representing an integer in `1..=2000`.
    /// - Floats (`"250.0"`, `"250.5"`), signed/zero/negative (`"+250"`, `"0"`, `"-1"`), out-of-range (`"2001"`),
    ///   or non-numeric strings (`"abc"`) MUST fail closed with `INVALID_SAFETY_LIMIT`.
    pub fn parse_max_erg_watts(raw: Option<&str>) -> Result<i32, BleHostError> {
        cyclekit_core::BleSafetyLimits::parse_max_erg_watts(raw).map_err(|err| {
            let message = match err {
                cyclekit_core::error::CycleKitCoreError::InvalidInput { message } => message,
                other => other.to_string(),
            };
            BleHostError::runtime("INVALID_SAFETY_LIMIT", message)
        })
    }

    /// Reads and strictly validates `CYCLEKIT_BLE_MAX_ERG_WATTS` (falling back to
    /// `CYCLEKIT_BLE_MAX_ERG_WATTS`) from the process environment (`R2-01`).
    pub fn from_env() -> Result<Self, BleHostError> {
        let env_res = match std::env::var("CYCLEKIT_BLE_MAX_ERG_WATTS") {
            Ok(raw) => Ok(Some(raw)),
            Err(std::env::VarError::NotUnicode(_)) => Err(BleHostError::runtime(
                "INVALID_SAFETY_LIMIT",
                "CYCLEKIT_BLE_MAX_ERG_WATTS is not valid UTF-8",
            )),
            Err(std::env::VarError::NotPresent) => match std::env::var("CYCLEKIT_BLE_MAX_ERG_WATTS") {
                Ok(raw) => Ok(Some(raw)),
                Err(std::env::VarError::NotPresent) => Ok(None),
                Err(std::env::VarError::NotUnicode(_)) => Err(BleHostError::runtime(
                    "INVALID_SAFETY_LIMIT",
                    "CYCLEKIT_BLE_MAX_ERG_WATTS is not valid UTF-8",
                )),
            },
        }?;
        let max_erg_watts = Self::parse_max_erg_watts(env_res.as_deref())?;
        Ok(Self(cyclekit_core::BleSafetyLimits {
            max_erg_watts,
            ..cyclekit_core::BleSafetyLimits::default()
        }))
    }
}

/// Decoupled engine-bound events buffered by `BleRuntimeHost` so BLE I/O NEVER holds the engine lock (`P0-3`).
#[derive(Debug, Clone)]
pub enum BleEngineEvent {
    TelemetryBatch {
        items: Vec<(TelemetryMetric, f64, &'static str, Option<u64>)>,
    },
    Resistance {
        value: f64,
        source: &'static str,
        generation: Option<u64>,
    },
    CaloriesKcal {
        kcal: f64,
        source: &'static str,
        generation: Option<u64>,
    },
    LeftRightBalance {
        left_pct: f64,
        known_ref: bool,
        source: &'static str,
        generation: Option<u64>,
    },
    HrvRr1024 {
        rr_intervals_1024: Vec<u16>,
        source: &'static str,
        generation: Option<u64>,
    },
    DeviceDisconnected {
        kind: DeviceKind,
    },
    AutoReconnected {
        kind: DeviceKind,
        device_id: String,
        label: String,
        capabilities: Option<CapabilitySummary>,
    },
}

/// Result of the BLE-only phase of terminal shutdown (`P1-5`).
#[derive(Debug, Clone)]
pub struct BleShutdownOutcome {
    pub facts: Value,
    pub release_attempted: bool,
    pub release_confirmed: bool,
    pub release_payload: Option<Value>,
}

/// Applies buffered [`BleEngineEvent`]s into [`CycleKitCoreEngine`] under a brief synchronous lock.
pub fn apply_engine_events(
    events: Vec<BleEngineEvent>,
    engine: &mut CycleKitCoreEngine,
    time: EngineTime,
) {
    for ev in events {
        match ev {
            BleEngineEvent::TelemetryBatch { items } => {
                if items.len() == 1 {
                    let (metric, value, source, generation) = items[0];
                    let _ = engine.observe_telemetry(metric, value, source, generation, time);
                } else if !items.is_empty() {
                    let _ = engine.observe_telemetry_batch(&items, time);
                }
            }
            BleEngineEvent::Resistance {
                value,
                source,
                generation,
            } => {
                engine.observe_resistance(value, source, generation, time);
            }
            BleEngineEvent::CaloriesKcal {
                kcal,
                source,
                generation,
            } => {
                engine.observe_calories_kcal(kcal, source, generation, time);
            }
            BleEngineEvent::LeftRightBalance {
                left_pct,
                known_ref,
                source,
                generation,
            } => {
                engine.observe_left_right_balance(left_pct, known_ref, source, generation, time);
            }
            BleEngineEvent::HrvRr1024 {
                rr_intervals_1024,
                source,
                generation,
            } => {
                engine.observe_hrv_rr_1024(&rr_intervals_1024, source, generation, time);
            }
            BleEngineEvent::DeviceDisconnected { kind } => {
                engine.handle_device_disconnect(kind, time);
            }
            BleEngineEvent::AutoReconnected {
                kind,
                device_id,
                label,
                capabilities,
            } => {
                let _ = engine.sync_external_device_connected(
                    kind,
                    &device_id,
                    &label,
                    capabilities,
                    true,
                    time,
                );
            }
        }
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
    // Sender dropped without cancellation: stay pending rather than falsely cancelling.
    std::future::pending::<()>().await;
}

/// Structured BLE host error mapped to `cyclekit-napi`'s JSON error contract.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleHostError {
    pub code: String,
    pub stage: String,
    pub message: String,
}

impl BleHostError {
    pub fn device(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            stage: "device".to_string(),
            message: message.into(),
        }
    }

    pub fn runtime(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            stage: "runtime".to_string(),
            message: message.into(),
        }
    }

    pub fn from_ble(err: BleError) -> Self {
        match err {
            BleError::PermissionDenied { message } => {
                Self::device("BLUETOOTH_PERMISSION_DENIED", message)
            }
            BleError::AdapterUnavailable { message } => {
                Self::device("BLUETOOTH_ADAPTER_UNAVAILABLE", message)
            }
            BleError::DeviceNotFound { device_id } => Self::device(
                "DEVICE_NOT_FOUND",
                format!("BLE device not found: {device_id}"),
            ),
            BleError::InvalidCharacteristicCapability { message } => {
                Self::device("INVALID_CHARACTERISTIC_CAPABILITY", message)
            }
            BleError::Timeout { operation } => Self::device(
                "BLE_TIMEOUT",
                format!("BLE operation timed out: {operation}"),
            ),
            BleError::GattFailed { message } => Self::device("BLE_GATT_FAILED", message),
            BleError::Unsupported { message } => Self::device("BLE_UNSUPPORTED", message),
        }
    }
}

/// Trainer control operations driven through `TrainerControlSession`.
#[derive(Debug, Clone, PartialEq)]
pub enum BleTrainerControlOp {
    RequestControl,
    SetErg {
        watts: i32,
    },
    SetSim {
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    },
    SetManual {
        level: i32,
    },
    Release {
        reacquire: bool,
        remaining_budget_ms: Option<u64>,
    },
}

/// Terminal settlement returned from a trainer control exchange.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleControlSettlement {
    pub outcome: ControlCommandOutcome,
    pub opcode_or_page: u8,
    pub result_code: Option<u8>,
    pub release_summary: Option<ReleaseSummary>,
}

/// Cancellation reason sent to an in-flight off-tick-loop `#11` auto-reconnect task (`R2-03`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttemptCancelReason {
    None,
    /// Activity ended, trainer explicitly disconnected, or runtime shutting down: disconnect any opened link.
    StopAndDisconnect,
    /// Superseded by a manual `devices.connect` / `devices.reconnect` for trainer: abort without disconnecting!
    SupersededByManual,
}

async fn wait_attempt_cancelled(
    rx: &mut watch::Receiver<AttemptCancelReason>,
) -> AttemptCancelReason {
    let cur = *rx.borrow();
    if cur != AttemptCancelReason::None {
        return cur;
    }
    while rx.changed().await.is_ok() {
        let next = *rx.borrow();
        if next != AttemptCancelReason::None {
            return next;
        }
    }
    std::future::pending::<AttemptCancelReason>().await
}

/// Prepared `#11` automatic reconnect attempt emitted synchronously by
/// [`BleRuntimeHost::prepare_due_auto_reconnect`] after transitioning `ReconnectStateMachine`
/// through `on_retry_timer_fired` (`AUD-04`, `AUD-05`, `R2-03`, `R3-01`, `R3-02`).
#[derive(Debug, Clone)]
pub struct PreparedAutoReconnectAttempt {
    pub device_id: String,
    pub attempt: u32,
    pub timeout_ms: u64,
    pub started_mono_ms: u64,
    pub attempt_epoch: u64,
    pub base_trainer_generation: u64,
    pub base_active_trainer_epoch: u64,
    pub device_io_lock: Arc<TokioMutex<()>>,
}

/// Terminal I/O result of an off-tick-loop `#11` auto-reconnect attempt (`AUD-05`, `R2-04`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutoReconnectIoResult {
    Connected {
        device_id: String,
        protocol: DeviceProtocol,
    },
    Failed {
        error: String,
    },
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConnectAbortKind {
    Cancelled,
    TimedOut,
}

async fn bounded_disconnect_device<T: BleTransport + 'static>(transport: &Arc<T>, device_id: &str) {
    let _ = tokio::time::timeout(
        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
        transport.disconnect(device_id),
    )
    .await;
}

/// Executes ALL `#11` automatic reconnect BLE I/O (`retrieve_connected`, `connect`, protocol &
/// Guard #4 `0x2AD9` Indicate check, ALL characteristic `subscribe`s, and failure/cancel/timeout
/// `disconnect` cleanup) completely outside `ble_slot` and `tick_loop` with ZERO GATT control
/// writes (`write_calls == 0`, `AUD-04`, `AUD-05`, `R2-03`, `R2-04`, `R3-01`, `R3-02`).
///
/// Holds `req.device_io_lock` across the entire `connect -> subscribe -> cleanup disconnect`
/// lifecycle so manual `connect_device` / `reconnect_device` / `disconnect_device` NEVER races
/// with an in-flight auto-reconnect or its cleanup disconnect (`R3-01`, `R3-02`).
pub async fn run_auto_reconnect_io<T: BleTransport + 'static>(
    transport: Arc<T>,
    req: PreparedAutoReconnectAttempt,
    mut cancel_rx: watch::Receiver<bool>,
    mut attempt_cancel_rx: watch::Receiver<AttemptCancelReason>,
) -> AutoReconnectIoResult {
    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        return AutoReconnectIoResult::Cancelled;
    }

    let _io_guard = tokio::select! {
        _ = wait_cancelled(&mut cancel_rx) => {
            return AutoReconnectIoResult::Cancelled;
        }
        _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
            return AutoReconnectIoResult::Cancelled;
        }
        guard = req.device_io_lock.lock() => guard,
    };

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        return AutoReconnectIoResult::Cancelled;
    }

    let started = Instant::now();
    let total_budget = Duration::from_millis(req.timeout_ms.max(1));
    let deadline = started + total_budget;

    let retrieve_budget = total_budget.min(Duration::from_millis(500));
    let services = vec![
        uuids::FTMS_SERVICE.to_string(),
        uuids::FEC_SERVICE.to_string(),
    ];
    tokio::select! {
        _ = wait_cancelled(&mut cancel_rx) => {
            return AutoReconnectIoResult::Cancelled;
        }
        _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
            return AutoReconnectIoResult::Cancelled;
        }
        _ = tokio::time::timeout(retrieve_budget, transport.retrieve_connected(services)) => {}
    }

    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return AutoReconnectIoResult::Failed {
            error: format!(
                "BLE reconnect attempt {} timed out before connect for {}",
                req.attempt, req.device_id
            ),
        };
    }

    let connect_ms = remaining.as_millis().min(u128::from(u64::MAX)) as u64;
    let connect_outcome: Result<Result<Vec<GattCharacteristicInfo>, BleError>, ConnectAbortKind> = {
        let connect_fut = transport.connect(&req.device_id, connect_ms);
        tokio::select! {
            _ = wait_cancelled(&mut cancel_rx) => Err(ConnectAbortKind::Cancelled),
            _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => Err(ConnectAbortKind::Cancelled),
            res = tokio::time::timeout(remaining, connect_fut) => match res {
                Ok(inner) => Ok(inner),
                Err(_) => Err(ConnectAbortKind::TimedOut),
            },
        }
    };

    let chars = match connect_outcome {
        Ok(Ok(chars)) => chars,
        Ok(Err(err)) => {
            return AutoReconnectIoResult::Failed {
                error: err.to_string(),
            };
        }
        Err(abort_kind) => {
            // `R3-01`: `transport.connect` was aborted mid-flight (cancelled or timed out) and
            // may have left a half-open OS BLE link. Clean it up bounded while STILL holding
            // `_io_guard` so no orphan link survives AND any waiting manual connect/reconnect
            // starts only AFTER cleanup finishes (`R3-01`, `R3-02`).
            bounded_disconnect_device(&transport, &req.device_id).await;
            return match abort_kind {
                ConnectAbortKind::Cancelled => AutoReconnectIoResult::Cancelled,
                ConnectAbortKind::TimedOut => AutoReconnectIoResult::Failed {
                    error: format!(
                        "reconnect_timeout: BLE reconnect attempt {} timed out for {}",
                        req.attempt, req.device_id
                    ),
                },
            };
        }
    };

    // Check cancellation immediately after connect completes (`R2-03`, `R3-01`).
    // Because `_io_guard` is still held, cleaning up this opened link can NEVER sever a newer
    // manual connection (`R3-02`).
    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return AutoReconnectIoResult::Cancelled;
    }

    let Some(protocol) = detect_trainer_protocol(&chars)
        .filter(|p| matches!(p, DeviceProtocol::Ftms | DeviceProtocol::Fec))
    else {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return AutoReconnectIoResult::Failed {
            error: format!(
                "reconnected device '{}' does not expose FTMS or FE-C service",
                req.device_id
            ),
        };
    };

    if protocol == DeviceProtocol::Ftms {
        let has_indicate = chars.iter().any(|c| {
            c.characteristic_uuid
                .eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                && c.properties.indicate
        });
        if !has_indicate {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return AutoReconnectIoResult::Failed {
                error:
                    "reconnected FTMS trainer Control Point (0x2AD9) missing Indicate capability"
                        .to_string(),
            };
        }
    }

    // Perform ALL required GATT subscriptions inside this background task (`R2-04`) while holding
    // `_io_guard` so `tick_loop` / `ble_slot` NEVER awaits slow subscribes or failure disconnects!
    let subscribe_uuids: &[&str] = match protocol {
        DeviceProtocol::Ftms => &[FTMS_INDOOR_BIKE_DATA_UUID, FTMS_CONTROL_POINT_UUID],
        DeviceProtocol::Fec => &[FEC_TX_UUID],
        _ => unreachable!(),
    };

    for &uuid in subscribe_uuids {
        let sub_rem = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS));
        if sub_rem.is_zero() {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return AutoReconnectIoResult::Failed {
                error: format!(
                    "BLE reconnect attempt {} timed out before subscribe({uuid}) for {}",
                    req.attempt, req.device_id
                ),
            };
        }
        let sub_res = tokio::select! {
            _ = wait_cancelled(&mut cancel_rx) => {
                bounded_disconnect_device(&transport, &req.device_id).await;
                return AutoReconnectIoResult::Cancelled;
            }
            _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
                bounded_disconnect_device(&transport, &req.device_id).await;
                return AutoReconnectIoResult::Cancelled;
            }
            res = tokio::time::timeout(sub_rem, transport.subscribe(&req.device_id, uuid)) => res,
        };
        match sub_res {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                bounded_disconnect_device(&transport, &req.device_id).await;
                return AutoReconnectIoResult::Failed {
                    error: format!("subscribe({uuid}) failed on reconnect: {err}"),
                };
            }
            Err(_) => {
                bounded_disconnect_device(&transport, &req.device_id).await;
                return AutoReconnectIoResult::Failed {
                    error: format!(
                        "subscribe({uuid}) timed out during reconnect attempt {} for {}",
                        req.attempt, req.device_id
                    ),
                };
            }
        }
    }

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return AutoReconnectIoResult::Cancelled;
    }

    AutoReconnectIoResult::Connected {
        device_id: req.device_id,
        protocol,
    }
}

/// Prepared bounded auto-reconnect attempt for an auxiliary BLE sensor (`HeartRate` / `PowerMeter` /
/// `CadenceSpeed`), strictly isolated from trainer control (`0x2AD9` / FE-C).
#[derive(Debug, Clone)]
pub struct PreparedSensorAutoReconnectAttempt {
    pub kind: DeviceKind,
    pub device_id: String,
    pub attempt: u32,
    pub timeout_ms: u64,
    pub started_mono_ms: u64,
    pub attempt_epoch: u64,
    pub base_active_sensor_epoch: u64,
    pub device_io_lock: Arc<TokioMutex<()>>,
}

/// Terminal off-tick-loop I/O result for an auxiliary sensor auto-reconnect attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SensorAutoReconnectIoResult {
    Connected {
        kind: DeviceKind,
        device_id: String,
        protocol: DeviceProtocol,
        cps_features: Option<CpsFeatures>,
        csc_features: Option<CscFeatures>,
    },
    Failed {
        error_code: &'static str,
        error: String,
    },
    Cancelled,
}

#[derive(Debug)]
struct SensorAutoReconnectSlot {
    pending_device_id: Option<String>,
    attempt: u32,
    in_flight: bool,
    deferred_ready: Option<PreparedSensorAutoReconnectAttempt>,
    next_retry_at: Option<Instant>,
    reconnect_epoch: u64,
    active_cancel_tx: Option<watch::Sender<AttemptCancelReason>>,
    last_cancel_reason: AttemptCancelReason,
    active_sensor_epoch: Arc<AtomicU64>,
}

impl Default for SensorAutoReconnectSlot {
    fn default() -> Self {
        Self {
            pending_device_id: None,
            attempt: 0,
            in_flight: false,
            deferred_ready: None,
            next_retry_at: None,
            reconnect_epoch: 0,
            active_cancel_tx: None,
            last_cancel_reason: AttemptCancelReason::None,
            active_sensor_epoch: Arc::new(AtomicU64::new(0)),
        }
    }
}

fn sensor_service_and_uuids(
    kind: DeviceKind,
) -> Option<(
    DeviceProtocol,
    &'static str,
    &'static str,
    Option<&'static str>,
)> {
    match kind {
        DeviceKind::HeartRate => Some((
            DeviceProtocol::HeartRate,
            uuids::HR_SERVICE,
            HR_MEASUREMENT_UUID,
            None,
        )),
        DeviceKind::PowerMeter => Some((
            DeviceProtocol::Cps,
            uuids::CPS_SERVICE,
            CPS_MEASUREMENT_UUID,
            Some(CPS_FEATURE_UUID),
        )),
        DeviceKind::CadenceSpeed => Some((
            DeviceProtocol::Csc,
            uuids::CSC_SERVICE,
            CSC_MEASUREMENT_UUID,
            Some(CSC_FEATURE_UUID),
        )),
        DeviceKind::Trainer => None,
    }
}

/// Executes ALL auxiliary sensor (`HeartRate` / `PowerMeter` / `CadenceSpeed`) automatic reconnect
/// BLE I/O completely outside `ble_slot` and `tick_loop`:
/// - Strictly isolated from trainer control (ZERO GATT writes, NEVER touches `0x2AD9` / FE-C).
/// - Validates measurement characteristic `Notify`/`Indicate` properties and re-subscribes (`0x2A37`,
///   `0x2A63`, or `0x2A5B`).
/// - Holds `req.device_io_lock` across `connect -> subscribe -> cleanup disconnect` so manual
///   `connect_device` / `disconnect_device` / `reconnect_device` never races.
pub async fn run_sensor_auto_reconnect_io<T: BleTransport + 'static>(
    transport: Arc<T>,
    req: PreparedSensorAutoReconnectAttempt,
    mut cancel_rx: watch::Receiver<bool>,
    mut attempt_cancel_rx: watch::Receiver<AttemptCancelReason>,
) -> SensorAutoReconnectIoResult {
    let Some((protocol, service_uuid, measurement_uuid, optional_feature_uuid)) =
        sensor_service_and_uuids(req.kind)
    else {
        return SensorAutoReconnectIoResult::Failed {
            error_code: "UNSUPPORTED_SENSOR_KIND",
            error: format!("unsupported auxiliary sensor kind: {}", req.kind.as_str()),
        };
    };

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        return SensorAutoReconnectIoResult::Cancelled;
    }

    let _io_guard = tokio::select! {
        _ = wait_cancelled(&mut cancel_rx) => {
            return SensorAutoReconnectIoResult::Cancelled;
        }
        _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
            return SensorAutoReconnectIoResult::Cancelled;
        }
        guard = req.device_io_lock.lock() => guard,
    };

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        return SensorAutoReconnectIoResult::Cancelled;
    }

    let started = Instant::now();
    let total_budget = Duration::from_millis(req.timeout_ms.max(1));
    let deadline = started + total_budget;

    let retrieve_budget = total_budget.min(Duration::from_millis(500));
    tokio::select! {
        _ = wait_cancelled(&mut cancel_rx) => {
            return SensorAutoReconnectIoResult::Cancelled;
        }
        _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
            return SensorAutoReconnectIoResult::Cancelled;
        }
        _ = tokio::time::timeout(
            retrieve_budget,
            transport.retrieve_connected(vec![service_uuid.to_string()]),
        ) => {}
    }

    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return SensorAutoReconnectIoResult::Failed {
            error_code: "RECONNECT_TIMEOUT",
            error: format!(
                "sensor reconnect attempt {} timed out before connect for {}",
                req.attempt, req.device_id
            ),
        };
    }

    let connect_ms = remaining.as_millis().min(u128::from(u64::MAX)) as u64;
    let connect_outcome: Result<Result<Vec<GattCharacteristicInfo>, BleError>, ConnectAbortKind> = {
        let connect_fut = transport.connect(&req.device_id, connect_ms);
        tokio::select! {
            _ = wait_cancelled(&mut cancel_rx) => Err(ConnectAbortKind::Cancelled),
            _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => Err(ConnectAbortKind::Cancelled),
            res = tokio::time::timeout(remaining, connect_fut) => match res {
                Ok(inner) => Ok(inner),
                Err(_) => Err(ConnectAbortKind::TimedOut),
            },
        }
    };

    let chars = match connect_outcome {
        Ok(Ok(chars)) => chars,
        Ok(Err(err)) => {
            return SensorAutoReconnectIoResult::Failed {
                error_code: "RECONNECT_FAILED",
                error: err.to_string(),
            };
        }
        Err(abort_kind) => {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return match abort_kind {
                ConnectAbortKind::Cancelled => SensorAutoReconnectIoResult::Cancelled,
                ConnectAbortKind::TimedOut => SensorAutoReconnectIoResult::Failed {
                    error_code: "RECONNECT_TIMEOUT",
                    error: format!(
                        "sensor reconnect attempt {} timed out for {}",
                        req.attempt, req.device_id
                    ),
                },
            };
        }
    };

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return SensorAutoReconnectIoResult::Cancelled;
    }

    let Some(measurement_char) = chars
        .iter()
        .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(measurement_uuid))
    else {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return SensorAutoReconnectIoResult::Failed {
            error_code: "INVALID_CHARACTERISTIC_CAPABILITY",
            error: format!(
                "reconnected {} '{}' missing measurement characteristic {}",
                req.kind.as_str(),
                req.device_id,
                measurement_uuid
            ),
        };
    };

    if let Err(err) =
        validate_characteristic_subscribe_properties(measurement_uuid, measurement_char.properties)
    {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return SensorAutoReconnectIoResult::Failed {
            error_code: "INVALID_CHARACTERISTIC_CAPABILITY",
            error: err.to_string(),
        };
    }

    let mut cps_features = None;
    let mut csc_features = None;
    if let Some(feat_uuid) = optional_feature_uuid
        && let Some(feat_char) = chars
            .iter()
            .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(feat_uuid))
        && feat_char.properties.read
    {
        let read_rem = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS));
        if !read_rem.is_zero()
            && let Ok(Ok(raw)) = tokio::time::timeout(
                read_rem,
                transport.read_characteristic(&req.device_id, feat_uuid),
            )
            .await
        {
            match req.kind {
                DeviceKind::PowerMeter => cps_features = parse_cps_features(&raw).ok(),
                DeviceKind::CadenceSpeed => csc_features = parse_csc_features(&raw).ok(),
                _ => {}
            }
        }
    }

    let sub_rem = deadline
        .saturating_duration_since(Instant::now())
        .min(Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS));
    if sub_rem.is_zero() {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return SensorAutoReconnectIoResult::Failed {
            error_code: "RECONNECT_TIMEOUT",
            error: format!(
                "sensor reconnect attempt {} timed out before subscribe({}) for {}",
                req.attempt, measurement_uuid, req.device_id
            ),
        };
    }
    let sub_res = tokio::select! {
        _ = wait_cancelled(&mut cancel_rx) => {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return SensorAutoReconnectIoResult::Cancelled;
        }
        _ = wait_attempt_cancelled(&mut attempt_cancel_rx) => {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return SensorAutoReconnectIoResult::Cancelled;
        }
        res = tokio::time::timeout(sub_rem, transport.subscribe(&req.device_id, measurement_uuid)) => res,
    };
    match sub_res {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return SensorAutoReconnectIoResult::Failed {
                error_code: "SUBSCRIBE_FAILED",
                error: format!("subscribe({measurement_uuid}) failed on sensor reconnect: {err}"),
            };
        }
        Err(_) => {
            bounded_disconnect_device(&transport, &req.device_id).await;
            return SensorAutoReconnectIoResult::Failed {
                error_code: "RECONNECT_TIMEOUT",
                error: format!(
                    "subscribe({measurement_uuid}) timed out on sensor reconnect attempt {}",
                    req.attempt
                ),
            };
        }
    }

    if *cancel_rx.borrow() || *attempt_cancel_rx.borrow() != AttemptCancelReason::None {
        bounded_disconnect_device(&transport, &req.device_id).await;
        return SensorAutoReconnectIoResult::Cancelled;
    }

    SensorAutoReconnectIoResult::Connected {
        kind: req.kind,
        device_id: req.device_id,
        protocol,
        cps_features,
        csc_features,
    }
}

/// Full BLE runtime host generic over [`BleTransport`].
pub struct BleRuntimeHost<T: BleTransport + 'static> {
    transport: Arc<T>,
    event_rx: mpsc::Receiver<TransportEvent>,
    cancel_rx: watch::Receiver<bool>,
    boot_instant: Instant,
    discovered: HashMap<String, BleDeviceInfo>,
    trainer_session: Option<TrainerControlSession>,
    trainer_protocol: Option<DeviceProtocol>,
    trainer_id: Option<String>,
    trainer_label: Option<String>,
    trainer_generation: u64,
    hr_generation: u64,
    trainer_capabilities: CapabilitySummary,
    trainer_min_resistance: Option<i16>,
    sensor_session: SensorSession,
    reconnect_executor: BleReconnectExecutor<T>,
    sensor_reconnect_fsm: ReconnectStateMachine,
    fec_framer: FecStreamFramer,
    had_trainer_connection: bool,
    trainer_link_connected: bool,
    had_hr_connection: bool,
    explicitly_disconnected_trainer: bool,
    trainer_disconnect_unconfirmed: bool,
    activity_active: bool,
    auto_reconnect_pending_trainer: Option<String>,
    auto_reconnect_attempt: u32,
    auto_reconnect_in_flight: bool,
    auto_reconnect_deferred_ready: Option<PreparedAutoReconnectAttempt>,
    next_auto_reconnect_at: Option<Instant>,
    reconnect_epoch: u64,
    active_attempt_cancel_tx: Option<watch::Sender<AttemptCancelReason>>,
    last_reconnect_cancel_reason: AttemptCancelReason,
    sensor_auto_reconnect: HashMap<DeviceKind, SensorAutoReconnectSlot>,
    explicitly_disconnected_sensors: HashSet<DeviceKind>,
    device_io_locks: DeviceIoLockMap,
    active_trainer_epoch: Arc<AtomicU64>,
    control_response_timeout_ms: u64,
    safety_limits: BleSafetyLimits,
    pending_engine_events: Vec<BleEngineEvent>,
}

impl<T: BleTransport + 'static> BleRuntimeHost<T> {
    pub fn with_transport(
        transport: Arc<T>,
        event_rx: mpsc::Receiver<TransportEvent>,
        reconnect_policy: ReconnectPolicy,
    ) -> Self {
        let (_tx, cancel_rx) = watch::channel(false);
        Self::with_transport_and_cancel(transport, event_rx, reconnect_policy, cancel_rx)
    }

    pub fn with_transport_and_cancel(
        transport: Arc<T>,
        event_rx: mpsc::Receiver<TransportEvent>,
        reconnect_policy: ReconnectPolicy,
        cancel_rx: watch::Receiver<bool>,
    ) -> Self {
        let sensor_policy = if reconnect_policy == ReconnectPolicy::default() {
            ReconnectPolicy {
                max_window_ms: AUX_SENSOR_MAX_RECONNECT_WINDOW_MS,
                ..ReconnectPolicy::default()
            }
        } else {
            reconnect_policy.clone()
        };
        let mut sensor_reconnect_fsm = ReconnectStateMachine::new(sensor_policy);
        // Auxiliary sensors (especially Polar HR) auto-reconnect both during active rides AND
        // while connected idle in the app whenever the user did not explicitly disconnect them.
        let _ = sensor_reconnect_fsm.set_activity_active(true);

        let reconnect_executor =
            BleReconnectExecutor::new(Arc::clone(&transport), reconnect_policy);
        Self {
            transport,
            event_rx,
            cancel_rx,
            boot_instant: Instant::now(),
            discovered: HashMap::new(),
            trainer_session: None,
            trainer_protocol: None,
            trainer_id: None,
            trainer_label: None,
            trainer_generation: 0,
            hr_generation: 0,
            trainer_capabilities: CapabilitySummary::default(),
            trainer_min_resistance: None,
            sensor_session: SensorSession::new(SensorSessionConfig::default()),
            reconnect_executor,
            sensor_reconnect_fsm,
            fec_framer: FecStreamFramer::new(),
            had_trainer_connection: false,
            trainer_link_connected: false,
            had_hr_connection: false,
            explicitly_disconnected_trainer: false,
            trainer_disconnect_unconfirmed: false,
            activity_active: false,
            auto_reconnect_pending_trainer: None,
            auto_reconnect_attempt: 0,
            auto_reconnect_in_flight: false,
            auto_reconnect_deferred_ready: None,
            next_auto_reconnect_at: None,
            reconnect_epoch: 0,
            active_attempt_cancel_tx: None,
            last_reconnect_cancel_reason: AttemptCancelReason::None,
            sensor_auto_reconnect: HashMap::new(),
            explicitly_disconnected_sensors: HashSet::new(),
            device_io_locks: Arc::new(StdMutex::new(HashMap::new())),
            active_trainer_epoch: Arc::new(AtomicU64::new(0)),
            control_response_timeout_ms: DEFAULT_CONTROL_RESPONSE_TIMEOUT_MS,
            safety_limits: BleSafetyLimits::default(),
            pending_engine_events: Vec::new(),
        }
    }

    fn device_io_lock(&self, device_id: &str) -> Arc<TokioMutex<()>> {
        let mut map = self
            .device_io_locks
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        Arc::clone(
            map.entry(device_id.to_string())
                .or_insert_with(|| Arc::new(TokioMutex::new(()))),
        )
    }

    pub fn set_safety_limits(&mut self, limits: BleSafetyLimits) {
        self.safety_limits = limits;
    }

    pub fn safety_limits(&self) -> BleSafetyLimits {
        self.safety_limits
    }

    pub fn set_control_response_timeout_ms(&mut self, timeout_ms: u64) {
        self.control_response_timeout_ms = timeout_ms.max(100);
    }

    pub fn transport_ref(&self) -> &Arc<T> {
        &self.transport
    }

    pub fn control_response_timeout_ms(&self) -> u64 {
        self.control_response_timeout_ms
    }

    pub fn discovered_devices(&self) -> Vec<DiscoveredDevice> {
        self.discovered
            .values()
            .map(|d| DiscoveredDevice {
                id: d.id.clone(),
                kind: d.kind,
                label: d.label.clone(),
                protocol: d.protocol,
            })
            .collect()
    }

    pub fn trainer_capabilities(&self) -> CapabilitySummary {
        self.trainer_capabilities.clone()
    }

    pub fn trainer_label(&self) -> Option<String> {
        self.trainer_label.clone()
    }

    pub fn had_trainer_connection(&self) -> bool {
        self.had_trainer_connection
    }

    pub fn trainer_session(&self) -> Option<&TrainerControlSession> {
        self.trainer_session.as_ref()
    }

    pub fn sensor_session(&self) -> &SensorSession {
        &self.sensor_session
    }

    pub fn reconnect_executor(&self) -> &BleReconnectExecutor<T> {
        &self.reconnect_executor
    }

    fn invalidate_auto_reconnect_epoch(&mut self, reason: AttemptCancelReason) {
        self.reconnect_epoch = self.reconnect_epoch.wrapping_add(1);
        self.last_reconnect_cancel_reason = reason;
        if let Some(tx) = self.active_attempt_cancel_tx.take() {
            let _ = tx.send(reason);
        }
        self.auto_reconnect_pending_trainer = None;
        self.auto_reconnect_attempt = 0;
        self.auto_reconnect_in_flight = false;
        self.auto_reconnect_deferred_ready = None;
        self.next_auto_reconnect_at = None;
    }

    fn invalidate_sensor_auto_reconnect_epoch(
        &mut self,
        kind: DeviceKind,
        reason: AttemptCancelReason,
    ) {
        let slot = self.sensor_auto_reconnect.entry(kind).or_default();
        slot.reconnect_epoch = slot.reconnect_epoch.wrapping_add(1);
        slot.last_cancel_reason = reason;
        if let Some(tx) = slot.active_cancel_tx.take() {
            let _ = tx.send(reason);
        }
        slot.pending_device_id = None;
        slot.attempt = 0;
        slot.in_flight = false;
        slot.deferred_ready = None;
        slot.next_retry_at = None;
    }

    fn invalidate_all_sensor_auto_reconnects(&mut self, reason: AttemptCancelReason) {
        for kind in [
            DeviceKind::HeartRate,
            DeviceKind::PowerMeter,
            DeviceKind::CadenceSpeed,
        ] {
            self.invalidate_sensor_auto_reconnect_epoch(kind, reason);
        }
    }

    pub fn has_due_sensor_auto_reconnect(&self) -> bool {
        if self.is_cancelled() {
            return false;
        }
        let now = Instant::now();
        self.sensor_auto_reconnect.values().any(|slot| {
            !slot.in_flight
                && (slot.deferred_ready.is_some()
                    || (slot.pending_device_id.is_some()
                        && slot.next_retry_at.is_none_or(|next_at| now >= next_at)))
        })
    }

    pub fn set_activity_active(&mut self, active: bool) {
        self.activity_active = active;
        let _ = self.reconnect_executor.set_activity_active(active);
        if !active {
            self.invalidate_auto_reconnect_epoch(AttemptCancelReason::StopAndDisconnect);
        }
    }

    pub fn has_due_auto_reconnect(&self) -> bool {
        if self.is_cancelled() || !self.activity_active || self.auto_reconnect_in_flight {
            return false;
        }
        if self.auto_reconnect_deferred_ready.is_some() {
            return true;
        }
        self.auto_reconnect_pending_trainer.is_some()
            && self
                .next_auto_reconnect_at
                .is_none_or(|next_at| Instant::now() >= next_at)
    }

    fn is_cancelled(&self) -> bool {
        *self.cancel_rx.borrow()
    }

    fn now_mono_ms(&self) -> u64 {
        self.boot_instant.elapsed().as_millis() as u64
    }

    /// Verifies the local Bluetooth adapter is powered on and authorized before starting a scan.
    pub async fn check_adapter_powered_on(&self) -> Result<(), BleHostError> {
        if self.is_cancelled() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "scan cancelled by runtime shutdown",
            ));
        }
        let adapter_state = self
            .transport
            .adapter_state()
            .await
            .map_err(BleHostError::from_ble)?;
        match adapter_state {
            BleAdapterState::PoweredOn => Ok(()),
            BleAdapterState::Unauthorized => {
                #[cfg(target_os = "macos")]
                let hint = cyclekit_ble::macos::describe_tcc_permission_hint(adapter_state)
                    .unwrap_or("Bluetooth permission denied");
                #[cfg(not(target_os = "macos"))]
                let hint = "Bluetooth permission denied";
                Err(BleHostError::device("BLUETOOTH_PERMISSION_DENIED", hint))
            }
            BleAdapterState::PoweredOff => Err(BleHostError::device(
                "BLUETOOTH_POWERED_OFF",
                "Bluetooth adapter is powered off",
            )),
            other => Err(BleHostError::device(
                "BLUETOOTH_ADAPTER_UNAVAILABLE",
                format!("Bluetooth adapter unavailable ({other:?})"),
            )),
        }
    }

    fn finish_scan_cleanup_reconnect(&mut self, effects: Vec<ReconnectEffect>) {
        for eff in effects {
            match eff {
                ReconnectEffect::AttemptReconnect {
                    device_kind: DeviceKind::Trainer,
                    device_id,
                    attempt,
                    timeout_ms,
                    ..
                } => {
                    let io_lock = self.device_io_lock(&device_id);
                    let base_active_trainer_epoch =
                        self.active_trainer_epoch.load(AtomicOrdering::SeqCst);
                    self.auto_reconnect_pending_trainer = Some(device_id.clone());
                    self.auto_reconnect_attempt = attempt;
                    self.auto_reconnect_deferred_ready = Some(PreparedAutoReconnectAttempt {
                        device_id,
                        attempt,
                        timeout_ms,
                        started_mono_ms: self.now_mono_ms(),
                        attempt_epoch: self.reconnect_epoch,
                        base_trainer_generation: self.trainer_generation,
                        base_active_trainer_epoch,
                        device_io_lock: io_lock,
                    });
                    self.next_auto_reconnect_at = Some(Instant::now());
                }
                ReconnectEffect::ScheduleRetryTimer {
                    device_kind: DeviceKind::Trainer,
                    device_id,
                    attempt,
                    delay_ms,
                } => {
                    self.auto_reconnect_pending_trainer = Some(device_id);
                    self.auto_reconnect_attempt = attempt;
                    self.next_auto_reconnect_at =
                        Some(Instant::now() + Duration::from_millis(delay_ms));
                    runtime_log::info(
                        "cyclekit-napi",
                        "ble.reconnect_auto_scheduled",
                        json!({
                            "kind": "trainer",
                            "attempt": attempt,
                            "delay_ms": delay_ms,
                            "source": "scan_cleanup",
                        }),
                    );
                }
                _ => {}
            }
        }
    }

    fn finish_scan_cleanup_sensor_reconnect(&mut self, effects: Vec<ReconnectEffect>) {
        let now_ms = self.now_mono_ms();
        for eff in effects {
            match eff {
                ReconnectEffect::AttemptReconnect {
                    device_kind,
                    device_id,
                    attempt,
                    timeout_ms,
                    ..
                } if device_kind != DeviceKind::Trainer => {
                    let io_lock = self.device_io_lock(&device_id);
                    let slot = self.sensor_auto_reconnect.entry(device_kind).or_default();
                    let base_active_sensor_epoch =
                        slot.active_sensor_epoch.load(AtomicOrdering::SeqCst);
                    slot.pending_device_id = Some(device_id.clone());
                    slot.attempt = attempt;
                    slot.deferred_ready = Some(PreparedSensorAutoReconnectAttempt {
                        kind: device_kind,
                        device_id,
                        attempt,
                        timeout_ms,
                        started_mono_ms: now_ms,
                        attempt_epoch: slot.reconnect_epoch,
                        base_active_sensor_epoch,
                        device_io_lock: io_lock,
                    });
                    slot.next_retry_at = Some(Instant::now());
                }
                ReconnectEffect::ScheduleRetryTimer {
                    device_kind,
                    device_id,
                    attempt,
                    delay_ms,
                } if device_kind != DeviceKind::Trainer => {
                    let slot = self.sensor_auto_reconnect.entry(device_kind).or_default();
                    slot.pending_device_id = Some(device_id);
                    slot.attempt = attempt;
                    slot.next_retry_at = Some(Instant::now() + Duration::from_millis(delay_ms));
                    runtime_log::info(
                        "cyclekit-napi",
                        "ble.sensor_reconnect_scheduled",
                        json!({
                            "kind": device_kind.as_str(),
                            "attempt": attempt,
                            "delay_ms": delay_ms,
                            "source": "scan_cleanup",
                            "activity_active": self.activity_active,
                        }),
                    );
                }
                _ => {}
            }
        }
    }

    /// Streams BLE discoveries in real time: immediately emits `retrieve_connected` peripherals
    /// and every incoming `DeviceDiscovered` event via `progress_tx`, cancelling cleanly on
    /// `scan_cancel_rx` (e.g., `devices.connect` or a newer `devices.scan`) or host `cancel_rx`
    /// (`shutdown`).
    pub async fn run_streaming_scan(
        &mut self,
        timeout_ms: u64,
        scan_cancel_rx: watch::Receiver<bool>,
        progress_tx: Option<mpsc::UnboundedSender<Vec<DiscoveredDevice>>>,
    ) -> Result<Value, BleHostError> {
        self.run_streaming_scan_with_options(timeout_ms, scan_cancel_rx, progress_tx, false)
            .await
    }

    /// Streams BLE discoveries in real time with optional `preserve_discovered` so a scan paused
    /// around `devices.connect` can resume under the same generation without losing previously
    /// discovered peripherals (`HG-01`).
    pub async fn run_streaming_scan_with_options(
        &mut self,
        timeout_ms: u64,
        mut scan_cancel_rx: watch::Receiver<bool>,
        progress_tx: Option<mpsc::UnboundedSender<Vec<DiscoveredDevice>>>,
        preserve_discovered: bool,
    ) -> Result<Value, BleHostError> {
        self.check_adapter_powered_on().await?;
        if *scan_cancel_rx.borrow() {
            return Err(BleHostError::device(
                "SCAN_CANCELLED",
                "scan cancelled before start",
            ));
        }

        let now_ms = self.now_mono_ms();
        let _ = self.reconnect_executor.set_scan_active(true, now_ms);
        let _ = self.sensor_reconnect_fsm.set_scan_active(true, now_ms);

        let all_services = vec![
            uuids::FTMS_SERVICE.to_string(),
            uuids::FEC_SERVICE.to_string(),
            uuids::HR_SERVICE.to_string(),
            uuids::CPS_SERVICE.to_string(),
            uuids::CSC_SERVICE.to_string(),
        ];

        let scan_started = Instant::now();
        if !preserve_discovered {
            self.discovered.clear();
        }
        if let Ok(Ok(connected)) = tokio::time::timeout(
            Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
            self.transport.retrieve_connected(all_services.clone()),
        )
        .await
        {
            let mut changed = false;
            for info in connected {
                let kind_str = info.kind.as_str();
                let proto_str = info.protocol.map(protocol_as_str);
                let already_connected = info.already_connected;
                let inserted = self.discovered.insert(info.id.clone(), info).is_none();
                if inserted {
                    changed = true;
                    runtime_log::info(
                        "cyclekit-napi",
                        "ble.scan_discovered",
                        json!({
                            "kind": kind_str,
                            "protocol": proto_str,
                            "already_connected": already_connected,
                            "discovered_total": self.discovered.len(),
                        }),
                    );
                }
            }
            if changed && let Some(ref tx) = progress_tx {
                let _ = tx.send(self.discovered_devices());
            }
        }

        let scan_res = {
            let mut cancel_rx = self.cancel_rx.clone();
            tokio::select! {
                _ = wait_cancelled(&mut cancel_rx) => {
                    let now_ms = self.now_mono_ms();
                    let eff = self.reconnect_executor.set_scan_active(false, now_ms);
                    self.finish_scan_cleanup_reconnect(eff);
                    let seff = self.sensor_reconnect_fsm.set_scan_active(false, now_ms);
                    self.finish_scan_cleanup_sensor_reconnect(seff);
                    runtime_log::info(
                        "cyclekit-napi",
                        "ble.scan_complete",
                        json!({
                            "discovered_count": self.discovered.len(),
                            "elapsed_ms": scan_started.elapsed().as_millis() as u64,
                            "cancelled": true,
                        }),
                    );
                    return Err(BleHostError::device(
                        "SHUTDOWN_CANCELLED",
                        "scan cancelled by runtime shutdown",
                    ));
                }
                _ = wait_cancelled(&mut scan_cancel_rx) => {
                    let now_ms = self.now_mono_ms();
                    let eff = self.reconnect_executor.set_scan_active(false, now_ms);
                    self.finish_scan_cleanup_reconnect(eff);
                    let seff = self.sensor_reconnect_fsm.set_scan_active(false, now_ms);
                    self.finish_scan_cleanup_sensor_reconnect(seff);
                    runtime_log::info(
                        "cyclekit-napi",
                        "ble.scan_complete",
                        json!({
                            "discovered_count": self.discovered.len(),
                            "elapsed_ms": scan_started.elapsed().as_millis() as u64,
                            "cancelled": true,
                        }),
                    );
                    return Err(BleHostError::device(
                        "SCAN_CANCELLED",
                        "scan cancelled",
                    ));
                }
                res = self.transport.start_scan(all_services, timeout_ms.max(100)) => res,
            }
        };
        if let Err(err) = scan_res {
            let now_ms = self.now_mono_ms();
            let eff = self.reconnect_executor.set_scan_active(false, now_ms);
            self.finish_scan_cleanup_reconnect(eff);
            let seff = self.sensor_reconnect_fsm.set_scan_active(false, now_ms);
            self.finish_scan_cleanup_sensor_reconnect(seff);
            let mapped = BleHostError::from_ble(err);
            runtime_log::warn(
                "cyclekit-napi",
                "ble.scan_complete",
                json!({
                    "discovered_count": self.discovered.len(),
                    "elapsed_ms": scan_started.elapsed().as_millis() as u64,
                    "cancelled": false,
                    "error_code": mapped.code,
                }),
            );
            return Err(mapped);
        }

        let clamped_timeout_ms = timeout_ms.clamp(50, 15_000);
        runtime_log::info(
            "cyclekit-napi",
            "ble.scan_start",
            json!({
                "timeout_ms": clamped_timeout_ms,
                "pre_discovered": self.discovered.len(),
            }),
        );

        let deadline = Instant::now() + Duration::from_millis(clamped_timeout_ms);
        let mut cancel_rx = self.cancel_rx.clone();
        let mut shutdown_cancelled = false;
        let mut scan_cancelled = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            tokio::select! {
                _ = wait_cancelled(&mut cancel_rx) => {
                    shutdown_cancelled = true;
                    break;
                }
                _ = wait_cancelled(&mut scan_cancel_rx) => {
                    scan_cancelled = true;
                    break;
                }
                recv = tokio::time::timeout(remaining, self.event_rx.recv()) => {
                    match recv {
                        Ok(Some(TransportEvent::DeviceDiscovered(info))) => {
                            let is_changed = self.discovered.get(&info.id) != Some(&info);
                            let kind_str = info.kind.as_str();
                            let proto_str = info.protocol.map(protocol_as_str);
                            let already_connected = info.already_connected;
                            self.discovered.insert(info.id.clone(), info);
                            if is_changed {
                                runtime_log::info(
                                    "cyclekit-napi",
                                    "ble.scan_discovered",
                                    json!({
                                        "kind": kind_str,
                                        "protocol": proto_str,
                                        "already_connected": already_connected,
                                        "discovered_total": self.discovered.len(),
                                    }),
                                );
                                if let Some(ref tx) = progress_tx {
                                    let _ = tx.send(self.discovered_devices());
                                }
                            }
                        }
                        Ok(Some(ev)) => {
                            let _ = self.process_transport_event_buffered(ev);
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
            }
        }

        let _ = tokio::time::timeout(Duration::from_millis(250), self.transport.stop_scan()).await;
        let now_ms = self.now_mono_ms();
        let eff = self.reconnect_executor.set_scan_active(false, now_ms);
        self.finish_scan_cleanup_reconnect(eff);
        let seff = self.sensor_reconnect_fsm.set_scan_active(false, now_ms);
        self.finish_scan_cleanup_sensor_reconnect(seff);

        let was_cancelled = shutdown_cancelled || scan_cancelled;
        runtime_log::info(
            "cyclekit-napi",
            "ble.scan_complete",
            json!({
                "discovered_count": self.discovered.len(),
                "elapsed_ms": scan_started.elapsed().as_millis() as u64,
                "cancelled": was_cancelled,
            }),
        );

        if shutdown_cancelled {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "scan cancelled by runtime shutdown",
            ));
        }
        if scan_cancelled {
            return Err(BleHostError::device("SCAN_CANCELLED", "scan cancelled"));
        }

        let devices: Vec<Value> = self
            .discovered
            .values()
            .map(|d| {
                json!({
                    "id": d.id,
                    "kind": d.kind.as_str(),
                    "label": d.label,
                    "protocol": d.protocol.map(protocol_as_str),
                    "already_connected": d.already_connected,
                })
            })
            .collect();
        Ok(json!({ "devices": devices }))
    }

    /// Blocking scan wrapper for legacy `devices.discover` and direct unit tests.
    pub async fn scan(&mut self, timeout_ms: u64) -> Result<Value, BleHostError> {
        let (_tx, rx) = watch::channel(false);
        self.run_streaming_scan(timeout_ms, rx, None).await
    }

    /// Connects a trainer (`FTMS`/`FE-C`) or auxiliary sensor (`HR`/`CPS`/`CSC`).
    /// Immediately cancellable on shutdown (`P0-3`).
    pub async fn connect_device(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        timeout_ms: u64,
    ) -> Result<Value, BleHostError> {
        let res = self.connect_device_inner(kind, device_id, timeout_ms).await;
        match &res {
            Ok(val) => {
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.connect",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": val.get("protocol").and_then(Value::as_str),
                        "generation": val.get("connection_generation").and_then(Value::as_u64),
                        "error_code": Value::Null,
                    }),
                );
            }
            Err(err) => {
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.connect",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": Value::Null,
                        "generation": Value::Null,
                        "error_code": err.code,
                    }),
                );
            }
        }
        res
    }

    async fn connect_device_inner(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        timeout_ms: u64,
    ) -> Result<Value, BleHostError> {
        if self.is_cancelled() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "connect cancelled by runtime shutdown",
            ));
        }
        match kind {
            DeviceKind::Trainer => {
                // Idempotent guard (`HG-01`): if this exact trainer is already live and connected,
                // return Ok cleanly without tearing down subscriptions or bumping generation.
                if self.trainer_link_connected
                    && !self.trainer_disconnect_unconfirmed
                    && self.trainer_id.as_deref() == Some(device_id)
                    && self.trainer_session.is_some()
                    && let Some(protocol) = self.trainer_protocol
                {
                    let label = self.trainer_label.clone().unwrap_or_else(|| {
                        format!("BLE {} Trainer", protocol_as_str(protocol).to_uppercase())
                    });
                    return Ok(json!({
                        "success": true,
                        "kind": "trainer",
                        "device_id": device_id,
                        "label": label,
                        "protocol": protocol_as_str(protocol),
                        "connection_generation": self.trainer_generation,
                        "capabilities": self.trainer_capabilities,
                        "already_connected": true,
                    }));
                }

                // Supersede any in-flight `#11` auto-reconnect attempt and wait for per-device
                // I/O ownership before invoking `transport.connect` (`R2-03`, `R3-01`, `R3-02`).
                self.active_trainer_epoch
                    .fetch_add(1, AtomicOrdering::SeqCst);
                self.invalidate_auto_reconnect_epoch(AttemptCancelReason::SupersededByManual);
                let _ = self
                    .reconnect_executor
                    .cancel(DeviceKind::Trainer, ReconnectStopReason::ExplicitDisconnect);
                let io_lock = self.device_io_lock(device_id);
                let mut cancel_rx = self.cancel_rx.clone();
                let _io_guard = tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "connect cancelled by runtime shutdown",
                        ));
                    }
                    guard = io_lock.lock_owned() => guard,
                };
                let chars = tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "connect cancelled by runtime shutdown",
                        ));
                    }
                    res = self.transport.connect(device_id, timeout_ms) => {
                        res.map_err(BleHostError::from_ble)?
                    }
                };

                let Some(protocol) = detect_trainer_protocol(&chars) else {
                    let _ = self.transport.disconnect(device_id).await;
                    return Err(BleHostError::device(
                        "UNSUPPORTED_TRAINER_PROTOCOL",
                        format!("device '{device_id}' does not expose FTMS or FE-C service"),
                    ));
                };
                let mut caps = CapabilitySummary {
                    protocol: Some(protocol),
                    free_ride: true,
                    ..CapabilitySummary::default()
                };
                let mut min_resistance: Option<i16> = None;
                let mut ftms_features_hex: Option<String> = None;
                let control_point_props = {
                    let cp_uuid = match protocol {
                        DeviceProtocol::Ftms => FTMS_CONTROL_POINT_UUID,
                        DeviceProtocol::Fec => FEC_RX_UUID,
                        _ => "",
                    };
                    chars
                        .iter()
                        .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(cp_uuid))
                        .map(|c| {
                            json!({
                                "write": c.properties.write,
                                "write_without_response": c.properties.write_without_response,
                                "notify": c.properties.notify,
                                "indicate": c.properties.indicate,
                            })
                        })
                };

                match protocol {
                    DeviceProtocol::Ftms => {
                        if let Ok(raw) = self
                            .transport
                            .read_characteristic(device_id, FTMS_FEATURE_UUID)
                            .await
                        {
                            ftms_features_hex = Some(encode_hex_bytes(&raw));
                            if let Ok(feat) = parse_ftms_features(&raw) {
                                caps.erg =
                                    feat.target_setting_features.power_target_setting_supported;
                                caps.sim = feat
                                    .target_setting_features
                                    .indoor_bike_simulation_parameters_supported;
                                caps.supports_simulation = caps.sim;
                                caps.manual = feat
                                    .target_setting_features
                                    .resistance_target_setting_supported;
                            } else {
                                caps.erg = true;
                                caps.sim = true;
                                caps.supports_simulation = true;
                            }
                        } else {
                            caps.erg = true;
                            caps.sim = true;
                            caps.supports_simulation = true;
                        }
                        caps.power_range = Some(
                            self.transport
                                .read_characteristic(device_id, FTMS_SUPPORTED_POWER_RANGE_UUID)
                                .await
                                .ok()
                                .and_then(|b| parse_supported_power_range(&b).ok())
                                .unwrap_or(DEFAULT_FTMS_POWER_RANGE),
                        );
                        if caps.manual
                            && let Ok(raw) = self
                                .transport
                                .read_characteristic(
                                    device_id,
                                    FTMS_SUPPORTED_RESISTANCE_RANGE_UUID,
                                )
                                .await
                            && let Ok(rr) = parse_supported_resistance_range(&raw)
                        {
                            min_resistance = Some(rr.minimum.round() as i16);
                        }

                        // Subscribe to Indoor Bike Data (0x2AD2) and Control Point (0x2AD9, Guard #4 Indicate check).
                        if let Err(err) = self
                            .transport
                            .subscribe(device_id, FTMS_INDOOR_BIKE_DATA_UUID)
                            .await
                        {
                            let _ = self.transport.disconnect(device_id).await;
                            return Err(BleHostError::from_ble(err));
                        }
                        if let Err(err) = self
                            .transport
                            .subscribe(device_id, FTMS_CONTROL_POINT_UUID)
                            .await
                        {
                            let _ = self.transport.disconnect(device_id).await;
                            return Err(BleHostError::from_ble(err));
                        }
                    }
                    DeviceProtocol::Fec => {
                        caps.erg = true;
                        caps.sim = true;
                        caps.supports_simulation = true;
                        caps.manual = true;
                        caps.power_range = Some(FEC_POWER_RANGE);
                        min_resistance = Some(0);
                        if let Err(err) = self.transport.subscribe(device_id, FEC_TX_UUID).await {
                            let _ = self.transport.disconnect(device_id).await;
                            return Err(BleHostError::from_ble(err));
                        }
                    }
                    _ => {
                        let _ = self.transport.disconnect(device_id).await;
                        return Err(BleHostError::device(
                            "UNSUPPORTED_TRAINER_PROTOCOL",
                            format!("device '{device_id}' does not expose FTMS or FE-C service"),
                        ));
                    }
                }

                self.trainer_generation += 1;
                let mut session = TrainerControlSession::new(
                    device_id.to_string(),
                    protocol,
                    self.trainer_generation,
                    self.control_response_timeout_ms,
                );
                session.set_capabilities(TrainerControlCapabilities {
                    supports_erg: caps.erg,
                    supports_sim: caps.sim,
                    supports_manual: caps.manual,
                    power_range: caps.power_range.unwrap_or(DEFAULT_FTMS_POWER_RANGE),
                    minimum_resistance: min_resistance,
                });

                let label = self
                    .discovered
                    .get(device_id)
                    .map(|d| d.label.clone())
                    .unwrap_or_else(|| {
                        format!("BLE {} Trainer", protocol_as_str(protocol).to_uppercase())
                    });

                self.trainer_session = Some(session);
                self.trainer_protocol = Some(protocol);
                self.trainer_id = Some(device_id.to_string());
                self.trainer_label = Some(label.clone());
                self.trainer_capabilities = caps.clone();
                self.trainer_min_resistance = min_resistance;
                self.fec_framer.clear();
                self.had_trainer_connection = true;
                self.trainer_link_connected = true;
                self.explicitly_disconnected_trainer = false;
                self.trainer_disconnect_unconfirmed = false;
                self.invalidate_auto_reconnect_epoch(AttemptCancelReason::SupersededByManual);
                self.reconnect_executor
                    .register_bound_device(DeviceKind::Trainer, device_id);

                runtime_log::info(
                    "cyclekit-napi",
                    "ble.trainer_connected",
                    json!({
                        "label": label,
                        "protocol": protocol_as_str(protocol),
                        "ftms_features_hex": ftms_features_hex,
                        "power_range": caps.power_range,
                        "min_resistance": min_resistance,
                        "capabilities": {
                            "erg": caps.erg,
                            "sim": caps.sim,
                            "manual": caps.manual,
                        },
                        "control_point_props": control_point_props,
                    }),
                );

                Ok(json!({
                    "success": true,
                    "kind": "trainer",
                    "device_id": device_id,
                    "label": label,
                    "protocol": protocol_as_str(protocol),
                    "connection_generation": self.trainer_generation,
                    "capabilities": caps,
                }))
            }
            DeviceKind::HeartRate | DeviceKind::PowerMeter | DeviceKind::CadenceSpeed => {
                // Idempotent guard (`HG-01`): if this exact sensor is already live & subscribed,
                // return Ok cleanly without re-calling `connect_sensor` or failing with BLE_GATT_FAILED.
                if let Some(existing) = self.sensor_session.connected_sensor(kind)
                    && existing.device_id == device_id
                {
                    let label = self
                        .discovered
                        .get(device_id)
                        .map(|d| d.label.clone())
                        .unwrap_or_else(|| format!("BLE {}", kind.as_str()));
                    let gen_out = if kind == DeviceKind::HeartRate {
                        self.hr_generation
                    } else {
                        existing.connection_generation
                    };
                    return Ok(json!({
                        "success": true,
                        "kind": kind.as_str(),
                        "device_id": existing.device_id,
                        "label": label,
                        "protocol": protocol_as_str(existing.protocol),
                        "connection_generation": gen_out,
                        "already_connected": true,
                    }));
                }

                self.explicitly_disconnected_sensors.remove(&kind);
                if let Some(slot) = self.sensor_auto_reconnect.get(&kind) {
                    slot.active_sensor_epoch
                        .fetch_add(1, AtomicOrdering::SeqCst);
                }
                self.invalidate_sensor_auto_reconnect_epoch(
                    kind,
                    AttemptCancelReason::SupersededByManual,
                );
                let _ = self
                    .sensor_reconnect_fsm
                    .cancel(kind, ReconnectStopReason::ExplicitDisconnect);
                let io_lock = self.device_io_lock(device_id);
                let mut cancel_rx = self.cancel_rx.clone();
                let _io_guard = tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "sensor connect cancelled by runtime shutdown",
                        ));
                    }
                    guard = io_lock.lock_owned() => guard,
                };
                let info = tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "sensor connect cancelled by runtime shutdown",
                        ));
                    }
                    res = self
                        .sensor_session
                        .connect_sensor(self.transport.as_ref(), kind, device_id, timeout_ms) => {
                        res.map_err(BleHostError::from_ble)?
                    }
                };
                if kind == DeviceKind::HeartRate {
                    self.had_hr_connection = true;
                    self.hr_generation += 1;
                }
                self.reconnect_executor
                    .register_bound_device(kind, device_id);
                self.sensor_reconnect_fsm
                    .register_bound_device(kind, device_id);
                let label = self
                    .discovered
                    .get(device_id)
                    .map(|d| d.label.clone())
                    .unwrap_or_else(|| format!("BLE {}", kind.as_str()));
                let gen_out = if kind == DeviceKind::HeartRate {
                    self.hr_generation
                } else {
                    info.connection_generation
                };
                Ok(json!({
                    "success": true,
                    "kind": kind.as_str(),
                    "device_id": info.device_id,
                    "label": label,
                    "protocol": protocol_as_str(info.protocol),
                    "connection_generation": gen_out,
                }))
            }
        }
    }

    /// Explicitly disconnects a trainer or auxiliary sensor and cancels any pending reconnects.
    ///
    /// `AUD-01`: NEVER consumes `trainer_id` or clears `trainer_session` before
    /// `transport.disconnect(&tid)` confirms `Ok(())`.
    pub async fn disconnect_device(&mut self, kind: DeviceKind) -> Result<Value, BleHostError> {
        let (proto_before, gen_before) = match kind {
            DeviceKind::Trainer => (
                self.trainer_protocol.map(protocol_as_str),
                Some(self.trainer_generation),
            ),
            DeviceKind::HeartRate => (
                self.sensor_session
                    .connected_sensor(kind)
                    .map(|s| protocol_as_str(s.protocol)),
                Some(self.hr_generation),
            ),
            _ => (
                self.sensor_session
                    .connected_sensor(kind)
                    .map(|s| protocol_as_str(s.protocol)),
                self.sensor_session
                    .connected_sensor(kind)
                    .map(|s| s.connection_generation),
            ),
        };
        let res = self.disconnect_device_inner(kind).await;
        match &res {
            Ok(_) => {
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.disconnect",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": proto_before,
                        "generation": gen_before,
                        "error_code": Value::Null,
                    }),
                );
            }
            Err(err) => {
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.disconnect",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": proto_before,
                        "generation": gen_before,
                        "error_code": err.code,
                    }),
                );
            }
        }
        res
    }

    async fn disconnect_device_inner(&mut self, kind: DeviceKind) -> Result<Value, BleHostError> {
        let _ = self
            .reconnect_executor
            .cancel(kind, ReconnectStopReason::ExplicitDisconnect);
        match kind {
            DeviceKind::Trainer => {
                self.invalidate_auto_reconnect_epoch(AttemptCancelReason::StopAndDisconnect);
                let was_uncertain = self
                    .trainer_session
                    .as_ref()
                    .is_some_and(TrainerControlSession::is_control_uncertain);
                if let Some(tid) = self.trainer_id.clone() {
                    let io_lock = self.device_io_lock(&tid);
                    let _io_guard = tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        io_lock.lock_owned(),
                    )
                    .await
                    .ok();
                    let disc_res = tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        self.transport.disconnect(&tid),
                    )
                    .await;
                    match disc_res {
                        Ok(Ok(())) => {}
                        Ok(Err(err)) => {
                            self.explicitly_disconnected_trainer = false;
                            self.trainer_disconnect_unconfirmed = true;
                            if let Some(ref mut session) = self.trainer_session {
                                session.mark_reconnected_uncertain();
                            }
                            return Err(BleHostError::from_ble(err));
                        }
                        Err(_) => {
                            self.explicitly_disconnected_trainer = false;
                            self.trainer_disconnect_unconfirmed = true;
                            if let Some(ref mut session) = self.trainer_session {
                                session.mark_reconnected_uncertain();
                            }
                            return Err(BleHostError::device(
                                "BLE_TIMEOUT",
                                format!("BLE disconnect timed out for {tid}"),
                            ));
                        }
                    }
                } else if self.trainer_disconnect_unconfirmed {
                    return Err(BleHostError::device(
                        "DISCONNECT_UNCONFIRMED",
                        "previous trainer disconnect did not confirm",
                    ));
                }
                self.trainer_id = None;
                self.trainer_session = None;
                self.trainer_protocol = None;
                self.trainer_label = None;
                self.trainer_link_connected = false;
                self.fec_framer.clear();
                self.trainer_disconnect_unconfirmed = false;
                self.explicitly_disconnected_trainer = !was_uncertain;
                Ok(json!({ "success": true, "kind": "trainer" }))
            }
            _ => {
                self.explicitly_disconnected_sensors.insert(kind);
                self.invalidate_sensor_auto_reconnect_epoch(
                    kind,
                    AttemptCancelReason::StopAndDisconnect,
                );
                let _ = self
                    .sensor_reconnect_fsm
                    .cancel(kind, ReconnectStopReason::ExplicitDisconnect);
                let _ = self.sensor_reconnect_fsm.clear_bound_device(kind);
                let sensor_dev_id = self
                    .sensor_session
                    .connected_sensor(kind)
                    .map(|s| s.device_id.clone());
                let _io_guard = if let Some(ref sid) = sensor_dev_id {
                    tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        self.device_io_lock(sid).lock_owned(),
                    )
                    .await
                    .ok()
                } else {
                    None
                };
                let disc = tokio::time::timeout(
                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                    self.sensor_session
                        .disconnect_sensor(self.transport.as_ref(), kind),
                )
                .await
                .map_err(|_| {
                    BleHostError::device(
                        "BLE_TIMEOUT",
                        format!("BLE sensor disconnect timed out for {}", kind.as_str()),
                    )
                })?;
                let _ = disc.map_err(BleHostError::from_ble)?;
                Ok(json!({ "success": true, "kind": kind.as_str() }))
            }
        }
    }

    fn install_reconnected_trainer_session(&mut self, device_id: &str, proto: DeviceProtocol) {
        self.active_trainer_epoch
            .fetch_add(1, AtomicOrdering::SeqCst);
        self.trainer_generation += 1;
        let mut session = TrainerControlSession::new(
            device_id.to_string(),
            proto,
            self.trainer_generation,
            self.control_response_timeout_ms,
        );
        session.set_capabilities(TrainerControlCapabilities {
            supports_erg: self.trainer_capabilities.erg,
            supports_sim: self.trainer_capabilities.sim,
            supports_manual: self.trainer_capabilities.manual,
            power_range: self
                .trainer_capabilities
                .power_range
                .unwrap_or(DEFAULT_FTMS_POWER_RANGE),
            minimum_resistance: self.trainer_min_resistance,
        });
        // `#11` / `P0-5`: reconnected trainer MUST remain uncertain + recovery_required until explicit recovery!
        session.mark_reconnected_uncertain();
        self.trainer_session = Some(session);
        self.trainer_protocol = Some(proto);
        self.trainer_id = Some(device_id.to_string());
        self.trainer_link_connected = true;
        self.explicitly_disconnected_trainer = false;
        self.trainer_disconnect_unconfirmed = false;
        self.active_attempt_cancel_tx = None;
        self.auto_reconnect_pending_trainer = None;
        self.auto_reconnect_attempt = 0;
        self.auto_reconnect_in_flight = false;
        self.auto_reconnect_deferred_ready = None;
        self.next_auto_reconnect_at = None;
        self.fec_framer.clear();
    }

    async fn finalize_reconnected_trainer(
        &mut self,
        device_id: &str,
        protocol: Option<DeviceProtocol>,
    ) -> Result<DeviceProtocol, BleHostError> {
        let Some(proto) =
            protocol.filter(|p| matches!(p, DeviceProtocol::Ftms | DeviceProtocol::Fec))
        else {
            let _ = tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                self.transport.disconnect(device_id),
            )
            .await;
            return Err(BleHostError::device(
                "UNSUPPORTED_TRAINER_PROTOCOL",
                format!("reconnected device '{device_id}' does not expose FTMS or FE-C service"),
            ));
        };

        // Never swallow subscribe errors on reconnect (`P0-6`): fail closed + disconnect!
        match proto {
            DeviceProtocol::Ftms => {
                if let Err(err) = self
                    .transport
                    .subscribe(device_id, FTMS_INDOOR_BIKE_DATA_UUID)
                    .await
                {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        self.transport.disconnect(device_id),
                    )
                    .await;
                    return Err(BleHostError::from_ble(err));
                }
                if let Err(err) = self
                    .transport
                    .subscribe(device_id, FTMS_CONTROL_POINT_UUID)
                    .await
                {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        self.transport.disconnect(device_id),
                    )
                    .await;
                    return Err(BleHostError::from_ble(err));
                }
            }
            DeviceProtocol::Fec => {
                if let Err(err) = self.transport.subscribe(device_id, FEC_TX_UUID).await {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                        self.transport.disconnect(device_id),
                    )
                    .await;
                    return Err(BleHostError::from_ble(err));
                }
            }
            _ => unreachable!(),
        }

        self.install_reconnected_trainer_session(device_id, proto);
        Ok(proto)
    }

    /// Triggers `#11` manual reconnect targeting ONLY the original bound `device_id`
    /// with ZERO GATT control writes (`write_calls == 0`). Supports trainer AND auxiliary sensors (`P1-3`).
    pub async fn reconnect_device(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
    ) -> Result<Value, BleHostError> {
        let res = self.reconnect_device_inner(kind, device_id).await;
        match &res {
            Ok(val) => {
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.reconnect_manual",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": val.get("protocol").and_then(Value::as_str),
                        "generation": val.get("connection_generation").and_then(Value::as_u64),
                        "error_code": Value::Null,
                    }),
                );
            }
            Err(err) => {
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.reconnect_manual",
                    json!({
                        "kind": kind.as_str(),
                        "protocol": Value::Null,
                        "generation": Value::Null,
                        "error_code": err.code,
                    }),
                );
            }
        }
        res
    }

    async fn reconnect_device_inner(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
    ) -> Result<Value, BleHostError> {
        if self.is_cancelled() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "reconnect cancelled by runtime shutdown",
            ));
        }
        let _io_guard = if kind == DeviceKind::Trainer {
            let matches_bound = self
                .reconnect_executor
                .status(DeviceKind::Trainer)
                .is_some_and(|s| s.bound_device_id == device_id);
            if matches_bound {
                let was_auto_in_flight = self.auto_reconnect_in_flight;
                // Supersede any in-flight `#11` auto-reconnect attempt and wait for per-device
                // I/O ownership so an old cleanup `disconnect` ALWAYS finishes BEFORE the fresh
                // manual connection starts (`R2-03`, `R3-01`, `R3-02`).
                self.active_trainer_epoch
                    .fetch_add(1, AtomicOrdering::SeqCst);
                self.invalidate_auto_reconnect_epoch(AttemptCancelReason::SupersededByManual);
                if was_auto_in_flight {
                    let _ = self
                        .reconnect_executor
                        .cancel(DeviceKind::Trainer, ReconnectStopReason::ExplicitDisconnect);
                }
                let io_lock = self.device_io_lock(device_id);
                let mut cancel_rx = self.cancel_rx.clone();
                let guard = tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "reconnect cancelled by runtime shutdown",
                        ));
                    }
                    guard = io_lock.lock_owned() => guard,
                };
                Some(guard)
            } else {
                None
            }
        } else {
            self.explicitly_disconnected_sensors.remove(&kind);
            if let Some(slot) = self.sensor_auto_reconnect.get(&kind) {
                slot.active_sensor_epoch
                    .fetch_add(1, AtomicOrdering::SeqCst);
            }
            self.invalidate_sensor_auto_reconnect_epoch(
                kind,
                AttemptCancelReason::SupersededByManual,
            );
            let _ = self
                .sensor_reconnect_fsm
                .cancel(kind, ReconnectStopReason::ExplicitDisconnect);
            let io_lock = self.device_io_lock(device_id);
            let mut cancel_rx = self.cancel_rx.clone();
            let guard = tokio::select! {
                _ = wait_cancelled(&mut cancel_rx) => {
                    return Err(BleHostError::device(
                        "SHUTDOWN_CANCELLED",
                        "reconnect cancelled by runtime shutdown",
                    ));
                }
                guard = io_lock.lock_owned() => guard,
            };
            Some(guard)
        };
        let now_ms = self.now_mono_ms();
        let mut cancel_rx = self.cancel_rx.clone();
        let outcome = tokio::select! {
            _ = wait_cancelled(&mut cancel_rx) => {
                let _ = self.reconnect_executor.cancel(kind, ReconnectStopReason::Shutdown);
                return Err(BleHostError::device(
                    "SHUTDOWN_CANCELLED",
                    "reconnect cancelled by runtime shutdown",
                ));
            }
            res = self.reconnect_executor.run_manual_reconnect(kind, device_id, now_ms) => {
                res.map_err(|err| BleHostError::device(err.code(), err.to_string()))?
            }
        };

        match outcome {
            BleReconnectOutcome::Reconnected {
                device_kind,
                device_id,
                protocol,
                effects,
                control_writes_performed,
                ..
            } => {
                debug_assert_eq!(control_writes_performed, 0);
                if device_kind == DeviceKind::Trainer {
                    let proto = self
                        .finalize_reconnected_trainer(&device_id, protocol)
                        .await?;
                    let label = self.trainer_label.clone().unwrap_or_else(|| {
                        format!("BLE {} Trainer", protocol_as_str(proto).to_uppercase())
                    });
                    Ok(json!({
                        "success": true,
                        "kind": device_kind.as_str(),
                        "device_id": device_id,
                        "label": label,
                        "protocol": protocol_as_str(proto),
                        "connection_generation": self.trainer_generation,
                        "capabilities": self.trainer_capabilities,
                        "recovery_required": true,
                        "control_uncertain": true,
                        "control_writes_performed": control_writes_performed,
                        "effects": effects,
                    }))
                } else {
                    // Clear any stale slot in `SensorSession` (without issuing a BLE disconnect)
                    // before re-establishing sensor subscriptions via `SensorSession` (ZERO GATT writes, `P1-3`).
                    if self.sensor_session.connected_sensor(device_kind).is_some() {
                        let _ = self.sensor_session.handle_transport_event(
                            &TransportEvent::Disconnected {
                                device_id: device_id.clone(),
                                reason: "reconnect_rebind".to_string(),
                            },
                        );
                    }
                    let info = self
                        .sensor_session
                        .connect_sensor(self.transport.as_ref(), device_kind, &device_id, 5_000)
                        .await
                        .map_err(BleHostError::from_ble)?;
                    if device_kind == DeviceKind::HeartRate {
                        self.hr_generation += 1;
                    }
                    self.sensor_reconnect_fsm
                        .register_bound_device(device_kind, &device_id);
                    let label = self
                        .discovered
                        .get(&device_id)
                        .map(|d| d.label.clone())
                        .unwrap_or_else(|| format!("BLE {}", device_kind.as_str()));
                    let gen_out = if device_kind == DeviceKind::HeartRate {
                        self.hr_generation
                    } else {
                        info.connection_generation
                    };
                    Ok(json!({
                        "success": true,
                        "kind": device_kind.as_str(),
                        "device_id": info.device_id,
                        "label": label,
                        "protocol": protocol_as_str(info.protocol),
                        "connection_generation": gen_out,
                        "recovery_required": false,
                        "control_writes_performed": control_writes_performed,
                        "effects": effects,
                    }))
                }
            }
            BleReconnectOutcome::DeferredForScan => Err(BleHostError::device(
                "RECONNECT_DEFERRED_FOR_SCAN",
                "reconnect deferred while Bluetooth discovery scan is active",
            )),
            BleReconnectOutcome::AttemptFailed { error, .. } => {
                Err(BleHostError::device("RECONNECT_FAILED", error))
            }
            BleReconnectOutcome::Exhausted { attempts, .. } => Err(BleHostError::device(
                "RECONNECT_EXHAUSTED",
                format!("reconnect exhausted after {attempts} attempts"),
            )),
            BleReconnectOutcome::Cancelled => Err(BleHostError::device(
                "RECONNECT_CANCELLED",
                "reconnect cancelled",
            )),
        }
    }

    /// Synchronously transitions `ReconnectStateMachine` via `on_retry_timer_fired` (`AUD-04`)
    /// and returns a standalone `(Arc<T>, PreparedAutoReconnectAttempt, watch::Receiver<AttemptCancelReason>)`
    /// so all slow BLE connect + subscribe + cleanup I/O executes on a background task without
    /// blocking `tick_loop` (`AUD-05`, `R2-03`, `R2-04`).
    pub fn prepare_due_auto_reconnect(
        &mut self,
    ) -> Option<(
        Arc<T>,
        PreparedAutoReconnectAttempt,
        watch::Receiver<AttemptCancelReason>,
    )> {
        if self.is_cancelled() || !self.activity_active || self.auto_reconnect_in_flight {
            return None;
        }
        if let Some(mut ready) = self.auto_reconnect_deferred_ready.take() {
            if ready.attempt_epoch != self.reconnect_epoch {
                return None;
            }
            let (cancel_tx, cancel_rx) = watch::channel(AttemptCancelReason::None);
            self.active_attempt_cancel_tx = Some(cancel_tx);
            self.auto_reconnect_in_flight = true;
            self.next_auto_reconnect_at = None;
            ready.base_trainer_generation = self.trainer_generation;
            ready.base_active_trainer_epoch =
                self.active_trainer_epoch.load(AtomicOrdering::SeqCst);
            ready.device_io_lock = self.device_io_lock(&ready.device_id);
            return Some((Arc::clone(&self.transport), ready, cancel_rx));
        }
        let _target_id = self.auto_reconnect_pending_trainer.as_ref()?;
        if let Some(next_at) = self.next_auto_reconnect_at
            && Instant::now() < next_at
        {
            return None;
        }
        let now_ms = self.now_mono_ms();
        let effects = self
            .reconnect_executor
            .fsm_mut()
            .on_retry_timer_fired(DeviceKind::Trainer, now_ms);
        for eff in effects {
            if let ReconnectEffect::AttemptReconnect {
                device_kind: DeviceKind::Trainer,
                device_id,
                attempt,
                timeout_ms,
                ..
            } = eff
            {
                let (cancel_tx, cancel_rx) = watch::channel(AttemptCancelReason::None);
                let io_lock = self.device_io_lock(&device_id);
                let base_active_trainer_epoch =
                    self.active_trainer_epoch.load(AtomicOrdering::SeqCst);
                self.active_attempt_cancel_tx = Some(cancel_tx);
                self.auto_reconnect_in_flight = true;
                self.auto_reconnect_attempt = attempt;
                self.next_auto_reconnect_at = None;
                return Some((
                    Arc::clone(&self.transport),
                    PreparedAutoReconnectAttempt {
                        device_id,
                        attempt,
                        timeout_ms,
                        started_mono_ms: now_ms,
                        attempt_epoch: self.reconnect_epoch,
                        base_trainer_generation: self.trainer_generation,
                        base_active_trainer_epoch,
                        device_io_lock: io_lock,
                    },
                    cancel_rx,
                ));
            }
        }
        match self
            .reconnect_executor
            .fsm()
            .status(DeviceKind::Trainer)
            .map(|s| s.phase)
        {
            Some(ReconnectPhase::DeferredForScan) => {
                self.next_auto_reconnect_at = Some(Instant::now() + Duration::from_millis(250));
            }
            Some(ReconnectPhase::WaitingBackoff) => {
                self.next_auto_reconnect_at = Some(Instant::now() + Duration::from_millis(50));
            }
            _ => {
                self.auto_reconnect_pending_trainer = None;
                self.auto_reconnect_attempt = 0;
                self.next_auto_reconnect_at = None;
            }
        }
        None
    }

    /// Synchronously feeds the outcome of [`run_auto_reconnect_io`] back into `ReconnectStateMachine`
    /// (`on_attempt_succeeded` / `on_attempt_failed`) with ZERO BLE I/O or `.await` so `tick_loop`
    /// and `ble_slot` can never be stalled (`AUD-04`, `AUD-05`, `R2-03`, `R2-04`).
    pub fn complete_auto_reconnect_attempt(
        &mut self,
        req: PreparedAutoReconnectAttempt,
        io_result: AutoReconnectIoResult,
    ) -> Option<BleEngineEvent> {
        let is_current_epoch = req.attempt_epoch == self.reconnect_epoch;
        if is_current_epoch {
            self.auto_reconnect_in_flight = false;
            self.active_attempt_cancel_tx = None;
        }

        if !is_current_epoch || !self.activity_active || self.is_cancelled() {
            // Stale completion after activity end, explicit disconnect, manual reconnect/connect,
            // or shutdown (`R2-03`, `R3-02`): NEVER resurrect trainer state or clobber a newer epoch.
            // Acquire `device_io_lock` AND re-verify `active_trainer_epoch` before disconnecting
            // so a detached stale cleanup can NEVER sever a newer healthy manual connection!
            if let AutoReconnectIoResult::Connected { device_id, .. } = io_result {
                let superseded_by_manual = self.last_reconnect_cancel_reason
                    == AttemptCancelReason::SupersededByManual
                    || self.trainer_generation != req.base_trainer_generation
                    || self.active_trainer_epoch.load(AtomicOrdering::SeqCst)
                        != req.base_active_trainer_epoch;
                if !superseded_by_manual {
                    let transport = Arc::clone(&self.transport);
                    let io_lock = Arc::clone(&req.device_io_lock);
                    let active_epoch = Arc::clone(&self.active_trainer_epoch);
                    let base_epoch = req.base_active_trainer_epoch;
                    tokio::spawn(async move {
                        let _io_guard = io_lock.lock().await;
                        if active_epoch.load(AtomicOrdering::SeqCst) != base_epoch {
                            return;
                        }
                        bounded_disconnect_device(&transport, &device_id).await;
                    });
                }
            }
            runtime_log::info(
                "cyclekit-napi",
                "ble.reconnect_auto_outcome",
                json!({
                    "kind": "trainer",
                    "outcome": "stale_ignored",
                    "attempt": req.attempt,
                    "protocol": Value::Null,
                    "generation": self.trainer_generation,
                    "error_code": Value::Null,
                }),
            );
            return None;
        }

        let now_ms = self.now_mono_ms().max(req.started_mono_ms);

        match io_result {
            AutoReconnectIoResult::Connected {
                device_id,
                protocol,
            } => {
                if let Err(err) = self
                    .reconnect_executor
                    .fsm_mut()
                    .on_attempt_succeeded(DeviceKind::Trainer, &device_id)
                {
                    let transport = Arc::clone(&self.transport);
                    let io_lock = Arc::clone(&req.device_io_lock);
                    let active_epoch = Arc::clone(&self.active_trainer_epoch);
                    let base_epoch = req.base_active_trainer_epoch;
                    tokio::spawn(async move {
                        let _io_guard = io_lock.lock().await;
                        if active_epoch.load(AtomicOrdering::SeqCst) != base_epoch {
                            return;
                        }
                        bounded_disconnect_device(&transport, &device_id).await;
                    });
                    self.auto_reconnect_pending_trainer = None;
                    self.auto_reconnect_attempt = 0;
                    self.next_auto_reconnect_at = None;
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.reconnect_auto_outcome",
                        json!({
                            "kind": "trainer",
                            "outcome": "rejected",
                            "attempt": req.attempt,
                            "protocol": protocol_as_str(protocol),
                            "generation": self.trainer_generation,
                            "error_code": err.code(),
                        }),
                    );
                    return None;
                }
                self.install_reconnected_trainer_session(&device_id, protocol);
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.reconnect_auto_outcome",
                    json!({
                        "kind": "trainer",
                        "outcome": "connected",
                        "attempt": req.attempt,
                        "protocol": protocol_as_str(protocol),
                        "generation": self.trainer_generation,
                        "error_code": Value::Null,
                    }),
                );
                let label = self.trainer_label.clone().unwrap_or_else(|| {
                    format!("BLE {} Trainer", protocol_as_str(protocol).to_uppercase())
                });
                Some(BleEngineEvent::AutoReconnected {
                    kind: DeviceKind::Trainer,
                    device_id,
                    label,
                    capabilities: Some(self.trainer_capabilities.clone()),
                })
            }
            AutoReconnectIoResult::Failed { error } => {
                let next_effects = self
                    .reconnect_executor
                    .fsm_mut()
                    .on_attempt_failed(DeviceKind::Trainer, now_ms);
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.reconnect_auto_outcome",
                    json!({
                        "kind": "trainer",
                        "outcome": "failed",
                        "attempt": req.attempt,
                        "protocol": self.trainer_protocol.map(protocol_as_str),
                        "generation": self.trainer_generation,
                        "error_code": if error.starts_with("reconnect_timeout") {
                            "RECONNECT_TIMEOUT"
                        } else {
                            "RECONNECT_FAILED"
                        },
                    }),
                );
                self.schedule_next_auto_reconnect_from_effects(next_effects);
                None
            }
            AutoReconnectIoResult::Cancelled => {
                let _ = self
                    .reconnect_executor
                    .cancel(DeviceKind::Trainer, ReconnectStopReason::Shutdown);
                self.auto_reconnect_pending_trainer = None;
                self.auto_reconnect_attempt = 0;
                self.auto_reconnect_deferred_ready = None;
                self.next_auto_reconnect_at = None;
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.reconnect_auto_outcome",
                    json!({
                        "kind": "trainer",
                        "outcome": "cancelled",
                        "attempt": req.attempt,
                        "protocol": self.trainer_protocol.map(protocol_as_str),
                        "generation": self.trainer_generation,
                        "error_code": "RECONNECT_CANCELLED",
                    }),
                );
                None
            }
        }
    }

    fn schedule_next_auto_reconnect_from_effects(&mut self, effects: Vec<ReconnectEffect>) {
        if let Some((device_id, next_attempt, delay_ms)) = effects.iter().find_map(|eff| {
            if let ReconnectEffect::ScheduleRetryTimer {
                device_kind: DeviceKind::Trainer,
                device_id,
                attempt,
                delay_ms,
            } = eff
            {
                Some((device_id.clone(), *attempt, *delay_ms))
            } else {
                None
            }
        }) {
            self.auto_reconnect_pending_trainer = Some(device_id);
            self.auto_reconnect_attempt = next_attempt;
            self.next_auto_reconnect_at = Some(Instant::now() + Duration::from_millis(delay_ms));
            runtime_log::info(
                "cyclekit-napi",
                "ble.reconnect_auto_scheduled",
                json!({
                    "kind": "trainer",
                    "attempt": next_attempt,
                    "delay_ms": delay_ms,
                }),
            );
            return;
        }
        if self
            .reconnect_executor
            .fsm()
            .status(DeviceKind::Trainer)
            .is_some_and(|s| s.phase == ReconnectPhase::DeferredForScan)
        {
            self.next_auto_reconnect_at = Some(Instant::now() + Duration::from_millis(250));
            return;
        }
        self.auto_reconnect_pending_trainer = None;
        self.auto_reconnect_attempt = 0;
        self.next_auto_reconnect_at = None;
    }

    /// Convenience single-step auto-reconnect driver (used by unit tests directly on `BleRuntimeHost`).
    pub async fn poll_auto_reconnect(&mut self) -> Option<BleEngineEvent> {
        let (transport, req, attempt_cancel_rx) = self.prepare_due_auto_reconnect()?;
        let cancel_rx = self.cancel_rx.clone();
        let io_res =
            run_auto_reconnect_io(transport, req.clone(), cancel_rx, attempt_cancel_rx).await;
        self.complete_auto_reconnect_attempt(req, io_res)
    }

    /// Synchronously prepares all due auxiliary sensor (`HeartRate` / `PowerMeter` / `CadenceSpeed`)
    /// auto-reconnect attempts so their BLE I/O runs completely off `tick_loop` without touching
    /// trainer control. Works both during active rides and while connected idle.
    pub fn prepare_due_sensor_auto_reconnects(
        &mut self,
    ) -> Vec<(
        Arc<T>,
        PreparedSensorAutoReconnectAttempt,
        watch::Receiver<AttemptCancelReason>,
    )> {
        if self.is_cancelled() {
            return Vec::new();
        }
        let mut prepared = Vec::new();
        let now = Instant::now();
        let now_ms = self.now_mono_ms();

        for kind in [
            DeviceKind::HeartRate,
            DeviceKind::PowerMeter,
            DeviceKind::CadenceSpeed,
        ] {
            let (has_deferred, has_pending, due) = match self.sensor_auto_reconnect.get(&kind) {
                Some(slot) if !slot.in_flight => (
                    slot.deferred_ready.is_some(),
                    slot.pending_device_id.is_some(),
                    slot.next_retry_at.is_none_or(|next_at| now >= next_at),
                ),
                _ => continue,
            };

            if has_deferred {
                let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) else {
                    continue;
                };
                if let Some(mut ready) = slot.deferred_ready.take() {
                    if ready.attempt_epoch != slot.reconnect_epoch {
                        continue;
                    }
                    let dev_id = ready.device_id.clone();
                    let base_epoch = slot.active_sensor_epoch.load(AtomicOrdering::SeqCst);
                    let (cancel_tx, cancel_rx) = watch::channel(AttemptCancelReason::None);
                    slot.active_cancel_tx = Some(cancel_tx);
                    slot.in_flight = true;
                    slot.next_retry_at = None;
                    ready.base_active_sensor_epoch = base_epoch;
                    ready.device_io_lock = self.device_io_lock(&dev_id);
                    prepared.push((Arc::clone(&self.transport), ready, cancel_rx));
                }
                continue;
            }

            if !has_pending || !due {
                continue;
            }

            let effects = self
                .sensor_reconnect_fsm
                .on_retry_timer_fired(kind, now_ms);
            let mut dispatched = false;
            for eff in effects {
                if let ReconnectEffect::AttemptReconnect {
                    device_kind,
                    device_id,
                    attempt,
                    timeout_ms,
                    ..
                } = eff
                    && device_kind == kind
                {
                    let io_lock = self.device_io_lock(&device_id);
                    let slot = self.sensor_auto_reconnect.entry(kind).or_default();
                    let (cancel_tx, cancel_rx) = watch::channel(AttemptCancelReason::None);
                    let base_active_sensor_epoch =
                        slot.active_sensor_epoch.load(AtomicOrdering::SeqCst);
                    let attempt_epoch = slot.reconnect_epoch;
                    slot.active_cancel_tx = Some(cancel_tx);
                    slot.in_flight = true;
                    slot.attempt = attempt;
                    slot.next_retry_at = None;
                    prepared.push((
                        Arc::clone(&self.transport),
                        PreparedSensorAutoReconnectAttempt {
                            kind,
                            device_id,
                            attempt,
                            timeout_ms,
                            started_mono_ms: now_ms,
                            attempt_epoch,
                            base_active_sensor_epoch,
                            device_io_lock: io_lock,
                        },
                        cancel_rx,
                    ));
                    dispatched = true;
                    break;
                }
            }
            if !dispatched {
                let phase = self.sensor_reconnect_fsm.status(kind).map(|s| s.phase);
                if let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) {
                    match phase {
                        Some(ReconnectPhase::DeferredForScan) => {
                            slot.next_retry_at = Some(Instant::now() + Duration::from_millis(250));
                        }
                        Some(ReconnectPhase::WaitingBackoff) => {
                            slot.next_retry_at = Some(Instant::now() + Duration::from_millis(50));
                        }
                        _ => {
                            slot.pending_device_id = None;
                            slot.attempt = 0;
                            slot.next_retry_at = None;
                        }
                    }
                }
            }
        }
        prepared
    }

    /// Synchronously applies the terminal result of [`run_sensor_auto_reconnect_io`] back into
    /// `SensorSession` + `sensor_reconnect_fsm` with ZERO BLE I/O or `.await`.
    pub fn complete_sensor_auto_reconnect_attempt(
        &mut self,
        req: PreparedSensorAutoReconnectAttempt,
        io_result: SensorAutoReconnectIoResult,
    ) -> Option<BleEngineEvent> {
        let kind = req.kind;
        let (is_current_epoch, last_cancel_reason, active_sensor_epoch) = {
            let slot = self.sensor_auto_reconnect.entry(kind).or_default();
            let current = req.attempt_epoch == slot.reconnect_epoch;
            if current {
                slot.in_flight = false;
                slot.active_cancel_tx = None;
            }
            (
                current,
                slot.last_cancel_reason,
                Arc::clone(&slot.active_sensor_epoch),
            )
        };

        if !is_current_epoch
            || self.is_cancelled()
            || self.explicitly_disconnected_sensors.contains(&kind)
        {
            if let SensorAutoReconnectIoResult::Connected { device_id, .. } = io_result {
                let superseded_by_manual = last_cancel_reason
                    == AttemptCancelReason::SupersededByManual
                    || active_sensor_epoch.load(AtomicOrdering::SeqCst)
                        != req.base_active_sensor_epoch;
                if !superseded_by_manual {
                    let transport = Arc::clone(&self.transport);
                    let io_lock = Arc::clone(&req.device_io_lock);
                    let base_epoch = req.base_active_sensor_epoch;
                    tokio::spawn(async move {
                        let _io_guard = io_lock.lock().await;
                        if active_sensor_epoch.load(AtomicOrdering::SeqCst) != base_epoch {
                            return;
                        }
                        bounded_disconnect_device(&transport, &device_id).await;
                    });
                }
            }
            runtime_log::info(
                "cyclekit-napi",
                "ble.sensor_reconnect_result",
                json!({
                    "kind": kind.as_str(),
                    "attempt": req.attempt,
                    "success": false,
                    "error_code": "STALE_IGNORED",
                    "exhausted": false,
                }),
            );
            return None;
        }

        let now_ms = self.now_mono_ms().max(req.started_mono_ms);

        match io_result {
            SensorAutoReconnectIoResult::Connected {
                device_id,
                cps_features,
                csc_features,
                ..
            } => {
                if let Err(err) = self
                    .sensor_reconnect_fsm
                    .on_attempt_succeeded(kind, &device_id)
                {
                    let transport = Arc::clone(&self.transport);
                    let io_lock = Arc::clone(&req.device_io_lock);
                    let base_epoch = req.base_active_sensor_epoch;
                    tokio::spawn(async move {
                        let _io_guard = io_lock.lock().await;
                        if active_sensor_epoch.load(AtomicOrdering::SeqCst) != base_epoch {
                            return;
                        }
                        bounded_disconnect_device(&transport, &device_id).await;
                    });
                    if let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) {
                        slot.pending_device_id = None;
                        slot.attempt = 0;
                        slot.next_retry_at = None;
                    }
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.sensor_reconnect_result",
                        json!({
                            "kind": kind.as_str(),
                            "attempt": req.attempt,
                            "success": false,
                            "error_code": err.code(),
                            "exhausted": false,
                        }),
                    );
                    return None;
                }

                if let Err(err) = self.sensor_session.install_reconnected_sensor(
                    kind,
                    &device_id,
                    cps_features,
                    csc_features,
                ) {
                    let mapped = BleHostError::from_ble(err);
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.sensor_reconnect_result",
                        json!({
                            "kind": kind.as_str(),
                            "attempt": req.attempt,
                            "success": false,
                            "error_code": mapped.code,
                            "exhausted": false,
                        }),
                    );
                    return None;
                }

                if kind == DeviceKind::HeartRate {
                    self.hr_generation += 1;
                }
                if let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) {
                    slot.active_sensor_epoch
                        .fetch_add(1, AtomicOrdering::SeqCst);
                    slot.pending_device_id = None;
                    slot.attempt = 0;
                    slot.deferred_ready = None;
                    slot.next_retry_at = None;
                }
                self.reconnect_executor
                    .register_bound_device(kind, &device_id);
                self.sensor_reconnect_fsm
                    .register_bound_device(kind, &device_id);

                runtime_log::info(
                    "cyclekit-napi",
                    "ble.sensor_reconnect_result",
                    json!({
                        "kind": kind.as_str(),
                        "attempt": req.attempt,
                        "success": true,
                        "error_code": Value::Null,
                        "exhausted": false,
                    }),
                );

                let label = self
                    .discovered
                    .get(&device_id)
                    .map(|d| d.label.clone())
                    .unwrap_or_else(|| format!("BLE {}", kind.as_str()));
                Some(BleEngineEvent::AutoReconnected {
                    kind,
                    device_id,
                    label,
                    capabilities: None,
                })
            }
            SensorAutoReconnectIoResult::Failed { error_code, .. } => {
                let next_effects = self.sensor_reconnect_fsm.on_attempt_failed(kind, now_ms);
                let exhausted = next_effects
                    .iter()
                    .any(|e| matches!(e, ReconnectEffect::ReconnectExhausted { .. }));
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.sensor_reconnect_result",
                    json!({
                        "kind": kind.as_str(),
                        "attempt": req.attempt,
                        "success": false,
                        "error_code": error_code,
                        "exhausted": exhausted,
                    }),
                );
                self.schedule_next_sensor_auto_reconnect_from_effects(kind, next_effects);
                None
            }
            SensorAutoReconnectIoResult::Cancelled => {
                let _ = self
                    .sensor_reconnect_fsm
                    .cancel(kind, ReconnectStopReason::Shutdown);
                if let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) {
                    slot.pending_device_id = None;
                    slot.attempt = 0;
                    slot.deferred_ready = None;
                    slot.next_retry_at = None;
                }
                runtime_log::info(
                    "cyclekit-napi",
                    "ble.sensor_reconnect_result",
                    json!({
                        "kind": kind.as_str(),
                        "attempt": req.attempt,
                        "success": false,
                        "error_code": "RECONNECT_CANCELLED",
                        "exhausted": false,
                    }),
                );
                None
            }
        }
    }

    fn schedule_next_sensor_auto_reconnect_from_effects(
        &mut self,
        kind: DeviceKind,
        effects: Vec<ReconnectEffect>,
    ) {
        if let Some((device_id, next_attempt, delay_ms)) = effects.iter().find_map(|eff| {
            if let ReconnectEffect::ScheduleRetryTimer {
                device_kind,
                device_id,
                attempt,
                delay_ms,
            } = eff
                && *device_kind == kind
            {
                Some((device_id.clone(), *attempt, *delay_ms))
            } else {
                None
            }
        }) {
            let slot = self.sensor_auto_reconnect.entry(kind).or_default();
            slot.pending_device_id = Some(device_id);
            slot.attempt = next_attempt;
            slot.next_retry_at = Some(Instant::now() + Duration::from_millis(delay_ms));
            runtime_log::info(
                "cyclekit-napi",
                "ble.sensor_reconnect_scheduled",
                json!({
                    "kind": kind.as_str(),
                    "attempt": next_attempt,
                    "delay_ms": delay_ms,
                    "activity_active": self.activity_active,
                }),
            );
            return;
        }
        if self
            .sensor_reconnect_fsm
            .status(kind)
            .is_some_and(|s| s.phase == ReconnectPhase::DeferredForScan)
        {
            let slot = self.sensor_auto_reconnect.entry(kind).or_default();
            slot.next_retry_at = Some(Instant::now() + Duration::from_millis(250));
            return;
        }
        if let Some(slot) = self.sensor_auto_reconnect.get_mut(&kind) {
            slot.pending_device_id = None;
            slot.attempt = 0;
            slot.next_retry_at = None;
        }
    }

    /// Convenience single-step auxiliary sensor auto-reconnect driver (used by unit tests directly on `BleRuntimeHost`).
    pub async fn poll_sensor_auto_reconnects(&mut self) -> Vec<BleEngineEvent> {
        let prepared = self.prepare_due_sensor_auto_reconnects();
        let mut out = Vec::new();
        for (transport, req, attempt_cancel_rx) in prepared {
            let cancel_rx = self.cancel_rx.clone();
            let io_res =
                run_sensor_auto_reconnect_io(transport, req.clone(), cancel_rx, attempt_cancel_rx)
                    .await;
            if let Some(ev) = self.complete_sensor_auto_reconnect_attempt(req, io_res) {
                out.push(ev);
            }
        }
        out
    }

    /// Executes a trainer control operation decoupled from `&mut CycleKitCoreEngine` (`P0-1`, `P0-3`, `P1-7`).
    pub async fn execute_trainer_control_decoupled(
        &mut self,
        op: BleTrainerControlOp,
        honor_cancel: bool,
    ) -> Result<BleControlSettlement, BleHostError> {
        let cmd_started = Instant::now();
        if honor_cancel && self.is_cancelled() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "trainer control cancelled by runtime shutdown",
            ));
        }

        // Enforce safety contract ERG watts cap & SIM grade bounds (`P1-7`), and snap ERG
        // targets to the trainer's advertised `0x2AD8` power increment without exceeding safety cap.
        let op = match op {
            BleTrainerControlOp::SetErg { watts } => {
                if watts < 0 || watts > self.safety_limits.max_erg_watts {
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.control_command",
                        json!({
                            "command": "set_erg",
                            "target_watts": watts,
                            "max_erg_watts": self.safety_limits.max_erg_watts,
                            "error_code": "ERG_CAP_EXCEEDED",
                        }),
                    );
                    return Err(BleHostError::device(
                        "ERG_CAP_EXCEEDED",
                        format!(
                            "requested ERG target {watts}W exceeds BLE safety cap (0..={}W)",
                            self.safety_limits.max_erg_watts
                        ),
                    ));
                }
                let effective_watts = if let Some(ref session) = self.trainer_session {
                    let pr = session.capabilities().power_range;
                    if pr.is_valid() {
                        let mut snapped = snap_target_power_to_range(watts, &pr)
                            .map_err(|e| BleHostError::device(e.code(), e.to_string()))?;
                        if snapped > self.safety_limits.max_erg_watts {
                            let max_cap = f64::from(self.safety_limits.max_erg_watts);
                            let capped_steps = ((max_cap - pr.minimum) / pr.increment).floor();
                            if capped_steps >= 0.0 {
                                snapped = (pr.minimum + capped_steps * pr.increment).round() as i32;
                            }
                        }
                        snapped
                    } else {
                        watts
                    }
                } else {
                    watts
                };
                BleTrainerControlOp::SetErg {
                    watts: effective_watts,
                }
            }
            BleTrainerControlOp::SetSim {
                wind_mps,
                grade_percent,
                crr,
                cw,
            } => {
                if !grade_percent.is_finite() {
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.control_command",
                        json!({
                            "command": "set_sim",
                            "error_code": "INVALID_SIM_GRADE",
                        }),
                    );
                    return Err(BleHostError::device(
                        "INVALID_SIM_GRADE",
                        "SIM grade_percent must be finite",
                    ));
                }
                let clamped_grade = grade_percent.clamp(
                    self.safety_limits.min_sim_grade_percent,
                    self.safety_limits.max_sim_grade_percent,
                );
                BleTrainerControlOp::SetSim {
                    wind_mps,
                    grade_percent: clamped_grade,
                    crr,
                    cw,
                }
            }
            other => other,
        };

        let (cmd_name, target_watts, grade, resistance, release_budget_opt) = match &op {
            BleTrainerControlOp::RequestControl => ("request_control", None, None, None, None),
            BleTrainerControlOp::SetErg { watts } => ("set_erg", Some(*watts), None, None, None),
            BleTrainerControlOp::SetSim { grade_percent, .. } => {
                ("set_sim", None, Some(*grade_percent), None, None)
            }
            BleTrainerControlOp::SetManual { level } => {
                ("set_manual", None, None, Some(*level), None)
            }
            BleTrainerControlOp::Release {
                remaining_budget_ms,
                ..
            } => ("release", None, None, None, *remaining_budget_ms),
        };
        runtime_log::info(
            "cyclekit-napi",
            "ble.control_command",
            json!({
                "command": cmd_name,
                "target_watts": target_watts,
                "grade": grade,
                "resistance": resistance,
                "remaining_budget_ms": release_budget_opt,
            }),
        );

        let op_deadline = match op {
            BleTrainerControlOp::Release {
                remaining_budget_ms: Some(b),
                ..
            } => Some(Instant::now() + Duration::from_millis(b.max(50))),
            _ => None,
        };

        let needs_acquire = matches!(
            op,
            BleTrainerControlOp::SetErg { .. }
                | BleTrainerControlOp::SetSim { .. }
                | BleTrainerControlOp::SetManual { .. }
        ) && self
            .trainer_session
            .as_ref()
            .is_some_and(|s| !s.is_control_acquired());

        if needs_acquire {
            let acq_effects = self
                .trainer_session
                .as_mut()
                .ok_or_else(|| {
                    BleHostError::device("TRAINER_NOT_CONNECTED", "trainer not connected")
                })?
                .request_control()
                .map_err(|e| BleHostError::device(e.code(), e.to_string()))?;
            let acq_res = self
                .drive_control_effects_buffered(acq_effects, false, op_deadline, honor_cancel)
                .await?;
            if acq_res.outcome != ControlCommandOutcome::Confirmed {
                let (control_uncertain, ambiguous_opcodes_count) = self.control_session_log_flags();
                runtime_log::warn(
                    "cyclekit-napi",
                    "ble.control_settled",
                    json!({
                        "command": "request_control",
                        "outcome": control_outcome_as_str(acq_res.outcome),
                        "result_code": acq_res.result_code,
                        "elapsed_ms": cmd_started.elapsed().as_millis() as u64,
                        "control_uncertain": control_uncertain,
                        "ambiguous_opcodes_count": ambiguous_opcodes_count,
                    }),
                );
                return Ok(acq_res);
            }
        }

        // Strict FTMS 1.0 trainers (e.g. Magene T100/T200/T300/T600) stay in `Stopped` state
        // after connect or `Stop (0x08)` until `StartOrResume (0x07)` is sent. Treat
        // `NOT_SUPPORTED (0x02)`, `OPERATION_FAILED (0x04)` (already started), or silent timeout
        // on `0x07` as non-fatal compatibility so ERG/SIM/Manual still proceeds cleanly.
        let needs_ftms_start = matches!(
            op,
            BleTrainerControlOp::SetErg { .. }
                | BleTrainerControlOp::SetSim { .. }
                | BleTrainerControlOp::SetManual { .. }
        ) && self.trainer_protocol == Some(DeviceProtocol::Ftms)
            && self.trainer_session.as_ref().is_some_and(|s| {
                !s.is_ftms_training_started()
                    && !s.is_opcode_quarantined(FtmsControlOpCode::StartOrResume.as_u8())
            });

        if needs_ftms_start {
            let start_at = Instant::now();
            let start_effects = self
                .trainer_session
                .as_mut()
                .ok_or_else(|| {
                    BleHostError::device("TRAINER_NOT_CONNECTED", "trainer not connected")
                })?
                .start_or_resume()
                .map_err(|e| BleHostError::device(e.code(), e.to_string()))?;
            let start_res = self
                .drive_control_effects_buffered(start_effects, false, op_deadline, honor_cancel)
                .await?;
            let start_elapsed_ms = start_at.elapsed().as_millis() as u64;
            let result_code_name = start_res
                .result_code
                .map(|c| FtmsControlResultCode::from_u8(c).oracle_name());
            runtime_log::info(
                "cyclekit-napi",
                "ble.ftms_start_or_resume",
                json!({
                    "outcome": control_outcome_as_str(start_res.outcome),
                    "result_code": start_res.result_code,
                    "result_code_name": result_code_name,
                    "elapsed_ms": start_elapsed_ms,
                }),
            );
            let proceed_with_control = match start_res.outcome {
                ControlCommandOutcome::Confirmed => true,
                ControlCommandOutcome::Rejected => {
                    matches!(start_res.result_code, Some(0x02) | Some(0x04))
                }
                ControlCommandOutcome::TimedOut => {
                    if let Some(ref mut session) = self.trainer_session {
                        session.set_ftms_training_started(true);
                    }
                    true
                }
                ControlCommandOutcome::WriteFailed | ControlCommandOutcome::Disconnected => false,
            };
            if !proceed_with_control {
                return Ok(start_res);
            }
        }

        let is_release = matches!(op, BleTrainerControlOp::Release { .. });
        let now_ms = self.now_mono_ms();
        let initial_effects = {
            let session = self.trainer_session.as_mut().ok_or_else(|| {
                BleHostError::device("TRAINER_NOT_CONNECTED", "trainer is not connected")
            })?;
            match op {
                BleTrainerControlOp::RequestControl => session.request_control(),
                BleTrainerControlOp::SetErg { watts } => session.set_erg(watts),
                BleTrainerControlOp::SetSim {
                    wind_mps,
                    grade_percent,
                    crr,
                    cw,
                } => session.set_sim(wind_mps, grade_percent, crr, cw),
                BleTrainerControlOp::SetManual { level } => session.set_manual(level),
                BleTrainerControlOp::Release {
                    reacquire,
                    remaining_budget_ms,
                } => session.begin_release(reacquire, remaining_budget_ms, now_ms),
            }
            .map_err(|e| BleHostError::device(e.code(), e.to_string()))?
        };

        let settled = self
            .drive_control_effects_buffered(initial_effects, is_release, op_deadline, honor_cancel)
            .await?;
        let release_confirmed = settled
            .release_summary
            .as_ref()
            .is_some_and(|s| s.confirmation == ReleaseConfirmationLevel::Confirmed);
        if settled.outcome == ControlCommandOutcome::Confirmed
            && (!is_release || release_confirmed)
            && let Some(ref mut session) = self.trainer_session
        {
            session.clear_control_uncertain();
        }
        let elapsed_ms = cmd_started.elapsed().as_millis() as u64;
        let (control_uncertain, ambiguous_opcodes_count) = self.control_session_log_flags();
        runtime_log::info(
            "cyclekit-napi",
            "ble.control_settled",
            json!({
                "command": cmd_name,
                "target_watts": target_watts,
                "grade": grade,
                "resistance": resistance,
                "outcome": control_outcome_as_str(settled.outcome),
                "result_code": settled.result_code,
                "elapsed_ms": elapsed_ms,
                "control_uncertain": control_uncertain,
                "ambiguous_opcodes_count": ambiguous_opcodes_count,
            }),
        );
        if is_release {
            let (status, steps) = if let Some(ref summary) = settled.release_summary {
                let step_items: Vec<Value> = summary
                    .steps
                    .iter()
                    .map(|s| {
                        json!({
                            "phase": s.phase,
                            "opcode": s.opcode,
                            "response_code": s.response_code,
                        })
                    })
                    .collect();
                (summary.confirmation.as_str(), step_items)
            } else {
                ("unconfirmed", Vec::new())
            };
            let rem_ms = op_deadline
                .map(|dl| dl.saturating_duration_since(Instant::now()).as_millis() as u64);
            runtime_log::info(
                "cyclekit-napi",
                "ble.release_complete",
                json!({
                    "protocol": self.trainer_protocol.map(protocol_as_str),
                    "trainer_label": self.trainer_label,
                    "confirmation": status,
                    "status": status,
                    "steps": steps,
                    "remaining_budget_ms": rem_ms,
                    "elapsed_ms": elapsed_ms,
                }),
            );
        }
        Ok(settled)
    }

    fn control_session_log_flags(&self) -> (bool, usize) {
        let Some(ref session) = self.trainer_session else {
            return (false, 0);
        };
        let opcodes: &[u8] = match self.trainer_protocol {
            Some(DeviceProtocol::Fec) => &[0x30, 0x31, 0x32, 0x33],
            _ => &[0x00, 0x01, 0x04, 0x05, 0x07, 0x08, 0x11],
        };
        let ambiguous = opcodes
            .iter()
            .filter(|&&code| session.is_opcode_quarantined(code))
            .count();
        (session.is_control_uncertain(), ambiguous)
    }

    /// Executes a trainer control operation through `TrainerControlSession` (auto-acquiring
    /// FTMS control if needed for ERG/SIM/Manual) and flushes buffered telemetry/disconnect events
    /// into `CycleKitCoreEngine`.
    pub async fn execute_trainer_control(
        &mut self,
        op: BleTrainerControlOp,
        engine: &mut CycleKitCoreEngine,
        time: EngineTime,
    ) -> Result<BleControlSettlement, BleHostError> {
        let res = self.execute_trainer_control_decoupled(op, true).await;
        self.drain_transport_events(engine, time);
        res
    }

    /// Drives a batch of `ControlIoEffect`s against `BleTransport` + `event_rx` until settled,
    /// wrapping every GATT write/disconnect in bounded timeouts (`P0-3`) and returning the
    /// `Stop (0x08)` outcome rather than `Reset (0x01)` for release sequences (`P1-1`).
    async fn drive_control_effects_buffered(
        &mut self,
        initial_effects: Vec<ControlIoEffect>,
        wait_for_release_end: bool,
        op_deadline: Option<Instant>,
        honor_cancel: bool,
    ) -> Result<BleControlSettlement, BleHostError> {
        let mut queue = initial_effects;
        let mut active_timer: Option<(u64, Instant)> = None;
        let mut last_settled: Option<(ControlCommandOutcome, u8, Option<u8>)> = None;
        let mut stop_settled: Option<(ControlCommandOutcome, u8, Option<u8>)> = None;
        let mut cancel_rx = self.cancel_rx.clone();

        loop {
            while let Some(effect) = queue.first().cloned() {
                queue.remove(0);
                match effect {
                    ControlIoEffect::WriteCharacteristic {
                        op_id,
                        device_id,
                        char_uuid,
                        payload,
                        with_response,
                    } => {
                        let mode = if with_response {
                            GattWriteMode::WithResponse
                        } else {
                            GattWriteMode::WithoutResponse
                        };
                        let write_timeout = op_deadline.map_or(
                            Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                            |dl| {
                                dl.saturating_duration_since(Instant::now()).clamp(
                                    Duration::from_millis(25),
                                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                                )
                            },
                        );
                        let write_fut = tokio::time::timeout(
                            write_timeout,
                            self.transport
                                .write_characteristic(&device_id, &char_uuid, payload, mode),
                        );
                        let write_outcome = if honor_cancel {
                            tokio::select! {
                                _ = wait_cancelled(&mut cancel_rx) => {
                                    let mono = self.now_mono_ms();
                                    if let Some(ref mut session) = self.trainer_session {
                                        let _ = session.abort_in_flight_for_shutdown(mono);
                                    }
                                    return Err(BleHostError::device(
                                        "SHUTDOWN_CANCELLED",
                                        "control write cancelled by runtime shutdown",
                                    ));
                                }
                                res = write_fut => res,
                            }
                        } else {
                            write_fut.await
                        };
                        let (ok, error) = match write_outcome {
                            Ok(Ok(())) => (true, None),
                            Ok(Err(err)) => (false, Some(err.to_string())),
                            Err(_) => (false, Some("GATT write timed out".to_string())),
                        };
                        let mono = self.now_mono_ms();
                        if let Some(ref mut session) = self.trainer_session {
                            let next = session.handle_event(ControlIoEvent::WriteCompleted {
                                op_id,
                                ok,
                                error,
                                monotonic_ms: mono,
                            });
                            queue.extend(next);
                        }
                    }
                    ControlIoEffect::ScheduleTimer {
                        timer_id, delay_ms, ..
                    } => {
                        let mut target = Instant::now() + Duration::from_millis(delay_ms.max(1));
                        if let Some(dl) = op_deadline
                            && target > dl
                        {
                            target = dl;
                        }
                        active_timer = Some((timer_id, target));
                    }
                    ControlIoEffect::CancelTimer { timer_id } => {
                        if active_timer.is_some_and(|(id, _)| id == timer_id) {
                            active_timer = None;
                        }
                    }
                    ControlIoEffect::CommandSettled {
                        opcode_or_page,
                        outcome,
                        result_code,
                        ..
                    } => {
                        last_settled = Some((outcome, opcode_or_page, result_code));
                        if opcode_or_page == FtmsControlOpCode::StopOrPause.as_u8() {
                            stop_settled = Some((outcome, opcode_or_page, result_code));
                        }
                    }
                    ControlIoEffect::DisconnectDevice { device_id } => {
                        let disc_timeout = op_deadline.map_or(
                            Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                            |dl| {
                                dl.saturating_duration_since(Instant::now()).clamp(
                                    Duration::from_millis(25),
                                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                                )
                            },
                        );
                        let _ = tokio::time::timeout(
                            disc_timeout,
                            self.transport.disconnect(&device_id),
                        )
                        .await;
                    }
                }
            }

            let still_running = self
                .trainer_session
                .as_ref()
                .is_some_and(|s| s.has_in_flight() || (wait_for_release_end && s.is_releasing()));
            if !still_running {
                break;
            }

            let Some((timer_id, deadline)) = active_timer else {
                break;
            };
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                active_timer = None;
                let mono = self.now_mono_ms();
                if let Some(ref mut session) = self.trainer_session {
                    queue.extend(session.handle_event(ControlIoEvent::TimerFired {
                        timer_id,
                        monotonic_ms: mono,
                    }));
                }
                continue;
            }

            let recv_outcome = if honor_cancel {
                tokio::select! {
                    _ = wait_cancelled(&mut cancel_rx) => {
                        let mono = self.now_mono_ms();
                        if let Some(ref mut session) = self.trainer_session {
                            let _ = session.abort_in_flight_for_shutdown(mono);
                        }
                        return Err(BleHostError::device(
                            "SHUTDOWN_CANCELLED",
                            "control settlement cancelled by runtime shutdown",
                        ));
                    }
                    res = tokio::time::timeout(remaining, self.event_rx.recv()) => res,
                }
            } else {
                tokio::time::timeout(remaining, self.event_rx.recv()).await
            };

            match recv_outcome {
                Ok(Some(ev)) => {
                    let next = self.process_transport_event_buffered(ev);
                    queue.extend(next);
                }
                Ok(None) => {
                    active_timer = None;
                    let mono = self.now_mono_ms();
                    if let Some(ref mut session) = self.trainer_session {
                        queue.extend(session.handle_event(ControlIoEvent::DeviceDisconnected {
                            monotonic_ms: mono,
                        }));
                    }
                }
                Err(_) => {
                    active_timer = None;
                    let mono = self.now_mono_ms();
                    if let Some(ref mut session) = self.trainer_session {
                        queue.extend(session.handle_event(ControlIoEvent::TimerFired {
                            timer_id,
                            monotonic_ms: mono,
                        }));
                    }
                }
            }
        }

        let release_summary = if wait_for_release_end {
            self.trainer_session
                .as_ref()
                .and_then(|s| s.last_release_summary().cloned())
        } else {
            None
        };
        // `P1-1`: For FTMS release sequences, report the Stop (0x08) outcome rather than letting
        // a trailing Reset (0x01) overwrite the release settlement; if the release summary is
        // Confirmed (e.g. Neutral succeeded + Stop returned NOT_SUPPORTED on a trainer without 0x08),
        // promote the settlement outcome to Confirmed so engine closeout honors the confirmation.
        let release_is_confirmed = release_summary
            .as_ref()
            .is_some_and(|s| s.confirmation == ReleaseConfirmationLevel::Confirmed);
        let preferred_settled = if wait_for_release_end {
            let base = stop_settled.or(last_settled);
            if release_is_confirmed {
                match base {
                    Some((ControlCommandOutcome::Confirmed, op, code)) => {
                        Some((ControlCommandOutcome::Confirmed, op, code))
                    }
                    Some((_, op, _)) => Some((ControlCommandOutcome::Confirmed, op, Some(0x01))),
                    None => None,
                }
            } else {
                base
            }
        } else {
            last_settled
        };
        let (outcome, opcode_or_page, result_code) = preferred_settled.unwrap_or((
            if release_is_confirmed {
                ControlCommandOutcome::Confirmed
            } else {
                ControlCommandOutcome::Rejected
            },
            0,
            None,
        ));
        Ok(BleControlSettlement {
            outcome,
            opcode_or_page,
            result_code,
            release_summary,
        })
    }

    /// Drains all pending BLE notifications and disconnect events into a [`Vec<BleEngineEvent>`]
    /// without needing `&mut CycleKitCoreEngine`.
    pub fn drain_transport_events_buffered(&mut self) -> Vec<BleEngineEvent> {
        while let Ok(ev) = self.event_rx.try_recv() {
            let _ = self.process_transport_event_buffered(ev);
        }
        let now_ms = self.now_mono_ms();
        let coast_events = self.sensor_session.poll_coasting(now_ms);
        self.push_sensor_events(coast_events);
        std::mem::take(&mut self.pending_engine_events)
    }

    /// Non-blockingly drains all pending BLE notifications and disconnect events into
    /// `CycleKitCoreEngine` (preserving CPS > trainer power priority and CSC speed isolation!).
    pub fn drain_transport_events(&mut self, engine: &mut CycleKitCoreEngine, time: EngineTime) {
        let events = self.drain_transport_events_buffered();
        apply_engine_events(events, engine, time);
    }

    fn push_sensor_events(&mut self, sensor_events: Vec<SensorSessionEvent>) {
        let mut items = Vec::new();
        for se in sensor_events {
            match se {
                SensorSessionEvent::Observation {
                    kind,
                    metric,
                    observation,
                    ..
                } => {
                    if let (Some(val), Some(source)) =
                        (observation.value, observation.source.as_deref())
                    {
                        let static_source: &'static str = match source {
                            "heart_rate" => "heart_rate",
                            "power_meter" => "power_meter",
                            "cadence_sensor" => "cadence_sensor",
                            "cadence_speed" => "cadence_speed",
                            "trainer" => "trainer",
                            _ => continue,
                        };
                        let generation = if kind == DeviceKind::HeartRate {
                            Some(self.hr_generation)
                        } else {
                            self.sensor_session
                                .connected_sensor(kind)
                                .map(|s| s.connection_generation)
                        };
                        items.push((metric, val, static_source, generation));
                    }
                }
                SensorSessionEvent::CaloriesKcal {
                    kind,
                    calories_kcal,
                    ..
                } => {
                    let (static_source, generation) = match kind {
                        DeviceKind::HeartRate => ("heart_rate", Some(self.hr_generation)),
                        DeviceKind::PowerMeter => (
                            "power_meter",
                            self.sensor_session
                                .connected_sensor(kind)
                                .map(|s| s.connection_generation),
                        ),
                        _ => continue,
                    };
                    self.pending_engine_events.push(BleEngineEvent::CaloriesKcal {
                        kcal: calories_kcal,
                        source: static_source,
                        generation,
                    });
                }
                SensorSessionEvent::HrvRrIntervals1024 {
                    rr_intervals_1024, ..
                } => {
                    self.pending_engine_events.push(BleEngineEvent::HrvRr1024 {
                        rr_intervals_1024,
                        source: "heart_rate",
                        generation: Some(self.hr_generation),
                    });
                }
                SensorSessionEvent::LeftRightBalance {
                    kind,
                    left_pct,
                    known_ref,
                    ..
                } => {
                    let generation = self
                        .sensor_session
                        .connected_sensor(kind)
                        .map(|s| s.connection_generation);
                    self.pending_engine_events
                        .push(BleEngineEvent::LeftRightBalance {
                            left_pct,
                            known_ref,
                            source: "power_meter",
                            generation,
                        });
                }
                SensorSessionEvent::SensorDisconnected { kind, .. } => {
                    self.pending_engine_events
                        .push(BleEngineEvent::DeviceDisconnected { kind });
                }
                _ => {}
            }
        }
        if !items.is_empty() {
            self.pending_engine_events
                .push(BleEngineEvent::TelemetryBatch { items });
        }
    }

    fn process_transport_event_buffered(&mut self, ev: TransportEvent) -> Vec<ControlIoEffect> {
        match ev {
            TransportEvent::DeviceDiscovered(info) => {
                self.discovered.insert(info.id.clone(), info);
                Vec::new()
            }
            TransportEvent::CharacteristicValue {
                ref device_id,
                ref characteristic_uuid,
                ref payload,
                received_mono_ms,
            } => {
                // 1. Auxiliary sensors (HR / CPS / CSC)
                if self.sensor_session.manages_device(device_id) {
                    let sensor_events = self.sensor_session.handle_transport_event(&ev);
                    self.push_sensor_events(sensor_events);
                    return Vec::new();
                }

                // 2. Trainer notifications (FTMS 0x2AD2 / 0x2AD9 or FE-C TX).
                // Drop stale/late telemetry frames while disconnected; still accept 0x2AD9 / FE-C
                // control indications when an active shutdown 3-step release is in progress.
                let accept_trainer_event = self.trainer_id.as_deref() == Some(device_id.as_str())
                    && (self.trainer_link_connected
                        || self
                            .trainer_session
                            .as_ref()
                            .is_some_and(|s| s.is_releasing()));
                if accept_trainer_event {
                    let trainer_gen = Some(self.trainer_generation);
                    if self.trainer_link_connected
                        && characteristic_uuid.eq_ignore_ascii_case(FTMS_INDOOR_BIKE_DATA_UUID)
                    {
                        if let Ok(ibd) = parse_indoor_bike_data(payload) {
                            let mut batch = Vec::with_capacity(3);
                            if let Some(p) = ibd.instant_power {
                                batch.push((
                                    TelemetryMetric::Power,
                                    f64::from(p),
                                    "trainer",
                                    trainer_gen,
                                ));
                            }
                            if let Some(c) = ibd.instant_cadence {
                                batch.push((TelemetryMetric::Cadence, c, "trainer", trainer_gen));
                            }
                            if let Some(s) = ibd.instant_speed
                                && s.is_finite()
                                && s >= 0.0
                            {
                                batch.push((TelemetryMetric::Speed, s, "trainer", trainer_gen));
                            }
                            if !batch.is_empty() {
                                self.pending_engine_events
                                    .push(BleEngineEvent::TelemetryBatch { items: batch });
                            }
                            if let Some(res) = ibd.resistance_level
                                && res >= 0
                            {
                                self.pending_engine_events.push(BleEngineEvent::Resistance {
                                    value: f64::from(res).min(254.0),
                                    source: "trainer",
                                    generation: trainer_gen,
                                });
                            }
                            if let Some(kcal) = ibd.total_energy
                                && kcal != 0xFFFF
                            {
                                self.pending_engine_events.push(BleEngineEvent::CaloriesKcal {
                                    kcal: f64::from(kcal),
                                    source: "trainer",
                                    generation: trainer_gen,
                                });
                            }
                        }
                        return Vec::new();
                    }

                    if characteristic_uuid.eq_ignore_ascii_case(FEC_TX_UUID) {
                        for page in self.fec_framer.push(payload) {
                            if let Ok(decoded) = parse_fec_page(&page) {
                                match decoded {
                                    FecDecodedPage::SpecificTrainerData { data } => {
                                        let mut batch = Vec::with_capacity(2);
                                        if let Some(p) = data.instant_power {
                                            batch.push((
                                                TelemetryMetric::Power,
                                                p,
                                                "trainer",
                                                trainer_gen,
                                            ));
                                        }
                                        if let Some(c) = data.instant_cadence {
                                            batch.push((
                                                TelemetryMetric::Cadence,
                                                c,
                                                "trainer",
                                                trainer_gen,
                                            ));
                                        }
                                        if !batch.is_empty() {
                                            self.pending_engine_events.push(
                                                BleEngineEvent::TelemetryBatch { items: batch },
                                            );
                                        }
                                    }
                                    FecDecodedPage::GeneralFeData { data } => {
                                        if let Some(s) = data.speed_kmh
                                            && s.is_finite()
                                            && s >= 0.0
                                        {
                                            self.pending_engine_events.push(
                                                BleEngineEvent::TelemetryBatch {
                                                    items: vec![(
                                                        TelemetryMetric::Speed,
                                                        s,
                                                        "trainer",
                                                        trainer_gen,
                                                    )],
                                                },
                                            );
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }

                    // Control point indications (0x2AD9) or FE-C Command Status (Page 0x47 on FEC_TX)
                    if (characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                        || characteristic_uuid.eq_ignore_ascii_case(FEC_TX_UUID))
                        && let Some(ref mut session) = self.trainer_session
                    {
                        return session.handle_event(ControlIoEvent::CharacteristicValue {
                            char_uuid: characteristic_uuid.clone(),
                            payload: payload.clone(),
                            monotonic_ms: received_mono_ms,
                        });
                    }
                }
                Vec::new()
            }
            TransportEvent::Disconnected {
                ref device_id,
                ref reason,
            } => {
                if self.sensor_session.manages_device(device_id) {
                    let mono = self.now_mono_ms();
                    let events = self.sensor_session.handle_transport_event(&ev);
                    let mut disconnected_kinds = Vec::new();
                    for sev in &events {
                        if let SensorSessionEvent::SensorDisconnected { kind, .. } = sev {
                            disconnected_kinds.push(*kind);
                            runtime_log::warn(
                                "cyclekit-napi",
                                "ble.unexpected_disconnect",
                                json!({
                                    "kind": kind.as_str(),
                                    "protocol": Value::Null,
                                    "generation": if *kind == DeviceKind::HeartRate { Some(self.hr_generation) } else { None },
                                    "error_code": reason,
                                    "reason": reason,
                                    "activity_active": self.activity_active,
                                }),
                            );
                        }
                    }
                    self.push_sensor_events(events);

                    // Schedule bounded auto-reconnect for auxiliary sensors (HR / CPS / CSC) both
                    // during active rides AND while connected idle unless explicitly disconnected.
                    for kind in disconnected_kinds {
                        if self.is_cancelled()
                            || self.explicitly_disconnected_sensors.contains(&kind)
                        {
                            continue;
                        }
                        let effects_rec = self
                            .sensor_reconnect_fsm
                            .on_unexpected_disconnect(kind, device_id, mono);
                        if let Some((next_attempt, initial_delay_ms)) =
                            effects_rec.iter().find_map(|eff| {
                                if let ReconnectEffect::ScheduleRetryTimer {
                                    device_kind,
                                    attempt,
                                    delay_ms,
                                    ..
                                } = eff
                                    && *device_kind == kind
                                {
                                    Some((*attempt, *delay_ms))
                                } else {
                                    None
                                }
                            })
                        {
                            let slot = self.sensor_auto_reconnect.entry(kind).or_default();
                            slot.pending_device_id = Some(device_id.clone());
                            slot.attempt = next_attempt;
                            slot.next_retry_at =
                                Some(Instant::now() + Duration::from_millis(initial_delay_ms));
                            runtime_log::info(
                                "cyclekit-napi",
                                "ble.sensor_reconnect_scheduled",
                                json!({
                                    "kind": kind.as_str(),
                                    "attempt": next_attempt,
                                    "delay_ms": initial_delay_ms,
                                    "reason": reason,
                                    "activity_active": self.activity_active,
                                }),
                            );
                        } else if self
                            .sensor_reconnect_fsm
                            .status(kind)
                            .is_some_and(|s| s.phase == ReconnectPhase::DeferredForScan)
                        {
                            let slot = self.sensor_auto_reconnect.entry(kind).or_default();
                            slot.pending_device_id = Some(device_id.clone());
                            slot.attempt = 1;
                            slot.next_retry_at =
                                Some(Instant::now() + Duration::from_millis(250));
                            runtime_log::info(
                                "cyclekit-napi",
                                "ble.sensor_reconnect_scheduled",
                                json!({
                                    "kind": kind.as_str(),
                                    "attempt": 1,
                                    "delay_ms": 250,
                                    "deferred_for_scan": true,
                                    "reason": reason,
                                    "activity_active": self.activity_active,
                                }),
                            );
                        }
                    }
                    return Vec::new();
                }
                if self.trainer_id.as_deref() == Some(device_id.as_str()) {
                    let mono = self.now_mono_ms();
                    self.trainer_link_connected = false;
                    self.explicitly_disconnected_trainer = false;
                    runtime_log::warn(
                        "cyclekit-napi",
                        "ble.unexpected_disconnect",
                        json!({
                            "kind": "trainer",
                            "protocol": self.trainer_protocol.map(protocol_as_str),
                            "generation": self.trainer_generation,
                            "error_code": reason,
                            "reason": reason,
                            "activity_active": self.activity_active,
                        }),
                    );
                    let effects = self
                        .trainer_session
                        .as_mut()
                        .map(|s| {
                            s.handle_event(ControlIoEvent::DeviceDisconnected {
                                monotonic_ms: mono,
                            })
                        })
                        .unwrap_or_default();
                    self.pending_engine_events
                        .push(BleEngineEvent::DeviceDisconnected {
                            kind: DeviceKind::Trainer,
                        });
                    // Trigger `#11` auto-reconnect scheduling when an activity is running (`P1-3`).
                    if self.activity_active {
                        let effects_rec = self
                            .reconnect_executor
                            .fsm_mut()
                            .on_unexpected_disconnect(DeviceKind::Trainer, device_id, mono);
                        let (next_attempt, initial_delay_ms) = effects_rec
                            .iter()
                            .find_map(|eff| {
                                if let ReconnectEffect::ScheduleRetryTimer {
                                    attempt,
                                    delay_ms,
                                    ..
                                } = eff
                                {
                                    Some((*attempt, *delay_ms))
                                } else {
                                    None
                                }
                            })
                            .unwrap_or((
                                1,
                                self.reconnect_executor
                                    .fsm()
                                    .policy()
                                    .backoff_schedule_ms
                                    .first()
                                    .copied()
                                    .unwrap_or(1_000),
                            ));
                        self.auto_reconnect_pending_trainer = Some(device_id.clone());
                        self.auto_reconnect_attempt = next_attempt;
                        self.next_auto_reconnect_at =
                            Some(Instant::now() + Duration::from_millis(initial_delay_ms));
                        runtime_log::info(
                            "cyclekit-napi",
                            "ble.reconnect_auto_scheduled",
                            json!({
                                "kind": "trainer",
                                "attempt": next_attempt,
                                "delay_ms": initial_delay_ms,
                            }),
                        );
                    }
                    return effects;
                }
                Vec::new()
            }
            TransportEvent::AdapterStateChanged(_) => Vec::new(),
        }
    }

    /// Executes the BLE-only half of terminal shutdown (honoring `budget_ms`, reserving
    /// `WAL_FINALIZE_RESERVE_MS` for FIT WAL closeout, and never fabricating confirmations).
    pub async fn shutdown_ble_only(
        &mut self,
        budget_ms: u32,
        trainer_control_uncertain: bool,
    ) -> BleShutdownOutcome {
        let started = Instant::now();
        let total_budget = Duration::from_millis(u64::from(budget_ms));
        let wal_reserve =
            Duration::from_millis(WAL_FINALIZE_RESERVE_MS.min(u64::from(budget_ms) / 4));
        let ble_deadline = started + total_budget.saturating_sub(wal_reserve);

        self.trainer_link_connected = false;
        self.invalidate_auto_reconnect_epoch(AttemptCancelReason::StopAndDisconnect);
        self.invalidate_all_sensor_auto_reconnects(AttemptCancelReason::StopAndDisconnect);
        let _ = self
            .reconnect_executor
            .cancel_all(ReconnectStopReason::Shutdown);
        let _ = self
            .sensor_reconnect_fsm
            .cancel_all(ReconnectStopReason::Shutdown);

        // Wait bounded for any in-flight per-device auto-reconnect cleanup to release ownership
        // before shutdown executes release + disconnect (`R3-01`, `R3-02`).
        let _shutdown_io_guard = if let Some(tid) = self.trainer_id.clone() {
            let lock_budget = ble_deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS));
            if !lock_budget.is_zero() {
                tokio::time::timeout(lock_budget, self.device_io_lock(&tid).lock_owned())
                    .await
                    .ok()
            } else {
                None
            }
        } else {
            None
        };

        if !self.had_trainer_connection {
            let hr_was_connected = self
                .sensor_session
                .connected_sensor(DeviceKind::HeartRate)
                .is_some();
            let hr_disc_ok = if hr_was_connected {
                let rem = ble_deadline
                    .saturating_duration_since(Instant::now())
                    .max(Duration::from_millis(50));
                tokio::time::timeout(
                    rem,
                    self.sensor_session
                        .disconnect_sensor(self.transport.as_ref(), DeviceKind::HeartRate),
                )
                .await
                .is_ok_and(|r| r.is_ok())
            } else {
                false
            };
            let rem = ble_deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(50));
            let _ = tokio::time::timeout(
                rem,
                self.sensor_session.disconnect_all(self.transport.as_ref()),
            )
            .await;
            let mut facts = honest_idle_shutdown_facts(budget_ms, true);
            if hr_was_connected {
                facts["disconnect"]["heart_rate"]["success"] = json!(hr_disc_ok);
                facts["shutdown"]["heart_rate_disconnect_confirmed"] = json!(hr_disc_ok);
            }
            return BleShutdownOutcome {
                facts,
                release_attempted: false,
                release_confirmed: false,
                release_payload: None,
            };
        }

        // `P1-5` + `AUD-01`: Only treat pre-shutdown disconnect as safe when NO disconnect
        // ever failed/remained unconfirmed and control was not uncertain!
        let cleanly_disconnected_before_shutdown = self.trainer_id.is_none()
            && self.trainer_session.is_none()
            && self.explicitly_disconnected_trainer
            && !self.trainer_disconnect_unconfirmed
            && !trainer_control_uncertain;
        if cleanly_disconnected_before_shutdown {
            let (hr_disc_ok, aux_disc_ok) = self.disconnect_aux_sensors_bounded(ble_deadline).await;
            let disconnect_ok = hr_disc_ok && aux_disc_ok;
            let release_payload = json!({
                "attempted": false,
                "status": "not_required",
                "pruned_for_budget": false,
                "steps": [],
            });
            let facts = json!({
                "reason": "desktop_close",
                "elapsed_seconds": started.elapsed().as_secs_f64(),
                "budget_ms": budget_ms,
                "release": release_payload,
                "disconnect": {
                    "success": disconnect_ok,
                    "trainer": { "success": true },
                    "heart_rate": { "success": hr_disc_ok },
                },
                "shutdown": {
                    "release_confirmed": true,
                    "trainer_disconnect_confirmed": true,
                    "heart_rate_disconnect_confirmed": hr_disc_ok,
                    "process_exited": false,
                },
                "safe": disconnect_ok,
            });
            return BleShutdownOutcome {
                facts,
                release_attempted: false,
                release_confirmed: true,
                release_payload: Some(release_payload),
            };
        }

        let mut release_summary: Option<ReleaseSummary> = None;
        let mut release_attempted = false;
        if self.trainer_id.is_some() && self.trainer_session.is_some() {
            // `AUD-02`: Defensively settle/quarantine any cancelled in-flight op or interrupted
            // release so `begin_release` NEVER fails with `CONTROL_COMMAND_IN_FLIGHT` and always
            // attempts `Stop (0x08)`!
            let mono = self.now_mono_ms();
            if let Some(ref mut session) = self.trainer_session
                && (session.has_in_flight() || session.is_releasing())
            {
                let _ = session.abort_in_flight_for_shutdown(mono);
            }
            release_attempted = true;
            // Reserve 250ms before `ble_deadline` for disconnect + 350ms after `ble_deadline` for WAL (`P0-3`).
            let disconnect_headroom = Duration::from_millis(250.min(u64::from(budget_ms) / 5));
            let release_budget_ms = ble_deadline
                .saturating_duration_since(Instant::now())
                .saturating_sub(disconnect_headroom)
                .as_millis() as u64;
            if release_budget_ms >= 50
                && let Ok(settled) = self
                    .execute_trainer_control_decoupled(
                        BleTrainerControlOp::Release {
                            reacquire: true,
                            remaining_budget_ms: Some(release_budget_ms),
                        },
                        false,
                    )
                    .await
            {
                release_summary = settled.release_summary;
            }
        }

        // `AUD-01`: NEVER `.take()` `trainer_id` before `transport.disconnect` confirms `Ok(())`,
        // and NEVER fabricate `trainer_disconnect_confirmed = true` if disconnect failed!
        let trainer_disc_ok = if let Some(tid) = self.trainer_id.clone() {
            let rem = ble_deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(50));
            let ok = tokio::time::timeout(rem, self.transport.disconnect(&tid))
                .await
                .is_ok_and(|r| r.is_ok());
            if ok {
                self.trainer_id = None;
                self.trainer_disconnect_unconfirmed = false;
                true
            } else {
                self.trainer_disconnect_unconfirmed = true;
                false
            }
        } else {
            !self.trainer_disconnect_unconfirmed
        };
        let (hr_disc_ok, aux_disc_ok) = self.disconnect_aux_sensors_bounded(ble_deadline).await;

        let release_status = release_summary
            .as_ref()
            .map(|s| s.confirmation.as_str())
            .unwrap_or("unconfirmed");
        let release_confirmed = release_status == "confirmed";
        let disconnect_ok = trainer_disc_ok && hr_disc_ok && aux_disc_ok;
        let safe = release_confirmed && disconnect_ok;
        let pruned_for_budget = release_summary
            .as_ref()
            .is_some_and(|s| s.pruned_for_budget);
        let release_payload = json!({
            "attempted": release_attempted,
            "status": release_status,
            "pruned_for_budget": pruned_for_budget,
            "steps": release_summary.map(|s| s.steps).unwrap_or_default(),
        });

        let facts = json!({
            "reason": "desktop_close",
            "elapsed_seconds": started.elapsed().as_secs_f64(),
            "budget_ms": budget_ms,
            "release": release_payload,
            "disconnect": {
                "success": disconnect_ok,
                "trainer": { "success": trainer_disc_ok },
                "heart_rate": { "success": hr_disc_ok },
            },
            "shutdown": {
                "release_confirmed": release_confirmed,
                "trainer_disconnect_confirmed": trainer_disc_ok,
                "heart_rate_disconnect_confirmed": hr_disc_ok,
                "process_exited": false,
            },
            "safe": safe,
        });

        BleShutdownOutcome {
            facts,
            release_attempted,
            release_confirmed,
            release_payload: Some(release_payload),
        }
    }

    async fn disconnect_aux_sensors_bounded(&mut self, ble_deadline: Instant) -> (bool, bool) {
        let hr_disc_ok = if self
            .sensor_session
            .connected_sensor(DeviceKind::HeartRate)
            .is_some()
        {
            let rem = ble_deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(50));
            tokio::time::timeout(
                rem,
                self.sensor_session
                    .disconnect_sensor(self.transport.as_ref(), DeviceKind::HeartRate),
            )
            .await
            .is_ok_and(|r| r.is_ok())
        } else {
            true
        };
        let mut aux_disc_ok = true;
        for aux_kind in [DeviceKind::PowerMeter, DeviceKind::CadenceSpeed] {
            if self.sensor_session.connected_sensor(aux_kind).is_some() {
                let rem = ble_deadline
                    .saturating_duration_since(Instant::now())
                    .max(Duration::from_millis(50));
                if !tokio::time::timeout(
                    rem,
                    self.sensor_session
                        .disconnect_sensor(self.transport.as_ref(), aux_kind),
                )
                .await
                .is_ok_and(|r| r.is_ok())
                {
                    aux_disc_ok = false;
                }
            }
        }
        (hr_disc_ok, aux_disc_ok)
    }

    /// Safe terminal BLE shutdown honoring `BEFORE_QUIT_BUDGET_MS` (`3,800ms`), reserving
    /// `WAL_FINALIZE_RESERVE_MS` for FIT WAL closeout, and never fabricating confirmations.
    pub async fn shutdown(
        &mut self,
        budget_ms: u32,
        engine: &mut CycleKitCoreEngine,
        time: EngineTime,
    ) -> Value {
        let outcome = self
            .shutdown_ble_only(budget_ms, engine.devices().control_uncertain)
            .await;
        // `P1-5`: Finalize active workout/WAL with exact BLE release truth — NEVER call
        // `engine.end_activity` to run a second release that could overwrite `control_safe = false`!
        engine.finalize_for_external_shutdown(
            time,
            outcome.release_attempted,
            outcome.release_confirmed,
            outcome.release_payload,
        );
        outcome.facts
    }
}

/// Unified desktop BLE transport dispatching strictly between real hardware (`BtleplugBackend`)
/// and in-process `tools/rigsim/core` (`RigSimBleTransport`) with ZERO cross-fallback.
pub enum DesktopBleTransport {
    Real(BtleplugBackend),
    RigSim(RigSimBleTransport),
}

impl DesktopBleTransport {
    pub fn as_rigsim(&self) -> Option<&RigSimBleTransport> {
        match self {
            Self::RigSim(r) => Some(r),
            Self::Real(_) => None,
        }
    }
}

impl BleTransport for DesktopBleTransport {
    fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
        match self {
            Self::Real(b) => b.adapter_state(),
            Self::RigSim(r) => r.adapter_state(),
        }
    }

    fn start_scan(
        &self,
        service_uuids: Vec<String>,
        timeout_ms: u64,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.start_scan(service_uuids, timeout_ms),
            Self::RigSim(r) => r.start_scan(service_uuids, timeout_ms),
        }
    }

    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.stop_scan(),
            Self::RigSim(r) => r.stop_scan(),
        }
    }

    fn retrieve_connected(
        &self,
        service_uuids: Vec<String>,
    ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
        match self {
            Self::Real(b) => b.retrieve_connected(service_uuids),
            Self::RigSim(r) => r.retrieve_connected(service_uuids),
        }
    }

    fn connect(
        &self,
        device_id: &str,
        timeout_ms: u64,
    ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
        match self {
            Self::Real(b) => b.connect(device_id, timeout_ms),
            Self::RigSim(r) => r.connect(device_id, timeout_ms),
        }
    }

    fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.disconnect(device_id),
            Self::RigSim(r) => r.disconnect(device_id),
        }
    }

    fn read_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
    ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
        match self {
            Self::Real(b) => b.read_characteristic(device_id, char_uuid),
            Self::RigSim(r) => r.read_characteristic(device_id, char_uuid),
        }
    }

    fn write_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
        data: Vec<u8>,
        mode: GattWriteMode,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.write_characteristic(device_id, char_uuid, data, mode),
            Self::RigSim(r) => r.write_characteristic(device_id, char_uuid, data, mode),
        }
    }

    fn subscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.subscribe(device_id, char_uuid),
            Self::RigSim(r) => r.subscribe(device_id, char_uuid),
        }
    }

    fn unsubscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        match self {
            Self::Real(b) => b.unsubscribe(device_id, char_uuid),
            Self::RigSim(r) => r.unsubscribe(device_id, char_uuid),
        }
    }
}

/// Lazy production BLE wrapper inside `CycleKitNativeHost`: never touches OS CoreBluetooth/WinRT
/// until an explicit `devices.scan` / `devices.connect` / `devices.reconnect` command arrives.
pub enum LazyBleHost<T: BleTransport + 'static = BtleplugBackend> {
    Uninitialized,
    Ready(Box<BleRuntimeHost<T>>),
}

impl<T: BleTransport + 'static> LazyBleHost<T> {
    pub fn is_initialized(&self) -> bool {
        matches!(self, Self::Ready(_))
    }

    pub fn as_ready_mut(&mut self) -> Option<&mut BleRuntimeHost<T>> {
        match self {
            Self::Ready(host) => Some(host),
            Self::Uninitialized => None,
        }
    }
}

impl LazyBleHost<DesktopBleTransport> {
    /// Constructs an immediately-ready in-process RigSim BLE host (zero OS Bluetooth calls).
    pub fn ready_rigsim(
        options: RigSimTransportOptions,
        safety_limits: BleSafetyLimits,
        cancel_rx: watch::Receiver<bool>,
    ) -> Self {
        let (rigsim, event_rx) = RigSimBleTransport::new(options);
        let mut host = BleRuntimeHost::with_transport_and_cancel(
            Arc::new(DesktopBleTransport::RigSim(rigsim)),
            event_rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        host.set_safety_limits(safety_limits);
        Self::Ready(Box::new(host))
    }

    pub async fn ensure_ready_with_cancel(
        &mut self,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<&mut BleRuntimeHost<DesktopBleTransport>, BleHostError> {
        if *cancel_rx.borrow() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "BLE initialization cancelled by runtime shutdown",
            ));
        }
        if matches!(self, Self::Uninitialized) {
            let safety_limits = BleSafetyLimits::from_env()?;
            let (backend, event_rx) = BtleplugBackend::new()
                .await
                .map_err(BleHostError::from_ble)?;
            let mut host = BleRuntimeHost::with_transport_and_cancel(
                Arc::new(DesktopBleTransport::Real(backend)),
                event_rx,
                ReconnectPolicy::default(),
                cancel_rx,
            );
            host.set_safety_limits(safety_limits);
            *self = Self::Ready(Box::new(host));
        }
        match self {
            Self::Ready(host) => Ok(host),
            Self::Uninitialized => unreachable!(),
        }
    }
}

impl LazyBleHost<BtleplugBackend> {
    pub async fn ensure_ready_with_cancel(
        &mut self,
        cancel_rx: watch::Receiver<bool>,
    ) -> Result<&mut BleRuntimeHost<BtleplugBackend>, BleHostError> {
        if *cancel_rx.borrow() {
            return Err(BleHostError::device(
                "SHUTDOWN_CANCELLED",
                "BLE initialization cancelled by runtime shutdown",
            ));
        }
        if matches!(self, Self::Uninitialized) {
            let safety_limits = BleSafetyLimits::from_env()?;
            let (backend, event_rx) = BtleplugBackend::new()
                .await
                .map_err(BleHostError::from_ble)?;
            let mut host = BleRuntimeHost::with_transport_and_cancel(
                Arc::new(backend),
                event_rx,
                ReconnectPolicy::default(),
                cancel_rx,
            );
            host.set_safety_limits(safety_limits);
            *self = Self::Ready(Box::new(host));
        }
        match self {
            Self::Ready(host) => Ok(host),
            Self::Uninitialized => unreachable!(),
        }
    }

    pub async fn ensure_ready(
        &mut self,
    ) -> Result<&mut BleRuntimeHost<BtleplugBackend>, BleHostError> {
        let (_tx, cancel_rx) = watch::channel(false);
        self.ensure_ready_with_cancel(cancel_rx).await
    }
}

/// Honest idle shutdown facts returned when no trainer was ever connected (`safe: false`,
/// `release.status: "unconfirmed"`, `*_disconnect_confirmed: false`).
pub fn honest_idle_shutdown_facts(budget_ms: u32, initialized: bool) -> Value {
    json!({
        "safe": false,
        "initialized": initialized,
        "budget_ms": budget_ms,
        "release": { "status": "unconfirmed" },
        "disconnect": {
            "success": false,
            "trainer": { "success": false },
            "heart_rate": { "success": false }
        },
        "shutdown": {
            "release_confirmed": false,
            "trainer_disconnect_confirmed": false,
            "heart_rate_disconnect_confirmed": false,
            "process_exited": false
        }
    })
}

fn control_outcome_as_str(outcome: ControlCommandOutcome) -> &'static str {
    match outcome {
        ControlCommandOutcome::Confirmed => "confirmed",
        ControlCommandOutcome::Rejected => "rejected",
        ControlCommandOutcome::TimedOut => "timed_out",
        ControlCommandOutcome::WriteFailed => "write_failed",
        ControlCommandOutcome::Disconnected => "disconnected",
    }
}

fn protocol_as_str(protocol: DeviceProtocol) -> &'static str {
    match protocol {
        DeviceProtocol::Ftms => "ftms",
        DeviceProtocol::Fec => "fec",
        DeviceProtocol::HeartRate => "heart_rate",
        DeviceProtocol::Cps => "cps",
        DeviceProtocol::Csc => "csc",
        DeviceProtocol::AntPlus => "ant_plus",
    }
}

fn encode_hex_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn detect_trainer_protocol(chars: &[GattCharacteristicInfo]) -> Option<DeviceProtocol> {
    if chars
        .iter()
        .any(|c| c.service_uuid.eq_ignore_ascii_case(uuids::FTMS_SERVICE))
    {
        Some(DeviceProtocol::Ftms)
    } else if chars
        .iter()
        .any(|c| c.service_uuid.eq_ignore_ascii_case(uuids::FEC_SERVICE))
    {
        Some(DeviceProtocol::Fec)
    } else {
        None
    }
}

// Re-export unused FEC constants guard for clean compilation across tests
const _: u8 = FEC_PAGE_GENERAL_FE_DATA ^ FEC_PAGE_SPECIFIC_TRAINER_DATA;

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    fn synthetic_workout_fixture_dir(base: &std::path::Path) -> std::path::PathBuf {
        let dir = base.join("synth-workouts");
        std::fs::create_dir_all(&dir).expect("create synth workout fixture dir");
        let workout = serde_json::json!({
            "schemaVersion": 1,
            "id": "csp-test-ride-5",
            "revision": 1,
            "name": "Synthetic 5-Minute Ride",
            "executionDefaults": {
                "baselineFtpWatts": 250,
                "intensityPercent": 100,
                "controlMode": "ERG"
            },
            "metrics": {
                "durationSeconds": 300,
                "stepCount": 3,
                "trainingLoad": 5,
                "intensityFactor": 0.7
            },
            "steps": [
                {
                    "id": "w1",
                    "name": "Warmup",
                    "phase": "WARMUP",
                    "durationSeconds": 60,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.6 },
                    "cadenceTarget": null,
                    "cues": []
                },
                {
                    "id": "m1",
                    "name": "Main",
                    "phase": "WORK",
                    "durationSeconds": 180,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.8 },
                    "cadenceTarget": null,
                    "cues": []
                },
                {
                    "id": "c1",
                    "name": "Cooldown",
                    "phase": "COOLDOWN",
                    "durationSeconds": 60,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.55 },
                    "cadenceTarget": null,
                    "cues": []
                }
            ]
        });
        std::fs::write(
            dir.join("csp-test-ride-5.json"),
            serde_json::to_string_pretty(&workout).unwrap(),
        )
        .expect("write synthetic csp-test-ride-5.json");
        dir
    }

    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use cyclekit_ble::transport::{BoxFuture, GattCharacteristicProperties};
    use cyclekit_core::config::RuntimeConfig;
    use cyclekit_core::engine::EngineOptions;

    use super::*;

    type WriteLog = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

    struct MockFullBleTransport {
        event_tx: mpsc::Sender<TransportEvent>,
        write_log: WriteLog,
        write_count: Arc<AtomicUsize>,
        disconnected_ids: Arc<Mutex<Vec<String>>>,
        fail_disconnect_for: Arc<Mutex<Option<String>>>,
        fail_subscribe_char: Arc<Mutex<Option<String>>>,
        reject_reset_opcode: Arc<std::sync::atomic::AtomicBool>,
    }

    impl MockFullBleTransport {
        fn new(event_tx: mpsc::Sender<TransportEvent>) -> Self {
            Self {
                event_tx,
                write_log: Arc::new(Mutex::new(Vec::new())),
                write_count: Arc::new(AtomicUsize::new(0)),
                disconnected_ids: Arc::new(Mutex::new(Vec::new())),
                fail_disconnect_for: Arc::new(Mutex::new(None)),
                fail_subscribe_char: Arc::new(Mutex::new(None)),
                reject_reset_opcode: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            }
        }
    }

    impl BleTransport for MockFullBleTransport {
        fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
            Box::pin(async { Ok(BleAdapterState::PoweredOn) })
        }

        fn start_scan(
            &self,
            _service_uuids: Vec<String>,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let tx = self.event_tx.clone();
            Box::pin(async move {
                for dev in [
                    BleDeviceInfo {
                        id: "ble-trainer-1".to_string(),
                        kind: DeviceKind::Trainer,
                        label: "Mock FTMS KICKR".to_string(),
                        protocol: Some(DeviceProtocol::Ftms),
                        already_connected: false,
                    },
                    BleDeviceInfo {
                        id: "ble-cps-1".to_string(),
                        kind: DeviceKind::PowerMeter,
                        label: "Mock Stages CPS".to_string(),
                        protocol: Some(DeviceProtocol::Cps),
                        already_connected: false,
                    },
                    BleDeviceInfo {
                        id: "ble-csc-1".to_string(),
                        kind: DeviceKind::CadenceSpeed,
                        label: "Mock Wahoo CSC".to_string(),
                        protocol: Some(DeviceProtocol::Csc),
                        already_connected: false,
                    },
                    BleDeviceInfo {
                        id: "ble-hr-1".to_string(),
                        kind: DeviceKind::HeartRate,
                        label: "Mock TICKR HR".to_string(),
                        protocol: Some(DeviceProtocol::HeartRate),
                        already_connected: false,
                    },
                ] {
                    let _ = tx.send(TransportEvent::DeviceDiscovered(dev)).await;
                }
                Ok(())
            })
        }

        fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn retrieve_connected(
            &self,
            _service_uuids: Vec<String>,
        ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn connect(
            &self,
            device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
            let id = device_id.to_string();
            Box::pin(async move {
                match id.as_str() {
                    "ble-trainer-1" => Ok(vec![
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
                                indicate: true,
                                ..Default::default()
                            },
                        },
                    ]),
                    "ble-cps-1" => Ok(vec![GattCharacteristicInfo {
                        service_uuid: uuids::CPS_SERVICE.to_string(),
                        characteristic_uuid: uuids::CPS_MEASUREMENT.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    }]),
                    "ble-csc-1" => Ok(vec![GattCharacteristicInfo {
                        service_uuid: uuids::CSC_SERVICE.to_string(),
                        characteristic_uuid: uuids::CSC_MEASUREMENT.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    }]),
                    "ble-hr-1" => Ok(vec![GattCharacteristicInfo {
                        service_uuid: uuids::HR_SERVICE.to_string(),
                        characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    }]),
                    "ble-non-trainer-1" => Ok(vec![GattCharacteristicInfo {
                        service_uuid: uuids::HR_SERVICE.to_string(),
                        characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    }]),
                    _ => Err(BleError::DeviceNotFound { device_id: id }),
                }
            })
        }

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            let should_fail =
                self.fail_disconnect_for.lock().unwrap().as_deref() == Some(device_id);
            let id = device_id.to_string();
            self.disconnected_ids.lock().unwrap().push(id.clone());
            Box::pin(async move {
                if should_fail {
                    Err(BleError::GattFailed {
                        message: format!("simulated disconnect failure for {id}"),
                    })
                } else {
                    Ok(())
                }
            })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            let u = char_uuid.to_ascii_lowercase();
            Box::pin(async move {
                if u == uuids::FTMS_FEATURE {
                    // cadence + power + erg + sim supported
                    Ok(vec![0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00])
                } else if u == uuids::FTMS_POWER_RANGE {
                    Ok(vec![0x00, 0x00, 0xD0, 0x07, 0x01, 0x00])
                } else {
                    Err(BleError::GattFailed {
                        message: "unmocked read".to_string(),
                    })
                }
            })
        }

        fn write_characteristic(
            &self,
            device_id: &str,
            char_uuid: &str,
            data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.write_count.fetch_add(1, Ordering::SeqCst);
            self.write_log
                .lock()
                .unwrap()
                .push((char_uuid.to_string(), data.clone()));
            let tx = self.event_tx.clone();
            let dev_id = device_id.to_string();
            let cu = char_uuid.to_string();
            let reject_reset = self.reject_reset_opcode.load(Ordering::SeqCst);
            Box::pin(async move {
                // Simulate immediate FTMS Control Point indication [0x80, opcode, result]
                if cu.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT) && !data.is_empty() {
                    let opcode = data[0];
                    let result = if reject_reset && opcode == 0x01 {
                        0x02 // NOT_SUPPORTED on Reset (0x01)
                    } else {
                        0x01 // SUCCESS
                    };
                    let _ = tx
                        .send(TransportEvent::CharacteristicValue {
                            device_id: dev_id,
                            characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                            payload: vec![0x80, opcode, result],
                            received_mono_ms: 100,
                        })
                        .await;
                }
                Ok(())
            })
        }

        fn subscribe(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let should_fail = self
                .fail_subscribe_char
                .lock()
                .unwrap()
                .as_deref()
                .is_some_and(|u| u.eq_ignore_ascii_case(char_uuid));
            let cu = char_uuid.to_string();
            Box::pin(async move {
                if should_fail {
                    Err(BleError::InvalidCharacteristicCapability {
                        message: format!("simulated subscribe failure for {cu}"),
                    })
                } else {
                    Ok(())
                }
            })
        }

        fn unsubscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test]
    async fn ble_host_end_to_end_trainer_plus_cps_csc_hr_disconnect_reconnect_recover_and_three_step_release()
     {
        let (tx, rx) = mpsc::channel(128);
        let transport = Arc::new(MockFullBleTransport::new(tx.clone()));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-ble-host-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let t0 = EngineTime::new(10.0, 1_764_748_800.0, 0);
        let mut engine = CycleKitCoreEngine::with_options(
            RuntimeConfig::default(),
            EngineOptions {
                user_data_dir: Some(tmp_dir.clone()),
                training_state_path: Some(tmp_dir.join("training-state.json")),
                fixture_dir: Some(synthetic_workout_fixture_dir(&tmp_dir)),
                initial_time: Some(t0),
            },
        );

        // 1. Scan discovers FTMS trainer + CPS + CSC + HR
        let scan = ble_host.scan(60).await.expect("scan succeeds");
        assert_eq!(scan["devices"].as_array().unwrap().len(), 4);

        // 2. Connect all 4 peripherals concurrently on single BleTransport
        let tr = ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .expect("connect trainer");
        assert_eq!(tr["protocol"], "ftms");
        let _ = ble_host
            .connect_device(DeviceKind::PowerMeter, "ble-cps-1", 5_000)
            .await
            .expect("connect CPS");
        let _ = ble_host
            .connect_device(DeviceKind::CadenceSpeed, "ble-csc-1", 5_000)
            .await
            .expect("connect CSC");
        let _ = ble_host
            .connect_device(DeviceKind::HeartRate, "ble-hr-1", 5_000)
            .await
            .expect("connect HR");
        assert_eq!(ble_host.sensor_session().active_count(), 3);

        // 3. Create workout and send FTMS ERG 220W through TrainerControlSession
        engine
            .dispatch_command(
                "activity.create",
                &json!({
                    "fixture": "csp-test-ride-5.json",
                    "setup": {
                        "workoutId": "csp-test-ride-5",
                        "baselineFtpWatts": 250,
                        "intensityPercent": 100,
                        "globalControlMode": "erg"
                    }
                }),
                t0,
                None,
            )
            .expect("activity.create");
        ble_host.set_activity_active(true);

        let erg_res = ble_host
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 220 }, &mut engine, t0)
            .await
            .expect("ERG 220W");
        assert_eq!(erg_res.outcome, ControlCommandOutcome::Confirmed);
        assert_eq!(erg_res.opcode_or_page, 0x05);

        // 4. Multi-sensor telemetry: Trainer 215W/88rpm + CPS 225W + CSC crank 90rpm + HR 148bpm
        let t1 = EngineTime::new(11.0, 1_764_748_801.0, 0);
        // Trainer 0x2AD2: flags=0x0044 (speed=30.00, cadence=88.0, power=215W)
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "ble-trainer-1".to_string(),
            characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
            payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xD7, 0x00],
            received_mono_ms: 11_000,
        })
        .await
        .unwrap();
        // CPS 0x2A63: flags=0x0000, power=225W (0x00E1) -> higher priority than trainer!
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "ble-cps-1".to_string(),
            characteristic_uuid: uuids::CPS_MEASUREMENT.to_string(),
            payload: vec![0x00, 0x00, 0xE1, 0x00],
            received_mono_ms: 11_010,
        })
        .await
        .unwrap();
        // HR 0x2A37: 8-bit HR = 148 bpm
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "ble-hr-1".to_string(),
            characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
            payload: vec![0x00, 148],
            received_mono_ms: 11_020,
        })
        .await
        .unwrap();
        ble_host.drain_transport_events(&mut engine, t1);

        let snap = engine.snapshot(t1);
        assert_eq!(
            snap["telemetry"]["power"]["value"], 225.0,
            "CPS power_meter must win priority over trainer power"
        );
        assert_eq!(snap["telemetry"]["power"]["source"], "power_meter");
        assert_eq!(snap["telemetry"]["heart_rate"]["value"], 148.0);
        assert_eq!(snap["telemetry"]["cadence"]["value"], 88.0);
        assert_eq!(snap["telemetry"]["raw_trainer_speed"]["value"], 30.0);

        // 5. Simulate unexpected trainer disconnect -> #11 manual reconnect -> ZERO GATT writes!
        let t2 = EngineTime::new(12.0, 1_764_748_802.0, 0);
        tx.send(TransportEvent::Disconnected {
            device_id: "ble-trainer-1".to_string(),
            reason: "link_loss".to_string(),
        })
        .await
        .unwrap();
        ble_host.drain_transport_events(&mut engine, t2);
        assert!(ble_host.trainer_session().unwrap().is_control_uncertain());

        let writes_before_reconnect = transport.write_count.load(Ordering::SeqCst);
        let reconn = ble_host
            .reconnect_device(DeviceKind::Trainer, "ble-trainer-1")
            .await
            .expect("manual reconnect succeeds");
        assert_eq!(reconn["success"], true);
        assert_eq!(reconn["recovery_required"], true);
        assert_eq!(reconn["control_writes_performed"], 0);
        assert_eq!(
            transport.write_count.load(Ordering::SeqCst),
            writes_before_reconnect,
            "ZERO GATT writes permitted during reconnect!"
        );

        // 6. Explicit recovery ERG command succeeds after reconnect
        let t3 = EngineTime::new(13.0, 1_764_748_803.0, 0);
        let recov = ble_host
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 220 }, &mut engine, t3)
            .await
            .expect("explicit recovery ERG succeeds");
        assert_eq!(recov.outcome, ControlCommandOutcome::Confirmed);

        // 7. Safe shutdown runs full 3-step release (Neutral 0x11 -> Stop 0x08 -> Reset 0x01) + disconnects all!
        let t4 = EngineTime::new(14.0, 1_764_748_804.0, 0);
        let shutdown_facts = ble_host.shutdown(3800, &mut engine, t4).await;
        assert_eq!(shutdown_facts["safe"], true);
        assert_eq!(shutdown_facts["release"]["status"], "confirmed");
        assert_eq!(
            shutdown_facts["shutdown"]["trainer_disconnect_confirmed"],
            true
        );
        assert_eq!(
            shutdown_facts["shutdown"]["heart_rate_disconnect_confirmed"],
            true
        );
        let steps = shutdown_facts["release"]["steps"].as_array().unwrap();
        assert!(
            steps
                .iter()
                .any(|s| s["phase"] == "neutral" && s["response_code"] == "SUCCESS")
                && steps
                    .iter()
                    .any(|s| s["phase"] == "stop" && s["response_code"] == "SUCCESS")
                && steps
                    .iter()
                    .any(|s| s["phase"] == "reset" && s["response_code"] == "SUCCESS"),
            "expected full 3-step release, got {steps:?}"
        );
        let disconn = transport.disconnected_ids.lock().unwrap().clone();
        assert!(disconn.contains(&"ble-trainer-1".to_string()));
        assert!(disconn.contains(&"ble-cps-1".to_string()));
        assert!(disconn.contains(&"ble-csc-1".to_string()));
        assert!(disconn.contains(&"ble-hr-1".to_string()));
        assert!(
            !engine.is_activity_active(),
            "active workout/WAL must be finalized on BLE shutdown"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn shutdown_honestly_reports_failed_hr_disconnect_and_cleans_sensor_only_links_and_rejects_non_trainer()
     {
        // 1. Non-FTMS / non-FE-C device fails closed with UNSUPPORTED_TRAINER_PROTOCOL & disconnects.
        let (tx, rx) = mpsc::channel(32);
        let transport = Arc::new(MockFullBleTransport::new(tx));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());
        let err = ble_host
            .connect_device(DeviceKind::Trainer, "ble-non-trainer-1", 5_000)
            .await
            .expect_err("non-trainer must fail closed");
        assert_eq!(err.code, "UNSUPPORTED_TRAINER_PROTOCOL");
        assert!(
            transport
                .disconnected_ids
                .lock()
                .unwrap()
                .contains(&"ble-non-trainer-1".to_string())
        );

        // 2. Sensor-only shutdown (HR connected without trainer) MUST still disconnect HR (no handle leak).
        let _ = ble_host
            .connect_device(DeviceKind::HeartRate, "ble-hr-1", 5_000)
            .await
            .expect("connect HR only");
        let mut engine = CycleKitCoreEngine::new(RuntimeConfig::default());
        let t0 = EngineTime::new(1.0, 1_764_748_800.0, 0);
        let sensor_only_facts = ble_host.shutdown(3800, &mut engine, t0).await;
        assert_eq!(sensor_only_facts["safe"], false);
        assert_eq!(
            sensor_only_facts["shutdown"]["trainer_disconnect_confirmed"],
            false
        );
        assert_eq!(
            sensor_only_facts["shutdown"]["heart_rate_disconnect_confirmed"],
            true
        );
        assert!(
            transport
                .disconnected_ids
                .lock()
                .unwrap()
                .contains(&"ble-hr-1".to_string())
        );

        // 3. Connected trainer + HR where HR disconnect fails -> MUST report heart_rate_disconnect_confirmed=false & safe=false!
        let (tx2, rx2) = mpsc::channel(32);
        let transport2 = Arc::new(MockFullBleTransport::new(tx2));
        *transport2.fail_disconnect_for.lock().unwrap() = Some("ble-hr-1".to_string());
        let mut ble_host2 = BleRuntimeHost::with_transport(
            Arc::clone(&transport2),
            rx2,
            ReconnectPolicy::default(),
        );
        ble_host2
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host2
            .connect_device(DeviceKind::HeartRate, "ble-hr-1", 5_000)
            .await
            .unwrap();
        let failed_hr_facts = ble_host2.shutdown(3800, &mut engine, t0).await;
        assert_eq!(failed_hr_facts["release"]["status"], "confirmed");
        assert_eq!(
            failed_hr_facts["shutdown"]["trainer_disconnect_confirmed"],
            true
        );
        assert_eq!(
            failed_hr_facts["shutdown"]["heart_rate_disconnect_confirmed"], false,
            "failed HR disconnect MUST NOT be fabricated as true!"
        );
        assert_eq!(
            failed_hr_facts["safe"], false,
            "safe MUST be false when HR disconnect failed!"
        );
    }

    #[tokio::test]
    async fn audit_regressions_stop_settlement_subscribe_fail_closed_erg_cap_sensor_reconnect_and_clean_disconnect_shutdown()
     {
        let (tx, rx) = mpsc::channel(64);
        let transport = Arc::new(MockFullBleTransport::new(tx.clone()));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());
        let mut engine = CycleKitCoreEngine::new(RuntimeConfig::default());
        let t0 = EngineTime::new(1.0, 1_764_748_800.0, 0);

        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host
            .connect_device(DeviceKind::HeartRate, "ble-hr-1", 5_000)
            .await
            .unwrap();

        // 1. P1-7: ERG cap rejects > max_erg_watts (2000W) before GATT write; SIM grade clamped to [-10, +20].
        let cap_err = ble_host
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 2500 }, &mut engine, t0)
            .await
            .expect_err("ERG > 2000W must reject");
        assert_eq!(cap_err.code, "ERG_CAP_EXCEEDED");

        let sim_ok = ble_host
            .execute_trainer_control(
                BleTrainerControlOp::SetSim {
                    wind_mps: 0.0,
                    grade_percent: 35.0,
                    crr: 0.004,
                    cw: 0.51,
                },
                &mut engine,
                t0,
            )
            .await
            .expect("SIM grade clamped to +20% succeeds");
        assert_eq!(sim_ok.outcome, ControlCommandOutcome::Confirmed);
        {
            let log = transport.write_log.lock().unwrap();
            let sim_write = log
                .iter()
                .rev()
                .find(|(_, b)| b.first() == Some(&0x11))
                .expect("SIM 0x11 write");
            // FTMS grade bytes [3..5] LE i16 in 0.01% units -> +20.00% = +2000 (0x07D0)
            let grade_raw = i16::from_le_bytes([sim_write.1[3], sim_write.1[4]]);
            assert_eq!(grade_raw, 2000, "SIM grade must be clamped to +20.0%");
        }

        // 2. P1-1 + Fix 2: Release returns Stop (0x08) Confirmed when Neutral + Stop succeeded
        // even if trailing Reset (0x01) returns NOT_SUPPORTED!
        transport.reject_reset_opcode.store(true, Ordering::SeqCst);
        let rel = ble_host
            .execute_trainer_control(
                BleTrainerControlOp::Release {
                    reacquire: false,
                    remaining_budget_ms: Some(3_800),
                },
                &mut engine,
                t0,
            )
            .await
            .expect("release runs");
        assert_eq!(
            rel.opcode_or_page, 0x08,
            "release settlement MUST report Stop (0x08), not Reset (0x01)"
        );
        assert_eq!(rel.outcome, ControlCommandOutcome::Confirmed);
        assert_eq!(
            rel.release_summary.as_ref().unwrap().confirmation,
            ReleaseConfirmationLevel::Confirmed
        );
        transport.reject_reset_opcode.store(false, Ordering::SeqCst);

        // 3. P0-6 + P0-5: Reconnect MUST fail closed & disconnect if 0x2AD9 subscribe fails; when it
        // succeeds, TrainerControlSession MUST be control_uncertain=true & recovery_required=true!
        *transport.fail_subscribe_char.lock().unwrap() =
            Some(uuids::FTMS_CONTROL_POINT.to_string());
        let sub_err = ble_host
            .reconnect_device(DeviceKind::Trainer, "ble-trainer-1")
            .await
            .expect_err("failed 0x2AD9 subscribe on reconnect must fail closed");
        assert_eq!(sub_err.code, "INVALID_CHARACTERISTIC_CAPABILITY");
        assert!(
            transport
                .disconnected_ids
                .lock()
                .unwrap()
                .contains(&"ble-trainer-1".to_string())
        );

        *transport.fail_subscribe_char.lock().unwrap() = None;
        let reconn_ok = ble_host
            .reconnect_device(DeviceKind::Trainer, "ble-trainer-1")
            .await
            .expect("trainer reconnect succeeds");
        assert_eq!(reconn_ok["recovery_required"], true);
        assert_eq!(reconn_ok["control_uncertain"], true);
        assert!(ble_host.trainer_session().unwrap().is_control_uncertain());
        assert!(ble_host.trainer_session().unwrap().is_recovery_required());

        // 4. P1-3: Auxiliary sensor (HR) unexpected disconnect + reconnect re-subscribes cleanly with 0 GATT writes!
        tx.send(TransportEvent::Disconnected {
            device_id: "ble-hr-1".to_string(),
            reason: "hr_drop".to_string(),
        })
        .await
        .unwrap();
        ble_host.drain_transport_events(&mut engine, t0);
        let hr_reconn = ble_host
            .reconnect_device(DeviceKind::HeartRate, "ble-hr-1")
            .await
            .expect("HR reconnect succeeds");
        assert_eq!(hr_reconn["success"], true);
        assert_eq!(hr_reconn["kind"], "heart_rate");
        assert_eq!(hr_reconn["control_writes_performed"], 0);

        // 5. P1-5: Recover control, explicitly disconnect trainer BEFORE shutdown -> honest safe shutdown without false alarm!
        let _ = ble_host
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 150 }, &mut engine, t0)
            .await
            .expect("recovery ERG clears uncertain");
        ble_host
            .disconnect_device(DeviceKind::Trainer)
            .await
            .expect("explicit disconnect");
        let clean_shut = ble_host.shutdown(3800, &mut engine, t0).await;
        assert_eq!(clean_shut["safe"], true);
        assert_eq!(clean_shut["release"]["status"], "not_required");
        assert_eq!(clean_shut["shutdown"]["trainer_disconnect_confirmed"], true);
        assert_eq!(
            clean_shut["shutdown"]["heart_rate_disconnect_confirmed"],
            true
        );
    }

    /// Flexible mock transport for `AUD-01`, `AUD-02`, and `AUD-04` deterministic Codex repros.
    struct ReproBleTransport {
        event_tx: mpsc::Sender<TransportEvent>,
        writes: WriteLog,
        write_count: Arc<AtomicUsize>,
        connect_calls: Arc<AtomicUsize>,
        fail_connects_remaining: Arc<AtomicUsize>,
        disconnect_calls: Arc<AtomicUsize>,
        fail_disconnects_remaining: Arc<AtomicUsize>,
        suppress_indication_for_opcode: Arc<Mutex<Option<u8>>>,
        hold_write_notify: Arc<Mutex<Option<Arc<tokio::sync::Notify>>>>,
        write_entered: Arc<tokio::sync::Notify>,
    }

    impl ReproBleTransport {
        fn new(event_tx: mpsc::Sender<TransportEvent>) -> Self {
            Self {
                event_tx,
                writes: Arc::new(Mutex::new(Vec::new())),
                write_count: Arc::new(AtomicUsize::new(0)),
                connect_calls: Arc::new(AtomicUsize::new(0)),
                fail_connects_remaining: Arc::new(AtomicUsize::new(0)),
                disconnect_calls: Arc::new(AtomicUsize::new(0)),
                fail_disconnects_remaining: Arc::new(AtomicUsize::new(0)),
                suppress_indication_for_opcode: Arc::new(Mutex::new(None)),
                hold_write_notify: Arc::new(Mutex::new(None)),
                write_entered: Arc::new(tokio::sync::Notify::new()),
            }
        }
    }

    impl BleTransport for ReproBleTransport {
        fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
            Box::pin(async { Ok(BleAdapterState::PoweredOn) })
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
            Box::pin(async { Ok(Vec::new()) })
        }

        fn connect(
            &self,
            device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
            self.connect_calls.fetch_add(1, Ordering::SeqCst);
            let fail = self
                .fail_connects_remaining
                .try_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                    if v > 0 { Some(v - 1) } else { None }
                })
                .is_ok();
            let id = device_id.to_string();
            Box::pin(async move {
                if fail {
                    return Err(BleError::DeviceNotFound { device_id: id });
                }
                Ok(vec![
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
                            indicate: true,
                            ..Default::default()
                        },
                    },
                ])
            })
        }

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            self.disconnect_calls.fetch_add(1, Ordering::SeqCst);
            let fail = self
                .fail_disconnects_remaining
                .try_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                    if v > 0 { Some(v - 1) } else { None }
                })
                .is_ok();
            let id = device_id.to_string();
            Box::pin(async move {
                if fail {
                    Err(BleError::GattFailed {
                        message: format!("disconnect failed for {id}"),
                    })
                } else {
                    Ok(())
                }
            })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            let u = char_uuid.to_ascii_lowercase();
            Box::pin(async move {
                if u == uuids::FTMS_FEATURE {
                    Ok(vec![0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00])
                } else if u == uuids::FTMS_POWER_RANGE {
                    Ok(vec![0x00, 0x00, 0xD0, 0x07, 0x01, 0x00])
                } else {
                    Err(BleError::GattFailed {
                        message: "unmocked read".to_string(),
                    })
                }
            })
        }

        fn write_characteristic(
            &self,
            device_id: &str,
            char_uuid: &str,
            data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.write_count.fetch_add(1, Ordering::SeqCst);
            self.writes
                .lock()
                .unwrap()
                .push((char_uuid.to_string(), data.clone()));
            let tx = self.event_tx.clone();
            let dev_id = device_id.to_string();
            let cu = char_uuid.to_string();
            let suppress = *self.suppress_indication_for_opcode.lock().unwrap();
            let hold = self.hold_write_notify.lock().unwrap().take();
            let entered = Arc::clone(&self.write_entered);
            Box::pin(async move {
                if let Some(notify) = hold {
                    entered.notify_one();
                    notify.notified().await;
                }
                if cu.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT) && !data.is_empty() {
                    let opcode = data[0];
                    if suppress != Some(opcode) {
                        let _ = tx
                            .send(TransportEvent::CharacteristicValue {
                                device_id: dev_id,
                                characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                                payload: vec![0x80, opcode, 0x01],
                                received_mono_ms: 100,
                            })
                            .await;
                    }
                }
                Ok(())
            })
        }

        fn subscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn unsubscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }
    }

    /// Exact Codex `AUD-01` repro: failed `disconnect` MUST NOT consume `trainer_id` or fabricate
    /// `trainer_disconnect_confirmed = true` / `safe = true`; retry must invoke `disconnect` again!
    #[tokio::test]
    async fn aud_01_failed_disconnect_preserves_trainer_id_retries_honestly_and_never_fabricates_safe()
     {
        let (tx, rx) = mpsc::channel(64);
        let transport = Arc::new(ReproBleTransport::new(tx));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());
        let mut engine = CycleKitCoreEngine::new(RuntimeConfig::default());
        let t0 = EngineTime::new(1.0, 1_764_748_800.0, 0);

        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let _ = ble_host
            .execute_trainer_control(BleTrainerControlOp::RequestControl, &mut engine, t0)
            .await
            .unwrap();
        let _ = ble_host
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 200 }, &mut engine, t0)
            .await
            .unwrap();

        // Always fail disconnect (3 times: 2 explicit disconnects + shutdown)
        transport
            .fail_disconnects_remaining
            .store(10, Ordering::SeqCst);
        let err1 = ble_host
            .disconnect_device(DeviceKind::Trainer)
            .await
            .expect_err("first disconnect must fail");
        assert_eq!(err1.code, "BLE_GATT_FAILED");
        let err2 = ble_host
            .disconnect_device(DeviceKind::Trainer)
            .await
            .expect_err("second disconnect MUST still hit transport and fail");
        assert_eq!(err2.code, "BLE_GATT_FAILED");
        assert!(
            transport.disconnect_calls.load(Ordering::SeqCst) >= 2,
            "disconnect MUST genuinely retry against transport"
        );

        let shut_fail = ble_host.shutdown(3800, &mut engine, t0).await;
        assert_eq!(shut_fail["shutdown"]["trainer_disconnect_confirmed"], false);
        assert_eq!(shut_fail["safe"], false);
        assert!(transport.disconnect_calls.load(Ordering::SeqCst) >= 3);

        // Fail-once -> retry-succeeds -> shutdown cleanly confirms!
        let (tx2, rx2) = mpsc::channel(64);
        let transport2 = Arc::new(ReproBleTransport::new(tx2));
        let mut ble_host2 = BleRuntimeHost::with_transport(
            Arc::clone(&transport2),
            rx2,
            ReconnectPolicy::default(),
        );
        ble_host2
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let _ = ble_host2
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 200 }, &mut engine, t0)
            .await
            .unwrap();
        transport2
            .fail_disconnects_remaining
            .store(1, Ordering::SeqCst);
        assert!(
            ble_host2
                .disconnect_device(DeviceKind::Trainer)
                .await
                .is_err()
        );
        // Retry succeeds (trainer was uncertain after failed disconnect, so release runs if needed or clean disconnect).
        ble_host2
            .disconnect_device(DeviceKind::Trainer)
            .await
            .expect("second disconnect succeeds");
        assert_eq!(transport2.disconnect_calls.load(Ordering::SeqCst), 2);
        // Re-verify fresh clean path: connect -> release -> disconnect -> shutdown => safe: true.
        let (tx3, rx3) = mpsc::channel(64);
        let transport3 = Arc::new(ReproBleTransport::new(tx3));
        let mut ble_host3 = BleRuntimeHost::with_transport(
            Arc::clone(&transport3),
            rx3,
            ReconnectPolicy::default(),
        );
        ble_host3
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let _ = ble_host3
            .execute_trainer_control(BleTrainerControlOp::SetErg { watts: 200 }, &mut engine, t0)
            .await
            .unwrap();
        transport3
            .fail_disconnects_remaining
            .store(1, Ordering::SeqCst);
        assert!(
            ble_host3
                .disconnect_device(DeviceKind::Trainer)
                .await
                .is_err()
        );
        // Shutdown after a failed explicit disconnect still runs 3-step release AND confirms disconnect on retry!
        let shut_ok = ble_host3.shutdown(3800, &mut engine, t0).await;
        assert_eq!(shut_ok["release"]["status"], "confirmed");
        assert_eq!(shut_ok["shutdown"]["trainer_disconnect_confirmed"], true);
        assert_eq!(shut_ok["safe"], true);
    }

    /// Exact Codex `AUD-02` repros (a/b/c): cancelling an in-flight ERG indication wait,
    /// cancelling a pending GATT write, or cancelling an in-progress release MUST settle/quarantine
    /// `in_flight` so `shutdown_ble_only` executes `Stop (0x08)` cleanly!
    #[tokio::test]
    async fn aud_02_cancelled_inflight_erg_write_indication_and_release_all_still_execute_stop_on_shutdown()
     {
        // (a) SetErg(200) write succeeds, NO Indication arrives, cancel fires -> shutdown MUST emit Stop (0x08)!
        let (tx, rx) = mpsc::channel(64);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let transport = Arc::new(ReproBleTransport::new(tx));
        *transport.suppress_indication_for_opcode.lock().unwrap() = Some(0x05);
        let mut ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();

        let cancel_trigger = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(60)).await;
            let _ = cancel_tx.send(true);
        });
        let erg_err = ble_host
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 200 }, true)
            .await
            .expect_err("ERG wait must cancel on shutdown");
        assert_eq!(erg_err.code, "SHUTDOWN_CANCELLED");
        let _ = cancel_trigger.await;

        assert!(
            !ble_host.trainer_session().unwrap().has_in_flight(),
            "in_flight MUST be cleared on cancel"
        );
        let outcome = ble_host.shutdown_ble_only(3800, true).await;
        let opcodes: Vec<u8> = transport
            .writes
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, b)| b.first().copied())
            .collect();
        assert!(
            opcodes.contains(&0x08),
            "shutdown MUST write Stop (0x08) after cancelled ERG, got opcodes {opcodes:?}"
        );
        assert!(
            !outcome.facts["release"]["steps"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(outcome.facts["release"]["status"], "confirmed");
        assert_eq!(outcome.facts["safe"], true);

        // (b) Cancel during pending `write_characteristic` -> shutdown STILL writes Stop (0x08)!
        let (tx2, rx2) = mpsc::channel(64);
        let (cancel_tx2, cancel_rx2) = watch::channel(false);
        let transport2 = Arc::new(ReproBleTransport::new(tx2));
        let mut ble_host2 = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport2),
            rx2,
            ReconnectPolicy::default(),
            cancel_rx2,
        );
        ble_host2
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let _ = ble_host2
            .execute_trainer_control_decoupled(BleTrainerControlOp::RequestControl, true)
            .await
            .unwrap();
        let hold = Arc::new(tokio::sync::Notify::new());
        *transport2.hold_write_notify.lock().unwrap() = Some(Arc::clone(&hold));
        let entered = Arc::clone(&transport2.write_entered);
        let cancel_trigger2 = tokio::spawn(async move {
            entered.notified().await;
            let _ = cancel_tx2.send(true);
        });
        let w_err = ble_host2
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 200 }, true)
            .await
            .expect_err("pending write must cancel on shutdown");
        assert_eq!(w_err.code, "SHUTDOWN_CANCELLED");
        let _ = cancel_trigger2.await;
        drop(hold);

        let outcome2 = ble_host2.shutdown_ble_only(3800, true).await;
        let opcodes2: Vec<u8> = transport2
            .writes
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, b)| b.first().copied())
            .collect();
        assert!(
            opcodes2.contains(&0x08),
            "shutdown MUST write Stop (0x08) after cancelled write, got {opcodes2:?}"
        );
        assert_eq!(outcome2.facts["release"]["status"], "confirmed");

        // (c) Cancel during in-progress release (Neutral 0x11 suppressed & cancelled) -> shutdown
        // still completes cleanly within budget and NEVER fabricates `safe: true` because 0x11 is quarantined!
        let (tx3, rx3) = mpsc::channel(64);
        let (cancel_tx3, cancel_rx3) = watch::channel(false);
        let transport3 = Arc::new(ReproBleTransport::new(tx3));
        *transport3.suppress_indication_for_opcode.lock().unwrap() = Some(0x11);
        let mut ble_host3 = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport3),
            rx3,
            ReconnectPolicy::default(),
            cancel_rx3,
        );
        ble_host3
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let _ = ble_host3
            .execute_trainer_control_decoupled(BleTrainerControlOp::RequestControl, true)
            .await
            .unwrap();
        let cancel_trigger3 = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(60)).await;
            let _ = cancel_tx3.send(true);
        });
        let rel_err = ble_host3
            .execute_trainer_control_decoupled(
                BleTrainerControlOp::Release {
                    reacquire: false,
                    remaining_budget_ms: Some(3_800),
                },
                true,
            )
            .await
            .expect_err("in-progress release must cancel cleanly");
        assert_eq!(rel_err.code, "SHUTDOWN_CANCELLED");
        let _ = cancel_trigger3.await;

        let outcome3 = ble_host3.shutdown_ble_only(3800, true).await;
        let opcodes3: Vec<u8> = transport3
            .writes
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, b)| b.first().copied())
            .collect();
        assert!(
            opcodes3.contains(&0x08),
            "shutdown MUST execute Stop (0x08) after interrupted release, got {opcodes3:?}"
        );
        assert_eq!(outcome3.facts["release"]["status"], "shallow_stop");
        assert_eq!(
            outcome3.facts["safe"], false,
            "MUST NOT fabricate safe: true when Neutral was quarantined"
        );
    }

    /// Exact Codex `AUD-04` repros (a/b): auto-reconnect drives `ReconnectStateMachine::on_retry_timer_fired`
    /// so attempts increment `1 -> 2 -> 3` across failures and either succeed with `recovery_required=true`
    /// or run all `max_attempts` to exhaustion cleanly!
    #[tokio::test]
    async fn aud_04_auto_reconnect_drives_fsm_on_retry_timer_fired_retries_and_exhausts_cleanly() {
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 500,
            max_window_ms: 5_000,
            max_attempts: 5,
        };

        // (a) Fail attempts 1 & 2, succeed at attempt 3!
        let (tx, rx) = mpsc::channel(32);
        let transport = Arc::new(ReproBleTransport::new(tx.clone()));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, fast_policy.clone());
        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host.set_activity_active(true);
        let initial_connects = transport.connect_calls.load(Ordering::SeqCst);

        // Device powered off for first 2 reconnect attempts, powered back on at attempt 3.
        transport.fail_connects_remaining.store(2, Ordering::SeqCst);
        tx.send(TransportEvent::Disconnected {
            device_id: "ble-trainer-1".to_string(),
            reason: "power_loss".to_string(),
        })
        .await
        .unwrap();
        let _ = ble_host.drain_transport_events_buffered();

        // Attempt 1 fails & reschedules!
        tokio::time::sleep(Duration::from_millis(5)).await;
        assert!(ble_host.poll_auto_reconnect().await.is_none());
        assert_eq!(
            ble_host
                .reconnect_executor()
                .status(DeviceKind::Trainer)
                .unwrap()
                .attempts,
            1
        );

        // Attempt 2 fails & reschedules!
        tokio::time::sleep(Duration::from_millis(5)).await;
        assert!(ble_host.poll_auto_reconnect().await.is_none());
        assert_eq!(
            ble_host
                .reconnect_executor()
                .status(DeviceKind::Trainer)
                .unwrap()
                .attempts,
            2
        );

        // Attempt 3 succeeds with recovery_required == true & control_uncertain == true!
        tokio::time::sleep(Duration::from_millis(5)).await;
        let ev3 = ble_host
            .poll_auto_reconnect()
            .await
            .expect("attempt 3 MUST succeed");
        assert!(matches!(
            ev3,
            BleEngineEvent::AutoReconnected {
                kind: DeviceKind::Trainer,
                ..
            }
        ));
        assert_eq!(
            transport.connect_calls.load(Ordering::SeqCst) - initial_connects,
            3
        );
        assert!(ble_host.trainer_session().unwrap().is_control_uncertain());
        assert!(ble_host.trainer_session().unwrap().is_recovery_required());

        // (b) Device stays powered off -> all 5 `max_attempts` run to Exhausted cleanly!
        let (tx2, rx2) = mpsc::channel(32);
        let transport2 = Arc::new(ReproBleTransport::new(tx2.clone()));
        let mut ble_host2 =
            BleRuntimeHost::with_transport(Arc::clone(&transport2), rx2, fast_policy);
        ble_host2
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host2.set_activity_active(true);
        let init_c2 = transport2.connect_calls.load(Ordering::SeqCst);

        transport2
            .fail_connects_remaining
            .store(100, Ordering::SeqCst);
        tx2.send(TransportEvent::Disconnected {
            device_id: "ble-trainer-1".to_string(),
            reason: "power_loss".to_string(),
        })
        .await
        .unwrap();
        let _ = ble_host2.drain_transport_events_buffered();

        for expected in 1..=5u32 {
            tokio::time::sleep(Duration::from_millis(5)).await;
            assert!(ble_host2.poll_auto_reconnect().await.is_none());
            assert_eq!(
                ble_host2
                    .reconnect_executor()
                    .status(DeviceKind::Trainer)
                    .unwrap()
                    .attempts,
                expected
            );
        }
        assert_eq!(
            ble_host2
                .reconnect_executor()
                .status(DeviceKind::Trainer)
                .unwrap()
                .phase,
            ReconnectPhase::Exhausted
        );
        assert_eq!(transport2.connect_calls.load(Ordering::SeqCst) - init_c2, 5);
        assert!(!ble_host2.has_due_auto_reconnect());
    }

    /// Confirms `AUD-03` contract alignment: when `max_erg_watts = 250` (e.g. from `CYCLEKIT_BLE_MAX_ERG_WATTS=250`),
    /// `SetErg(251)` returns `ERG_CAP_EXCEEDED` with ZERO GATT writes!
    #[tokio::test]
    async fn aud_03_safety_limits_rejects_erg_251w_with_zero_gatt_writes() {
        let (tx, rx) = mpsc::channel(16);
        let transport = Arc::new(ReproBleTransport::new(tx));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());
        ble_host.set_safety_limits(BleSafetyLimits(cyclekit_core::BleSafetyLimits {
            max_erg_watts: 250,
            ..cyclekit_core::BleSafetyLimits::default()
        }));
        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        let writes_before = transport.write_count.load(Ordering::SeqCst);
        let err = ble_host
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 251 }, true)
            .await
            .expect_err("251W must be rejected when cap is 250W");
        assert_eq!(err.code, "ERG_CAP_EXCEEDED");
        assert_eq!(
            transport.write_count.load(Ordering::SeqCst),
            writes_before,
            "ZERO GATT writes permitted when ERG exceeds safety cap"
        );
    }

    /// `R2-01` (Rust side): `CYCLEKIT_BLE_MAX_ERG_WATTS` MUST enforce strict ASCII integer-only
    /// parsing in `1..=2000` and fail closed with `INVALID_SAFETY_LIMIT` on floats/signs/bounds/garbage.
    #[test]
    fn r2_01_strict_max_erg_watts_parser_fails_closed() {
        assert_eq!(BleSafetyLimits::parse_max_erg_watts(None).unwrap(), 2_000);
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("")).unwrap(),
            2_000
        );
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("   ")).unwrap(),
            2_000
        );
        assert_eq!(BleSafetyLimits::parse_max_erg_watts(Some("1")).unwrap(), 1);
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("250")).unwrap(),
            250
        );
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some(" 2000 ")).unwrap(),
            2_000
        );

        for invalid in [
            "250.0",
            "250.5",
            "-1",
            "0",
            "2001",
            "abc",
            "+250",
            "250W",
            "1e2",
            "99999999999999999",
        ] {
            let err = BleSafetyLimits::parse_max_erg_watts(Some(invalid))
                .expect_err(&format!("invalid value {invalid:?} MUST fail closed"));
            assert_eq!(err.code, "INVALID_SAFETY_LIMIT", "input={invalid:?}");
            assert_eq!(err.stage, "runtime", "input={invalid:?}");
        }
    }

    /// `R2-03`: Late/stale auto-reconnect completion arriving after `set_activity_active(false)`
    /// + `disconnect_device` MUST NOT resurrect trainer state or emit `AutoReconnected`, and MUST
    /// issue detached cleanup disconnect. Meanwhile, a stale auto-reconnect superseded by manual
    /// `reconnect_device` MUST NOT disturb or disconnect the newer manual trainer session!
    #[tokio::test]
    async fn r2_03_stale_auto_reconnect_epoch_blocks_resurrection_and_protects_manual_reconnect() {
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 500,
            max_window_ms: 5_000,
            max_attempts: 5,
        };

        // (a) Activity ended + explicit disconnect while auto-reconnect is in flight:
        // stale `Connected` completion MUST be rejected and detached disconnect MUST run.
        let (tx, rx) = mpsc::channel(32);
        let transport = Arc::new(ReproBleTransport::new(tx.clone()));
        let mut ble_host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, fast_policy.clone());
        ble_host
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host.set_activity_active(true);

        tx.send(TransportEvent::Disconnected {
            device_id: "ble-trainer-1".to_string(),
            reason: "drop".to_string(),
        })
        .await
        .unwrap();
        let _ = ble_host.drain_transport_events_buffered();
        tokio::time::sleep(Duration::from_millis(5)).await;

        let (_t, req, attempt_cancel_rx) = ble_host
            .prepare_due_auto_reconnect()
            .expect("due auto-reconnect prepared");
        assert_eq!(*attempt_cancel_rx.borrow(), AttemptCancelReason::None);

        // Activity ends + user explicitly disconnects trainer before stale completion arrives!
        ble_host.set_activity_active(false);
        assert_eq!(
            *attempt_cancel_rx.borrow(),
            AttemptCancelReason::StopAndDisconnect
        );
        ble_host
            .disconnect_device(DeviceKind::Trainer)
            .await
            .unwrap();
        let disconnects_after_explicit = transport.disconnect_calls.load(Ordering::SeqCst);

        // Stale `Connected` result arrives late -> MUST return None, keep trainer disconnected,
        // and issue detached cleanup disconnect so no orphaned BLE link lingers!
        let ev = ble_host.complete_auto_reconnect_attempt(
            req,
            AutoReconnectIoResult::Connected {
                device_id: "ble-trainer-1".to_string(),
                protocol: DeviceProtocol::Ftms,
            },
        );
        assert!(
            ev.is_none(),
            "stale auto-reconnect after activity end MUST NOT emit AutoReconnected"
        );
        assert!(
            ble_host.trainer_session().is_none(),
            "stale auto-reconnect MUST NOT resurrect trainer session"
        );
        assert_eq!(
            ble_host
                .reconnect_executor()
                .status(DeviceKind::Trainer)
                .unwrap()
                .phase,
            ReconnectPhase::Cancelled
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(
            transport.disconnect_calls.load(Ordering::SeqCst) > disconnects_after_explicit,
            "detached cleanup disconnect MUST close orphaned BLE link"
        );

        // (b) Auto-reconnect superseded by manual `reconnect_device`:
        // stale `Connected` completion MUST return None and MUST NOT disconnect the manual session!
        let (tx2, rx2) = mpsc::channel(32);
        let transport2 = Arc::new(ReproBleTransport::new(tx2.clone()));
        let mut ble_host2 =
            BleRuntimeHost::with_transport(Arc::clone(&transport2), rx2, fast_policy);
        ble_host2
            .connect_device(DeviceKind::Trainer, "ble-trainer-1", 5_000)
            .await
            .unwrap();
        ble_host2.set_activity_active(true);

        tx2.send(TransportEvent::Disconnected {
            device_id: "ble-trainer-1".to_string(),
            reason: "drop".to_string(),
        })
        .await
        .unwrap();
        let _ = ble_host2.drain_transport_events_buffered();
        tokio::time::sleep(Duration::from_millis(5)).await;

        let (_t2, stale_req, attempt_cancel_rx2) = ble_host2
            .prepare_due_auto_reconnect()
            .expect("due auto-reconnect prepared");

        // User triggers manual reconnect -> supersedes in-flight auto-reconnect cleanly!
        let manual = ble_host2
            .reconnect_device(DeviceKind::Trainer, "ble-trainer-1")
            .await
            .expect("manual reconnect succeeds");
        assert_eq!(manual["success"], true);
        assert_eq!(
            *attempt_cancel_rx2.borrow(),
            AttemptCancelReason::SupersededByManual
        );
        let gen_after_manual = ble_host2.trainer_generation;
        assert!(ble_host2.trainer_session().is_some());
        let disconnects_before_stale = transport2.disconnect_calls.load(Ordering::SeqCst);

        let ev2 = ble_host2.complete_auto_reconnect_attempt(
            stale_req,
            AutoReconnectIoResult::Connected {
                device_id: "ble-trainer-1".to_string(),
                protocol: DeviceProtocol::Ftms,
            },
        );
        assert!(ev2.is_none());
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(
            ble_host2.trainer_session().is_some(),
            "manual session MUST remain active"
        );
        assert_eq!(ble_host2.trainer_generation, gen_after_manual);
        assert_eq!(
            transport2.disconnect_calls.load(Ordering::SeqCst),
            disconnects_before_stale,
            "stale auto-reconnect superseded by manual reconnect MUST NOT disconnect the manual session"
        );
    }

    /// Faithful mock transport tracking live OS link state for `R3-01` & `R3-02` concurrency tests.
    struct R3ConcurrencyMockTransport {
        live: Arc<AtomicBool>,
        hang_connect: Arc<AtomicBool>,
        fail_subscribe: Arc<AtomicBool>,
        disconnect_delay_ms: Arc<AtomicUsize>,
        disconnect_started: Arc<AtomicBool>,
        disconnect_calls: Arc<AtomicUsize>,
        connect_entered: Arc<tokio::sync::Notify>,
        disconnect_entered: Arc<tokio::sync::Notify>,
    }

    impl R3ConcurrencyMockTransport {
        fn new() -> Self {
            Self {
                live: Arc::new(AtomicBool::new(false)),
                hang_connect: Arc::new(AtomicBool::new(false)),
                fail_subscribe: Arc::new(AtomicBool::new(false)),
                disconnect_delay_ms: Arc::new(AtomicUsize::new(0)),
                disconnect_started: Arc::new(AtomicBool::new(false)),
                disconnect_calls: Arc::new(AtomicUsize::new(0)),
                connect_entered: Arc::new(tokio::sync::Notify::new()),
                disconnect_entered: Arc::new(tokio::sync::Notify::new()),
            }
        }
    }

    impl BleTransport for R3ConcurrencyMockTransport {
        fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
            Box::pin(async { Ok(BleAdapterState::PoweredOn) })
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
            Box::pin(async { Ok(Vec::new()) })
        }

        fn connect(
            &self,
            _device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
            let live = Arc::clone(&self.live);
            let hang = self.hang_connect.load(Ordering::SeqCst);
            let entered = Arc::clone(&self.connect_entered);
            Box::pin(async move {
                live.store(true, Ordering::SeqCst);
                if hang {
                    entered.notify_one();
                    std::future::pending::<()>().await;
                }
                Ok(vec![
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
                            indicate: true,
                            ..Default::default()
                        },
                    },
                ])
            })
        }

        fn disconnect(&self, _device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            let live = Arc::clone(&self.live);
            let delay_ms = self.disconnect_delay_ms.load(Ordering::SeqCst) as u64;
            let started = Arc::clone(&self.disconnect_started);
            let calls = Arc::clone(&self.disconnect_calls);
            let entered = Arc::clone(&self.disconnect_entered);
            Box::pin(async move {
                started.store(true, Ordering::SeqCst);
                entered.notify_one();
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                live.store(false, Ordering::SeqCst);
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            let u = char_uuid.to_ascii_lowercase();
            Box::pin(async move {
                if u == uuids::FTMS_FEATURE {
                    Ok(vec![0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00])
                } else if u == uuids::FTMS_POWER_RANGE {
                    Ok(vec![0x00, 0x00, 0xD0, 0x07, 0x01, 0x00])
                } else {
                    Err(BleError::GattFailed {
                        message: "unmocked read".to_string(),
                    })
                }
            })
        }

        fn write_characteristic(
            &self,
            _device_id: &str,
            _char_uuid: &str,
            _data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn subscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let fail = self.fail_subscribe.load(Ordering::SeqCst);
            Box::pin(async move {
                if fail {
                    Err(BleError::GattFailed {
                        message: "simulated subscribe failure".to_string(),
                    })
                } else {
                    Ok(())
                }
            })
        }

        fn unsubscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }
    }

    /// Exact Codex `R3-01` Appendix A repros (a & b): interrupting a half-open `transport.connect`
    /// via `set_activity_active(false)` cancellation OR outer `single_attempt_timeout_ms` timeout
    /// MUST issue bounded cleanup `disconnect` so `!live` and `disconnect_calls >= 1`!
    #[tokio::test]
    async fn r3_01_cancel_or_timeout_during_partial_connect_cleans_up_half_open_link() {
        // (a) Cancel via `set_activity_active(false)` while `connect` holds half-open link.
        let (tx, rx) = mpsc::channel(32);
        let (_cancel_tx, cancel_rx) = watch::channel(false);
        let m = Arc::new(R3ConcurrencyMockTransport::new());
        let policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 2_000,
            max_window_ms: 10_000,
            max_attempts: 5,
        };
        let mut host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&m),
            rx,
            policy,
            cancel_rx.clone(),
        );
        host.connect_device(DeviceKind::Trainer, "trainer", 5_000)
            .await
            .unwrap();
        host.set_activity_active(true);

        m.live.store(false, Ordering::SeqCst);
        tx.send(TransportEvent::Disconnected {
            device_id: "trainer".to_string(),
            reason: "drop".to_string(),
        })
        .await
        .unwrap();
        let _ = host.drain_transport_events_buffered();
        tokio::time::sleep(Duration::from_millis(5)).await;

        m.hang_connect.store(true, Ordering::SeqCst);
        let (transport, req, attempt_cancel_rx) = host
            .prepare_due_auto_reconnect()
            .expect("due auto-reconnect prepared");
        let task = tokio::spawn(run_auto_reconnect_io(
            transport,
            req.clone(),
            cancel_rx,
            attempt_cancel_rx,
        ));
        m.connect_entered.notified().await;
        assert!(
            m.live.load(Ordering::SeqCst),
            "connect opened half-open OS link"
        );

        host.set_activity_active(false);
        let res = task.await.unwrap();
        assert_eq!(res, AutoReconnectIoResult::Cancelled);
        assert!(
            !m.live.load(Ordering::SeqCst),
            "R3-01(a): cancelled partial connect MUST clean up half-open link"
        );
        assert!(
            m.disconnect_calls.load(Ordering::SeqCst) >= 1,
            "R3-01(a): cleanup disconnect MUST have been called"
        );
        assert!(host.complete_auto_reconnect_attempt(req, res).is_none());

        // (b) Outer `single_attempt_timeout_ms` timeout while `connect` holds half-open link.
        let (tx2, rx2) = mpsc::channel(32);
        let (_cancel_tx2, cancel_rx2) = watch::channel(false);
        let m2 = Arc::new(R3ConcurrencyMockTransport::new());
        let short_timeout_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 120,
            max_window_ms: 10_000,
            max_attempts: 5,
        };
        let mut host2 = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&m2),
            rx2,
            short_timeout_policy,
            cancel_rx2.clone(),
        );
        host2
            .connect_device(DeviceKind::Trainer, "trainer", 5_000)
            .await
            .unwrap();
        host2.set_activity_active(true);

        m2.live.store(false, Ordering::SeqCst);
        tx2.send(TransportEvent::Disconnected {
            device_id: "trainer".to_string(),
            reason: "drop".to_string(),
        })
        .await
        .unwrap();
        let _ = host2.drain_transport_events_buffered();
        tokio::time::sleep(Duration::from_millis(5)).await;

        m2.hang_connect.store(true, Ordering::SeqCst);
        let (transport2, req2, attempt_cancel_rx2) = host2
            .prepare_due_auto_reconnect()
            .expect("due auto-reconnect prepared");
        let task2 = tokio::spawn(run_auto_reconnect_io(
            transport2,
            req2.clone(),
            cancel_rx2,
            attempt_cancel_rx2,
        ));
        m2.connect_entered.notified().await;
        assert!(
            m2.live.load(Ordering::SeqCst),
            "connect opened half-open OS link"
        );

        let res2 = task2.await.unwrap();
        assert!(
            matches!(res2, AutoReconnectIoResult::Failed { .. }),
            "R3-01(b): timed-out connect must return Failed, got {res2:?}"
        );
        assert!(
            !m2.live.load(Ordering::SeqCst),
            "R3-01(b): timed-out partial connect MUST clean up half-open link"
        );
        assert!(
            m2.disconnect_calls.load(Ordering::SeqCst) >= 1,
            "R3-01(b): cleanup disconnect MUST have been called"
        );
        assert!(host2.complete_auto_reconnect_attempt(req2, res2).is_none());
        assert_eq!(
            host2
                .reconnect_executor()
                .status(DeviceKind::Trainer)
                .unwrap()
                .attempts,
            1
        );
    }

    /// Exact Codex `R3-02` Appendix A repro: when an auto-reconnect's subscribe fails and its
    /// slow 400ms cleanup `disconnect` is ALREADY in flight, a subsequent manual `reconnect_device`
    /// MUST serialize behind per-device I/O ownership so the old cleanup finishes FIRST and the new
    /// manual connection stays 100% alive (`live == true`, `trainer_session.is_some()`)!
    #[tokio::test]
    async fn r3_02_inflight_old_cleanup_disconnect_never_severs_subsequent_manual_reconnect() {
        let (tx, rx) = mpsc::channel(32);
        let (_cancel_tx, cancel_rx) = watch::channel(false);
        let m = Arc::new(R3ConcurrencyMockTransport::new());
        let policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 2_000,
            max_window_ms: 10_000,
            max_attempts: 5,
        };
        let mut host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&m),
            rx,
            policy,
            cancel_rx.clone(),
        );
        host.connect_device(DeviceKind::Trainer, "trainer", 5_000)
            .await
            .unwrap();
        host.set_activity_active(true);

        m.live.store(false, Ordering::SeqCst);
        tx.send(TransportEvent::Disconnected {
            device_id: "trainer".to_string(),
            reason: "drop".to_string(),
        })
        .await
        .unwrap();
        let _ = host.drain_transport_events_buffered();
        tokio::time::sleep(Duration::from_millis(5)).await;

        // Auto-reconnect connects, subscribe fails, and cleanup disconnect takes 400ms.
        m.fail_subscribe.store(true, Ordering::SeqCst);
        m.disconnect_delay_ms.store(400, Ordering::SeqCst);
        let (transport, req, attempt_cancel_rx) = host
            .prepare_due_auto_reconnect()
            .expect("due auto-reconnect prepared");
        let old_task = tokio::spawn(run_auto_reconnect_io(
            transport,
            req.clone(),
            cancel_rx,
            attempt_cancel_rx,
        ));

        // Wait until the old cleanup `disconnect` has ALREADY started!
        m.disconnect_entered.notified().await;
        assert!(m.disconnect_started.load(Ordering::SeqCst));

        // Peripheral recovers and user clicks manual reconnect while old cleanup is still running!
        m.fail_subscribe.store(false, Ordering::SeqCst);
        m.disconnect_delay_ms.store(0, Ordering::SeqCst);
        let manual_res = host
            .reconnect_device(DeviceKind::Trainer, "trainer")
            .await
            .expect("manual reconnect MUST succeed after old cleanup releases device lock");
        assert_eq!(manual_res["success"], true);

        let old_res = old_task.await.unwrap();
        assert!(host.complete_auto_reconnect_attempt(req, old_res).is_none());

        assert!(
            m.live.load(Ordering::SeqCst),
            "R3-02: new manual connection MUST remain live and NEVER be severed by old cleanup disconnect"
        );
        assert!(
            host.trainer_session().is_some(),
            "R3-02: manual trainer session MUST remain active"
        );
        assert_eq!(
            m.disconnect_calls.load(Ordering::SeqCst),
            1,
            "exactly one cleanup disconnect (before manual connect) should have completed"
        );
    }

    #[tokio::test]
    async fn magene_ftms_start_or_resume_sequence_and_5w_power_snapping_and_not_supported_compat() {
        struct MageneMockTransport {
            event_tx: mpsc::Sender<TransportEvent>,
            writes: Arc<Mutex<Vec<Vec<u8>>>>,
            start_or_resume_result: Arc<std::sync::atomic::AtomicU8>,
            reset_result: Arc<std::sync::atomic::AtomicU8>,
        }

        impl BleTransport for MageneMockTransport {
            fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
                Box::pin(async { Ok(BleAdapterState::PoweredOn) })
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
                Box::pin(async { Ok(Vec::new()) })
            }
            fn connect(
                &self,
                _device_id: &str,
                _timeout_ms: u64,
            ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
                Box::pin(async {
                    Ok(vec![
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
                            characteristic_uuid: FTMS_SUPPORTED_POWER_RANGE_UUID.to_string(),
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
                                indicate: true,
                                ..Default::default()
                            },
                        },
                    ])
                })
            }
            fn disconnect(&self, _device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
            fn read_characteristic(
                &self,
                _device_id: &str,
                char_uuid: &str,
            ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
                let cu = char_uuid.to_string();
                Box::pin(async move {
                    if cu.eq_ignore_ascii_case(uuids::FTMS_FEATURE) {
                        // Power target + SIM supported
                        Ok(vec![0x00, 0x00, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00])
                    } else if cu.eq_ignore_ascii_case(FTMS_SUPPORTED_POWER_RANGE_UUID) {
                        // min=50W (0x0032), max=1000W (0x03E8), inc=5W (0x0005)
                        Ok(vec![0x32, 0x00, 0xE8, 0x03, 0x05, 0x00])
                    } else {
                        Ok(Vec::new())
                    }
                })
            }
            fn write_characteristic(
                &self,
                device_id: &str,
                _char_uuid: &str,
                data: Vec<u8>,
                _mode: GattWriteMode,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.writes.lock().unwrap().push(data.clone());
                let tx = self.event_tx.clone();
                let dev_id = device_id.to_string();
                let start_res = self.start_or_resume_result.load(Ordering::SeqCst);
                let reset_res = self.reset_result.load(Ordering::SeqCst);
                Box::pin(async move {
                    if let Some(&opcode) = data.first() {
                        let code = match opcode {
                            0x07 => start_res,
                            0x01 => reset_res,
                            _ => 0x01,
                        };
                        let _ = tx
                            .send(TransportEvent::CharacteristicValue {
                                device_id: dev_id,
                                characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                                payload: vec![0x80, opcode, code],
                                received_mono_ms: 100,
                            })
                            .await;
                    }
                    Ok(())
                })
            }
            fn subscribe(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
            fn unsubscribe(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
        }

        // Case 1: StartOrResume (0x07) returns SUCCESS (0x01), Reset (0x01) returns CONTROL_NOT_PERMITTED (0x05),
        // and 163W snaps cleanly to 165W for 5W increment!
        let (tx, rx) = mpsc::channel(64);
        let transport = Arc::new(MageneMockTransport {
            event_tx: tx,
            writes: Arc::new(Mutex::new(Vec::new())),
            start_or_resume_result: Arc::new(std::sync::atomic::AtomicU8::new(0x01)),
            reset_result: Arc::new(std::sync::atomic::AtomicU8::new(0x05)),
        });
        let mut host =
            BleRuntimeHost::with_transport(Arc::clone(&transport), rx, ReconnectPolicy::default());
        assert_eq!(
            host.control_response_timeout_ms(),
            DEFAULT_CONTROL_RESPONSE_TIMEOUT_MS
        );
        host.connect_device(DeviceKind::Trainer, "magene-t300", 5_000)
            .await
            .unwrap();

        let erg1 = host
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 163 }, true)
            .await
            .expect("163W must snap to 165W and succeed");
        assert_eq!(erg1.outcome, ControlCommandOutcome::Confirmed);
        {
            let writes = transport.writes.lock().unwrap();
            let opcodes: Vec<u8> = writes.iter().map(|w| w[0]).collect();
            assert_eq!(
                opcodes,
                vec![0x00, 0x07, 0x05],
                "must emit RequestControl(0x00) -> StartOrResume(0x07) -> SetTargetPower(0x05)"
            );
            let watts_sent = i16::from_le_bytes([writes[2][1], writes[2][2]]);
            assert_eq!(watts_sent, 165, "163W must snap to nearest 5W multiple (165W)");
        }

        // Second ERG command skips 0x00 and 0x07 and sends snapped 180W directly.
        transport.writes.lock().unwrap().clear();
        let erg2 = host
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 182 }, true)
            .await
            .unwrap();
        assert_eq!(erg2.outcome, ControlCommandOutcome::Confirmed);
        {
            let writes = transport.writes.lock().unwrap();
            assert_eq!(writes.len(), 1);
            assert_eq!(writes[0][0], 0x05);
            assert_eq!(i16::from_le_bytes([writes[0][1], writes[0][2]]), 180);
        }

        // Magene release: Neutral(0x11 OK) + Stop(0x08 OK) + Reset(0x01 CONTROL_NOT_PERMITTED) -> Confirmed!
        let rel = host
            .execute_trainer_control_decoupled(
                BleTrainerControlOp::Release {
                    reacquire: false,
                    remaining_budget_ms: Some(3_800),
                },
                true,
            )
            .await
            .unwrap();
        assert_eq!(rel.outcome, ControlCommandOutcome::Confirmed);
        assert_eq!(
            rel.release_summary.as_ref().unwrap().confirmation,
            ReleaseConfirmationLevel::Confirmed
        );
        assert!(!host.trainer_session().unwrap().is_ftms_training_started());

        // Case 2: StartOrResume (0x07) returns NOT_SUPPORTED (0x02) -> non-fatal compat, ERG still executes!
        transport
            .start_or_resume_result
            .store(0x02, Ordering::SeqCst);
        transport.writes.lock().unwrap().clear();
        let erg3 = host
            .execute_trainer_control_decoupled(BleTrainerControlOp::SetErg { watts: 203 }, true)
            .await
            .expect("ERG must still proceed when StartOrResume returns NOT_SUPPORTED");
        assert_eq!(erg3.outcome, ControlCommandOutcome::Confirmed);
        {
            let writes = transport.writes.lock().unwrap();
            let opcodes: Vec<u8> = writes.iter().map(|w| w[0]).collect();
            assert_eq!(opcodes, vec![0x00, 0x07, 0x05]);
            assert_eq!(i16::from_le_bytes([writes[2][1], writes[2][2]]), 205);
        }
        let session = host.trainer_session().unwrap();
        assert!(session.is_ftms_training_started());
        assert!(!session.is_opcode_quarantined(0x00));
        assert!(!session.is_opcode_quarantined(0x05));
        assert!(!session.is_opcode_quarantined(0x07));
    }

    #[tokio::test]
    async fn polar_hr_unexpected_disconnect_auto_reconnects_idle_and_active_resumes_telemetry_and_cancels_cleanly()
    {
        struct PolarHrReconnectTransport {
            hr_connect_calls: Arc<AtomicUsize>,
            hr_subscribe_calls: Arc<AtomicUsize>,
            hr_failures_remaining: Arc<AtomicUsize>,
            trainer_write_calls: Arc<AtomicUsize>,
            event_tx: mpsc::Sender<TransportEvent>,
        }

        impl BleTransport for PolarHrReconnectTransport {
            fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
                Box::pin(async { Ok(BleAdapterState::PoweredOn) })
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
                Box::pin(async { Ok(Vec::new()) })
            }
            fn connect(
                &self,
                device_id: &str,
                _timeout_ms: u64,
            ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
                if device_id == "polar-h10" {
                    self.hr_connect_calls.fetch_add(1, Ordering::SeqCst);
                    let rem = self.hr_failures_remaining.load(Ordering::SeqCst);
                    if rem > 0 {
                        self.hr_failures_remaining.fetch_sub(1, Ordering::SeqCst);
                        return Box::pin(async {
                            Err(BleError::Timeout {
                                operation: "connect(polar-h10)".to_string(),
                            })
                        });
                    }
                    return Box::pin(async {
                        Ok(vec![GattCharacteristicInfo {
                            service_uuid: uuids::HR_SERVICE.to_string(),
                            characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                            properties: GattCharacteristicProperties {
                                notify: true,
                                ..Default::default()
                            },
                        }])
                    });
                }
                Box::pin(async {
                    Ok(vec![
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
                                indicate: true,
                                ..Default::default()
                            },
                        },
                    ])
                })
            }
            fn disconnect(&self, _device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
            fn read_characteristic(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
                Box::pin(async { Ok(vec![0x00, 0x00, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00]) })
            }
            fn write_characteristic(
                &self,
                device_id: &str,
                _char_uuid: &str,
                data: Vec<u8>,
                _mode: GattWriteMode,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.trainer_write_calls.fetch_add(1, Ordering::SeqCst);
                let tx = self.event_tx.clone();
                let dev_id = device_id.to_string();
                Box::pin(async move {
                    if let Some(&opcode) = data.first() {
                        let _ = tx
                            .send(TransportEvent::CharacteristicValue {
                                device_id: dev_id,
                                characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                                payload: vec![0x80, opcode, 0x01],
                                received_mono_ms: 100,
                            })
                            .await;
                    }
                    Ok(())
                })
            }
            fn subscribe(
                &self,
                device_id: &str,
                char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                if device_id == "polar-h10"
                    && char_uuid.eq_ignore_ascii_case(uuids::HR_MEASUREMENT)
                {
                    self.hr_subscribe_calls.fetch_add(1, Ordering::SeqCst);
                }
                Box::pin(async { Ok(()) })
            }
            fn unsubscribe(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
        }

        let (tx, rx) = mpsc::channel(64);
        let transport = Arc::new(PolarHrReconnectTransport {
            hr_connect_calls: Arc::new(AtomicUsize::new(0)),
            hr_subscribe_calls: Arc::new(AtomicUsize::new(0)),
            hr_failures_remaining: Arc::new(AtomicUsize::new(0)),
            trainer_write_calls: Arc::new(AtomicUsize::new(0)),
            event_tx: tx.clone(),
        });
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![10, 15, 20],
            single_attempt_timeout_ms: 1_000,
            max_window_ms: 10_000,
            max_attempts: 4,
        };
        let mut host = BleRuntimeHost::with_transport(Arc::clone(&transport), rx, fast_policy);
        let mut engine = CycleKitCoreEngine::new(RuntimeConfig::default());
        let t0 = EngineTime::new(10.0, 1_764_748_800.0, 0);

        // Connect Trainer + Polar H10 while IDLE (activity_active == false)
        host.connect_device(DeviceKind::Trainer, "magene-1", 5_000)
            .await
            .unwrap();
        engine
            .sync_external_device_connected(
                DeviceKind::Trainer,
                "magene-1",
                "Magene T300",
                Some(host.trainer_capabilities()),
                false,
                t0,
            )
            .unwrap();
        host.connect_device(DeviceKind::HeartRate, "polar-h10", 5_000)
            .await
            .unwrap();
        engine
            .sync_external_device_connected(
                DeviceKind::HeartRate,
                "polar-h10",
                "Polar H10",
                None,
                false,
                t0,
            )
            .unwrap();

        // Initial HR telemetry flows into TelemetryStore
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "polar-h10".to_string(),
            characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
            payload: vec![0x00, 148],
            received_mono_ms: 10_100,
        })
        .await
        .unwrap();
        host.drain_transport_events(&mut engine, t0);
        assert_eq!(engine.snapshot(t0)["telemetry"]["heart_rate"]["value"], 148.0);

        // 1. Unexpected Polar HR disconnect while IDLE -> fails 1st attempt, succeeds 2nd attempt!
        let writes_before = transport.trainer_write_calls.load(Ordering::SeqCst);
        transport.hr_failures_remaining.store(1, Ordering::SeqCst);
        let t1 = EngineTime::new(11.0, 1_764_748_801.0, 0);
        tx.send(TransportEvent::Disconnected {
            device_id: "polar-h10".to_string(),
            reason: "link_loss".to_string(),
        })
        .await
        .unwrap();
        host.drain_transport_events(&mut engine, t1);
        assert_eq!(
            engine.devices().hr_connection,
            cyclekit_core::domain::ConnectionState::Disconnected
        );
        assert!(host.sensor_session().connected_sensor(DeviceKind::HeartRate).is_none());

        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(host.has_due_sensor_auto_reconnect());
        let ev_fail = host.poll_sensor_auto_reconnects().await;
        assert!(ev_fail.is_empty(), "attempt 1 failed -> scheduled retry");

        tokio::time::sleep(Duration::from_millis(25)).await;
        let ev_ok = host.poll_sensor_auto_reconnects().await;
        assert_eq!(ev_ok.len(), 1);
        assert!(matches!(
            &ev_ok[0],
            BleEngineEvent::AutoReconnected {
                kind: DeviceKind::HeartRate,
                device_id,
                ..
            } if device_id == "polar-h10"
        ));
        let t2 = EngineTime::new(12.0, 1_764_748_802.0, 0);
        apply_engine_events(ev_ok, &mut engine, t2);
        assert_eq!(
            engine.devices().hr_connection,
            cyclekit_core::domain::ConnectionState::Connected
        );
        assert_eq!(
            transport.trainer_write_calls.load(Ordering::SeqCst),
            writes_before,
            "HR auto-reconnect MUST NEVER touch trainer control"
        );
        assert_eq!(
            transport.hr_subscribe_calls.load(Ordering::SeqCst),
            2,
            "0x2A37 must be re-subscribed after HR reconnect"
        );

        // Resumed HR telemetry (154 bpm) flows into TelemetryStore with matching generation!
        tx.send(TransportEvent::CharacteristicValue {
            device_id: "polar-h10".to_string(),
            characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
            payload: vec![0x00, 154],
            received_mono_ms: 12_100,
        })
        .await
        .unwrap();
        host.drain_transport_events(&mut engine, t2);
        assert_eq!(engine.snapshot(t2)["telemetry"]["heart_rate"]["value"], 154.0);

        // 2. Explicit disconnect cancels pending auto-reconnect cleanly and never reconnects!
        host.set_activity_active(true);
        tx.send(TransportEvent::Disconnected {
            device_id: "polar-h10".to_string(),
            reason: "drop_during_ride".to_string(),
        })
        .await
        .unwrap();
        host.drain_transport_events(&mut engine, t2);
        host.disconnect_device(DeviceKind::HeartRate).await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(!host.has_due_sensor_auto_reconnect());
        assert!(host.poll_sensor_auto_reconnects().await.is_empty());

        // 3. Reconnect HR, drop again, then shutdown cancels pending HR reconnect cleanly!
        host.connect_device(DeviceKind::HeartRate, "polar-h10", 5_000)
            .await
            .unwrap();
        tx.send(TransportEvent::Disconnected {
            device_id: "polar-h10".to_string(),
            reason: "drop_before_shutdown".to_string(),
        })
        .await
        .unwrap();
        host.drain_transport_events(&mut engine, t2);
        let _ = host.shutdown_ble_only(3_800, false).await;
        assert!(!host.has_due_sensor_auto_reconnect());
    }
}
