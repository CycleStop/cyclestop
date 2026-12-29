//! Dedicated Sans-I/O BLE orchestrator thread for `cyclekit-mobile`.
//!
//! Zero Tokio, zero `btleplug`, zero OS crate dependencies: runs purely on
//! `std::thread` + `std::sync::mpsc::Receiver::recv_timeout` with `Instant` timers.
//!
//! Responsibilities in M0 vertical slice:
//! - FTMS trainer connection handshake (`connect` -> `request_mtu(247)` -> `discover_services`
//!   -> Hardware Guard #4 `0x2AD9` `PROPERTY_INDICATE` validation -> optional `0x2ACC`/`0x2AD8`/`0x2AD6`
//!   reads -> subscribe `0x2AD9` & `0x2AD2`);
//! - FTMS ERG target power control (`BleSafetyLimits` enforcement before any GATT write,
//!   automatic `0x00 Request Control` + `0x07 StartOrResume` + `0x05 SetTargetPower`,
//!   and FIFO write-op tracking for Android out-of-order `0x2AD9` Indication before `onCharacteristicWrite`);
//! - 3-step safe resistance release (`Neutral -> Stop -> Reset` with honest budget pruning);
//! - Read-only HR sensor (`0x2A37`) connection and decoding (zero GATT control writes);
//! - Non-blocking telemetry & lifecycle event forwarding to the dedicated Engine thread;
//! - Bounded reconnect state tracking via `cyclekit_core::reconnect::ReconnectStateMachine`.

use std::any::Any;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use cyclekit_core::BleSafetyLimits;
use cyclekit_core::control_session::{
    ControlCommandOutcome, ControlIoEffect, ControlIoEvent, ReleaseConfirmationLevel,
    ReleaseSummary, TrainerControlCapabilities, TrainerControlSession,
};
use cyclekit_core::domain::{
    CapabilitySummary, DeviceKind, DeviceProtocol, ResistanceRange, TelemetryMetric,
};
use cyclekit_core::protocols::cps::{
    CPS_FEATURE_UUID, CPS_MEASUREMENT_UUID, CpsCadenceTracker, PedalPowerBalanceReference,
    parse_cps_measurement,
};
use cyclekit_core::protocols::csc::{
    CSC_FEATURE_UUID, CSC_MEASUREMENT_UUID, CscTracker, parse_csc_measurement,
};
use cyclekit_core::protocols::fec::{
    FEC_POWER_RANGE, FEC_RX_UUID, FEC_TX_UUID, FecDecodedPage, FecStreamFramer, parse_fec_page,
};
use cyclekit_core::protocols::ftms::{
    DEFAULT_FTMS_POWER_RANGE, FTMS_CONTROL_POINT_UUID, FTMS_FEATURE_UUID,
    FTMS_INDOOR_BIKE_DATA_UUID, FTMS_STATUS_UUID, FTMS_SUPPORTED_POWER_RANGE_UUID,
    FTMS_SUPPORTED_RESISTANCE_RANGE_UUID, FtmsControlOpCode, parse_ftms_features,
    parse_indoor_bike_data, parse_supported_power_range, parse_supported_resistance_range,
    snap_target_power_to_range,
};
use cyclekit_core::protocols::hr::{HR_MEASUREMENT_UUID, parse_heart_rate_measurement};
use cyclekit_core::reconnect::{
    ReconnectEffect, ReconnectPolicy, ReconnectStateMachine, ReconnectStopReason,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::quirk_registry::{
    DIS_FIRMWARE_REVISION_UUID, DIS_MANUFACTURER_NAME_UUID, DIS_MODEL_NUMBER_UUID,
    TrainerQuirkProfile, decode_dis_utf8, identify_trainer_quirk,
};
use crate::uniffi_api::{
    MobileBleIoPort, MobileDiscoveredCharacteristic, MobileRuntimeListener, CycleKitMobileError,
};

/// Target ATT MTU requested after BLE connection on Android (`requestMtu(247)`).
pub const MOBILE_TARGET_MTU: u32 = 247;

/// Default FTMS control response indication timeout (`2.5s`, aligned with desktop).
pub const DEFAULT_CONTROL_RESPONSE_TIMEOUT_MS: u64 = 2_500;

/// Default handshake timeout for connect -> MTU -> discover -> read -> subscribe (`10s`).
pub const DEFAULT_HANDSHAKE_TIMEOUT_MS: u64 = 10_000;

/// Default zombie telemetry subscription watchdog timeout (`7s`, within 6–8s specification).
pub const DEFAULT_ZOMBIE_WATCHDOG_TIMEOUT_MS: u64 = 7_000;

/// Secondary grace period after zombie resubscribe before escalating to disconnect (`4s`).
pub const DEFAULT_ZOMBIE_RESUBSCRIBE_GRACE_MS: u64 = 4_000;

/// Maximum automatic `0x00 Request Control` re-assertions on `0x2ADA: 0xFF` per control cycle.
pub const MAX_CONTROL_LOST_REASSERT_ATTEMPTS: u32 = 2;

/// Minimum cooldown between automatic `0x2ADA: 0xFF` re-assertions (`3s`).
pub const DEFAULT_CONTROL_LOST_REASSERT_COOLDOWN_MS: u64 = 3_000;

/// FTMS Status (`0x2ADA`) opcode: Stopped or Paused by the User.
pub const FTMS_STATUS_STOPPED_OR_PAUSED_BY_USER: u8 = 0x02;

/// FTMS Status (`0x2ADA`) opcode: Control Permission Lost.
pub const FTMS_STATUS_CONTROL_PERMISSION_LOST: u8 = 0xFF;

/// Reserved tail budget for FIT WAL finalization during shutdown (`350ms`, aligned with desktop).
pub const WAL_FINALIZE_RESERVE_MS: u64 = 350;

/// Configuration knobs for the BLE orchestrator (overridable in unit tests for fast determinism).
#[derive(Debug, Clone)]
pub struct BleOrchestratorConfig {
    pub safety_limits: BleSafetyLimits,
    pub control_response_timeout_ms: u64,
    pub handshake_timeout_ms: u64,
    pub zombie_watchdog_timeout_ms: u64,
    pub zombie_resubscribe_grace_ms: u64,
    pub control_lost_reassert_cooldown_ms: u64,
    pub reconnect_policy: ReconnectPolicy,
}

impl Default for BleOrchestratorConfig {
    fn default() -> Self {
        Self {
            safety_limits: BleSafetyLimits::default(),
            control_response_timeout_ms: DEFAULT_CONTROL_RESPONSE_TIMEOUT_MS,
            handshake_timeout_ms: DEFAULT_HANDSHAKE_TIMEOUT_MS,
            zombie_watchdog_timeout_ms: DEFAULT_ZOMBIE_WATCHDOG_TIMEOUT_MS,
            zombie_resubscribe_grace_ms: DEFAULT_ZOMBIE_RESUBSCRIBE_GRACE_MS,
            control_lost_reassert_cooldown_ms: DEFAULT_CONTROL_LOST_REASSERT_COOLDOWN_MS,
            reconnect_policy: ReconnectPolicy::default(),
        }
    }
}

/// Non-blocking events pushed from the BLE orchestrator thread to the dedicated Engine thread.
#[derive(Debug, Clone)]
pub enum BleToEngineEvent {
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
    DeviceReconnected {
        kind: DeviceKind,
        device_id: String,
        label: String,
        capabilities: Option<CapabilitySummary>,
    },
    ScanResult {
        device_id: String,
        name: Option<String>,
        rssi: i32,
        service_uuids: Vec<String>,
    },
}

/// Host GATT callbacks delivered from Android `HandlerThread` / iOS `CoreBluetooth` queue.
#[derive(Debug, Clone)]
pub enum GattInboundEvent {
    ScanResult {
        device_id: String,
        name: Option<String>,
        rssi: i32,
        service_uuids: Vec<String>,
    },
    Connected {
        device_id: String,
    },
    MtuChanged {
        device_id: String,
        mtu: u32,
        ok: bool,
    },
    ServicesDiscovered {
        device_id: String,
        characteristics: Vec<MobileDiscoveredCharacteristic>,
    },
    CharacteristicRead {
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
        ok: bool,
        error: Option<String>,
    },
    CharacteristicWrite {
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    },
    CharacteristicChanged {
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
    },
    SubscribeResult {
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    },
    Disconnected {
        device_id: String,
        status_code: i32,
    },
}

/// Trainer control operations executed by the BLE orchestrator thread.
#[derive(Debug, Clone, PartialEq)]
pub enum MobileBleControlOp {
    RequestControl {
        control_epoch: Option<u64>,
    },
    SetErg {
        watts: i32,
        control_epoch: Option<u64>,
    },
    SetSim {
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
        control_epoch: Option<u64>,
    },
    SetManual {
        level: i32,
        control_epoch: Option<u64>,
    },
    Release {
        reacquire: bool,
        remaining_budget_ms: Option<u64>,
        abort_in_flight: bool,
    },
}

impl MobileBleControlOp {
    pub fn control_epoch(&self) -> Option<u64> {
        match self {
            Self::RequestControl { control_epoch }
            | Self::SetErg { control_epoch, .. }
            | Self::SetSim { control_epoch, .. }
            | Self::SetManual { control_epoch, .. } => *control_epoch,
            Self::Release { .. } => None,
        }
    }
}

/// Terminal settlement returned from a trainer control exchange.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MobileControlSettlement {
    pub outcome: ControlCommandOutcome,
    pub opcode_or_page: u8,
    pub result_code: Option<u8>,
    pub release_summary: Option<ReleaseSummary>,
}

/// Reply returned when a trainer or auxiliary sensor completes its GATT handshake.
#[derive(Debug, Clone)]
pub struct ConnectDeviceReply {
    pub kind: DeviceKind,
    pub device_id: String,
    pub label: String,
    pub protocol: Option<DeviceProtocol>,
    pub negotiated_mtu: Option<u32>,
    pub capabilities: Option<CapabilitySummary>,
    pub trainer_quirk: Option<TrainerQuirkProfile>,
    pub is_reconnect: bool,
}

/// Result of BLE shutdown + release phase.
#[derive(Debug, Clone)]
pub struct MobileBleShutdownOutcome {
    pub had_trainer: bool,
    pub release_attempted: bool,
    pub release_confirmed: bool,
    pub release_summary: Option<ReleaseSummary>,
    pub trainer_disconnect_ok: bool,
    pub hr_disconnect_ok: bool,
}

/// Inbound message envelope for the dedicated BLE orchestrator thread.
pub enum BleOrchestratorInput {
    Gatt(GattInboundEvent),
    ConnectFtmsTrainer {
        device_id: String,
        label: Option<String>,
        reply_tx: mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>,
    },
    ConnectHrSensor {
        device_id: String,
        label: Option<String>,
        reply_tx: mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>,
    },
    ConnectCpsSensor {
        device_id: String,
        label: Option<String>,
        reply_tx: mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>,
    },
    ConnectCscSensor {
        device_id: String,
        label: Option<String>,
        reply_tx: mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>,
    },
    DisconnectDevice {
        kind: DeviceKind,
        reply_tx: mpsc::Sender<Result<bool, CycleKitMobileError>>,
    },
    UpdateSafetyMaxErgWatts {
        max_erg_watts: i32,
    },
    SetDeviceGeneration {
        kind: DeviceKind,
        generation: u64,
        ack_tx: Option<mpsc::Sender<()>>,
    },
    SetActivityActive {
        active: bool,
    },
    SetScanActive {
        active: bool,
    },
    SetControllableEnabled {
        enabled: bool,
    },
    SetExplicitRecoveryInFlight {
        active: bool,
    },
    ClearControlUncertain,
    ControlCommand {
        op: MobileBleControlOp,
        reply_tx: mpsc::Sender<Result<MobileControlSettlement, CycleKitMobileError>>,
    },
    EmergencyRelease {
        budget_ms: u64,
        reply_tx: mpsc::Sender<MobileBleShutdownOutcome>,
    },
    ShutdownAndRelease {
        budget_ms: u64,
        reply_tx: mpsc::Sender<MobileBleShutdownOutcome>,
    },
    Stop,
}

/// RAII guard that notifies `done_tx` whenever the owning background thread exits.
pub(crate) struct ThreadExitSignal(Option<mpsc::Sender<()>>);

impl ThreadExitSignal {
    pub(crate) fn new(tx: mpsc::Sender<()>) -> Self {
        Self(Some(tx))
    }
}

impl Drop for ThreadExitSignal {
    fn drop(&mut self) {
        if let Some(tx) = self.0.take() {
            let _ = tx.send(());
        }
    }
}

fn format_ble_panic_payload(payload: &(dyn Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown BLE orchestrator panic payload".to_string()
    }
}

/// Handle bundle returned by [`spawn_ble_orchestrator`].
pub struct SpawnedBleOrchestrator {
    pub tx: mpsc::Sender<BleOrchestratorInput>,
    pub join_handle: JoinHandle<()>,
    pub done_rx: mpsc::Receiver<()>,
}

/// Spawns the dedicated BLE orchestrator thread (`cyclekit-mobile-ble`).
#[allow(clippy::too_many_arguments)]
pub fn spawn_ble_orchestrator(
    ble_io: Arc<dyn MobileBleIoPort>,
    engine_event_tx: mpsc::Sender<BleToEngineEvent>,
    listener: Option<Arc<dyn MobileRuntimeListener>>,
    config: BleOrchestratorConfig,
    min_control_epoch: Arc<AtomicU64>,
    faulted_flag: Arc<AtomicBool>,
    controllable_enabled: Arc<AtomicBool>,
    shared_trainer_quirk: Arc<Mutex<Option<TrainerQuirkProfile>>>,
) -> Result<SpawnedBleOrchestrator, CycleKitMobileError> {
    let (tx, rx) = mpsc::channel::<BleOrchestratorInput>();
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let join_handle = thread::Builder::new()
        .name("cyclekit-mobile-ble".to_string())
        .spawn(move || {
            let _exit_guard = ThreadExitSignal::new(done_tx);
            let mut orchestrator = BleOrchestratorState::new(
                ble_io,
                engine_event_tx,
                listener,
                config,
                min_control_epoch,
                faulted_flag,
                controllable_enabled,
                shared_trainer_quirk,
            );
            orchestrator.run_loop(rx);
        })
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to spawn BLE orchestrator thread: {err}"),
        })?;
    Ok(SpawnedBleOrchestrator {
        tx,
        join_handle,
        done_rx,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandshakeStage {
    Connecting,
    RequestingMtu,
    DiscoveringServices,
    ReadingCharacteristics,
    SubscribingCharacteristics,
    SubscribingOptionalCharacteristics,
}

struct PendingHandshake {
    kind: DeviceKind,
    device_id: String,
    label: String,
    stage: HandshakeStage,
    deadline: Instant,
    negotiated_mtu: Option<u32>,
    pending_reads: VecDeque<String>,
    current_read: Option<String>,
    pending_subscribes: VecDeque<(String, bool)>,
    current_subscribe: Option<(String, bool)>,
    optional_subscribes: VecDeque<(String, bool)>,
    current_optional_subscribe: Option<(String, bool)>,
    trainer_protocol: Option<DeviceProtocol>,
    trainer_ibd_use_indication: bool,
    fec_rx_write_with_response: bool,
    ftms_caps: TrainerControlCapabilities,
    ftms_resistance_range: Option<ResistanceRange>,
    dis_manufacturer: Option<String>,
    dis_model: Option<String>,
    dis_firmware: Option<String>,
    is_reconnect: bool,
    reply_tx: Option<mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>>,
}

#[derive(Debug, Clone)]
enum ControlPipelineTarget {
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
    Release,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ControlPipelineStep {
    RequestControl,
    StartOrResume,
    Target,
    Release,
}

enum ControlReplyTarget {
    Standard(mpsc::Sender<Result<MobileControlSettlement, CycleKitMobileError>>),
    Shutdown {
        disconnect_devices: bool,
        reply_tx: mpsc::Sender<MobileBleShutdownOutcome>,
    },
    InternalReassert,
}

struct ActiveControlExchange {
    step: ControlPipelineStep,
    target: ControlPipelineTarget,
    control_epoch: Option<u64>,
    reply: Option<ControlReplyTarget>,
}

struct BleOrchestratorState {
    ble_io: Arc<dyn MobileBleIoPort>,
    engine_event_tx: mpsc::Sender<BleToEngineEvent>,
    listener: Option<Arc<dyn MobileRuntimeListener>>,
    config: BleOrchestratorConfig,
    min_control_epoch: Arc<AtomicU64>,
    faulted_flag: Arc<AtomicBool>,
    controllable_enabled: Arc<AtomicBool>,
    shared_trainer_quirk: Arc<Mutex<Option<TrainerQuirkProfile>>>,
    boot_instant: Instant,
    reconnect_fsm: ReconnectStateMachine,

    trainer_device_id: Option<String>,
    trainer_label: Option<String>,
    trainer_protocol: Option<DeviceProtocol>,
    trainer_generation: u64,
    trainer_session: Option<TrainerControlSession>,
    trainer_resistance_range: Option<ResistanceRange>,
    trainer_fec_framer: FecStreamFramer,
    trainer_fec_rx_write_with_response: bool,
    trainer_had_active_control: bool,
    last_active_control_epoch: u64,
    control_lost_reassert_count: u32,
    last_control_lost_reassert_at: Option<Instant>,
    explicit_recovery_in_flight: bool,
    trainer_ibd_use_indication: bool,
    trainer_received_any_telemetry: bool,
    trainer_last_telemetry_at: Option<Instant>,
    trainer_zombie_recovery_attempted: bool,
    trainer_zombie_resubscribe_pending: Option<Instant>,
    had_trainer_connection: bool,
    /// FIFO queue of in-flight GATT write `op_id`s on trainer control characteristic (`0x2AD9` / `FEC_RX`).
    pending_control_write_ops: VecDeque<u64>,

    hr_device_id: Option<String>,
    hr_label: Option<String>,
    hr_generation: u64,

    cps_device_id: Option<String>,
    cps_label: Option<String>,
    cps_generation: u64,
    cps_cadence_tracker: CpsCadenceTracker,

    csc_device_id: Option<String>,
    csc_label: Option<String>,
    csc_generation: u64,
    csc_tracker: CscTracker,

    last_known_labels: HashMap<DeviceKind, String>,
    pending_handshakes: BTreeMap<String, PendingHandshake>,
    active_control: Option<ActiveControlExchange>,
    control_timers: BTreeMap<u64, Instant>,
    reconnect_timers: HashMap<DeviceKind, Instant>,
    stopping: bool,
}

impl BleOrchestratorState {
    #[allow(clippy::too_many_arguments)]
    fn new(
        ble_io: Arc<dyn MobileBleIoPort>,
        engine_event_tx: mpsc::Sender<BleToEngineEvent>,
        listener: Option<Arc<dyn MobileRuntimeListener>>,
        config: BleOrchestratorConfig,
        min_control_epoch: Arc<AtomicU64>,
        faulted_flag: Arc<AtomicBool>,
        controllable_enabled: Arc<AtomicBool>,
        shared_trainer_quirk: Arc<Mutex<Option<TrainerQuirkProfile>>>,
    ) -> Self {
        let reconnect_fsm = ReconnectStateMachine::new(config.reconnect_policy.clone());
        Self {
            ble_io,
            engine_event_tx,
            listener,
            config,
            min_control_epoch,
            faulted_flag,
            controllable_enabled,
            shared_trainer_quirk,
            boot_instant: Instant::now(),
            reconnect_fsm,
            trainer_device_id: None,
            trainer_label: None,
            trainer_protocol: None,
            trainer_generation: 0,
            trainer_session: None,
            trainer_resistance_range: None,
            trainer_fec_framer: FecStreamFramer::new(),
            trainer_fec_rx_write_with_response: true,
            trainer_had_active_control: false,
            last_active_control_epoch: 0,
            control_lost_reassert_count: 0,
            last_control_lost_reassert_at: None,
            explicit_recovery_in_flight: false,
            trainer_ibd_use_indication: false,
            trainer_received_any_telemetry: false,
            trainer_last_telemetry_at: None,
            trainer_zombie_recovery_attempted: false,
            trainer_zombie_resubscribe_pending: None,
            had_trainer_connection: false,
            pending_control_write_ops: VecDeque::new(),
            hr_device_id: None,
            hr_label: None,
            hr_generation: 0,
            cps_device_id: None,
            cps_label: None,
            cps_generation: 0,
            cps_cadence_tracker: CpsCadenceTracker::default(),
            csc_device_id: None,
            csc_label: None,
            csc_generation: 0,
            csc_tracker: CscTracker::default(),
            last_known_labels: HashMap::new(),
            pending_handshakes: BTreeMap::new(),
            active_control: None,
            control_timers: BTreeMap::new(),
            reconnect_timers: HashMap::new(),
            stopping: false,
        }
    }

    fn now_mono_ms(&self) -> u64 {
        self.boot_instant.elapsed().as_millis().min(u128::from(u64::MAX)) as u64
    }

    fn next_deadline(&self) -> Option<Instant> {
        let mut earliest: Option<Instant> = None;
        let mut consider = |t: Instant| {
            earliest = Some(match earliest {
                Some(cur) => cur.min(t),
                None => t,
            });
        };
        for hs in self.pending_handshakes.values() {
            consider(hs.deadline);
        }
        for &dl in self.control_timers.values() {
            consider(dl);
        }
        for &dl in self.reconnect_timers.values() {
            consider(dl);
        }
        if self.trainer_device_id.is_some()
            && self.active_control.is_none()
            && !self.trainer_zombie_recovery_attempted
            && self.config.zombie_watchdog_timeout_ms > 0
            && (self.trainer_received_any_telemetry
                || self.reconnect_fsm.is_activity_active()
                || self.trainer_had_active_control)
            && let Some(last_rx) = self.trainer_last_telemetry_at
        {
            consider(last_rx + Duration::from_millis(self.config.zombie_watchdog_timeout_ms));
        }
        if self.trainer_device_id.is_some()
            && let Some(resub_at) = self.trainer_zombie_resubscribe_pending
        {
            consider(resub_at + Duration::from_millis(self.config.zombie_resubscribe_grace_ms));
        }
        earliest
    }

    fn run_loop(&mut self, rx: mpsc::Receiver<BleOrchestratorInput>) {
        loop {
            if self.stopping {
                break;
            }
            let wait = self
                .next_deadline()
                .map(|dl| dl.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|| Duration::from_millis(250));
            match rx.recv_timeout(wait) {
                Ok(msg) => {
                    if let Err(payload) = catch_unwind(AssertUnwindSafe(|| {
                        self.handle_input(msg);
                    })) {
                        let detail = format_ble_panic_payload(&*payload);
                        self.recover_from_ble_panic(&detail);
                    }
                    // Drain any immediately queued events before waiting again.
                    while !self.stopping {
                        match rx.try_recv() {
                            Ok(next) => {
                                if let Err(payload) = catch_unwind(AssertUnwindSafe(|| {
                                    self.handle_input(next);
                                })) {
                                    let detail = format_ble_panic_payload(&*payload);
                                    self.recover_from_ble_panic(&detail);
                                }
                            }
                            Err(_) => break,
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            if !self.stopping
                && let Err(payload) = catch_unwind(AssertUnwindSafe(|| {
                    self.poll_expired_timers();
                }))
            {
                let detail = format_ble_panic_payload(&*payload);
                self.recover_from_ble_panic(&detail);
            }
        }
        self.fail_all_pending_waiters("BLE orchestrator stopped");
    }

    fn recover_from_ble_panic(&mut self, panic_msg: &str) {
        tracing::error!(
            panic = panic_msg,
            "BLE orchestrator panic caught; failing in-flight control, issuing best-effort FTMS Stop, and notifying host"
        );
        self.pending_control_write_ops.clear();
        self.control_timers.clear();

        // 1. Best-effort protocol-aware emergency release write, itself panic-isolated.
        if let Some(device_id) = self.trainer_device_id.clone() {
            let ble_io = Arc::clone(&self.ble_io);
            let protocol = self.trainer_protocol;
            let fec_with_resp = self.trainer_fec_rx_write_with_response;
            let _ = catch_unwind(AssertUnwindSafe(move || match protocol {
                Some(DeviceProtocol::Fec) => {
                    if let Ok(neutral_payload) =
                        cyclekit_core::protocols::fec::encode_basic_resistance(0)
                    {
                        let _ = ble_io.write_characteristic(
                            device_id,
                            FEC_RX_UUID.to_string(),
                            neutral_payload,
                            fec_with_resp,
                        );
                    }
                }
                _ => {
                    let stop_payload = vec![FtmsControlOpCode::StopOrPause.as_u8(), 0x01];
                    let _ = ble_io.write_characteristic(
                        device_id,
                        FTMS_CONTROL_POINT_UUID.to_string(),
                        stop_payload,
                        true,
                    );
                }
            }));
        }

        // 2. P1-5: Autonomous Rust-side fail-closed! Mark runtime faulted and tear down
        //    trainer_session + active_control immediately so no new ERG/connect/dispatch
        //    can slip through even if the host has not disconnected yet.
        self.faulted_flag.store(true, Ordering::SeqCst);
        self.trainer_had_active_control = false;
        self.trainer_session = None;
        let pending_active = self.active_control.take();

        // 3. Notify host listener so it proactively executes disconnect + close as final fallback
        //    BEFORE unblocking any waiting control/handshake caller.
        if let Some(ref listener) = self.listener {
            let l = Arc::clone(listener);
            let detail = panic_msg.to_string();
            let _ = catch_unwind(AssertUnwindSafe(move || {
                l.on_runtime_error("BLE_ORCHESTRATOR_PANIC".to_string(), detail);
            }));
        }

        // 4. Fail & clear any pending handshakes and the captured in-flight active_control.
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let hs_ids: Vec<String> = self.pending_handshakes.keys().cloned().collect();
            for id in hs_ids {
                self.fail_handshake(
                    &id,
                    CycleKitMobileError::InternalPanic {
                        detail: format!("BLE orchestrator panic: {panic_msg}"),
                    },
                );
            }
            if let Some(mut active) = pending_active
                && let Some(reply) = active.reply.take()
            {
                self.finish_control_reply(
                    reply,
                    Err(CycleKitMobileError::InternalPanic {
                        detail: format!("BLE orchestrator panic: {panic_msg}"),
                    }),
                );
            }
        }));
    }

    fn handle_input(&mut self, input: BleOrchestratorInput) {
        match input {
            BleOrchestratorInput::Gatt(ev) => self.handle_gatt_event(ev),
            BleOrchestratorInput::ConnectFtmsTrainer {
                device_id,
                label,
                reply_tx,
            } => self.start_handshake(
                DeviceKind::Trainer,
                device_id,
                label,
                false,
                Some(reply_tx),
            ),
            BleOrchestratorInput::ConnectHrSensor {
                device_id,
                label,
                reply_tx,
            } => self.start_handshake(
                DeviceKind::HeartRate,
                device_id,
                label,
                false,
                Some(reply_tx),
            ),
            BleOrchestratorInput::ConnectCpsSensor {
                device_id,
                label,
                reply_tx,
            } => self.start_handshake(
                DeviceKind::PowerMeter,
                device_id,
                label,
                false,
                Some(reply_tx),
            ),
            BleOrchestratorInput::ConnectCscSensor {
                device_id,
                label,
                reply_tx,
            } => self.start_handshake(
                DeviceKind::CadenceSpeed,
                device_id,
                label,
                false,
                Some(reply_tx),
            ),
            BleOrchestratorInput::DisconnectDevice { kind, reply_tx } => {
                let res = self.disconnect_device_explicit(kind);
                let _ = reply_tx.send(res);
            }
            BleOrchestratorInput::UpdateSafetyMaxErgWatts { max_erg_watts } => {
                self.config.safety_limits.max_erg_watts = max_erg_watts;
            }
            BleOrchestratorInput::SetDeviceGeneration {
                kind,
                generation,
                ack_tx,
            } => {
                match kind {
                    DeviceKind::Trainer => {
                        let prev_gen = self.trainer_generation;
                        self.trainer_generation = generation;
                        if prev_gen != generation
                            && let Some(existing) = self.trainer_session.as_ref()
                            && !existing.has_in_flight()
                            && !existing.is_releasing()
                            && let Some(device_id) = self.trainer_device_id.clone()
                        {
                            let caps = existing.capabilities().clone();
                            let protocol = existing.protocol();
                            let was_uncertain = existing.is_control_uncertain();
                            let mut synced = TrainerControlSession::new(
                                device_id,
                                protocol,
                                generation,
                                self.config.control_response_timeout_ms,
                            );
                            synced.set_capabilities(caps);
                            if was_uncertain {
                                synced.mark_reconnected_uncertain();
                            }
                            self.trainer_session = Some(synced);
                        }
                    }
                    DeviceKind::HeartRate => {
                        self.hr_generation = generation;
                    }
                    DeviceKind::PowerMeter => {
                        self.cps_generation = generation;
                    }
                    DeviceKind::CadenceSpeed => {
                        self.csc_generation = generation;
                    }
                }
                if let Some(tx) = ack_tx {
                    let _ = tx.send(());
                }
            }
            BleOrchestratorInput::SetActivityActive { active } => {
                let effects = self.reconnect_fsm.set_activity_active(active);
                self.apply_reconnect_effects(effects);
            }
            BleOrchestratorInput::SetScanActive { active } => {
                let now_ms = self.now_mono_ms();
                let effects = self.reconnect_fsm.set_scan_active(active, now_ms);
                self.apply_reconnect_effects(effects);
            }
            BleOrchestratorInput::SetControllableEnabled { enabled } => {
                if !enabled {
                    self.trainer_had_active_control = false;
                }
            }
            BleOrchestratorInput::SetExplicitRecoveryInFlight { active } => {
                self.explicit_recovery_in_flight = active;
            }
            BleOrchestratorInput::ClearControlUncertain => {
                if let Some(ref mut session) = self.trainer_session {
                    session.clear_control_uncertain();
                }
            }
            BleOrchestratorInput::ControlCommand { op, reply_tx } => {
                self.handle_control_command(op, reply_tx);
            }
            BleOrchestratorInput::EmergencyRelease {
                budget_ms,
                reply_tx,
            } => {
                self.start_shutdown_or_emergency_release(budget_ms, false, reply_tx);
            }
            BleOrchestratorInput::ShutdownAndRelease {
                budget_ms,
                reply_tx,
            } => {
                let effects = self.reconnect_fsm.cancel_all(ReconnectStopReason::Shutdown);
                self.apply_reconnect_effects(effects);
                self.start_shutdown_or_emergency_release(budget_ms, true, reply_tx);
            }
            BleOrchestratorInput::Stop => {
                self.stopping = true;
            }
        }
    }

    fn disconnect_device_explicit(&mut self, kind: DeviceKind) -> Result<bool, CycleKitMobileError> {
        let effects = self.reconnect_fsm.clear_bound_device(kind);
        self.apply_reconnect_effects(effects);
        self.reconnect_timers.remove(&kind);

        let device_id = match kind {
            DeviceKind::Trainer => {
                let id = self.trainer_device_id.take();
                self.trainer_label = None;
                self.trainer_protocol = None;
                self.trainer_session = None;
                self.trainer_resistance_range = None;
                self.trainer_generation = 0;
                self.trainer_fec_framer.clear();
                self.trainer_had_active_control = false;
                self.last_active_control_epoch = 0;
                self.pending_control_write_ops.clear();
                self.control_timers.clear();
                id
            }
            DeviceKind::HeartRate => {
                self.hr_label = None;
                self.hr_generation = 0;
                self.hr_device_id.take()
            }
            DeviceKind::PowerMeter => {
                self.cps_label = None;
                self.cps_generation = 0;
                self.cps_device_id.take()
            }
            DeviceKind::CadenceSpeed => {
                self.csc_label = None;
                self.csc_generation = 0;
                self.csc_device_id.take()
            }
        };

        if let Some(id) = device_id {
            self.pending_handshakes.remove(&id);
            let _ = self.ble_io.disconnect(id);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn start_handshake(
        &mut self,
        kind: DeviceKind,
        device_id: String,
        label: Option<String>,
        is_reconnect: bool,
        reply_tx: Option<mpsc::Sender<Result<ConnectDeviceReply, CycleKitMobileError>>>,
    ) {
        let trimmed = device_id.trim().to_string();
        if trimmed.is_empty() {
            if let Some(tx) = reply_tx {
                let _ = tx.send(Err(CycleKitMobileError::InvalidInput {
                    detail: "device_id must not be empty".to_string(),
                }));
            }
            return;
        }
        if self.pending_handshakes.contains_key(&trimmed) {
            if let Some(tx) = reply_tx {
                let _ = tx.send(Err(CycleKitMobileError::InvalidState {
                    detail: format!("connection handshake already in progress for '{trimmed}'"),
                }));
            }
            return;
        }

        let display_label = label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| self.last_known_labels.get(&kind).cloned())
            .unwrap_or_else(|| trimmed.clone());
        self.last_known_labels.insert(kind, display_label.clone());

        if let Err(err) = self.ble_io.connect(trimmed.clone()) {
            if is_reconnect {
                let now_ms = self.now_mono_ms();
                let effects = self.reconnect_fsm.on_attempt_failed(kind, now_ms);
                self.apply_reconnect_effects(effects);
            }
            if let Some(tx) = reply_tx {
                let _ = tx.send(Err(CycleKitMobileError::from_ble_io(err)));
            }
            return;
        }

        let deadline = Instant::now() + Duration::from_millis(self.config.handshake_timeout_ms);
        self.pending_handshakes.insert(
            trimmed.clone(),
            PendingHandshake {
                kind,
                device_id: trimmed,
                label: display_label,
                stage: HandshakeStage::Connecting,
                deadline,
                negotiated_mtu: None,
                pending_reads: VecDeque::new(),
                current_read: None,
                pending_subscribes: VecDeque::new(),
                current_subscribe: None,
                optional_subscribes: VecDeque::new(),
                current_optional_subscribe: None,
                trainer_protocol: None,
                trainer_ibd_use_indication: false,
                fec_rx_write_with_response: true,
                ftms_caps: TrainerControlCapabilities::default(),
                ftms_resistance_range: None,
                dis_manufacturer: None,
                dis_model: None,
                dis_firmware: None,
                is_reconnect,
                reply_tx,
            },
        );
    }

    fn handle_gatt_event(&mut self, event: GattInboundEvent) {
        match event {
            GattInboundEvent::ScanResult {
                device_id,
                name,
                rssi,
                service_uuids,
            } => {
                let _ = self.engine_event_tx.send(BleToEngineEvent::ScanResult {
                    device_id,
                    name,
                    rssi,
                    service_uuids,
                });
            }
            GattInboundEvent::Connected { device_id } => {
                if let Some(hs) = self.pending_handshakes.get_mut(&device_id)
                    && hs.stage == HandshakeStage::Connecting
                {
                    hs.stage = HandshakeStage::RequestingMtu;
                    if let Err(err) = self.ble_io.request_mtu(device_id.clone(), MOBILE_TARGET_MTU)
                    {
                        let _ = self.ble_io.disconnect(device_id.clone());
                        self.fail_handshake(&device_id, CycleKitMobileError::from_ble_io(err));
                    }
                }
            }
            GattInboundEvent::MtuChanged { device_id, mtu, ok } => {
                if let Some(hs) = self.pending_handshakes.get_mut(&device_id)
                    && hs.stage == HandshakeStage::RequestingMtu
                {
                    if ok {
                        hs.negotiated_mtu = Some(mtu);
                    } else {
                        tracing::warn!(
                            device_id = %device_id,
                            mtu,
                            "requestMtu failed; continuing service discovery with default MTU"
                        );
                    }
                    hs.stage = HandshakeStage::DiscoveringServices;
                    if let Err(err) = self.ble_io.discover_services(device_id.clone()) {
                        let _ = self.ble_io.disconnect(device_id.clone());
                        self.fail_handshake(&device_id, CycleKitMobileError::from_ble_io(err));
                    }
                }
            }
            GattInboundEvent::ServicesDiscovered {
                device_id,
                characteristics,
            } => {
                self.handle_services_discovered(&device_id, &characteristics);
            }
            GattInboundEvent::CharacteristicRead {
                device_id,
                characteristic_uuid,
                value,
                ok,
                error,
            } => {
                self.handle_characteristic_read(
                    &device_id,
                    &characteristic_uuid,
                    &value,
                    ok,
                    error,
                );
            }
            GattInboundEvent::SubscribeResult {
                device_id,
                characteristic_uuid,
                ok,
                error,
            } => {
                self.handle_subscribe_result(&device_id, &characteristic_uuid, ok, error);
            }
            GattInboundEvent::CharacteristicWrite {
                device_id,
                characteristic_uuid,
                ok,
                error,
            } => {
                self.handle_characteristic_write(&device_id, &characteristic_uuid, ok, error);
            }
            GattInboundEvent::CharacteristicChanged {
                device_id,
                characteristic_uuid,
                value,
            } => {
                self.handle_characteristic_changed(&device_id, &characteristic_uuid, &value);
            }
            GattInboundEvent::Disconnected {
                device_id,
                status_code,
            } => {
                self.handle_disconnected(&device_id, status_code);
            }
        }
    }

    fn handle_services_discovered(
        &mut self,
        device_id: &str,
        characteristics: &[MobileDiscoveredCharacteristic],
    ) {
        let Some(hs) = self.pending_handshakes.get_mut(device_id) else {
            return;
        };
        if hs.stage != HandshakeStage::DiscoveringServices {
            return;
        }

        let kind = hs.kind;
        match kind {
            DeviceKind::Trainer => {
                let cp_opt = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID));
                let ibd_opt = characteristics.iter().find(|c| {
                    c.characteristic_uuid
                        .eq_ignore_ascii_case(FTMS_INDOOR_BIKE_DATA_UUID)
                });
                let fec_tx_opt = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(FEC_TX_UUID));
                let fec_rx_opt = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(FEC_RX_UUID));

                // Prefer FTMS when 0x2AD9 is advertised; enforce Hardware Guard #4 strictly!
                if let Some(cp) = cp_opt {
                    if !cp.can_indicate {
                        let _ = self.ble_io.disconnect(device_id.to_string());
                        self.fail_handshake(
                            device_id,
                            CycleKitMobileError::InvalidCharacteristicCapability {
                                detail: format!(
                                    "FTMS Control Point (0x2AD9) on '{device_id}' missing PROPERTY_INDICATE capability"
                                ),
                            },
                        );
                        return;
                    }
                    let Some(ibd) = ibd_opt else {
                        let _ = self.ble_io.disconnect(device_id.to_string());
                        self.fail_handshake(
                            device_id,
                            CycleKitMobileError::InvalidCharacteristicCapability {
                                detail: format!(
                                    "FTMS trainer '{device_id}' missing Indoor Bike Data (0x2AD2)"
                                ),
                            },
                        );
                        return;
                    };
                    if !ibd.can_notify && !ibd.can_indicate {
                        let _ = self.ble_io.disconnect(device_id.to_string());
                        self.fail_handshake(
                            device_id,
                            CycleKitMobileError::InvalidCharacteristicCapability {
                                detail: format!(
                                    "FTMS Indoor Bike Data (0x2AD2) on '{device_id}' lacks Notify/Indicate capability"
                                ),
                            },
                        );
                        return;
                    }

                    hs.trainer_protocol = Some(DeviceProtocol::Ftms);

                    // Queue optional FTMS capability reads + optional DIS 0x180A fingerprint reads.
                    for optional_uuid in [
                        FTMS_FEATURE_UUID,
                        FTMS_SUPPORTED_POWER_RANGE_UUID,
                        FTMS_SUPPORTED_RESISTANCE_RANGE_UUID,
                        DIS_MANUFACTURER_NAME_UUID,
                        DIS_MODEL_NUMBER_UUID,
                        DIS_FIRMWARE_REVISION_UUID,
                    ] {
                        if characteristics.iter().any(|c| {
                            c.characteristic_uuid.eq_ignore_ascii_case(optional_uuid) && c.can_read
                        }) {
                            hs.pending_reads.push_back(optional_uuid.to_string());
                        }
                    }

                    // Subscribe 0x2AD9 with Indication (`use_indication = true`), then 0x2AD2.
                    hs.pending_subscribes
                        .push_back((FTMS_CONTROL_POINT_UUID.to_string(), true));
                    let ibd_use_indication = !ibd.can_notify && ibd.can_indicate;
                    hs.trainer_ibd_use_indication = ibd_use_indication;
                    hs.pending_subscribes
                        .push_back((FTMS_INDOOR_BIKE_DATA_UUID.to_string(), ibd_use_indication));

                    // Safety Capability #2: Optional FTMS Status (0x2ADA) subscription when supported.
                    if let Some(status_ch) = characteristics.iter().find(|c| {
                        c.characteristic_uuid.eq_ignore_ascii_case(FTMS_STATUS_UUID)
                            && (c.can_notify || c.can_indicate)
                    }) {
                        let status_use_indication =
                            !status_ch.can_notify && status_ch.can_indicate;
                        hs.optional_subscribes
                            .push_back((FTMS_STATUS_UUID.to_string(), status_use_indication));
                    }

                    self.advance_handshake(device_id);
                } else if let (Some(fec_tx), Some(fec_rx)) = (fec_tx_opt, fec_rx_opt) {
                    if !fec_tx.can_notify && !fec_tx.can_indicate {
                        let _ = self.ble_io.disconnect(device_id.to_string());
                        self.fail_handshake(
                            device_id,
                            CycleKitMobileError::InvalidCharacteristicCapability {
                                detail: format!(
                                    "FE-C TX ({FEC_TX_UUID}) on '{device_id}' lacks Notify/Indicate capability"
                                ),
                            },
                        );
                        return;
                    }
                    if !fec_rx.can_write && !fec_rx.can_write_without_response {
                        let _ = self.ble_io.disconnect(device_id.to_string());
                        self.fail_handshake(
                            device_id,
                            CycleKitMobileError::InvalidCharacteristicCapability {
                                detail: format!(
                                    "FE-C RX ({FEC_RX_UUID}) on '{device_id}' lacks Write capability"
                                ),
                            },
                        );
                        return;
                    }

                    hs.trainer_protocol = Some(DeviceProtocol::Fec);
                    hs.fec_rx_write_with_response = fec_rx.can_write;
                    hs.ftms_caps = TrainerControlCapabilities {
                        supports_erg: true,
                        supports_sim: true,
                        supports_manual: true,
                        power_range: FEC_POWER_RANGE,
                        minimum_resistance: Some(0),
                    };

                    // Queue optional DIS 0x180A fingerprint reads.
                    for optional_uuid in [
                        DIS_MANUFACTURER_NAME_UUID,
                        DIS_MODEL_NUMBER_UUID,
                        DIS_FIRMWARE_REVISION_UUID,
                    ] {
                        if characteristics.iter().any(|c| {
                            c.characteristic_uuid.eq_ignore_ascii_case(optional_uuid) && c.can_read
                        }) {
                            hs.pending_reads.push_back(optional_uuid.to_string());
                        }
                    }

                    let fec_use_indication = !fec_tx.can_notify && fec_tx.can_indicate;
                    hs.trainer_ibd_use_indication = fec_use_indication;
                    hs.pending_subscribes
                        .push_back((FEC_TX_UUID.to_string(), fec_use_indication));
                    self.advance_handshake(device_id);
                } else {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "Trainer '{device_id}' missing FTMS Control Point (0x2AD9) and FE-C BLE service"
                            ),
                        },
                    );
                }
            }
            DeviceKind::HeartRate => {
                // HR sensor is strictly read-only: validate 0x2A37 Notify/Indicate and subscribe ONLY.
                let Some(hr) = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(HR_MEASUREMENT_UUID))
                else {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "HR sensor '{device_id}' missing Heart Rate Measurement (0x2A37)"
                            ),
                        },
                    );
                    return;
                };
                if !hr.can_notify && !hr.can_indicate {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "HR Measurement (0x2A37) on '{device_id}' lacks Notify/Indicate capability"
                            ),
                        },
                    );
                    return;
                }
                let use_indication = !hr.can_notify && hr.can_indicate;
                hs.pending_subscribes
                    .push_back((HR_MEASUREMENT_UUID.to_string(), use_indication));
                self.advance_handshake(device_id);
            }
            DeviceKind::PowerMeter => {
                // CPS power meter is strictly read-only: 0 control writes.
                let Some(cps) = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(CPS_MEASUREMENT_UUID))
                else {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "CPS power meter '{device_id}' missing Cycling Power Measurement (0x2A63)"
                            ),
                        },
                    );
                    return;
                };
                if !cps.can_notify && !cps.can_indicate {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "CPS Measurement (0x2A63) on '{device_id}' lacks Notify/Indicate capability"
                            ),
                        },
                    );
                    return;
                }
                if characteristics.iter().any(|c| {
                    c.characteristic_uuid.eq_ignore_ascii_case(CPS_FEATURE_UUID) && c.can_read
                }) {
                    hs.pending_reads.push_back(CPS_FEATURE_UUID.to_string());
                }
                let use_indication = !cps.can_notify && cps.can_indicate;
                hs.pending_subscribes
                    .push_back((CPS_MEASUREMENT_UUID.to_string(), use_indication));
                self.advance_handshake(device_id);
            }
            DeviceKind::CadenceSpeed => {
                // CSC speed/cadence sensor is strictly read-only: 0 control writes.
                let Some(csc) = characteristics
                    .iter()
                    .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(CSC_MEASUREMENT_UUID))
                else {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "CSC sensor '{device_id}' missing CSC Measurement (0x2A5B)"
                            ),
                        },
                    );
                    return;
                };
                if !csc.can_notify && !csc.can_indicate {
                    let _ = self.ble_io.disconnect(device_id.to_string());
                    self.fail_handshake(
                        device_id,
                        CycleKitMobileError::InvalidCharacteristicCapability {
                            detail: format!(
                                "CSC Measurement (0x2A5B) on '{device_id}' lacks Notify/Indicate capability"
                            ),
                        },
                    );
                    return;
                }
                if characteristics.iter().any(|c| {
                    c.characteristic_uuid.eq_ignore_ascii_case(CSC_FEATURE_UUID) && c.can_read
                }) {
                    hs.pending_reads.push_back(CSC_FEATURE_UUID.to_string());
                }
                let use_indication = !csc.can_notify && csc.can_indicate;
                hs.pending_subscribes
                    .push_back((CSC_MEASUREMENT_UUID.to_string(), use_indication));
                self.advance_handshake(device_id);
            }
        }
    }

    fn handle_characteristic_read(
        &mut self,
        device_id: &str,
        characteristic_uuid: &str,
        value: &[u8],
        ok: bool,
        _error: Option<String>,
    ) {
        let Some(hs) = self.pending_handshakes.get_mut(device_id) else {
            return;
        };
        if hs.stage != HandshakeStage::ReadingCharacteristics {
            return;
        }
        let matches = hs
            .current_read
            .as_deref()
            .is_some_and(|u| u.eq_ignore_ascii_case(characteristic_uuid));
        if !matches {
            return;
        }
        hs.current_read = None;
        if ok {
            if characteristic_uuid.eq_ignore_ascii_case(FTMS_FEATURE_UUID) {
                if let Ok(features) = parse_ftms_features(value) {
                    hs.ftms_caps.supports_erg =
                        features.target_setting_features.power_target_setting_supported;
                    hs.ftms_caps.supports_sim = features
                        .target_setting_features
                        .indoor_bike_simulation_parameters_supported;
                    hs.ftms_caps.supports_manual = features
                        .target_setting_features
                        .resistance_target_setting_supported;
                }
            } else if characteristic_uuid.eq_ignore_ascii_case(FTMS_SUPPORTED_POWER_RANGE_UUID) {
                if let Ok(pr) = parse_supported_power_range(value)
                    && pr.is_valid()
                {
                    hs.ftms_caps.power_range = pr;
                }
            } else if characteristic_uuid.eq_ignore_ascii_case(FTMS_SUPPORTED_RESISTANCE_RANGE_UUID)
            {
                if let Ok(rr) = parse_supported_resistance_range(value) {
                    hs.ftms_caps.minimum_resistance = Some(rr.minimum.round() as i16);
                    hs.ftms_resistance_range = Some(rr);
                }
            } else if characteristic_uuid.eq_ignore_ascii_case(DIS_MANUFACTURER_NAME_UUID) {
                hs.dis_manufacturer = decode_dis_utf8(value);
            } else if characteristic_uuid.eq_ignore_ascii_case(DIS_MODEL_NUMBER_UUID) {
                hs.dis_model = decode_dis_utf8(value);
            } else if characteristic_uuid.eq_ignore_ascii_case(DIS_FIRMWARE_REVISION_UUID) {
                hs.dis_firmware = decode_dis_utf8(value);
            }
        }
        self.advance_handshake(device_id);
    }

    fn handle_subscribe_result(
        &mut self,
        device_id: &str,
        characteristic_uuid: &str,
        ok: bool,
        error: Option<String>,
    ) {
        let Some(hs) = self.pending_handshakes.get_mut(device_id) else {
            // P1-1: Handle asynchronous subscribe failure for zombie watchdog recovery outside handshake.
            if self.trainer_zombie_resubscribe_pending.is_some()
                && self.trainer_device_id.as_deref() == Some(device_id)
                && (characteristic_uuid.eq_ignore_ascii_case(FTMS_INDOOR_BIKE_DATA_UUID)
                    || characteristic_uuid.eq_ignore_ascii_case(FEC_TX_UUID))
                && !ok
            {
                tracing::warn!(
                    device_id = %device_id,
                    characteristic = %characteristic_uuid,
                    error = ?error,
                    "zombie watchdog async resubscribe failed; disconnecting for bounded #11 reconnect"
                );
                self.trainer_zombie_resubscribe_pending = None;
                let _ = self.ble_io.disconnect(device_id.to_string());
            }
            return;
        };
        if hs.stage == HandshakeStage::SubscribingCharacteristics {
            let matches = hs
                .current_subscribe
                .as_ref()
                .is_some_and(|(u, _)| u.eq_ignore_ascii_case(characteristic_uuid));
            if !matches {
                return;
            }
            hs.current_subscribe = None;
            if !ok {
                let _ = self.ble_io.disconnect(device_id.to_string());
                self.fail_handshake(
                    device_id,
                    CycleKitMobileError::BleIo {
                        code: "BLE_SUBSCRIBE_FAILED".to_string(),
                        detail: error.unwrap_or_else(|| {
                            format!("failed to subscribe {characteristic_uuid} on '{device_id}'")
                        }),
                    },
                );
                return;
            }
            self.advance_handshake(device_id);
        } else if hs.stage == HandshakeStage::SubscribingOptionalCharacteristics {
            let matches = hs
                .current_optional_subscribe
                .as_ref()
                .is_some_and(|(u, _)| u.eq_ignore_ascii_case(characteristic_uuid));
            if !matches {
                return;
            }
            hs.current_optional_subscribe = None;
            if !ok {
                tracing::warn!(
                    device_id = %device_id,
                    characteristic = %characteristic_uuid,
                    error = ?error,
                    "optional characteristic subscription failed; continuing handshake"
                );
            }
            self.advance_handshake(device_id);
        }
    }

    fn advance_handshake(&mut self, device_id: &str) {
        // 1. Dispatch next optional read if queued.
        if let Some(next_read) = self
            .pending_handshakes
            .get_mut(device_id)
            .and_then(|hs| hs.pending_reads.pop_front())
        {
            if let Some(hs) = self.pending_handshakes.get_mut(device_id) {
                hs.stage = HandshakeStage::ReadingCharacteristics;
                hs.current_read = Some(next_read.clone());
            }
            if let Err(err) = self
                .ble_io
                .read_characteristic(device_id.to_string(), next_read)
            {
                // Optional capability/DIS read failed synchronously: fall back to defaults and continue.
                tracing::warn!(device_id = %device_id, error = %err, "optional characteristic read failed; continuing");
                if let Some(hs) = self.pending_handshakes.get_mut(device_id) {
                    hs.current_read = None;
                }
                self.advance_handshake(device_id);
            }
            return;
        }

        // 2. Dispatch next required subscribe if queued.
        if let Some((next_uuid, use_indication)) = self
            .pending_handshakes
            .get_mut(device_id)
            .and_then(|hs| hs.pending_subscribes.pop_front())
        {
            if let Some(hs) = self.pending_handshakes.get_mut(device_id) {
                hs.stage = HandshakeStage::SubscribingCharacteristics;
                hs.current_subscribe = Some((next_uuid.clone(), use_indication));
            }
            if let Err(err) = self.ble_io.subscribe_characteristic(
                device_id.to_string(),
                next_uuid,
                use_indication,
            ) {
                let _ = self.ble_io.disconnect(device_id.to_string());
                self.fail_handshake(device_id, CycleKitMobileError::from_ble_io(err));
            }
            return;
        }

        // 2b. Dispatch next optional subscribe if queued (e.g. FTMS Status 0x2ADA).
        if let Some((next_uuid, use_indication)) = self
            .pending_handshakes
            .get_mut(device_id)
            .and_then(|hs| hs.optional_subscribes.pop_front())
        {
            if let Some(hs) = self.pending_handshakes.get_mut(device_id) {
                hs.stage = HandshakeStage::SubscribingOptionalCharacteristics;
                hs.current_optional_subscribe = Some((next_uuid.clone(), use_indication));
            }
            if let Err(err) = self.ble_io.subscribe_characteristic(
                device_id.to_string(),
                next_uuid,
                use_indication,
            ) {
                tracing::warn!(device_id = %device_id, error = %err, "optional subscribe failed synchronously; continuing");
                if let Some(hs) = self.pending_handshakes.get_mut(device_id) {
                    hs.current_optional_subscribe = None;
                }
                self.advance_handshake(device_id);
            }
            return;
        }

        // 3. Handshake complete!
        let Some(hs) = self.pending_handshakes.remove(device_id) else {
            return;
        };
        let kind = hs.kind;
        match kind {
            DeviceKind::Trainer => {
                // P1-2: Never leave a zombie active_control across trainer session replacement.
                if self.active_control.is_some() {
                    self.complete_active_control(Err(CycleKitMobileError::BleIo {
                        code: "BLE_DISCONNECTED".to_string(),
                        detail: "previous trainer control command aborted by new trainer session"
                            .to_string(),
                    }));
                }
                let protocol = hs.trainer_protocol.unwrap_or(DeviceProtocol::Ftms);
                let quirk = identify_trainer_quirk(
                    hs.dis_manufacturer.as_deref(),
                    hs.dis_model.as_deref(),
                    hs.dis_firmware.as_deref(),
                    Some(&hs.label),
                );
                {
                    let mut guard = self
                        .shared_trainer_quirk
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    *guard = Some(quirk.clone());
                }

                // P2-7: Wait for authoritative engine generation via SetDeviceGeneration (0 = unsynced).
                self.trainer_generation = 0;
                let mut session = TrainerControlSession::new(
                    hs.device_id.clone(),
                    protocol,
                    0,
                    self.config.control_response_timeout_ms,
                );
                session.set_capabilities(hs.ftms_caps.clone());
                if hs.is_reconnect {
                    session.mark_reconnected_uncertain();
                }
                self.trainer_session = Some(session);
                self.trainer_protocol = Some(protocol);
                self.trainer_fec_rx_write_with_response = hs.fec_rx_write_with_response;
                self.trainer_resistance_range = hs.ftms_resistance_range;
                self.trainer_device_id = Some(hs.device_id.clone());
                self.trainer_label = Some(hs.label.clone());
                self.trainer_fec_framer.clear();
                self.trainer_had_active_control = false;
                self.last_active_control_epoch = 0;
                self.control_lost_reassert_count = 0;
                self.last_control_lost_reassert_at = None;
                self.trainer_ibd_use_indication = hs.trainer_ibd_use_indication;
                self.trainer_received_any_telemetry = false;
                self.trainer_last_telemetry_at = Some(Instant::now());
                self.trainer_zombie_recovery_attempted = false;
                self.trainer_zombie_resubscribe_pending = None;
                self.had_trainer_connection = true;
                self.pending_control_write_ops.clear();
                self.control_timers.clear();

                let cap_summary = CapabilitySummary {
                    erg: hs.ftms_caps.supports_erg,
                    free_ride: true,
                    sim: hs.ftms_caps.supports_sim,
                    supports_simulation: hs.ftms_caps.supports_sim,
                    manual: hs.ftms_caps.supports_manual,
                    protocol: Some(protocol),
                    power_range: Some(hs.ftms_caps.power_range),
                    resistance_range: hs.ftms_resistance_range,
                    unsupported_reasons: HashMap::new(),
                };

                if hs.is_reconnect {
                    if let Ok(reconn_effects) = self
                        .reconnect_fsm
                        .on_attempt_succeeded(DeviceKind::Trainer, &hs.device_id)
                    {
                        self.apply_reconnect_effects(reconn_effects);
                    }
                    self.notify_runtime_error("TRAINER_RECONNECTED", &hs.device_id);
                    let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceReconnected {
                        kind: DeviceKind::Trainer,
                        device_id: hs.device_id.clone(),
                        label: hs.label.clone(),
                        capabilities: Some(cap_summary.clone()),
                    });
                } else {
                    self.reconnect_fsm
                        .register_bound_device(DeviceKind::Trainer, hs.device_id.clone());
                }

                if let Some(reply_tx) = hs.reply_tx {
                    let _ = reply_tx.send(Ok(ConnectDeviceReply {
                        kind: DeviceKind::Trainer,
                        device_id: hs.device_id,
                        label: hs.label,
                        protocol: Some(protocol),
                        negotiated_mtu: hs.negotiated_mtu,
                        capabilities: Some(cap_summary),
                        trainer_quirk: Some(quirk),
                        is_reconnect: hs.is_reconnect,
                    }));
                }
            }
            DeviceKind::HeartRate => {
                self.hr_generation = 0;
                self.hr_device_id = Some(hs.device_id.clone());
                self.hr_label = Some(hs.label.clone());
                if hs.is_reconnect {
                    if let Ok(reconn_effects) = self
                        .reconnect_fsm
                        .on_attempt_succeeded(DeviceKind::HeartRate, &hs.device_id)
                    {
                        self.apply_reconnect_effects(reconn_effects);
                    }
                    let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceReconnected {
                        kind: DeviceKind::HeartRate,
                        device_id: hs.device_id.clone(),
                        label: hs.label.clone(),
                        capabilities: None,
                    });
                } else {
                    self.reconnect_fsm
                        .register_bound_device(DeviceKind::HeartRate, hs.device_id.clone());
                }
                if let Some(reply_tx) = hs.reply_tx {
                    let _ = reply_tx.send(Ok(ConnectDeviceReply {
                        kind: DeviceKind::HeartRate,
                        device_id: hs.device_id,
                        label: hs.label,
                        protocol: None,
                        negotiated_mtu: hs.negotiated_mtu,
                        capabilities: None,
                        trainer_quirk: None,
                        is_reconnect: hs.is_reconnect,
                    }));
                }
            }
            DeviceKind::PowerMeter => {
                self.cps_generation = 0;
                self.cps_device_id = Some(hs.device_id.clone());
                self.cps_label = Some(hs.label.clone());
                self.cps_cadence_tracker.reset();
                if hs.is_reconnect {
                    if let Ok(reconn_effects) = self
                        .reconnect_fsm
                        .on_attempt_succeeded(DeviceKind::PowerMeter, &hs.device_id)
                    {
                        self.apply_reconnect_effects(reconn_effects);
                    }
                    let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceReconnected {
                        kind: DeviceKind::PowerMeter,
                        device_id: hs.device_id.clone(),
                        label: hs.label.clone(),
                        capabilities: None,
                    });
                } else {
                    self.reconnect_fsm
                        .register_bound_device(DeviceKind::PowerMeter, hs.device_id.clone());
                }
                if let Some(reply_tx) = hs.reply_tx {
                    let _ = reply_tx.send(Ok(ConnectDeviceReply {
                        kind: DeviceKind::PowerMeter,
                        device_id: hs.device_id,
                        label: hs.label,
                        protocol: None,
                        negotiated_mtu: hs.negotiated_mtu,
                        capabilities: None,
                        trainer_quirk: None,
                        is_reconnect: hs.is_reconnect,
                    }));
                }
            }
            DeviceKind::CadenceSpeed => {
                self.csc_generation = 0;
                self.csc_device_id = Some(hs.device_id.clone());
                self.csc_label = Some(hs.label.clone());
                self.csc_tracker.reset();
                if hs.is_reconnect {
                    if let Ok(reconn_effects) = self
                        .reconnect_fsm
                        .on_attempt_succeeded(DeviceKind::CadenceSpeed, &hs.device_id)
                    {
                        self.apply_reconnect_effects(reconn_effects);
                    }
                    let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceReconnected {
                        kind: DeviceKind::CadenceSpeed,
                        device_id: hs.device_id.clone(),
                        label: hs.label.clone(),
                        capabilities: None,
                    });
                } else {
                    self.reconnect_fsm
                        .register_bound_device(DeviceKind::CadenceSpeed, hs.device_id.clone());
                }
                if let Some(reply_tx) = hs.reply_tx {
                    let _ = reply_tx.send(Ok(ConnectDeviceReply {
                        kind: DeviceKind::CadenceSpeed,
                        device_id: hs.device_id,
                        label: hs.label,
                        protocol: None,
                        negotiated_mtu: hs.negotiated_mtu,
                        capabilities: None,
                        trainer_quirk: None,
                        is_reconnect: hs.is_reconnect,
                    }));
                }
            }
        }
    }

    fn fail_handshake(&mut self, device_id: &str, err: CycleKitMobileError) {
        if let Some(hs) = self.pending_handshakes.remove(device_id) {
            if hs.is_reconnect {
                let now_ms = self.now_mono_ms();
                let effects = self.reconnect_fsm.on_attempt_failed(hs.kind, now_ms);
                self.apply_reconnect_effects(effects);
            }
            if let Some(reply_tx) = hs.reply_tx {
                let _ = reply_tx.send(Err(err));
            }
        }
    }

    fn handle_control_command(
        &mut self,
        op: MobileBleControlOp,
        reply_tx: mpsc::Sender<Result<MobileControlSettlement, CycleKitMobileError>>,
    ) {
        let is_release = matches!(op, MobileBleControlOp::Release { .. });
        if !is_release && self.faulted_flag.load(Ordering::SeqCst) {
            let _ = reply_tx.send(Err(CycleKitMobileError::InvalidState {
                detail: "runtime is faulted after panic; only release, shutdown, and read-only queries are permitted".to_string(),
            }));
            return;
        }

        // Safety Capability #4: Controllable resistance master switch.
        // When disabled, trainer runs strictly in read-only telemetry mode (zero GATT control writes).
        // Release and read-only queries are always permitted.
        if !is_release && !self.controllable_enabled.load(Ordering::SeqCst) {
            let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROLLABLE_DISABLED".to_string(),
                detail: "trainer controllable resistance is disabled (read-only telemetry mode)"
                    .to_string(),
            }));
            return;
        }

        // P0-1 Interception Point #2: Monotonic control_epoch fence for ALL non-Release control ops
        // (`SetErg`, `SetSim`, `SetManual`, `RequestControl`, FTMS & FE-C) BEFORE any GATT write.
        let op_control_epoch = op.control_epoch();
        if !is_release
            && let Some(cmd_epoch) = op_control_epoch
        {
            let min_epoch = self.min_control_epoch.load(Ordering::SeqCst);
            if cmd_epoch < min_epoch {
                let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                    code: "STALE_AFTER_RELEASE".to_string(),
                    detail: format!(
                        "stale control_epoch ({cmd_epoch}) < min_control_epoch ({min_epoch}); refusing GATT write"
                    ),
                }));
                return;
            }
        }

        let Some(ref session) = self.trainer_session else {
            let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                code: "TRAINER_NOT_CONNECTED".to_string(),
                detail: "FTMS trainer is not connected".to_string(),
            }));
            return;
        };

        // P1-2: Reject direct non-Release / non-explicit-recovery resistance writes while
        // reconnected trainer control state is uncertain / recovery_required.
        if matches!(
            op,
            MobileBleControlOp::SetErg { .. }
                | MobileBleControlOp::SetSim { .. }
                | MobileBleControlOp::SetManual { .. }
        ) && !self.explicit_recovery_in_flight
            && session.is_recovery_required()
        {
            let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                detail: "trainer reconnected in uncertain control state; explicit recovery or release is required before applying resistance".to_string(),
            }));
            return;
        }

        // Enforce BleSafetyLimits BEFORE any GATT write (zero writes when out of bounds!).
        let target = match op {
            MobileBleControlOp::RequestControl { .. } => ControlPipelineTarget::RequestControl,
            MobileBleControlOp::SetErg { watts, .. } => {
                if let Err(err) = self.config.safety_limits.validate_erg_watts(watts) {
                    let _ = reply_tx.send(Err(CycleKitMobileError::from_core(err)));
                    return;
                }
                let pr = session.capabilities().power_range;
                let effective_watts = if pr.is_valid() {
                    match snap_target_power_to_range(watts, &pr) {
                        Ok(mut snapped) => {
                            if snapped > self.config.safety_limits.max_erg_watts {
                                let max_cap = f64::from(self.config.safety_limits.max_erg_watts);
                                let capped_steps = ((max_cap - pr.minimum) / pr.increment).floor();
                                if capped_steps >= 0.0 {
                                    snapped =
                                        (pr.minimum + capped_steps * pr.increment).round() as i32;
                                } else {
                                    let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                                        code: "ERG_CAP_EXCEEDED".to_string(),
                                        detail: format!(
                                            "trainer minimum supported power ({}W) exceeds configured BLE safety cap ({}W); refusing unsafe ERG write",
                                            pr.minimum, self.config.safety_limits.max_erg_watts
                                        ),
                                    }));
                                    return;
                                }
                            }
                            if snapped > self.config.safety_limits.max_erg_watts {
                                let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                                    code: "ERG_CAP_EXCEEDED".to_string(),
                                    detail: format!(
                                        "snapped ERG target ({snapped}W) exceeds configured BLE safety cap ({}W); refusing unsafe ERG write",
                                        self.config.safety_limits.max_erg_watts
                                    ),
                                }));
                                return;
                            }
                            snapped
                        }
                        Err(err) => {
                            let _ = reply_tx.send(Err(CycleKitMobileError::from_core(err)));
                            return;
                        }
                    }
                } else {
                    watts
                };
                ControlPipelineTarget::SetErg {
                    watts: effective_watts,
                }
            }
            MobileBleControlOp::SetSim {
                wind_mps,
                grade_percent,
                crr,
                cw,
                ..
            } => {
                if !wind_mps.is_finite() || !(-32.768..=32.767).contains(&wind_mps) {
                    let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                        code: "INVALID_SIM_PARAMS".to_string(),
                        detail: format!(
                            "SIM wind_mps must be finite and within -32.768..=32.767 m/s, got {wind_mps}"
                        ),
                    }));
                    return;
                }
                if !crr.is_finite() || !(0.0..=0.0255).contains(&crr) {
                    let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                        code: "INVALID_SIM_PARAMS".to_string(),
                        detail: format!(
                            "SIM crr must be finite and within 0.0..=0.0255, got {crr}"
                        ),
                    }));
                    return;
                }
                if !cw.is_finite() || !(0.0..=2.55).contains(&cw) {
                    let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                        code: "INVALID_SIM_PARAMS".to_string(),
                        detail: format!(
                            "SIM cw must be finite and within 0.0..=2.55 kg/m, got {cw}"
                        ),
                    }));
                    return;
                }
                let clamped = match self.config.safety_limits.clamp_sim_grade(grade_percent) {
                    Ok(g) => g,
                    Err(err) => {
                        let _ = reply_tx.send(Err(CycleKitMobileError::from_core(err)));
                        return;
                    }
                };
                ControlPipelineTarget::SetSim {
                    wind_mps,
                    grade_percent: clamped,
                    crr,
                    cw,
                }
            }
            MobileBleControlOp::SetManual { level, .. } => {
                if !(0..=1_000).contains(&level) {
                    let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                        code: "INVALID_MANUAL_LEVEL".to_string(),
                        detail: format!(
                            "manual resistance level must be within 0..=1000, got {level}"
                        ),
                    }));
                    return;
                }
                if let Some(rr) = self.trainer_resistance_range {
                    let level_f = f64::from(level);
                    if level_f < rr.minimum || level_f > rr.maximum {
                        let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                            code: "INVALID_MANUAL_LEVEL".to_string(),
                            detail: format!(
                                "manual resistance level {level} outside trainer supported range ({}..={})",
                                rr.minimum, rr.maximum
                            ),
                        }));
                        return;
                    }
                }
                ControlPipelineTarget::SetManual { level }
            }
            MobileBleControlOp::Release {
                reacquire,
                remaining_budget_ms,
                abort_in_flight,
            } => {
                if abort_in_flight {
                    self.abort_active_control_for_release();
                }
                self.begin_release_exchange(
                    reacquire,
                    remaining_budget_ms,
                    ControlReplyTarget::Standard(reply_tx),
                );
                return;
            }
        };

        if self.active_control.is_some() {
            let _ = reply_tx.send(Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                detail: "another trainer control command is already in flight".to_string(),
            }));
            return;
        }

        let is_fec = session.protocol() == DeviceProtocol::Fec;
        let needs_acquire = !is_fec
            && !matches!(target, ControlPipelineTarget::RequestControl)
            && !session.is_control_acquired();
        let needs_start = !is_fec
            && !matches!(target, ControlPipelineTarget::RequestControl)
            && !needs_acquire
            && !session.is_ftms_training_started()
            && !session.is_opcode_quarantined(FtmsControlOpCode::StartOrResume.as_u8());

        let initial_step = if needs_acquire {
            ControlPipelineStep::RequestControl
        } else if needs_start {
            ControlPipelineStep::StartOrResume
        } else {
            ControlPipelineStep::Target
        };

        if !matches!(target, ControlPipelineTarget::RequestControl) {
            self.trainer_had_active_control = true;
            self.last_active_control_epoch =
                op_control_epoch.unwrap_or_else(|| self.min_control_epoch.load(Ordering::SeqCst));
        }

        self.active_control = Some(ActiveControlExchange {
            step: initial_step,
            target,
            control_epoch: op_control_epoch,
            reply: Some(ControlReplyTarget::Standard(reply_tx)),
        });

        self.dispatch_current_control_step();
    }

    fn start_shutdown_or_emergency_release(
        &mut self,
        budget_ms: u64,
        disconnect_devices: bool,
        reply_tx: mpsc::Sender<MobileBleShutdownOutcome>,
    ) {
        self.trainer_had_active_control = false;
        self.control_lost_reassert_count = 0;
        self.last_control_lost_reassert_at = None;
        self.abort_active_control_for_release();
        if self.trainer_session.is_none() {
            let hr_disc_ok = if disconnect_devices {
                self.disconnect_hr_if_connected()
            } else {
                false
            };
            let _ = reply_tx.send(MobileBleShutdownOutcome {
                had_trainer: self.had_trainer_connection,
                release_attempted: false,
                release_confirmed: false,
                release_summary: None,
                trainer_disconnect_ok: false,
                hr_disconnect_ok: hr_disc_ok,
            });
            return;
        }
        let release_budget = if disconnect_devices && budget_ms > WAL_FINALIZE_RESERVE_MS + 200 {
            budget_ms.saturating_sub(WAL_FINALIZE_RESERVE_MS)
        } else {
            budget_ms.max(100)
        };
        self.begin_release_exchange(
            true,
            Some(release_budget),
            ControlReplyTarget::Shutdown {
                disconnect_devices,
                reply_tx,
            },
        );
    }

    fn abort_active_control_for_release(&mut self) {
        let now_ms = self.now_mono_ms();
        if let Some(ref mut session) = self.trainer_session {
            let effects = session.abort_in_flight_for_shutdown(now_ms);
            for eff in effects {
                if let ControlIoEffect::CancelTimer { timer_id } = eff {
                    self.control_timers.remove(&timer_id);
                }
            }
        }
        if let Some(mut active) = self.active_control.take()
            && let Some(reply) = active.reply.take()
        {
            match reply {
                ControlReplyTarget::Standard(tx) => {
                    let _ = tx.send(Ok(MobileControlSettlement {
                        outcome: ControlCommandOutcome::TimedOut,
                        opcode_or_page: 0,
                        result_code: None,
                        release_summary: None,
                    }));
                }
                ControlReplyTarget::Shutdown { reply_tx, .. } => {
                    let _ = reply_tx.send(MobileBleShutdownOutcome {
                        had_trainer: self.had_trainer_connection,
                        release_attempted: true,
                        release_confirmed: false,
                        release_summary: None,
                        trainer_disconnect_ok: false,
                        hr_disconnect_ok: false,
                    });
                }
                ControlReplyTarget::InternalReassert => {}
            }
        }
    }

    fn begin_release_exchange(
        &mut self,
        reacquire: bool,
        remaining_budget_ms: Option<u64>,
        reply: ControlReplyTarget,
    ) {
        // P0-2: Immediately clear active-control state on any Release / SetFreeRide / Emergency / Shutdown
        // so a subsequent `0x2ADA: 0xFF` pushed by the trainer after Reset (0x01) NEVER re-acquires control.
        self.trainer_had_active_control = false;
        self.control_lost_reassert_count = 0;
        self.last_control_lost_reassert_at = None;
        let now_ms = self.now_mono_ms();
        let res = match self.trainer_session.as_mut() {
            Some(session) => session.begin_release(reacquire, remaining_budget_ms, now_ms),
            None => {
                self.finish_control_reply(
                    reply,
                    Err(CycleKitMobileError::ControlBlocked {
                        code: "TRAINER_NOT_CONNECTED".to_string(),
                        detail: "FTMS trainer is not connected".to_string(),
                    }),
                );
                return;
            }
        };
        match res {
            Ok(effects) => {
                self.active_control = Some(ActiveControlExchange {
                    step: ControlPipelineStep::Release,
                    target: ControlPipelineTarget::Release,
                    control_epoch: None,
                    reply: Some(reply),
                });
                self.apply_control_effects(effects);
                // Check if release completed synchronously (e.g. all steps pruned/unavailable).
                if self
                    .trainer_session
                    .as_ref()
                    .is_some_and(|s| !s.is_releasing() && !s.has_in_flight())
                    && self.active_control.is_some()
                {
                    let summary = self
                        .trainer_session
                        .as_ref()
                        .and_then(|s| s.last_release_summary().cloned());
                    let outcome = if summary
                        .as_ref()
                        .is_some_and(|s| s.confirmation == ReleaseConfirmationLevel::Confirmed)
                    {
                        ControlCommandOutcome::Confirmed
                    } else {
                        ControlCommandOutcome::Rejected
                    };
                    self.complete_active_control(Ok(MobileControlSettlement {
                        outcome,
                        opcode_or_page: FtmsControlOpCode::StopOrPause.as_u8(),
                        result_code: None,
                        release_summary: summary,
                    }));
                }
            }
            Err(err) => {
                self.finish_control_reply(reply, Err(CycleKitMobileError::from_core(err)));
            }
        }
    }

    fn dispatch_current_control_step(&mut self) {
        let Some((step, target, active_epoch)) = self
            .active_control
            .as_ref()
            .map(|a| (a.step, a.target.clone(), a.control_epoch))
        else {
            return;
        };

        let is_release = matches!(step, ControlPipelineStep::Release)
            || matches!(target, ControlPipelineTarget::Release);

        // P0-3: Atomically re-check faulted_flag and controllable_enabled BEFORE every non-Release
        // GATT step (including multi-step 0x00 -> 0x07 -> 0x05/0x11/0x04 continuations).
        if !is_release {
            if self.faulted_flag.load(Ordering::SeqCst) {
                self.complete_active_control(Err(CycleKitMobileError::InvalidState {
                    detail: "runtime is faulted after panic; aborting remaining control GATT steps"
                        .to_string(),
                }));
                return;
            }
            if !self.controllable_enabled.load(Ordering::SeqCst) {
                self.trainer_had_active_control = false;
                self.complete_active_control(Err(CycleKitMobileError::ControlBlocked {
                    code: "CONTROLLABLE_DISABLED".to_string(),
                    detail: "trainer controllable resistance disabled mid-pipeline; aborting remaining GATT steps"
                        .to_string(),
                }));
                return;
            }
        }

        // P0-1 Interception Point #3: Re-check monotonic control_epoch before EVERY non-Release GATT step
        // (including multi-step auto-acquire continuations 0x00 -> 0x07 -> 0x05/0x11/0x04 & FE-C).
        if !is_release
            && let Some(cmd_epoch) = active_epoch
        {
            let min_epoch = self.min_control_epoch.load(Ordering::SeqCst);
            if cmd_epoch < min_epoch {
                self.complete_active_control(Err(CycleKitMobileError::ControlBlocked {
                    code: "STALE_AFTER_RELEASE".to_string(),
                    detail: format!(
                        "in-flight control_epoch ({cmd_epoch}) superseded by min_control_epoch ({min_epoch}); aborting remaining GATT steps"
                    ),
                }));
                return;
            }
        }

        let effects_res = {
            let Some(session) = self.trainer_session.as_mut() else {
                self.complete_active_control(Err(CycleKitMobileError::ControlBlocked {
                    code: "TRAINER_NOT_CONNECTED".to_string(),
                    detail: "FTMS trainer is not connected".to_string(),
                }));
                return;
            };
            match step {
                ControlPipelineStep::RequestControl => session.request_control(),
                ControlPipelineStep::StartOrResume => session.start_or_resume(),
                ControlPipelineStep::Target => match target {
                    ControlPipelineTarget::RequestControl => session.request_control(),
                    ControlPipelineTarget::SetErg { watts } => session.set_erg(watts),
                    ControlPipelineTarget::SetSim {
                        wind_mps,
                        grade_percent,
                        crr,
                        cw,
                    } => session.set_sim(wind_mps, grade_percent, crr, cw),
                    ControlPipelineTarget::SetManual { level } => session.set_manual(level),
                    ControlPipelineTarget::Release => Ok(Vec::new()),
                },
                ControlPipelineStep::Release => Ok(Vec::new()),
            }
        };

        match effects_res {
            Ok(effects) => self.apply_control_effects(effects),
            Err(err) => self.complete_active_control(Err(CycleKitMobileError::from_core(err))),
        }
    }

    fn apply_control_effects(&mut self, effects: Vec<ControlIoEffect>) {
        let mut settled_events = Vec::new();
        for effect in effects {
            match effect {
                ControlIoEffect::WriteCharacteristic {
                    op_id,
                    device_id,
                    char_uuid,
                    payload,
                    with_response,
                } => {
                    self.pending_control_write_ops.push_back(op_id);
                    // P1-3: Respect FE-C RX characteristic write property (WRITE_NO_RESPONSE fallback).
                    let effective_with_response = if char_uuid.eq_ignore_ascii_case(FEC_RX_UUID) {
                        self.trainer_fec_rx_write_with_response
                    } else {
                        with_response
                    };
                    if let Err(err) = self.ble_io.write_characteristic(
                        device_id,
                        char_uuid,
                        payload,
                        effective_with_response,
                    ) {
                        // Synchronous GATT write failure: consume the pushed op_id and feed WriteCompleted(false).
                        if let Some(pos) = self
                            .pending_control_write_ops
                            .iter()
                            .rposition(|&id| id == op_id)
                        {
                            self.pending_control_write_ops.remove(pos);
                        }
                        let now_ms = self.now_mono_ms();
                        let followups = self
                            .trainer_session
                            .as_mut()
                            .map(|s| {
                                s.handle_event(ControlIoEvent::WriteCompleted {
                                    op_id,
                                    ok: false,
                                    error: Some(err.to_string()),
                                    monotonic_ms: now_ms,
                                })
                            })
                            .unwrap_or_default();
                        self.apply_control_effects(followups);
                        return;
                    }
                }
                ControlIoEffect::ScheduleTimer {
                    timer_id, delay_ms, ..
                } => {
                    let deadline = Instant::now() + Duration::from_millis(delay_ms.max(1));
                    self.control_timers.insert(timer_id, deadline);
                }
                ControlIoEffect::CancelTimer { timer_id } => {
                    self.control_timers.remove(&timer_id);
                }
                ControlIoEffect::CommandSettled {
                    op_id,
                    opcode_or_page,
                    outcome,
                    result_code,
                } => {
                    settled_events.push((op_id, opcode_or_page, outcome, result_code));
                }
                ControlIoEffect::DisconnectDevice { device_id } => {
                    let _ = self.ble_io.disconnect(device_id);
                }
            }
        }

        for (_op_id, opcode_or_page, outcome, result_code) in settled_events {
            self.on_session_command_settled(opcode_or_page, outcome, result_code);
        }
    }

    fn on_session_command_settled(
        &mut self,
        opcode_or_page: u8,
        outcome: ControlCommandOutcome,
        result_code: Option<u8>,
    ) {
        let Some(step) = self.active_control.as_ref().map(|a| a.step) else {
            return;
        };

        match step {
            ControlPipelineStep::RequestControl => {
                if outcome != ControlCommandOutcome::Confirmed {
                    self.complete_active_control(Ok(MobileControlSettlement {
                        outcome,
                        opcode_or_page,
                        result_code,
                        release_summary: None,
                    }));
                    return;
                }
                let needs_start = self.trainer_session.as_ref().is_some_and(|s| {
                    !s.is_ftms_training_started()
                        && !s.is_opcode_quarantined(FtmsControlOpCode::StartOrResume.as_u8())
                });
                if let Some(active) = self.active_control.as_mut() {
                    active.step = if needs_start {
                        ControlPipelineStep::StartOrResume
                    } else {
                        ControlPipelineStep::Target
                    };
                }
                self.dispatch_current_control_step();
            }
            ControlPipelineStep::StartOrResume => {
                // Mirror desktop compatibility for strict FTMS 1.0 trainers:
                // NOT_SUPPORTED (0x02), OPERATION_FAILED (0x04), or silent timeout on 0x07
                // are non-fatal and proceed to Target command.
                let proceed = match outcome {
                    ControlCommandOutcome::Confirmed => true,
                    ControlCommandOutcome::Rejected => matches!(result_code, Some(0x02) | Some(0x04)),
                    ControlCommandOutcome::TimedOut => {
                        if let Some(ref mut session) = self.trainer_session {
                            session.set_ftms_training_started(true);
                        }
                        true
                    }
                    ControlCommandOutcome::WriteFailed | ControlCommandOutcome::Disconnected => {
                        false
                    }
                };
                if !proceed {
                    self.complete_active_control(Ok(MobileControlSettlement {
                        outcome,
                        opcode_or_page,
                        result_code,
                        release_summary: None,
                    }));
                    return;
                }
                if let Some(active) = self.active_control.as_mut() {
                    active.step = ControlPipelineStep::Target;
                }
                self.dispatch_current_control_step();
            }
            ControlPipelineStep::Target => {
                // P1-2: Do NOT silently clear `control_uncertain` on arbitrary target writes;
                // only explicit `devices.recover_control` or confirmed `Release` clears it.
                if outcome == ControlCommandOutcome::Confirmed
                    && self.explicit_recovery_in_flight
                    && let Some(ref mut session) = self.trainer_session
                {
                    session.clear_control_uncertain();
                }
                self.complete_active_control(Ok(MobileControlSettlement {
                    outcome,
                    opcode_or_page,
                    result_code,
                    release_summary: None,
                }));
            }
            ControlPipelineStep::Release => {
                // During 3-step release, intermediate steps settle individually; wait until
                // `TrainerControlSession::is_releasing()` transitions to false!
                let still_releasing = self
                    .trainer_session
                    .as_ref()
                    .is_some_and(|s| s.is_releasing());
                if still_releasing {
                    return;
                }
                let summary = self
                    .trainer_session
                    .as_ref()
                    .and_then(|s| s.last_release_summary().cloned());
                let release_confirmed = summary
                    .as_ref()
                    .is_some_and(|s| s.confirmation == ReleaseConfirmationLevel::Confirmed);
                if release_confirmed
                    && let Some(ref mut session) = self.trainer_session
                {
                    session.clear_control_uncertain();
                }
                let final_outcome = if release_confirmed {
                    ControlCommandOutcome::Confirmed
                } else {
                    outcome
                };
                self.complete_active_control(Ok(MobileControlSettlement {
                    outcome: final_outcome,
                    opcode_or_page,
                    result_code,
                    release_summary: summary,
                }));
            }
        }
    }

    fn complete_active_control(
        &mut self,
        result: Result<MobileControlSettlement, CycleKitMobileError>,
    ) {
        let Some(mut active) = self.active_control.take() else {
            return;
        };
        if let Some(reply) = active.reply.take() {
            self.finish_control_reply(reply, result);
        }
    }

    fn finish_control_reply(
        &mut self,
        reply: ControlReplyTarget,
        result: Result<MobileControlSettlement, CycleKitMobileError>,
    ) {
        match reply {
            ControlReplyTarget::Standard(tx) => {
                let _ = tx.send(result);
            }
            ControlReplyTarget::InternalReassert => {
                if let Err(err) = result {
                    tracing::warn!(error = %err, "FTMS control re-assertion after 0x2ADA loss failed");
                }
            }
            ControlReplyTarget::Shutdown {
                disconnect_devices,
                reply_tx,
            } => {
                let (release_confirmed, release_summary) = match result {
                    Ok(settled) => {
                        let confirmed = settled
                            .release_summary
                            .as_ref()
                            .is_some_and(|s| s.confirmation == ReleaseConfirmationLevel::Confirmed);
                        (confirmed, settled.release_summary)
                    }
                    Err(_) => (false, None),
                };
                let trainer_disc_ok = if disconnect_devices {
                    self.disconnect_trainer_if_connected()
                } else {
                    false
                };
                let hr_disc_ok = if disconnect_devices {
                    self.disconnect_hr_if_connected()
                } else {
                    false
                };
                if disconnect_devices {
                    let _ = self.disconnect_cps_if_connected();
                    let _ = self.disconnect_csc_if_connected();
                }
                let _ = reply_tx.send(MobileBleShutdownOutcome {
                    had_trainer: self.had_trainer_connection,
                    release_attempted: true,
                    release_confirmed,
                    release_summary,
                    trainer_disconnect_ok: trainer_disc_ok,
                    hr_disconnect_ok: hr_disc_ok,
                });
            }
        }
    }

    fn disconnect_trainer_if_connected(&mut self) -> bool {
        let Some(device_id) = self.trainer_device_id.take() else {
            return false;
        };
        self.trainer_label = None;
        self.trainer_protocol = None;
        self.trainer_fec_rx_write_with_response = true;
        self.trainer_session = None;
        self.trainer_resistance_range = None;
        self.trainer_generation = 0;
        self.trainer_fec_framer.clear();
        self.trainer_had_active_control = false;
        self.last_active_control_epoch = 0;
        self.control_lost_reassert_count = 0;
        self.last_control_lost_reassert_at = None;
        self.trainer_received_any_telemetry = false;
        self.trainer_last_telemetry_at = None;
        self.trainer_zombie_recovery_attempted = false;
        self.trainer_zombie_resubscribe_pending = None;
        self.pending_control_write_ops.clear();
        self.control_timers.clear();
        self.ble_io.disconnect(device_id).is_ok()
    }

    fn disconnect_hr_if_connected(&mut self) -> bool {
        let Some(device_id) = self.hr_device_id.take() else {
            return false;
        };
        self.hr_label = None;
        self.hr_generation = 0;
        self.ble_io.disconnect(device_id).is_ok()
    }

    fn disconnect_cps_if_connected(&mut self) -> bool {
        let Some(device_id) = self.cps_device_id.take() else {
            return false;
        };
        self.cps_label = None;
        self.cps_generation = 0;
        self.cps_cadence_tracker.reset();
        self.ble_io.disconnect(device_id).is_ok()
    }

    fn disconnect_csc_if_connected(&mut self) -> bool {
        let Some(device_id) = self.csc_device_id.take() else {
            return false;
        };
        self.csc_label = None;
        self.csc_generation = 0;
        self.csc_tracker.reset();
        self.ble_io.disconnect(device_id).is_ok()
    }

    fn handle_characteristic_write(
        &mut self,
        device_id: &str,
        characteristic_uuid: &str,
        ok: bool,
        error: Option<String>,
    ) {
        let is_control_char = characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
            || characteristic_uuid.eq_ignore_ascii_case(FEC_RX_UUID);
        if self.trainer_device_id.as_deref() != Some(device_id) || !is_control_char {
            return;
        }
        let Some(op_id) = self.pending_control_write_ops.pop_front() else {
            return;
        };
        let now_ms = self.now_mono_ms();
        let effects = self
            .trainer_session
            .as_mut()
            .map(|s| {
                s.handle_event(ControlIoEvent::WriteCompleted {
                    op_id,
                    ok,
                    error,
                    monotonic_ms: now_ms,
                })
            })
            .unwrap_or_default();
        self.apply_control_effects(effects);
    }

    fn handle_characteristic_changed(
        &mut self,
        device_id: &str,
        characteristic_uuid: &str,
        value: &[u8],
    ) {
        let now_ms = self.now_mono_ms();

        // 1. FTMS Control Point Indication (0x2AD9) — safe even when arriving BEFORE onCharacteristicWrite!
        if self.trainer_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
        {
            let effects = self
                .trainer_session
                .as_mut()
                .map(|s| {
                    s.handle_event(ControlIoEvent::CharacteristicValue {
                        char_uuid: characteristic_uuid.to_string(),
                        payload: value.to_vec(),
                        monotonic_ms: now_ms,
                    })
                })
                .unwrap_or_default();
            self.apply_control_effects(effects);
            return;
        }

        // 1b. Safety Capability #2: FTMS Machine Status (0x2ADA)
        if self.trainer_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(FTMS_STATUS_UUID)
        {
            if let Some(&status_opcode) = value.first() {
                match status_opcode {
                    FTMS_STATUS_CONTROL_PERMISSION_LOST => {
                        if let Some(ref mut session) = self.trainer_session {
                            session.set_control_acquired(false);
                        }
                        self.notify_runtime_error(
                            "FTMS_CONTROL_LOST",
                            "FTMS Control Permission Lost (0x2ADA: 0xFF)",
                        );
                        // P0-2: Guarded, bounded, epoch-fenced re-assertion on 0x2ADA: 0xFF.
                        let current_min_epoch = self.min_control_epoch.load(Ordering::SeqCst);
                        let session_allows = self
                            .trainer_session
                            .as_ref()
                            .is_some_and(|s| !s.is_control_uncertain() && !s.is_releasing());
                        if self.trainer_had_active_control
                            && self.controllable_enabled.load(Ordering::SeqCst)
                            && !self.faulted_flag.load(Ordering::SeqCst)
                            && !self.stopping
                            && self.active_control.is_none()
                            && session_allows
                            && self.last_active_control_epoch >= current_min_epoch
                        {
                            if self.control_lost_reassert_count >= MAX_CONTROL_LOST_REASSERT_ATTEMPTS
                            {
                                self.trainer_had_active_control = false;
                                self.notify_runtime_error(
                                    "CONTROL_LOST_REACQUIRE_LIMIT",
                                    &format!(
                                        "FTMS control permission lost exceeded bounded auto-reassert limit ({MAX_CONTROL_LOST_REASSERT_ATTEMPTS}); stopping automatic 0x00 re-assertion"
                                    ),
                                );
                            } else {
                                let cooldown = Duration::from_millis(
                                    self.config.control_lost_reassert_cooldown_ms,
                                );
                                let in_cooldown = self
                                    .last_control_lost_reassert_at
                                    .is_some_and(|t| t.elapsed() < cooldown);
                                if !in_cooldown {
                                    self.control_lost_reassert_count += 1;
                                    self.last_control_lost_reassert_at = Some(Instant::now());
                                    self.active_control = Some(ActiveControlExchange {
                                        step: ControlPipelineStep::Target,
                                        target: ControlPipelineTarget::RequestControl,
                                        control_epoch: Some(current_min_epoch),
                                        reply: Some(ControlReplyTarget::InternalReassert),
                                    });
                                    self.dispatch_current_control_step();
                                }
                            }
                        }
                    }
                    FTMS_STATUS_STOPPED_OR_PAUSED_BY_USER => {
                        if let Some(ref mut session) = self.trainer_session {
                            session.set_ftms_training_started(false);
                        }
                        self.notify_runtime_error(
                            "FTMS_STOPPED_BY_USER",
                            "FTMS trainer stopped or paused by user (0x2ADA: 0x02)",
                        );
                    }
                    _ => {}
                }
            }
            return;
        }

        // 2. FTMS Indoor Bike Data (0x2AD2)
        if self.trainer_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(FTMS_INDOOR_BIKE_DATA_UUID)
        {
            self.trainer_received_any_telemetry = true;
            self.trainer_last_telemetry_at = Some(Instant::now());
            self.trainer_zombie_recovery_attempted = false;
            self.trainer_zombie_resubscribe_pending = None;
            if let Ok(ibd) = parse_indoor_bike_data(value) {
                let gen_opt = (self.trainer_generation > 0).then_some(self.trainer_generation);
                let mut items = Vec::with_capacity(3);
                if let Some(p) = ibd.instant_power {
                    items.push((TelemetryMetric::Power, f64::from(p), "trainer", gen_opt));
                }
                if let Some(c) = ibd.instant_cadence {
                    items.push((TelemetryMetric::Cadence, c, "trainer", gen_opt));
                }
                if let Some(s) = ibd.instant_speed
                    && s.is_finite()
                    && s >= 0.0
                {
                    items.push((TelemetryMetric::Speed, s, "trainer", gen_opt));
                }
                if !items.is_empty() {
                    let _ = self
                        .engine_event_tx
                        .send(BleToEngineEvent::TelemetryBatch { items });
                }
                if let Some(res) = ibd.resistance_level
                    && res >= 0
                {
                    let _ = self.engine_event_tx.send(BleToEngineEvent::Resistance {
                        value: f64::from(res).min(254.0),
                        source: "trainer",
                        generation: gen_opt,
                    });
                }
                if let Some(kcal) = ibd.total_energy
                    && kcal != 0xFFFF
                {
                    let _ = self.engine_event_tx.send(BleToEngineEvent::CaloriesKcal {
                        kcal: f64::from(kcal),
                        source: "trainer",
                        generation: gen_opt,
                    });
                }
            }
            return;
        }

        // 2b. FE-C over BLE TX Notify (6e40fec2-...)
        if self.trainer_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(FEC_TX_UUID)
        {
            self.trainer_received_any_telemetry = true;
            self.trainer_last_telemetry_at = Some(Instant::now());
            self.trainer_zombie_recovery_attempted = false;
            self.trainer_zombie_resubscribe_pending = None;
            // Forward raw bytes to TrainerControlSession for Page 0x47 Command Status settlement.
            let effects = self
                .trainer_session
                .as_mut()
                .map(|s| {
                    s.handle_event(ControlIoEvent::CharacteristicValue {
                        char_uuid: characteristic_uuid.to_string(),
                        payload: value.to_vec(),
                        monotonic_ms: now_ms,
                    })
                })
                .unwrap_or_default();
            self.apply_control_effects(effects);

            let pages = self.trainer_fec_framer.push(value);
            let gen_opt = (self.trainer_generation > 0).then_some(self.trainer_generation);
            let mut items = Vec::new();
            for page in pages {
                if let Ok(decoded) = parse_fec_page(&page) {
                    match decoded {
                        FecDecodedPage::GeneralFeData { data } => {
                            if let Some(s) = data.speed_kmh
                                && s.is_finite()
                                && s >= 0.0
                            {
                                items.push((TelemetryMetric::Speed, s, "trainer", gen_opt));
                            }
                        }
                        FecDecodedPage::SpecificTrainerData { data } => {
                            if let Some(p) = data.instant_power
                                && p.is_finite()
                                && p >= 0.0
                            {
                                items.push((TelemetryMetric::Power, p, "trainer", gen_opt));
                            }
                            if let Some(c) = data.instant_cadence
                                && c.is_finite()
                                && c >= 0.0
                            {
                                items.push((TelemetryMetric::Cadence, c, "trainer", gen_opt));
                            }
                        }
                        FecDecodedPage::FeCapabilities { .. }
                        | FecDecodedPage::CommandStatus { .. }
                        | FecDecodedPage::Unknown { .. } => {}
                    }
                }
            }
            if !items.is_empty() {
                let _ = self
                    .engine_event_tx
                    .send(BleToEngineEvent::TelemetryBatch { items });
            }
            return;
        }

        // 3. HR Measurement (0x2A37) — strictly read-only telemetry path
        if self.hr_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(HR_MEASUREMENT_UUID)
            && let Some(hr) = parse_heart_rate_measurement(value)
        {
            let gen_opt = (self.hr_generation > 0).then_some(self.hr_generation);
            let _ = self.engine_event_tx.send(BleToEngineEvent::TelemetryBatch {
                items: vec![(TelemetryMetric::HeartRate, hr.bpm_f64, "heart_rate", gen_opt)],
            });
            if let Some(kj) = hr.energy_expended_kj {
                let _ = self.engine_event_tx.send(BleToEngineEvent::CaloriesKcal {
                    kcal: f64::from(kj) / 4.184,
                    source: "heart_rate",
                    generation: gen_opt,
                });
            }
            if !hr.rr_intervals_1024.is_empty() {
                let _ = self.engine_event_tx.send(BleToEngineEvent::HrvRr1024 {
                    rr_intervals_1024: hr.rr_intervals_1024,
                    source: "heart_rate",
                    generation: gen_opt,
                });
            }
            return;
        }

        // 4. CPS Cycling Power Measurement (0x2A63) — strictly read-only telemetry path
        if self.cps_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(CPS_MEASUREMENT_UUID)
            && let Ok(measurement) = parse_cps_measurement(value)
        {
            let gen_opt = (self.cps_generation > 0).then_some(self.cps_generation);
            let mut items = vec![(
                TelemetryMetric::Power,
                measurement.instantaneous_power_watts,
                "power_meter",
                gen_opt,
            )];
            if let Some(crank) = measurement.crank_revolution_data
                && let Some(rpm) = self.cps_cadence_tracker.update(crank, now_ms)
            {
                items.push((TelemetryMetric::Cadence, rpm, "power_meter", gen_opt));
            }
            let _ = self
                .engine_event_tx
                .send(BleToEngineEvent::TelemetryBatch { items });
            if let Some(pct) = measurement.pedal_power_balance_percent {
                let known_ref = measurement.pedal_power_balance_reference
                    == Some(PedalPowerBalanceReference::Left);
                let _ = self
                    .engine_event_tx
                    .send(BleToEngineEvent::LeftRightBalance {
                        left_pct: pct,
                        known_ref,
                        source: "power_meter",
                        generation: gen_opt,
                    });
            }
            return;
        }

        // 5. CSC Speed & Cadence Measurement (0x2A5B) — strictly read-only telemetry path
        if self.csc_device_id.as_deref() == Some(device_id)
            && characteristic_uuid.eq_ignore_ascii_case(CSC_MEASUREMENT_UUID)
            && let Ok(measurement) = parse_csc_measurement(value)
        {
            let gen_opt = (self.csc_generation > 0).then_some(self.csc_generation);
            let sample = self.csc_tracker.update(&measurement, now_ms);
            let mut items = Vec::with_capacity(2);
            if let Some(rpm) = sample.cadence_rpm {
                items.push((TelemetryMetric::Cadence, rpm, "cadence_speed", gen_opt));
            }
            if let Some(mps) = sample.raw_wheel_speed_mps
                && mps.is_finite()
                && mps >= 0.0
            {
                items.push((
                    TelemetryMetric::RawTrainerSpeed,
                    mps * 3.6,
                    "cadence_speed",
                    gen_opt,
                ));
            }
            if !items.is_empty() {
                let _ = self
                    .engine_event_tx
                    .send(BleToEngineEvent::TelemetryBatch { items });
            }
        }
    }

    fn notify_runtime_error(&self, code: &str, message: &str) {
        if let Some(ref listener) = self.listener {
            let l = Arc::clone(listener);
            let c = code.to_string();
            let m = message.to_string();
            let _ = catch_unwind(AssertUnwindSafe(move || {
                l.on_runtime_error(c, m);
            }));
        }
    }

    fn handle_disconnected(&mut self, device_id: &str, status_code: i32) {
        if self.pending_handshakes.contains_key(device_id) {
            self.fail_handshake(
                device_id,
                CycleKitMobileError::BleIo {
                    code: "BLE_DISCONNECTED".to_string(),
                    detail: format!(
                        "device '{device_id}' disconnected during handshake (status={status_code})"
                    ),
                },
            );
        }

        let now_ms = self.now_mono_ms();
        if self.trainer_device_id.as_deref() == Some(device_id) {
            let effects = self
                .trainer_session
                .as_mut()
                .map(|s| s.handle_event(ControlIoEvent::DeviceDisconnected { monotonic_ms: now_ms }))
                .unwrap_or_default();
            self.apply_control_effects(effects);
            // P1-2: Explicitly clean up any lingering zombie active_control so reconnecting never
            // stays stuck in CONTROL_COMMAND_IN_FLIGHT.
            if self.active_control.is_some() {
                self.complete_active_control(Err(CycleKitMobileError::BleIo {
                    code: "BLE_DISCONNECTED".to_string(),
                    detail: format!(
                        "trainer '{device_id}' disconnected while control command was in flight (status={status_code})"
                    ),
                }));
            }
            self.trainer_device_id = None;
            self.trainer_label = None;
            self.trainer_protocol = None;
            self.trainer_fec_rx_write_with_response = true;
            self.trainer_session = None;
            self.trainer_resistance_range = None;
            self.trainer_generation = 0;
            self.trainer_fec_framer.clear();
            self.trainer_had_active_control = false;
            self.last_active_control_epoch = 0;
            self.control_lost_reassert_count = 0;
            self.last_control_lost_reassert_at = None;
            self.trainer_received_any_telemetry = false;
            self.trainer_last_telemetry_at = None;
            self.trainer_zombie_recovery_attempted = false;
            self.trainer_zombie_resubscribe_pending = None;
            self.pending_control_write_ops.clear();
            self.control_timers.clear();
            let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceDisconnected {
                kind: DeviceKind::Trainer,
            });
            let reconn = self.reconnect_fsm.on_unexpected_disconnect(
                DeviceKind::Trainer,
                device_id,
                now_ms,
            );
            self.apply_reconnect_effects(reconn);
        }

        if self.hr_device_id.as_deref() == Some(device_id) {
            self.hr_device_id = None;
            self.hr_label = None;
            self.hr_generation = 0;
            let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceDisconnected {
                kind: DeviceKind::HeartRate,
            });
            let reconn = self.reconnect_fsm.on_unexpected_disconnect(
                DeviceKind::HeartRate,
                device_id,
                now_ms,
            );
            self.apply_reconnect_effects(reconn);
        }

        if self.cps_device_id.as_deref() == Some(device_id) {
            self.cps_device_id = None;
            self.cps_label = None;
            self.cps_generation = 0;
            self.cps_cadence_tracker.reset();
            let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceDisconnected {
                kind: DeviceKind::PowerMeter,
            });
            let reconn = self.reconnect_fsm.on_unexpected_disconnect(
                DeviceKind::PowerMeter,
                device_id,
                now_ms,
            );
            self.apply_reconnect_effects(reconn);
        }

        if self.csc_device_id.as_deref() == Some(device_id) {
            self.csc_device_id = None;
            self.csc_label = None;
            self.csc_generation = 0;
            self.csc_tracker.reset();
            let _ = self.engine_event_tx.send(BleToEngineEvent::DeviceDisconnected {
                kind: DeviceKind::CadenceSpeed,
            });
            let reconn = self.reconnect_fsm.on_unexpected_disconnect(
                DeviceKind::CadenceSpeed,
                device_id,
                now_ms,
            );
            self.apply_reconnect_effects(reconn);
        }
    }

    fn apply_reconnect_effects(&mut self, effects: Vec<ReconnectEffect>) {
        for eff in effects {
            match eff {
                ReconnectEffect::ScheduleRetryTimer {
                    device_kind,
                    delay_ms,
                    ..
                } => {
                    self.reconnect_timers
                        .insert(device_kind, Instant::now() + Duration::from_millis(delay_ms.max(1)));
                }
                ReconnectEffect::CancelRetryTimer { device_kind } => {
                    self.reconnect_timers.remove(&device_kind);
                }
                ReconnectEffect::AttemptReconnect {
                    device_kind,
                    device_id,
                    attempt,
                    ..
                } => {
                    tracing::info!(
                        kind = device_kind.as_str(),
                        device_id = %device_id,
                        attempt,
                        "reconnect state machine executing bounded reconnect attempt"
                    );
                    if !self.faulted_flag.load(Ordering::SeqCst)
                        && !self.stopping
                        && !self.pending_handshakes.contains_key(&device_id)
                    {
                        self.start_handshake(device_kind, device_id, None, true, None);
                    }
                }
                ReconnectEffect::TrainerReconnectedRequiresRecovery { device_id, .. } => {
                    if let Some(ref mut session) = self.trainer_session {
                        session.mark_reconnected_uncertain();
                    }
                    self.notify_runtime_error(
                        "TRAINER_RECONNECTED_RECOVERY",
                        &format!(
                            "Trainer '{device_id}' reconnected safely without auto-replaying stale ERG/SIM targets"
                        ),
                    );
                }
                ReconnectEffect::AuxiliarySensorReconnected { .. } => {}
                ReconnectEffect::ReconnectExhausted {
                    device_kind,
                    device_id,
                    attempts,
                } => {
                    self.notify_runtime_error(
                        "BLE_RECONNECT_EXHAUSTED",
                        &format!(
                            "Bounded auto-reconnect exhausted for {} '{}' after {} attempts",
                            device_kind.as_str(),
                            device_id,
                            attempts
                        ),
                    );
                }
            }
        }
    }

    fn poll_expired_timers(&mut self) {
        let now = Instant::now();
        let now_ms = self.now_mono_ms();

        // 1. Handshake deadlines
        let expired_hs: Vec<String> = self
            .pending_handshakes
            .iter()
            .filter(|(_, hs)| hs.deadline <= now)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired_hs {
            let _ = self.ble_io.disconnect(id.clone());
            self.fail_handshake(
                &id,
                CycleKitMobileError::Timeout {
                    operation: format!("BLE handshake for '{id}'"),
                },
            );
        }

        // 2. TrainerControlSession response / release timers
        let expired_ctrl: Vec<u64> = self
            .control_timers
            .iter()
            .filter_map(|(&tid, &dl)| (dl <= now).then_some(tid))
            .collect();
        for timer_id in expired_ctrl {
            self.control_timers.remove(&timer_id);
            let effects = self
                .trainer_session
                .as_mut()
                .map(|s| {
                    s.handle_event(ControlIoEvent::TimerFired {
                        timer_id,
                        monotonic_ms: now_ms,
                    })
                })
                .unwrap_or_default();
            self.apply_control_effects(effects);
        }

        // 3. ReconnectStateMachine retry timers
        let expired_reconn: Vec<DeviceKind> = self
            .reconnect_timers
            .iter()
            .filter_map(|(&kind, &dl)| (dl <= now).then_some(kind))
            .collect();
        for kind in expired_reconn {
            self.reconnect_timers.remove(&kind);
            let effects = self.reconnect_fsm.on_retry_timer_fired(kind, now_ms);
            self.apply_reconnect_effects(effects);
        }

        // 4. Safety Capability #3 (P1-1): 6–8s (default 7s) zombie subscription watchdog.
        // Only fires once at least 1 telemetry frame was received (or activity/control is active)
        // AND no control exchange is currently in flight, preventing idle standby false alarms.
        if self.config.zombie_watchdog_timeout_ms > 0
            && !self.trainer_zombie_recovery_attempted
            && self.active_control.is_none()
            && (self.trainer_received_any_telemetry
                || self.reconnect_fsm.is_activity_active()
                || self.trainer_had_active_control)
            && let (Some(device_id), Some(last_rx)) = (
                self.trainer_device_id.clone(),
                self.trainer_last_telemetry_at,
            )
            && now.duration_since(last_rx)
                >= Duration::from_millis(self.config.zombie_watchdog_timeout_ms)
        {
            self.trainer_zombie_recovery_attempted = true;
            self.trainer_zombie_resubscribe_pending = Some(now);
            self.notify_runtime_error(
                "BLE_TELEMETRY_ZOMBIE",
                &format!(
                    "No trainer telemetry received for {}ms on '{}'; triggering bounded resubscribe/reconnect recovery",
                    self.config.zombie_watchdog_timeout_ms, device_id
                ),
            );
            let telemetry_uuid = match self.trainer_protocol {
                Some(DeviceProtocol::Fec) => FEC_TX_UUID,
                _ => FTMS_INDOOR_BIKE_DATA_UUID,
            };
            let _ = self
                .ble_io
                .unsubscribe_characteristic(device_id.clone(), telemetry_uuid.to_string());
            if self
                .ble_io
                .subscribe_characteristic(
                    device_id.clone(),
                    telemetry_uuid.to_string(),
                    self.trainer_ibd_use_indication,
                )
                .is_err()
            {
                self.trainer_zombie_resubscribe_pending = None;
                let _ = self.ble_io.disconnect(device_id);
            }
        }

        // 4b. P1-1 secondary grace timeout (4s default): if resubscribe succeeded or hung with
        // still zero telemetry frames, disconnect so `#11` bounded reconnect can recover.
        if let Some(resub_at) = self.trainer_zombie_resubscribe_pending
            && now.duration_since(resub_at)
                >= Duration::from_millis(self.config.zombie_resubscribe_grace_ms)
            && let Some(device_id) = self.trainer_device_id.clone()
        {
            self.trainer_zombie_resubscribe_pending = None;
            let _ = self.ble_io.disconnect(device_id);
        }
    }

    fn fail_all_pending_waiters(&mut self, reason: &str) {
        let hs_ids: Vec<String> = self.pending_handshakes.keys().cloned().collect();
        for id in hs_ids {
            self.fail_handshake(
                &id,
                CycleKitMobileError::RuntimeStopped {
                    detail: reason.to_string(),
                },
            );
        }
        if self.active_control.is_some() {
            self.complete_active_control(Err(CycleKitMobileError::RuntimeStopped {
                detail: reason.to_string(),
            }));
        }
    }
}

/// Converts a [`ReleaseSummary`] into the JSON payload expected by `CycleKitCoreEngine::finalize_for_external_shutdown`.
pub fn release_summary_to_json(summary: &ReleaseSummary) -> Value {
    let steps: Vec<Value> = summary
        .steps
        .iter()
        .map(|s| {
            json!({
                "phase": s.phase,
                "opcode": s.opcode,
                "protocol": s.protocol,
                "response_code": s.response_code,
            })
        })
        .collect();
    json!({
        "status": summary.confirmation.as_str(),
        "confirmation": summary.confirmation.as_str(),
        "pruned_for_budget": summary.pruned_for_budget,
        "steps": steps,
    })
}

/// Helper returning default FTMS power range (re-exported for convenience/tests).
pub fn default_ftms_power_range() -> cyclekit_core::domain::PowerRange {
    DEFAULT_FTMS_POWER_RANGE
}
