//! Mobile UniFFI runtime (`native/cyclekit-mobile`) for CycleStop (Android / iPadOS).
//!
//! Preserves exact thread-topology isomorphism with desktop `cyclekit-napi` while remaining
//! 100% free of Tokio, `btleplug`, and desktop OS crates:
//! - Dedicated Engine thread (`cyclekit-mobile-engine`) exclusively owns `CycleKitCoreEngine`,
//!   runs 20Hz ticks with microsecond latency tracking (p50/p95/p99/max for Android f2fs WAL),
//!   and wraps every entry in `std::panic::catch_unwind` with best-effort 3-step release + WAL seal.
//! - Synchronous [`ChannelBleControlExecutor`] implements `cyclekit_core::engine::ExternalControlExecutor`
//!   over `std::sync::mpsc` (12s control timeout / 2.5s release timeout) with zero modification to `engine.rs`.
//! - Dedicated BLE Orchestrator thread (`cyclekit-mobile-ble`) drives `TrainerControlSession` +
//!   `ReconnectStateMachine` + FTMS/HR codecs over the thin foreign trait [`MobileBleIoPort`].
//! - Non-blocking inbound `on_*` callbacks enqueue onto MPSC channels and never touch engine locks.

#![deny(clippy::all)]

pub mod ble_orchestrator;
pub mod quirk_registry;
pub mod rigsim_port;
pub mod uniffi_api;

uniffi::setup_scaffolding!();

use std::any::Any;
use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use cyclekit_core::BleSafetyLimits;
use cyclekit_core::config::RuntimeConfig;
use cyclekit_core::control_session::ControlCommandOutcome;
use cyclekit_core::domain::{
    CapabilitySummary, DeviceKind, DeviceProtocol, DiscoveredDevice, is_valid_owner_scope,
};
use cyclekit_core::engine::{
    EngineOptions, EnginePushEvent, EngineTime, ExternalControlExecutor, ExternalControlOutcome,
    ExternalControlRequest, CycleKitCoreEngine,
};
use cyclekit_core::protocols::ftms::FtmsControlResultCode;
use serde_json::{Value, json};

use crate::ble_orchestrator::{
    BleOrchestratorConfig, BleOrchestratorInput, BleToEngineEvent, GattInboundEvent,
    MobileBleControlOp, MobileBleShutdownOutcome, ThreadExitSignal, release_summary_to_json,
    spawn_ble_orchestrator,
};
use crate::quirk_registry::TrainerQuirkProfile;
use crate::rigsim_port::{
    RIGSIM_HR_DEVICE_ID, RIGSIM_HR_LABEL, RIGSIM_TRAINER_DEVICE_ID, RIGSIM_TRAINER_LABEL,
    RigSimMobileBleIoPort, RigSimMobileOptions, is_rigsim_device_id,
};
use crate::uniffi_api::{
    MobileBleIoPort, MobileDiscoveredCharacteristic, MobileRuntimeListener, MobileSafetyLimits,
    MobileTickMetrics, CycleKitMobileError, CycleKitMobileSession,
};

/// Default engine tick interval (`20Hz = 50ms`).
pub const DEFAULT_TICK_INTERVAL_MS: u64 = 50;

/// Default synchronous control bridge timeout (`12s`, aligned with desktop `ChannelBleControlExecutor`).
pub const DEFAULT_CONTROL_BRIDGE_TIMEOUT_MS: u64 = 12_000;

/// Default synchronous release bridge timeout (`2.5s`, used as emergency release budget).
pub const DEFAULT_RELEASE_BRIDGE_TIMEOUT_MS: u64 = 2_500;

/// Default bounded wait for background thread `join` during shutdown / `Drop` (`2s`).
pub const DEFAULT_THREAD_JOIN_TIMEOUT_MS: u64 = 2_000;

/// Ring buffer capacity for tick latency percentile calculation (`p50`/`p95`/`p99`/`max`).
const TICK_METRICS_WINDOW: usize = 1_024;

/// Runtime tuning options (used internally and by Rust offline unit tests).
#[derive(Debug, Clone)]
pub struct MobileRuntimeOptions {
    pub tick_interval_ms: u64,
    pub control_bridge_timeout_ms: u64,
    pub release_bridge_timeout_ms: u64,
    pub thread_join_timeout_ms: u64,
    pub owner_scope: Option<String>,
    pub utc_offset_seconds: i32,
    pub ble: BleOrchestratorConfig,
}

impl Default for MobileRuntimeOptions {
    fn default() -> Self {
        Self {
            tick_interval_ms: DEFAULT_TICK_INTERVAL_MS,
            control_bridge_timeout_ms: DEFAULT_CONTROL_BRIDGE_TIMEOUT_MS,
            release_bridge_timeout_ms: DEFAULT_RELEASE_BRIDGE_TIMEOUT_MS,
            thread_join_timeout_ms: DEFAULT_THREAD_JOIN_TIMEOUT_MS,
            owner_scope: None,
            utc_offset_seconds: 0,
            ble: BleOrchestratorConfig::default(),
        }
    }
}

impl MobileRuntimeOptions {
    pub fn with_safety_limits(mut self, limits: BleSafetyLimits) -> Self {
        self.ble.safety_limits = limits;
        self
    }
}

fn current_wall_unix_s() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn format_panic_payload(payload: &(dyn Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic payload".to_string()
    }
}

fn append_panic_jsonl(user_data_dir: Option<&Path>, message: &str) {
    let Some(root) = user_data_dir else {
        return;
    };
    let log_dir = root.join("logs");
    if std::fs::create_dir_all(&log_dir).is_err() {
        return;
    }
    let log_path = log_dir.join("cyclekit-mobile-panic.jsonl");
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        let entry = json!({
            "ts_unix_s": current_wall_unix_s(),
            "level": "error",
            "component": "cyclekit-mobile",
            "event": "engine.panic_recovered",
            "message": message,
        });
        let _ = writeln!(file, "{entry}");
    }
}

/// Bounded ring-buffer latency tracker for 20Hz engine ticks (microseconds).
#[derive(Debug)]
struct TickMetricsTracker {
    samples_us: VecDeque<u64>,
    sample_count: u64,
    max_us: u64,
    last_tick_us: u64,
    over_budget_count: u64,
    budget_us: u64,
}

impl TickMetricsTracker {
    fn new(budget_us: u64) -> Self {
        Self {
            samples_us: VecDeque::with_capacity(TICK_METRICS_WINDOW),
            sample_count: 0,
            max_us: 0,
            last_tick_us: 0,
            over_budget_count: 0,
            budget_us: budget_us.max(1_000),
        }
    }

    fn record(&mut self, elapsed_us: u64) {
        self.sample_count = self.sample_count.saturating_add(1);
        self.last_tick_us = elapsed_us;
        if elapsed_us > self.max_us {
            self.max_us = elapsed_us;
        }
        if elapsed_us > self.budget_us {
            self.over_budget_count = self.over_budget_count.saturating_add(1);
        }
        if self.samples_us.len() >= TICK_METRICS_WINDOW {
            self.samples_us.pop_front();
        }
        self.samples_us.push_back(elapsed_us);
    }

    fn snapshot(&self) -> MobileTickMetrics {
        if self.samples_us.is_empty() {
            return MobileTickMetrics::default();
        }
        let mut sorted: Vec<u64> = self.samples_us.iter().copied().collect();
        sorted.sort_unstable();
        let pct = |num: usize, den: usize| -> u64 {
            let n = sorted.len();
            let idx = ((n * num).div_ceil(den)).saturating_sub(1).min(n - 1);
            sorted[idx]
        };
        MobileTickMetrics {
            sample_count: self.sample_count,
            p50_us: pct(50, 100),
            p95_us: pct(95, 100),
            p99_us: pct(99, 100),
            max_us: self.max_us,
            last_tick_us: self.last_tick_us,
            over_budget_count: self.over_budget_count,
        }
    }
}

/// Synchronous bridge implementing `cyclekit_core::engine::ExternalControlExecutor` over `std::sync::mpsc`.
///
/// Allows `CycleKitCoreEngine` (on the dedicated Engine thread) to synchronously execute FTMS ERG /
/// Release operations on the independent BLE Orchestrator thread without touching `engine.rs`
/// and without Tokio.
#[derive(Debug)]
pub struct ChannelBleControlExecutor {
    ble_tx: mpsc::Sender<BleOrchestratorInput>,
    stopped_flag: Arc<AtomicBool>,
    min_control_epoch: Arc<AtomicU64>,
    control_timeout: Duration,
    release_timeout: Duration,
}

impl ChannelBleControlExecutor {
    pub fn new(
        ble_tx: mpsc::Sender<BleOrchestratorInput>,
        stopped_flag: Arc<AtomicBool>,
        min_control_epoch: Arc<AtomicU64>,
        control_timeout: Duration,
        release_timeout: Duration,
    ) -> Self {
        Self {
            ble_tx,
            stopped_flag,
            min_control_epoch,
            control_timeout,
            release_timeout,
        }
    }
}

impl ExternalControlExecutor for ChannelBleControlExecutor {
    fn execute(&self, request: ExternalControlRequest) -> ExternalControlOutcome {
        if self.stopped_flag.load(Ordering::Acquire) {
            return ExternalControlOutcome {
                response_code: "CANCELLED".to_string(),
                timed_out: false,
                error_code: Some("SHUTDOWN_CANCELLED".to_string()),
                error: Some("control command cancelled by runtime shutdown".to_string()),
                release_confirmation: None,
                release_steps: Vec::new(),
            };
        }

        // P1-1: Align engine-initiated Release / SetFreeRide with desktop (`remaining_budget_ms: None`
        // + full `control_timeout` bridge wait, 12s default) so there is zero 2.5s budget-vs-bridge race.
        let _ = self.release_timeout;
        let timeout = self.control_timeout;

        let epoch = Some(self.min_control_epoch.load(Ordering::SeqCst));
        let op = match request {
            ExternalControlRequest::RequestControl => MobileBleControlOp::RequestControl {
                control_epoch: epoch,
            },
            ExternalControlRequest::SetErg { watts } => MobileBleControlOp::SetErg {
                watts,
                control_epoch: epoch,
            },
            ExternalControlRequest::SetFreeRide => MobileBleControlOp::Release {
                reacquire: false,
                remaining_budget_ms: None,
                abort_in_flight: false,
            },
            ExternalControlRequest::SetSim {
                wind_mps,
                grade_percent,
                crr,
                cw,
            } => MobileBleControlOp::SetSim {
                wind_mps,
                grade_percent,
                crr,
                cw,
                control_epoch: epoch,
            },
            ExternalControlRequest::SetManual { level } => MobileBleControlOp::SetManual {
                level,
                control_epoch: epoch,
            },
            ExternalControlRequest::Release { reacquire } => MobileBleControlOp::Release {
                reacquire,
                remaining_budget_ms: None,
                abort_in_flight: false,
            },
        };

        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .ble_tx
            .send(BleOrchestratorInput::ControlCommand { op, reply_tx })
            .is_err()
        {
            return ExternalControlOutcome {
                response_code: "DISCONNECTED".to_string(),
                timed_out: false,
                error_code: Some("BLE_WORKER_STOPPED".to_string()),
                error: Some("BLE orchestrator thread is not running".to_string()),
                release_confirmation: None,
                release_steps: Vec::new(),
            };
        }

        match reply_rx.recv_timeout(timeout) {
            Ok(Ok(settled)) => {
                let (response_code, timed_out, error_code, error) = match settled.outcome {
                    ControlCommandOutcome::Confirmed => ("SUCCESS".to_string(), false, None, None),
                    ControlCommandOutcome::Rejected => {
                        let code = settled
                            .result_code
                            .map(|c| FtmsControlResultCode::from_u8(c).oracle_name().to_string())
                            .unwrap_or_else(|| "OPERATION_FAILED".to_string());
                        (code, false, None, None)
                    }
                    ControlCommandOutcome::TimedOut => (
                        "TIMED_OUT".to_string(),
                        true,
                        Some("timeout".to_string()),
                        Some("trainer control indication timed out".to_string()),
                    ),
                    ControlCommandOutcome::WriteFailed => (
                        "WRITE_FAILED".to_string(),
                        false,
                        Some("BLE_GATT_FAILED".to_string()),
                        Some("GATT control write failed".to_string()),
                    ),
                    ControlCommandOutcome::Disconnected => (
                        "DISCONNECTED".to_string(),
                        false,
                        Some("TRAINER_DISCONNECTED".to_string()),
                        Some("trainer disconnected during control command".to_string()),
                    ),
                };
                let (release_confirmation, release_steps) = match settled.release_summary {
                    Some(s) => (Some(s.confirmation), s.steps),
                    None => (None, Vec::new()),
                };
                ExternalControlOutcome {
                    response_code,
                    timed_out,
                    error_code,
                    error,
                    release_confirmation,
                    release_steps,
                }
            }
            Ok(Err(err)) => {
                let (code, timed_out) = match &err {
                    CycleKitMobileError::ControlBlocked { code, .. } => (code.clone(), false),
                    CycleKitMobileError::BleIo { code, .. } => (code.clone(), false),
                    CycleKitMobileError::Timeout { .. } => ("BLE_TIMEOUT".to_string(), true),
                    CycleKitMobileError::RuntimeStopped { .. } => {
                        ("SHUTDOWN_CANCELLED".to_string(), false)
                    }
                    _ => ("CONTROL_ERROR".to_string(), false),
                };
                ExternalControlOutcome {
                    response_code: code.clone(),
                    timed_out,
                    error_code: Some(code),
                    error: Some(err.to_string()),
                    release_confirmation: None,
                    release_steps: Vec::new(),
                }
            }
            Err(_) => ExternalControlOutcome {
                response_code: "TIMEOUT".to_string(),
                timed_out: true,
                error_code: Some("timeout".to_string()),
                error: Some("BLE control bridge timed out waiting for orchestrator".to_string()),
                release_confirmation: None,
                release_steps: Vec::new(),
            },
        }
    }
}

enum EngineCommand {
    Dispatch {
        method: String,
        params_json: String,
        request_id: Option<String>,
        reply_tx: mpsc::Sender<Result<String, CycleKitMobileError>>,
    },
    HealthSummary {
        reply_tx: mpsc::Sender<Result<String, CycleKitMobileError>>,
    },
    GetSnapshot {
        reply_tx: mpsc::Sender<Result<String, CycleKitMobileError>>,
    },
    RecoverRecordings {
        reply_tx: mpsc::Sender<Result<String, CycleKitMobileError>>,
    },
    SyncExternalConnected {
        kind: DeviceKind,
        device_id: String,
        label: String,
        capabilities: Option<CapabilitySummary>,
        is_reconnect: bool,
        reply_tx: mpsc::Sender<Result<u64, CycleKitMobileError>>,
    },
    SyncExternalDisconnected {
        kind: DeviceKind,
        unexpected: bool,
        reply_tx: mpsc::Sender<Result<(), CycleKitMobileError>>,
    },
    SyncExternalScanResults {
        devices: Vec<DiscoveredDevice>,
        reply_tx: mpsc::Sender<Result<(), CycleKitMobileError>>,
    },
    AdvanceVirtualClock {
        delta_ms: u64,
        reply_tx: mpsc::Sender<Result<(), CycleKitMobileError>>,
    },
    FinalizeShutdown {
        release_attempted: bool,
        release_confirmed: bool,
        release_payload: Option<Value>,
        reply_tx: mpsc::Sender<Result<(), CycleKitMobileError>>,
    },
    #[cfg_attr(not(test), allow(dead_code))]
    TriggerTestPanic {
        message: String,
        reply_tx: mpsc::Sender<Result<(), CycleKitMobileError>>,
    },
    Stop,
}

struct ThreadHandles {
    engine_thread: Option<JoinHandle<()>>,
    engine_done_rx: Option<mpsc::Receiver<()>>,
    ble_thread: Option<JoinHandle<()>>,
    ble_done_rx: Option<mpsc::Receiver<()>>,
}

fn join_thread_bounded(
    name: &str,
    handle: Option<JoinHandle<()>>,
    done_rx: Option<mpsc::Receiver<()>>,
    timeout: Duration,
) {
    let Some(h) = handle else {
        return;
    };
    let exited = match done_rx {
        Some(rx) => match rx.recv_timeout(timeout) {
            Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => true,
            Err(mpsc::RecvTimeoutError::Timeout) => false,
        },
        None => true,
    };
    if exited {
        let _ = h.join();
    } else {
        tracing::warn!(
            thread = name,
            timeout_ms = timeout.as_millis() as u64,
            "background thread did not exit within bounded shutdown timeout; detaching handle"
        );
    }
}

/// Internal runtime shared by [`CycleKitMobileSession`].
pub(crate) struct MobileRuntimeInner {
    ble_tx: mpsc::Sender<BleOrchestratorInput>,
    engine_tx: mpsc::Sender<EngineCommand>,
    adapter_kind: String,
    rigsim_port: Option<Arc<RigSimMobileBleIoPort>>,
    stopped_flag: Arc<AtomicBool>,
    faulted_flag: Arc<AtomicBool>,
    controllable_enabled: Arc<AtomicBool>,
    min_control_epoch: Arc<AtomicU64>,
    active_safety_limits: Arc<Mutex<BleSafetyLimits>>,
    trainer_quirk: Arc<Mutex<Option<TrainerQuirkProfile>>>,
    latest_delta_json: Arc<Mutex<Option<String>>>,
    tick_metrics: Arc<Mutex<TickMetricsTracker>>,
    threads: Mutex<ThreadHandles>,
    options: MobileRuntimeOptions,
}

fn extract_mobile_adapter_and_sanitize_config(
    raw_config_json: &str,
) -> Result<(String, Option<RigSimMobileOptions>, Vec<u8>), CycleKitMobileError> {
    let mut root_val: Value =
        serde_json::from_str(raw_config_json).map_err(|_| CycleKitMobileError::InvalidConfig {
            detail: "runtime config is invalid JSON".to_string(),
        })?;
    let Some(obj) = root_val.as_object_mut() else {
        return Err(CycleKitMobileError::InvalidConfig {
            detail: "runtime config root must be a JSON object".to_string(),
        });
    };

    let adapter = match obj.remove("adapter") {
        None => "ble".to_string(),
        Some(Value::String(s)) => {
            let norm = s.trim().to_ascii_lowercase();
            match norm.as_str() {
                "ble" | "rigsim" => norm,
                other => {
                    return Err(CycleKitMobileError::InvalidConfig {
                        detail: format!("unsupported mobile adapter: {other}"),
                    });
                }
            }
        }
        Some(_) => {
            return Err(CycleKitMobileError::InvalidConfig {
                detail: "config_json.adapter must be a string ('ble' or 'rigsim')".to_string(),
            });
        }
    };

    let rigsim_opts = match obj.remove("rigsim") {
        None => None,
        Some(val) => {
            if adapter != "rigsim" {
                return Err(CycleKitMobileError::InvalidConfig {
                    detail: "config_json.rigsim options require adapter 'rigsim'".to_string(),
                });
            }
            let parsed: RigSimMobileOptions =
                serde_json::from_value(val).map_err(|err| CycleKitMobileError::InvalidConfig {
                    detail: format!("invalid config_json.rigsim options: {err}"),
                })?;
            Some(parsed)
        }
    };

    let sanitized = serde_json::to_vec(&root_val).map_err(|err| CycleKitMobileError::InvalidConfig {
        detail: format!("failed to serialize sanitized runtime config: {err}"),
    })?;
    Ok((adapter, rigsim_opts, sanitized))
}

impl MobileRuntimeInner {
    pub(crate) fn start(
        config_json: String,
        user_data_dir: Option<String>,
        ble_io: Arc<dyn MobileBleIoPort>,
        listener: Option<Arc<dyn MobileRuntimeListener>>,
        options: MobileRuntimeOptions,
    ) -> Result<Self, CycleKitMobileError> {
        let (adapter_kind, rigsim_opts_opt, sanitized_config_bytes) =
            extract_mobile_adapter_and_sanitize_config(&config_json)?;
        let config = RuntimeConfig::from_json_bytes(&sanitized_config_bytes)
            .map_err(CycleKitMobileError::from_core)?;

        let (rigsim_port, auto_connect_rigsim, effective_ble_io): (
            Option<Arc<RigSimMobileBleIoPort>>,
            bool,
            Arc<dyn MobileBleIoPort>,
        ) = if adapter_kind == "rigsim" {
            let r_opts = rigsim_opts_opt.unwrap_or_default();
            let auto_connect = r_opts.auto_connect;
            let port = Arc::new(RigSimMobileBleIoPort::new(r_opts));
            let trait_port: Arc<dyn MobileBleIoPort> = port.clone();
            // External sentinel `ble_io` is intentionally ignored (0 physical BLE calls).
            let _ = ble_io;
            (Some(port), auto_connect, trait_port)
        } else {
            (None, false, ble_io)
        };

        let normalized_scope = options
            .owner_scope
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref scope) = normalized_scope
            && !is_valid_owner_scope(scope)
        {
            return Err(CycleKitMobileError::InvalidInput {
                detail: format!("invalid owner_scope: {scope}"),
            });
        }

        let user_data_path = user_data_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let training_state_path = match (user_data_path.as_ref(), normalized_scope.as_deref()) {
            (Some(root), Some("guest")) => Some(root.join("guest").join("training-state.json")),
            (Some(root), Some(scope)) => {
                let hash = &scope[5..];
                Some(root.join("users").join(hash).join("training-state.json"))
            }
            (Some(root), None) => Some(root.join("training-state.json")),
            (None, _) => None,
        };

        let stopped_flag = Arc::new(AtomicBool::new(false));
        let faulted_flag = Arc::new(AtomicBool::new(false));
        let controllable_enabled = Arc::new(AtomicBool::new(true));
        let min_control_epoch = Arc::new(AtomicU64::new(1));
        let active_safety_limits = Arc::new(Mutex::new(options.ble.safety_limits));
        let trainer_quirk = Arc::new(Mutex::new(None));
        let latest_delta_json = Arc::new(Mutex::new(None));
        let tick_budget_us = options.tick_interval_ms.max(1).saturating_mul(1_000);
        let tick_metrics = Arc::new(Mutex::new(TickMetricsTracker::new(tick_budget_us)));

        let (ble_to_engine_tx, ble_to_engine_rx) = mpsc::channel::<BleToEngineEvent>();
        let spawned_ble = spawn_ble_orchestrator(
            effective_ble_io,
            ble_to_engine_tx,
            listener.clone(),
            options.ble.clone(),
            Arc::clone(&min_control_epoch),
            Arc::clone(&faulted_flag),
            Arc::clone(&controllable_enabled),
            Arc::clone(&trainer_quirk),
        )?;
        let ble_tx = spawned_ble.tx;
        let ble_thread = spawned_ble.join_handle;
        let ble_done_rx = spawned_ble.done_rx;
        if let Some(ref rigsim) = rigsim_port {
            rigsim.attach_ble_tx(ble_tx.clone());
            rigsim.start_ticker_thread();
        }

        let (engine_tx, engine_rx) = mpsc::channel::<EngineCommand>();
        let (startup_tx, startup_rx) = mpsc::channel::<Result<(), CycleKitMobileError>>();
        let (engine_done_tx, engine_done_rx) = mpsc::channel::<()>();

        let engine_ble_tx = ble_tx.clone();
        let engine_stopped = Arc::clone(&stopped_flag);
        let engine_faulted = Arc::clone(&faulted_flag);
        let engine_min_control_epoch = Arc::clone(&min_control_epoch);
        let engine_latest_delta = Arc::clone(&latest_delta_json);
        let engine_metrics = Arc::clone(&tick_metrics);
        let engine_user_data_dir = user_data_path.clone();
        let tick_interval = Duration::from_millis(options.tick_interval_ms.max(1));
        let control_timeout = Duration::from_millis(options.control_bridge_timeout_ms.max(1));
        let release_timeout = Duration::from_millis(options.release_bridge_timeout_ms.max(1));
        let utc_offset = options.utc_offset_seconds;

        let engine_thread = match thread::Builder::new()
            .name("cyclekit-mobile-engine".to_string())
            .spawn(move || {
                let _exit_guard = ThreadExitSignal::new(engine_done_tx);
                let boot_instant = Instant::now();
                let initial_time = EngineTime::new(0.0, current_wall_unix_s(), utc_offset);
                let mut engine = CycleKitCoreEngine::with_options(
                    config,
                    EngineOptions {
                        user_data_dir: engine_user_data_dir.clone(),
                        training_state_path,
                        fixture_dir: None,
                        initial_time: Some(initial_time),
                    },
                );
                engine.attach_external_control(Arc::new(ChannelBleControlExecutor::new(
                    engine_ble_tx.clone(),
                    Arc::clone(&engine_stopped),
                    Arc::clone(&engine_min_control_epoch),
                    control_timeout,
                    release_timeout,
                )));

                // Recover any interrupted FIT WAL recordings on startup.
                if let Err(err) = engine.recover_recordings() {
                    let _ = startup_tx.send(Err(CycleKitMobileError::from_core(err)));
                    return;
                }
                let _ = startup_tx.send(Ok(()));

                run_engine_loop(
                    &mut engine,
                    boot_instant,
                    utc_offset,
                    tick_interval,
                    engine_rx,
                    ble_to_engine_rx,
                    engine_ble_tx,
                    listener,
                    engine_user_data_dir.as_deref(),
                    engine_latest_delta,
                    engine_metrics,
                    engine_faulted,
                );
            }) {
            Ok(h) => h,
            Err(err) => {
                let _ = ble_tx.send(BleOrchestratorInput::Stop);
                join_thread_bounded(
                    "cyclekit-mobile-ble",
                    Some(ble_thread),
                    Some(ble_done_rx),
                    Duration::from_millis(options.thread_join_timeout_ms.max(100)),
                );
                return Err(CycleKitMobileError::InvalidState {
                    detail: format!("failed to spawn engine thread: {err}"),
                });
            }
        };

        let join_timeout = Duration::from_millis(options.thread_join_timeout_ms.max(100));
        match startup_rx.recv() {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                let _ = ble_tx.send(BleOrchestratorInput::Stop);
                join_thread_bounded(
                    "cyclekit-mobile-engine",
                    Some(engine_thread),
                    Some(engine_done_rx),
                    join_timeout,
                );
                join_thread_bounded(
                    "cyclekit-mobile-ble",
                    Some(ble_thread),
                    Some(ble_done_rx),
                    join_timeout,
                );
                return Err(err);
            }
            Err(_) => {
                let _ = ble_tx.send(BleOrchestratorInput::Stop);
                join_thread_bounded(
                    "cyclekit-mobile-engine",
                    Some(engine_thread),
                    Some(engine_done_rx),
                    join_timeout,
                );
                join_thread_bounded(
                    "cyclekit-mobile-ble",
                    Some(ble_thread),
                    Some(ble_done_rx),
                    join_timeout,
                );
                return Err(CycleKitMobileError::InvalidState {
                    detail: "engine thread terminated during startup".to_string(),
                });
            }
        }

        let runtime = Self {
            ble_tx,
            engine_tx,
            adapter_kind,
            rigsim_port,
            stopped_flag,
            faulted_flag,
            controllable_enabled,
            min_control_epoch,
            active_safety_limits,
            trainer_quirk,
            latest_delta_json,
            tick_metrics,
            threads: Mutex::new(ThreadHandles {
                engine_thread: Some(engine_thread),
                engine_done_rx: Some(engine_done_rx),
                ble_thread: Some(ble_thread),
                ble_done_rx: Some(ble_done_rx),
            }),
            options,
        };
        if auto_connect_rigsim {
            let _ = runtime.rigsim_auto_connect(true)?;
        }
        Ok(runtime)
    }

    pub(crate) fn safety_limits(&self) -> MobileSafetyLimits {
        let guard = self
            .active_safety_limits
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        (*guard).into()
    }

    pub(crate) fn set_controllable_enabled(&self, enabled: bool) -> bool {
        self.controllable_enabled.store(enabled, Ordering::SeqCst);
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::SetControllableEnabled { enabled });
        enabled
    }

    pub(crate) fn is_controllable_enabled(&self) -> bool {
        self.controllable_enabled.load(Ordering::SeqCst)
    }

    pub(crate) fn set_scan_active(&self, active: bool) {
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::SetScanActive { active });
        if let Some(ref rigsim) = self.rigsim_port {
            if active {
                let _ = rigsim.start_scan(Vec::new());
                let devices = rigsim.discovered_devices();
                let (reply_tx, reply_rx) = mpsc::channel();
                if self
                    .engine_tx
                    .send(EngineCommand::SyncExternalScanResults { devices, reply_tx })
                    .is_ok()
                {
                    let _ = reply_rx.recv_timeout(Duration::from_millis(500));
                }
            } else {
                let _ = rigsim.stop_scan();
            }
        }
    }

    pub(crate) fn set_safety_max_erg_watts(
        &self,
        watts: i32,
    ) -> Result<MobileSafetyLimits, CycleKitMobileError> {
        self.ensure_running()?;
        if !(1..=2_000).contains(&watts) {
            return Err(CycleKitMobileError::InvalidInput {
                detail: format!("safety max_erg_watts must be in 1..=2000, got {watts}"),
            });
        }
        let updated = {
            let mut guard = self
                .active_safety_limits
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.max_erg_watts = watts;
            *guard
        };
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::UpdateSafetyMaxErgWatts {
                max_erg_watts: watts,
            });
        Ok(updated.into())
    }

    pub(crate) fn trainer_quirk_profile(&self) -> Option<TrainerQuirkProfile> {
        let guard = self
            .trainer_quirk
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.clone()
    }

    fn ensure_running(&self) -> Result<(), CycleKitMobileError> {
        if self.stopped_flag.load(Ordering::Acquire) {
            return Err(CycleKitMobileError::RuntimeStopped {
                detail: "cyclekit-mobile session has been shut down".to_string(),
            });
        }
        Ok(())
    }

    fn ensure_not_faulted(&self) -> Result<(), CycleKitMobileError> {
        if self.faulted_flag.load(Ordering::SeqCst) {
            return Err(CycleKitMobileError::InvalidState {
                detail: "runtime is faulted after panic; only release, shutdown, and read-only queries are permitted".to_string(),
            });
        }
        Ok(())
    }

    fn bump_control_epoch(&self) -> u64 {
        self.min_control_epoch
            .fetch_add(1, Ordering::SeqCst)
            .saturating_add(1)
    }

    pub(crate) fn advance_control_epoch(&self, min_epoch: u64) -> u64 {
        self.min_control_epoch
            .fetch_max(min_epoch, Ordering::SeqCst);
        self.min_control_epoch.load(Ordering::SeqCst)
    }

    pub(crate) fn current_control_epoch(&self) -> u64 {
        self.min_control_epoch.load(Ordering::SeqCst)
    }

    // -----------------------------------------------------------------------
    // Strictly non-blocking inbound GATT callbacks (no locks, pure MPSC send)
    // -----------------------------------------------------------------------

    pub(crate) fn on_scan_result(
        &self,
        device_id: String,
        name: Option<String>,
        rssi: i32,
        service_uuids: Vec<String>,
    ) {
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::Gatt(GattInboundEvent::ScanResult {
                device_id,
                name,
                rssi,
                service_uuids,
            }));
    }

    pub(crate) fn on_connected(&self, device_id: String) {
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::Gatt(GattInboundEvent::Connected {
                device_id,
            }));
    }

    pub(crate) fn on_mtu_changed(&self, device_id: String, mtu: u32, ok: bool) {
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::Gatt(GattInboundEvent::MtuChanged {
                device_id,
                mtu,
                ok,
            }));
    }

    pub(crate) fn on_services_discovered(
        &self,
        device_id: String,
        characteristics: Vec<MobileDiscoveredCharacteristic>,
    ) {
        let _ = self.ble_tx.send(BleOrchestratorInput::Gatt(
            GattInboundEvent::ServicesDiscovered {
                device_id,
                characteristics,
            },
        ));
    }

    pub(crate) fn on_characteristic_read(
        &self,
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
        ok: bool,
        error: Option<String>,
    ) {
        let _ = self.ble_tx.send(BleOrchestratorInput::Gatt(
            GattInboundEvent::CharacteristicRead {
                device_id,
                characteristic_uuid,
                value,
                ok,
                error,
            },
        ));
    }

    pub(crate) fn on_characteristic_write(
        &self,
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    ) {
        let _ = self.ble_tx.send(BleOrchestratorInput::Gatt(
            GattInboundEvent::CharacteristicWrite {
                device_id,
                characteristic_uuid,
                ok,
                error,
            },
        ));
    }

    pub(crate) fn on_characteristic_changed(
        &self,
        device_id: String,
        characteristic_uuid: String,
        value: Vec<u8>,
    ) {
        let _ = self.ble_tx.send(BleOrchestratorInput::Gatt(
            GattInboundEvent::CharacteristicChanged {
                device_id,
                characteristic_uuid,
                value,
            },
        ));
    }

    pub(crate) fn on_subscribe_result(
        &self,
        device_id: String,
        characteristic_uuid: String,
        ok: bool,
        error: Option<String>,
    ) {
        let _ = self.ble_tx.send(BleOrchestratorInput::Gatt(
            GattInboundEvent::SubscribeResult {
                device_id,
                characteristic_uuid,
                ok,
                error,
            },
        ));
    }

    pub(crate) fn on_disconnected(&self, device_id: String, status_code: i32) {
        let _ = self
            .ble_tx
            .send(BleOrchestratorInput::Gatt(GattInboundEvent::Disconnected {
                device_id,
                status_code,
            }));
    }

    // -----------------------------------------------------------------------
    // Synchronous runtime commands & M0 BLE vertical slice operations
    // -----------------------------------------------------------------------

    fn reject_rigsim_id_if_ble(&self, device_id: &str) -> Result<(), CycleKitMobileError> {
        if self.adapter_kind != "rigsim" && is_rigsim_device_id(device_id) {
            return Err(CycleKitMobileError::InvalidInput {
                detail: format!(
                    "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE: rigsim device_id '{device_id}' is forbidden on real BLE adapter"
                ),
            });
        }
        Ok(())
    }

    fn rigsim_auto_connect(&self, include_hr: bool) -> Result<String, CycleKitMobileError> {
        let rigsim = self.rigsim_port.as_ref().ok_or_else(|| {
            CycleKitMobileError::ControlBlocked {
                code: "RIGSIM_NOT_ACTIVE".to_string(),
                detail: "rigsim commands require adapter 'rigsim'".to_string(),
            }
        })?;
        let _ = rigsim.start_scan(Vec::new());
        let devices = rigsim.discovered_devices();
        let (sync_tx, sync_rx) = mpsc::channel();
        let _ = self.engine_tx.send(EngineCommand::SyncExternalScanResults {
            devices,
            reply_tx: sync_tx,
        });
        let _ = sync_rx.recv_timeout(Duration::from_millis(500));

        let trainer_raw = self.connect_ftms_trainer(
            RIGSIM_TRAINER_DEVICE_ID.to_string(),
            Some(RIGSIM_TRAINER_LABEL.to_string()),
        )?;
        let trainer_val: Value = serde_json::from_str(&trainer_raw).unwrap_or(Value::Null);
        let hr_val = if include_hr {
            let hr_raw = self.connect_hr_sensor(
                RIGSIM_HR_DEVICE_ID.to_string(),
                Some(RIGSIM_HR_LABEL.to_string()),
            )?;
            serde_json::from_str(&hr_raw).unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        serde_json::to_string(&json!({
            "ok": true,
            "adapter": "rigsim",
            "trainer": trainer_val,
            "heart_rate": hr_val,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize rigsim auto_connect result: {err}"),
        })
    }

    fn dispatch_rigsim_or_device_command(
        &self,
        method: &str,
        params_json: &str,
    ) -> Option<Result<String, CycleKitMobileError>> {
        if method.starts_with("rigsim.") {
            let Some(rigsim) = self.rigsim_port.as_ref() else {
                return Some(Err(CycleKitMobileError::ControlBlocked {
                    code: "RIGSIM_NOT_ACTIVE".to_string(),
                    detail: "rigsim commands require adapter 'rigsim'".to_string(),
                }));
            };
            let params: Value = if params_json.trim().is_empty() {
                json!({})
            } else {
                match serde_json::from_str(params_json) {
                    Ok(v) => v,
                    Err(err) => {
                        return Some(Err(CycleKitMobileError::InvalidInput {
                            detail: format!("invalid command params JSON: {err}"),
                        }));
                    }
                }
            };
            let res = match method {
                "rigsim.status" => serde_json::to_string(&rigsim.status_json()).map_err(|err| {
                    CycleKitMobileError::InvalidState {
                        detail: format!("failed to serialize rigsim status: {err}"),
                    }
                }),
                "rigsim.auto_connect" => {
                    let include_hr = params
                        .get("include_hr")
                        .or_else(|| params.get("includeHr"))
                        .and_then(Value::as_bool)
                        .unwrap_or(true);
                    self.rigsim_auto_connect(include_hr)
                }
                "rigsim.set_rider" => rigsim
                    .set_rider(&params)
                    .map_err(|detail| CycleKitMobileError::InvalidInput { detail })
                    .and_then(|v| {
                        serde_json::to_string(&v).map_err(|err| CycleKitMobileError::InvalidState {
                            detail: format!("failed to serialize set_rider result: {err}"),
                        })
                    }),
                "rigsim.inject_fault" => rigsim
                    .inject_fault(&params)
                    .map_err(|detail| CycleKitMobileError::InvalidInput { detail })
                    .and_then(|v| {
                        serde_json::to_string(&v).map_err(|err| CycleKitMobileError::InvalidState {
                            detail: format!("failed to serialize inject_fault result: {err}"),
                        })
                    }),
                "rigsim.advance_clock" => {
                    let Some(delta_ms) = params
                        .get("delta_ms")
                        .or_else(|| params.get("deltaMs"))
                        .and_then(Value::as_u64)
                    else {
                        return Some(Err(CycleKitMobileError::InvalidInput {
                            detail: "rigsim.advance_clock requires delta_ms (u64)".to_string(),
                        }));
                    };
                    let total_ms = delta_ms.min(600_000);
                    let mut remaining = total_ms;
                    let mut last_val = rigsim.status_json();
                    while remaining > 0 {
                        let step = remaining.min(250);
                        remaining -= step;
                        last_val = rigsim.advance_clock_ms(step);
                        // Brief yield so BLE orchestrator thread drains the GATT frame into engine_event_tx.
                        thread::sleep(Duration::from_millis(2));
                        let (reply_tx, reply_rx) = mpsc::channel();
                        if self
                            .engine_tx
                            .send(EngineCommand::AdvanceVirtualClock {
                                delta_ms: step,
                                reply_tx,
                            })
                            .is_ok()
                        {
                            let _ = reply_rx.recv_timeout(Duration::from_secs(5));
                        }
                    }
                    serde_json::to_string(&last_val).map_err(|err| CycleKitMobileError::InvalidState {
                        detail: format!("failed to serialize advance_clock result: {err}"),
                    })
                }
                other => Err(CycleKitMobileError::InvalidInput {
                    detail: format!("unsupported rigsim command: {other}"),
                }),
            };
            return Some(res);
        }

        if matches!(
            method,
            "devices.scan"
                | "devices.discover"
                | "devices.connect"
                | "devices.reconnect"
                | "devices.disconnect"
        ) {
            let params: Value = if params_json.trim().is_empty() {
                json!({})
            } else {
                match serde_json::from_str(params_json) {
                    Ok(v) => v,
                    Err(err) => {
                        return Some(Err(CycleKitMobileError::InvalidInput {
                            detail: format!("invalid command params JSON: {err}"),
                        }));
                    }
                }
            };

            if self.adapter_kind != "rigsim" {
                if matches!(method, "devices.connect" | "devices.reconnect")
                    && let Some(id) = params
                        .get("device_id")
                        .or_else(|| params.get("deviceId"))
                        .and_then(Value::as_str)
                    && is_rigsim_device_id(id)
                {
                    return Some(Err(CycleKitMobileError::InvalidInput {
                        detail: format!(
                            "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE: rigsim device_id '{id}' is forbidden on real BLE adapter"
                        ),
                    }));
                }
                return None;
            }

            let rigsim = self.rigsim_port.as_ref()?;
            let res = match method {
                "devices.scan" | "devices.discover" => {
                    let _ = rigsim.start_scan(Vec::new());
                    let kind_filter = params
                        .get("kind")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase());
                    let mut devices = rigsim.discovered_devices();
                    if let Some(ref kf) = kind_filter {
                        devices.retain(|d| match kf.as_str() {
                            "heart_rate" | "hr" => d.kind == DeviceKind::HeartRate,
                            "trainer" => d.kind == DeviceKind::Trainer,
                            "power_meter" | "cps" => d.kind == DeviceKind::PowerMeter,
                            "cadence_speed" | "csc" => d.kind == DeviceKind::CadenceSpeed,
                            _ => true,
                        });
                    }
                    let (sync_tx, sync_rx) = mpsc::channel();
                    let _ = self.engine_tx.send(EngineCommand::SyncExternalScanResults {
                        devices: devices.clone(),
                        reply_tx: sync_tx,
                    });
                    let _ = sync_rx.recv_timeout(Duration::from_millis(500));
                    serde_json::to_string(&json!({
                        "devices": devices,
                        "scan": { "status": "completed" },
                    }))
                    .map_err(|err| CycleKitMobileError::InvalidState {
                        detail: format!("failed to serialize scan results: {err}"),
                    })
                }
                "devices.connect" | "devices.reconnect" => {
                    let kind_str = params
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("trainer")
                        .trim()
                        .to_ascii_lowercase();
                    let label = params
                        .get("label")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let device_id = params
                        .get("device_id")
                        .or_else(|| params.get("deviceId"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    match kind_str.as_str() {
                        "trainer" => {
                            let id =
                                device_id.unwrap_or_else(|| RIGSIM_TRAINER_DEVICE_ID.to_string());
                            let lbl = label.or_else(|| Some(RIGSIM_TRAINER_LABEL.to_string()));
                            self.connect_ftms_trainer(id, lbl)
                        }
                        "heart_rate" | "hr" => {
                            let id = device_id.unwrap_or_else(|| RIGSIM_HR_DEVICE_ID.to_string());
                            let lbl = label.or_else(|| Some(RIGSIM_HR_LABEL.to_string()));
                            self.connect_hr_sensor(id, lbl)
                        }
                        other => Err(CycleKitMobileError::InvalidInput {
                            detail: format!("unsupported rigsim device kind: {other}"),
                        }),
                    }
                }
                "devices.disconnect" => {
                    let kind_str = params
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("trainer")
                        .trim()
                        .to_ascii_lowercase();
                    let kind = match kind_str.as_str() {
                        "trainer" => DeviceKind::Trainer,
                        "heart_rate" | "hr" => DeviceKind::HeartRate,
                        "power_meter" | "cps" => DeviceKind::PowerMeter,
                        "cadence_speed" | "csc" => DeviceKind::CadenceSpeed,
                        other => {
                            return Some(Err(CycleKitMobileError::InvalidInput {
                                detail: format!("unsupported device kind: {other}"),
                            }));
                        }
                    };
                    let (reply_tx, reply_rx) = mpsc::channel();
                    if self
                        .ble_tx
                        .send(BleOrchestratorInput::DisconnectDevice { kind, reply_tx })
                        .is_err()
                    {
                        return Some(Err(CycleKitMobileError::RuntimeStopped {
                            detail: "BLE orchestrator channel closed".to_string(),
                        }));
                    }
                    let disconnected = reply_rx
                        .recv_timeout(Duration::from_secs(2))
                        .map_err(|_| CycleKitMobileError::Timeout {
                            operation: "devices.disconnect".to_string(),
                        })
                        .and_then(|inner| inner);
                    let disconnected = match disconnected {
                        Ok(flag) => flag,
                        Err(err) => return Some(Err(err)),
                    };
                    let (sync_tx, sync_rx) = mpsc::channel();
                    let _ = self.engine_tx.send(EngineCommand::SyncExternalDisconnected {
                        kind,
                        unexpected: false,
                        reply_tx: sync_tx,
                    });
                    let _ = sync_rx.recv_timeout(Duration::from_millis(500));
                    serde_json::to_string(&json!({
                        "success": true,
                        "kind": kind.as_str(),
                        "disconnected": disconnected,
                    }))
                    .map_err(|err| CycleKitMobileError::InvalidState {
                        detail: format!("failed to serialize disconnect result: {err}"),
                    })
                }
                _ => unreachable!(),
            };
            return Some(res);
        }

        None
    }

    pub(crate) fn dispatch_command_json(
        &self,
        method: String,
        params_json: String,
        request_id: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        if let Some(handled) = self.dispatch_rigsim_or_device_command(&method, &params_json) {
            return handled;
        }
        let (reply_tx, reply_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::Dispatch {
                method,
                params_json,
                request_id,
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        reply_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: "engine thread dropped command reply".to_string(),
        })?
    }

    pub(crate) fn connect_ftms_trainer(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        self.reject_rigsim_id_if_ble(&device_id)?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ConnectFtmsTrainer {
                device_id,
                label,
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let wait_ms = self.options.ble.handshake_timeout_ms.saturating_add(2_000);
        let connected = reply_rx
            .recv_timeout(Duration::from_millis(wait_ms))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: "connect_ftms_trainer".to_string(),
            })??;

        let (sync_tx, sync_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::SyncExternalConnected {
                kind: DeviceKind::Trainer,
                device_id: connected.device_id.clone(),
                label: connected.label.clone(),
                capabilities: connected.capabilities.clone(),
                is_reconnect: connected.is_reconnect,
                reply_tx: sync_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        let generation = sync_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: "engine thread dropped trainer connect sync reply".to_string(),
        })??;

        let (ack_tx, ack_rx) = mpsc::channel();
        let _ = self.ble_tx.send(BleOrchestratorInput::SetDeviceGeneration {
            kind: DeviceKind::Trainer,
            generation,
            ack_tx: Some(ack_tx),
        });
        let _ = ack_rx.recv_timeout(Duration::from_millis(500));

        let protocol_str = match connected.protocol {
            Some(cyclekit_core::domain::DeviceProtocol::Fec) => "fec",
            _ => "ftms",
        };
        serde_json::to_string(&json!({
            "kind": "trainer",
            "protocol": protocol_str,
            "device_id": connected.device_id,
            "label": connected.label,
            "negotiated_mtu": connected.negotiated_mtu,
            "connection_generation": generation,
            "capabilities": connected.capabilities,
            "trainer_quirk": connected.trainer_quirk,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize trainer connect result: {err}"),
        })
    }

    pub(crate) fn connect_hr_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        self.reject_rigsim_id_if_ble(&device_id)?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ConnectHrSensor {
                device_id,
                label,
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let wait_ms = self.options.ble.handshake_timeout_ms.saturating_add(2_000);
        let connected = reply_rx
            .recv_timeout(Duration::from_millis(wait_ms))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: "connect_hr_sensor".to_string(),
            })??;

        let (sync_tx, sync_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::SyncExternalConnected {
                kind: DeviceKind::HeartRate,
                device_id: connected.device_id.clone(),
                label: connected.label.clone(),
                capabilities: None,
                is_reconnect: connected.is_reconnect,
                reply_tx: sync_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        let generation = sync_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: "engine thread dropped HR connect sync reply".to_string(),
        })??;

        let (ack_tx, ack_rx) = mpsc::channel();
        let _ = self.ble_tx.send(BleOrchestratorInput::SetDeviceGeneration {
            kind: DeviceKind::HeartRate,
            generation,
            ack_tx: Some(ack_tx),
        });
        let _ = ack_rx.recv_timeout(Duration::from_millis(500));

        serde_json::to_string(&json!({
            "kind": "heart_rate",
            "protocol": "heart_rate",
            "device_id": connected.device_id,
            "label": connected.label,
            "negotiated_mtu": connected.negotiated_mtu,
            "connection_generation": generation,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize HR connect result: {err}"),
        })
    }

    pub(crate) fn connect_cps_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.connect_aux_sensor(DeviceKind::PowerMeter, "power_meter", "cps", device_id, label)
    }

    pub(crate) fn connect_csc_sensor(
        &self,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.connect_aux_sensor(
            DeviceKind::CadenceSpeed,
            "cadence_speed",
            "csc",
            device_id,
            label,
        )
    }

    fn connect_aux_sensor(
        &self,
        kind: DeviceKind,
        kind_str: &str,
        protocol_str: &str,
        device_id: String,
        label: Option<String>,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        self.reject_rigsim_id_if_ble(&device_id)?;
        let (reply_tx, reply_rx) = mpsc::channel();
        let msg = match kind {
            DeviceKind::PowerMeter => BleOrchestratorInput::ConnectCpsSensor {
                device_id,
                label,
                reply_tx,
            },
            DeviceKind::CadenceSpeed => BleOrchestratorInput::ConnectCscSensor {
                device_id,
                label,
                reply_tx,
            },
            _ => {
                return Err(CycleKitMobileError::InvalidInput {
                    detail: format!("unsupported aux sensor kind: {kind_str}"),
                });
            }
        };
        self.ble_tx
            .send(msg)
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let wait_ms = self.options.ble.handshake_timeout_ms.saturating_add(2_000);
        let connected = reply_rx
            .recv_timeout(Duration::from_millis(wait_ms))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: format!("connect_{protocol_str}_sensor"),
            })??;

        let (sync_tx, sync_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::SyncExternalConnected {
                kind,
                device_id: connected.device_id.clone(),
                label: connected.label.clone(),
                capabilities: None,
                is_reconnect: connected.is_reconnect,
                reply_tx: sync_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        let generation = sync_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: format!("engine thread dropped {protocol_str} connect sync reply"),
        })??;

        let (ack_tx, ack_rx) = mpsc::channel();
        let _ = self.ble_tx.send(BleOrchestratorInput::SetDeviceGeneration {
            kind,
            generation,
            ack_tx: Some(ack_tx),
        });
        let _ = ack_rx.recv_timeout(Duration::from_millis(500));

        serde_json::to_string(&json!({
            "kind": kind_str,
            "protocol": protocol_str,
            "device_id": connected.device_id,
            "label": connected.label,
            "negotiated_mtu": connected.negotiated_mtu,
            "connection_generation": generation,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize {protocol_str} connect result: {err}"),
        })
    }

    pub(crate) fn set_erg_target_watts_guarded(
        &self,
        target_watts: i32,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;

        // Safety Capability #4 fast-path check before BLE queue.
        if !self.controllable_enabled.load(Ordering::SeqCst) {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROLLABLE_DISABLED".to_string(),
                detail: "trainer controllable resistance is disabled (read-only telemetry mode)"
                    .to_string(),
            });
        }

        // P0-A Interception Point #1: Lock-free monotonic control_epoch check BEFORE ble_tx.
        let current_min = self.min_control_epoch.load(Ordering::SeqCst);
        if control_epoch < current_min {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "STALE_AFTER_RELEASE".to_string(),
                detail: format!(
                    "stale ERG control_epoch ({control_epoch}) < min_control_epoch ({current_min}); refusing before BLE queue"
                ),
            });
        }

        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ControlCommand {
                op: MobileBleControlOp::SetErg {
                    watts: target_watts,
                    control_epoch: Some(control_epoch),
                },
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let settled = reply_rx
            .recv_timeout(Duration::from_millis(
                self.options.control_bridge_timeout_ms.max(1),
            ))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: format!("set_erg_target_watts({target_watts})"),
            })??;

        serde_json::to_string(&json!({
            "target_watts": target_watts,
            "outcome": settled.outcome,
            "opcode": settled.opcode_or_page,
            "result_code": settled.result_code,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize ERG settlement: {err}"),
        })
    }

    pub(crate) fn set_erg_target_watts(&self, watts: i32) -> Result<String, CycleKitMobileError> {
        let epoch = self.min_control_epoch.load(Ordering::SeqCst);
        self.set_erg_target_watts_guarded(watts, epoch)
    }

    pub(crate) fn set_sim_grade_percent_guarded(
        &self,
        grade_percent: f64,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        if !self.controllable_enabled.load(Ordering::SeqCst) {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROLLABLE_DISABLED".to_string(),
                detail: "trainer controllable resistance is disabled (read-only telemetry mode)"
                    .to_string(),
            });
        }
        let current_min = self.min_control_epoch.load(Ordering::SeqCst);
        if control_epoch < current_min {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "STALE_AFTER_RELEASE".to_string(),
                detail: format!(
                    "stale SIM control_epoch ({control_epoch}) < min_control_epoch ({current_min}); refusing before BLE queue"
                ),
            });
        }
        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ControlCommand {
                op: MobileBleControlOp::SetSim {
                    wind_mps: 0.0,
                    grade_percent,
                    crr: 0.004,
                    cw: 0.51,
                    control_epoch: Some(control_epoch),
                },
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let settled = reply_rx
            .recv_timeout(Duration::from_millis(
                self.options.control_bridge_timeout_ms.max(1),
            ))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: format!("set_sim_grade_percent({grade_percent})"),
            })??;
        serde_json::to_string(&json!({
            "grade_percent": grade_percent,
            "outcome": settled.outcome,
            "opcode": settled.opcode_or_page,
            "result_code": settled.result_code,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize SIM settlement: {err}"),
        })
    }

    pub(crate) fn set_sim_grade_percent(
        &self,
        grade_percent: f64,
    ) -> Result<String, CycleKitMobileError> {
        let epoch = self.min_control_epoch.load(Ordering::SeqCst);
        self.set_sim_grade_percent_guarded(grade_percent, epoch)
    }

    pub(crate) fn set_manual_level_guarded(
        &self,
        level: i32,
        control_epoch: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        self.ensure_not_faulted()?;
        if !self.controllable_enabled.load(Ordering::SeqCst) {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "CONTROLLABLE_DISABLED".to_string(),
                detail: "trainer controllable resistance is disabled (read-only telemetry mode)"
                    .to_string(),
            });
        }
        let current_min = self.min_control_epoch.load(Ordering::SeqCst);
        if control_epoch < current_min {
            return Err(CycleKitMobileError::ControlBlocked {
                code: "STALE_AFTER_RELEASE".to_string(),
                detail: format!(
                    "stale Manual control_epoch ({control_epoch}) < min_control_epoch ({current_min}); refusing before BLE queue"
                ),
            });
        }
        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ControlCommand {
                op: MobileBleControlOp::SetManual {
                    level,
                    control_epoch: Some(control_epoch),
                },
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let settled = reply_rx
            .recv_timeout(Duration::from_millis(
                self.options.control_bridge_timeout_ms.max(1),
            ))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: format!("set_manual_level({level})"),
            })??;
        serde_json::to_string(&json!({
            "level": level,
            "outcome": settled.outcome,
            "opcode": settled.opcode_or_page,
            "result_code": settled.result_code,
        }))
        .map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize Manual settlement: {err}"),
        })
    }

    pub(crate) fn set_manual_level(&self, level: i32) -> Result<String, CycleKitMobileError> {
        let epoch = self.min_control_epoch.load(Ordering::SeqCst);
        self.set_manual_level_guarded(level, epoch)
    }

    pub(crate) fn get_engine_snapshot_json(&self) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::GetSnapshot { reply_tx })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        reply_rx
            .recv_timeout(Duration::from_secs(3))
            .map_err(|err| match err {
                mpsc::RecvTimeoutError::Timeout => CycleKitMobileError::Timeout {
                    operation: "get_engine_snapshot_json".to_string(),
                },
                mpsc::RecvTimeoutError::Disconnected => CycleKitMobileError::InvalidState {
                    detail: "engine thread dropped snapshot reply".to_string(),
                },
            })?
    }

    pub(crate) fn recover_pending_wal_json(&self) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::RecoverRecordings { reply_tx })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        reply_rx
            .recv_timeout(Duration::from_secs(3))
            .map_err(|err| match err {
                mpsc::RecvTimeoutError::Timeout => CycleKitMobileError::Timeout {
                    operation: "recover_pending_wal_json".to_string(),
                },
                mpsc::RecvTimeoutError::Disconnected => CycleKitMobileError::InvalidState {
                    detail: "engine thread dropped WAL recovery reply".to_string(),
                },
            })?
    }

    pub(crate) fn release_trainer_control_graceful(
        &self,
        budget_ms: u64,
    ) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        // P0-A: Atomically advance control_epoch at release entry so no earlier ERG command can overtake.
        self.bump_control_epoch();
        let effective_budget = budget_ms.max(100);
        let (reply_tx, reply_rx) = mpsc::channel();
        self.ble_tx
            .send(BleOrchestratorInput::ControlCommand {
                op: MobileBleControlOp::Release {
                    reacquire: true,
                    remaining_budget_ms: Some(effective_budget),
                    abort_in_flight: true,
                },
                reply_tx,
            })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "BLE orchestrator channel closed".to_string(),
            })?;
        let wait_ms = effective_budget.saturating_add(1_000);
        let settled = reply_rx
            .recv_timeout(Duration::from_millis(wait_ms))
            .map_err(|_| CycleKitMobileError::Timeout {
                operation: "release_trainer_control_graceful".to_string(),
            })??;
        let payload = settled
            .release_summary
            .as_ref()
            .map(release_summary_to_json)
            .unwrap_or_else(|| {
                json!({
                    "status": "unconfirmed",
                    "confirmation": "unconfirmed",
                    "pruned_for_budget": false,
                    "steps": [],
                })
            });
        serde_json::to_string(&payload).map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize release summary: {err}"),
        })
    }

    pub(crate) fn poll_telemetry_delta_json(&self) -> Result<Option<String>, CycleKitMobileError> {
        self.ensure_running()?;
        let guard = self
            .latest_delta_json
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        Ok(guard.clone())
    }

    pub(crate) fn tick_metrics_snapshot(&self) -> MobileTickMetrics {
        let guard = self.tick_metrics.lock().unwrap_or_else(|e| e.into_inner());
        guard.snapshot()
    }

    pub(crate) fn health_summary_json(&self) -> Result<String, CycleKitMobileError> {
        self.ensure_running()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::HealthSummary { reply_tx })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        reply_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: "engine thread dropped health reply".to_string(),
        })?
    }

    pub(crate) fn shutdown(&self, budget_ms: u64) -> Result<String, CycleKitMobileError> {
        if self.stopped_flag.swap(true, Ordering::AcqRel) {
            return Err(CycleKitMobileError::RuntimeStopped {
                detail: "cyclekit-mobile session already shut down".to_string(),
            });
        }
        // P0-A: Atomically advance control_epoch at shutdown entry so no earlier ERG command can overtake.
        self.bump_control_epoch();
        let started = Instant::now();
        let effective_budget = budget_ms.max(100);

        // Phase 1: BLE release & disconnect on BLE orchestrator thread.
        // ShutdownAndRelease immediately aborts any in-flight control exchange, unblocking
        // ChannelBleControlExecutor::execute if the engine thread was waiting on a 12s bridge call.
        let (ble_reply_tx, ble_reply_rx) = mpsc::channel();
        let ble_outcome = if self
            .ble_tx
            .send(BleOrchestratorInput::ShutdownAndRelease {
                budget_ms: effective_budget,
                reply_tx: ble_reply_tx,
            })
            .is_ok()
        {
            ble_reply_rx
                .recv_timeout(Duration::from_millis(effective_budget.saturating_add(1_000)))
                .unwrap_or(MobileBleShutdownOutcome {
                    had_trainer: false,
                    release_attempted: false,
                    release_confirmed: false,
                    release_summary: None,
                    trainer_disconnect_ok: false,
                    hr_disconnect_ok: false,
                })
        } else {
            MobileBleShutdownOutcome {
                had_trainer: false,
                release_attempted: false,
                release_confirmed: false,
                release_summary: None,
                trainer_disconnect_ok: false,
                hr_disconnect_ok: false,
            }
        };

        let release_payload = ble_outcome
            .release_summary
            .as_ref()
            .map(release_summary_to_json);

        // Phase 2: Seal active FIT WAL & finalize activity on Engine thread.
        // P1-7: Wait budget MUST be >= control bridge timeout so an in-flight engine control call
        // finishing or aborting never causes FinalizeShutdown to be skipped prematurely.
        let finalize_wait_ms = self
            .options
            .control_bridge_timeout_ms
            .saturating_add(1_000)
            .max(13_000);
        let (eng_reply_tx, eng_reply_rx) = mpsc::channel();
        if self
            .engine_tx
            .send(EngineCommand::FinalizeShutdown {
                release_attempted: ble_outcome.release_attempted,
                release_confirmed: ble_outcome.release_confirmed,
                release_payload: release_payload.clone(),
                reply_tx: eng_reply_tx,
            })
            .is_ok()
        {
            let _ = eng_reply_rx.recv_timeout(Duration::from_millis(finalize_wait_ms));
        }

        // Phase 3: Stop & join both background threads (+ optional RigSim ticker) with bounded timeout (P1-7).
        if let Some(ref rigsim) = self.rigsim_port {
            rigsim.stop();
        }
        let _ = self.engine_tx.send(EngineCommand::Stop);
        let _ = self.ble_tx.send(BleOrchestratorInput::Stop);
        let join_timeout = Duration::from_millis(self.options.thread_join_timeout_ms.max(100));
        let mut handles = self.threads.lock().unwrap_or_else(|e| e.into_inner());
        join_thread_bounded(
            "cyclekit-mobile-engine",
            handles.engine_thread.take(),
            handles.engine_done_rx.take(),
            join_timeout,
        );
        join_thread_bounded(
            "cyclekit-mobile-ble",
            handles.ble_thread.take(),
            handles.ble_done_rx.take(),
            join_timeout,
        );

        let safe = ble_outcome.had_trainer
            && ble_outcome.release_confirmed
            && ble_outcome.trainer_disconnect_ok;
        let response = json!({
            "reason": "mobile_shutdown",
            "elapsed_seconds": started.elapsed().as_secs_f64(),
            "budget_ms": effective_budget,
            "safe": safe,
            "release": release_payload.unwrap_or_else(|| json!({ "status": "unconfirmed" })),
            "disconnect": {
                "success": ble_outcome.trainer_disconnect_ok || ble_outcome.hr_disconnect_ok,
                "trainer": { "success": ble_outcome.trainer_disconnect_ok },
                "heart_rate": { "success": ble_outcome.hr_disconnect_ok },
            },
            "shutdown": {
                "release_confirmed": ble_outcome.release_confirmed,
                "trainer_disconnect_confirmed": ble_outcome.trainer_disconnect_ok,
                "heart_rate_disconnect_confirmed": ble_outcome.hr_disconnect_ok,
            },
        });
        serde_json::to_string(&response).map_err(|err| CycleKitMobileError::InvalidState {
            detail: format!("failed to serialize shutdown response: {err}"),
        })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn trigger_test_panic(&self, message: String) -> Result<(), CycleKitMobileError> {
        self.ensure_running()?;
        let (reply_tx, reply_rx) = mpsc::channel();
        self.engine_tx
            .send(EngineCommand::TriggerTestPanic { message, reply_tx })
            .map_err(|_| CycleKitMobileError::RuntimeStopped {
                detail: "engine thread channel closed".to_string(),
            })?;
        reply_rx.recv().map_err(|_| CycleKitMobileError::InvalidState {
            detail: "engine thread dropped panic reply".to_string(),
        })?
    }
}

impl Drop for MobileRuntimeInner {
    fn drop(&mut self) {
        self.stopped_flag.store(true, Ordering::Release);
        self.bump_control_epoch();
        if let Some(ref rigsim) = self.rigsim_port {
            rigsim.stop();
        }
        let _ = self.engine_tx.send(EngineCommand::Stop);
        let _ = self.ble_tx.send(BleOrchestratorInput::Stop);
        let join_timeout = Duration::from_millis(self.options.thread_join_timeout_ms.max(100));
        let mut handles = self.threads.lock().unwrap_or_else(|e| e.into_inner());
        join_thread_bounded(
            "cyclekit-mobile-engine",
            handles.engine_thread.take(),
            handles.engine_done_rx.take(),
            join_timeout,
        );
        join_thread_bounded(
            "cyclekit-mobile-ble",
            handles.ble_thread.take(),
            handles.ble_done_rx.take(),
            join_timeout,
        );
    }
}

/// Rust-only constructor extensions on [`CycleKitMobileSession`] for tests and custom options.
impl CycleKitMobileSession {
    pub fn start_with_options(
        config_json: String,
        user_data_dir: Option<String>,
        ble_io: Arc<dyn MobileBleIoPort>,
        listener: Option<Arc<dyn MobileRuntimeListener>>,
        options: MobileRuntimeOptions,
    ) -> Result<Self, CycleKitMobileError> {
        let inner =
            MobileRuntimeInner::start(config_json, user_data_dir, ble_io, listener, options)?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }

    /// Test verification hook triggering a panic INSIDE the dedicated engine thread
    /// to verify `catch_unwind` recovery (3-step release + WAL seal + listener error + no poisoning).
    #[doc(hidden)]
    pub fn trigger_engine_panic_for_test(&self, message: String) -> Result<(), CycleKitMobileError> {
        self.inner.trigger_test_panic(message)
    }
}

#[allow(clippy::too_many_arguments)]
fn run_engine_loop(
    engine: &mut CycleKitCoreEngine,
    boot_instant: Instant,
    utc_offset: i32,
    tick_interval: Duration,
    engine_rx: mpsc::Receiver<EngineCommand>,
    ble_to_engine_rx: mpsc::Receiver<BleToEngineEvent>,
    ble_tx: mpsc::Sender<BleOrchestratorInput>,
    listener: Option<Arc<dyn MobileRuntimeListener>>,
    user_data_dir: Option<&Path>,
    latest_delta_json: Arc<Mutex<Option<String>>>,
    tick_metrics: Arc<Mutex<TickMetricsTracker>>,
    faulted_flag: Arc<AtomicBool>,
) {
    let mut next_tick = Instant::now() + tick_interval;
    let mut last_activity_active = false;
    let mut had_new_ble_telemetry = false;
    let mut virtual_time_offset_ms: u64 = 0;

    let make_now_time = |offset_ms: u64| {
        let extra_s = (offset_ms as f64) / 1000.0;
        EngineTime::new(
            boot_instant.elapsed().as_secs_f64() + extra_s,
            current_wall_unix_s() + extra_s,
            utc_offset,
        )
    };

    loop {
        let is_faulted = faulted_flag.load(Ordering::Acquire);

        // 1. Drain any buffered BLE events into CycleKitCoreEngine under catch_unwind.
        let mut drained_ble = Vec::new();
        while let Ok(ev) = ble_to_engine_rx.try_recv() {
            if matches!(ev, BleToEngineEvent::TelemetryBatch { .. }) {
                had_new_ble_telemetry = true;
            }
            drained_ble.push(ev);
        }
        if !is_faulted && !drained_ble.is_empty() {
            let t = make_now_time(virtual_time_offset_ms);
            let res = catch_unwind(AssertUnwindSafe(|| {
                apply_ble_events(engine, &ble_tx, drained_ble, t);
            }));
            if let Err(payload) = res {
                let msg = format_panic_payload(&*payload);
                recover_from_engine_panic(
                    &msg,
                    engine,
                    &ble_tx,
                    listener.as_ref(),
                    user_data_dir,
                    make_now_time(virtual_time_offset_ms),
                    &faulted_flag,
                );
            }
        }

        // 2. Run scheduled 20Hz tick when due, recording execution duration in microseconds.
        let now = Instant::now();
        if now >= next_tick {
            if !faulted_flag.load(Ordering::Acquire) {
                let tick_started = Instant::now();
                let t = make_now_time(virtual_time_offset_ms);
                let emit_idle_telemetry = had_new_ble_telemetry;
                had_new_ble_telemetry = false;
                let tick_res = catch_unwind(AssertUnwindSafe(|| {
                    let delta = engine.tick(t);
                    let pushes = engine.drain_push_events();
                    let active = engine.is_activity_active();
                    let idle_delta_json = if delta.is_none() && emit_idle_telemetry {
                        let snap = engine.snapshot(t);
                        serde_json::to_string(&json!({
                            "seq": engine.sequence(),
                            "baseStateSeq": engine.last_state_seq(),
                            "monotonicMs": t.monotonic_ms(),
                            "telemetry": snap.get("telemetry").cloned().unwrap_or_else(|| json!({})),
                        }))
                        .ok()
                    } else {
                        None
                    };
                    (delta, pushes, active, idle_delta_json)
                }));
                let elapsed_us = tick_started
                    .elapsed()
                    .as_micros()
                    .min(u128::from(u64::MAX)) as u64;
                {
                    let mut tracker = tick_metrics.lock().unwrap_or_else(|e| e.into_inner());
                    tracker.record(elapsed_us);
                }

                match tick_res {
                    Ok((delta_opt, pushes, active, idle_delta_json)) => {
                        if active != last_activity_active {
                            last_activity_active = active;
                            let _ = ble_tx.send(BleOrchestratorInput::SetActivityActive { active });
                        }
                        let mut delta_to_publish =
                            delta_opt.and_then(|d| serde_json::to_string(&d).ok());
                        if delta_to_publish.is_none() {
                            for ev in pushes {
                                if let EnginePushEvent::TelemetryDelta(d) = ev
                                    && let Ok(s) = serde_json::to_string(&d)
                                {
                                    delta_to_publish = Some(s);
                                }
                            }
                        }
                        if delta_to_publish.is_none() {
                            delta_to_publish = idle_delta_json;
                        }
                        if let Some(delta_json) = delta_to_publish {
                            {
                                let mut slot =
                                    latest_delta_json.lock().unwrap_or_else(|e| e.into_inner());
                                *slot = Some(delta_json.clone());
                            }
                            if let Some(ref l) = listener {
                                let _ = catch_unwind(AssertUnwindSafe(|| {
                                    l.on_telemetry_delta_json(delta_json);
                                }));
                            }
                        }
                    }
                    Err(payload) => {
                        let msg = format_panic_payload(&*payload);
                        recover_from_engine_panic(
                            &msg,
                            engine,
                            &ble_tx,
                            listener.as_ref(),
                            user_data_dir,
                            make_now_time(virtual_time_offset_ms),
                            &faulted_flag,
                        );
                    }
                }
            } else {
                had_new_ble_telemetry = false;
            }

            next_tick = Instant::now() + tick_interval;
        }

        // 3. Wait for next command or next tick deadline.
        let wait = next_tick.saturating_duration_since(Instant::now());
        match engine_rx.recv_timeout(wait) {
            Ok(EngineCommand::AdvanceVirtualClock { delta_ms, reply_tx }) => {
                if !faulted_flag.load(Ordering::Acquire) {
                    let mut pending_ble = Vec::new();
                    while let Ok(ev) = ble_to_engine_rx.try_recv() {
                        pending_ble.push(ev);
                    }
                    if !pending_ble.is_empty() {
                        let t = make_now_time(virtual_time_offset_ms);
                        let _ = catch_unwind(AssertUnwindSafe(|| {
                            apply_ble_events(engine, &ble_tx, pending_ble, t);
                        }));
                    }
                    let mut rem = delta_ms;
                    while rem > 0 {
                        let sub = rem.min(50);
                        rem -= sub;
                        virtual_time_offset_ms = virtual_time_offset_ms.saturating_add(sub);
                        let t = make_now_time(virtual_time_offset_ms);
                        let _ = catch_unwind(AssertUnwindSafe(|| {
                            let _ = engine.tick(t);
                            let _ = engine.drain_push_events();
                        }));
                    }
                }
                let _ = reply_tx.send(Ok(()));
            }
            Ok(cmd) => {
                if handle_engine_command(
                    cmd,
                    engine,
                    &ble_tx,
                    listener.as_ref(),
                    user_data_dir,
                    make_now_time(virtual_time_offset_ms),
                    &mut last_activity_active,
                    &faulted_flag,
                ) {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

fn apply_ble_events(
    engine: &mut CycleKitCoreEngine,
    ble_tx: &mpsc::Sender<BleOrchestratorInput>,
    events: Vec<BleToEngineEvent>,
    time: EngineTime,
) {
    for ev in events {
        match ev {
            BleToEngineEvent::TelemetryBatch { items } => {
                if items.len() == 1 {
                    let (metric, value, source, gen_opt) = items[0];
                    let _ = engine.observe_telemetry(metric, value, source, gen_opt, time);
                } else if !items.is_empty() {
                    let _ = engine.observe_telemetry_batch(&items, time);
                }
            }
            BleToEngineEvent::Resistance {
                value,
                source,
                generation,
            } => {
                engine.observe_resistance(value, source, generation, time);
            }
            BleToEngineEvent::CaloriesKcal {
                kcal,
                source,
                generation,
            } => {
                engine.observe_calories_kcal(kcal, source, generation, time);
            }
            BleToEngineEvent::LeftRightBalance {
                left_pct,
                known_ref,
                source,
                generation,
            } => {
                engine.observe_left_right_balance(left_pct, known_ref, source, generation, time);
            }
            BleToEngineEvent::HrvRr1024 {
                rr_intervals_1024,
                source,
                generation,
            } => {
                engine.observe_hrv_rr_1024(&rr_intervals_1024, source, generation, time);
            }
            BleToEngineEvent::DeviceDisconnected { kind } => {
                engine.handle_device_disconnect(kind, time);
            }
            BleToEngineEvent::DeviceReconnected {
                kind,
                device_id,
                label,
                capabilities,
            } => {
                if let Ok(generation) = engine.sync_external_device_connected(
                    kind,
                    &device_id,
                    &label,
                    capabilities,
                    true,
                    time,
                ) {
                    let _ = ble_tx.send(BleOrchestratorInput::SetDeviceGeneration {
                        kind,
                        generation,
                        ack_tx: None,
                    });
                }
            }
            BleToEngineEvent::ScanResult {
                device_id,
                name,
                service_uuids,
                ..
            } => {
                let is_hr = service_uuids.iter().any(|u| {
                    let low = u.to_ascii_lowercase();
                    low.contains("180d")
                });
                let (kind, protocol) = if is_hr {
                    (DeviceKind::HeartRate, Some(DeviceProtocol::HeartRate))
                } else {
                    (DeviceKind::Trainer, Some(DeviceProtocol::Ftms))
                };
                let mut existing = engine.devices().discovered.clone();
                let entry = DiscoveredDevice {
                    id: device_id.clone(),
                    kind,
                    label: name.unwrap_or_else(|| device_id.clone()),
                    protocol,
                };
                if let Some(slot) = existing.iter_mut().find(|d| d.id == entry.id) {
                    *slot = entry;
                } else {
                    existing.push(entry);
                }
                engine.sync_external_scan_results(existing, time);
            }
        }
    }
}

/// Returns `true` when the engine thread should exit its run loop.
#[allow(clippy::too_many_arguments)]
fn handle_engine_command(
    cmd: EngineCommand,
    engine: &mut CycleKitCoreEngine,
    ble_tx: &mpsc::Sender<BleOrchestratorInput>,
    listener: Option<&Arc<dyn MobileRuntimeListener>>,
    user_data_dir: Option<&Path>,
    now: EngineTime,
    last_activity_active: &mut bool,
    faulted_flag: &Arc<AtomicBool>,
) -> bool {
    match cmd {
        EngineCommand::Stop => true,
        EngineCommand::Dispatch {
            method,
            params_json,
            request_id,
            reply_tx,
        } => {
            if faulted_flag.load(Ordering::Acquire) {
                let _ = reply_tx.send(Err(CycleKitMobileError::InvalidState {
                    detail: "engine thread is faulted after panic; only release, shutdown, and read-only queries are permitted".to_string(),
                }));
                return false;
            }
            let res = catch_unwind(AssertUnwindSafe(|| {
                let params: Value = if params_json.trim().is_empty() {
                    json!({})
                } else {
                    serde_json::from_str(&params_json).map_err(|err| {
                        CycleKitMobileError::InvalidInput {
                            detail: format!("invalid command params JSON: {err}"),
                        }
                    })?
                };
                let is_explicit_recovery =
                    method == "devices.recover_control" || method == "activity.recover_control";
                if is_explicit_recovery {
                    let _ = ble_tx.send(BleOrchestratorInput::SetExplicitRecoveryInFlight {
                        active: true,
                    });
                }
                let dispatch_res = engine
                    .dispatch_command(&method, &params, now, request_id.as_deref())
                    .map_err(CycleKitMobileError::from_core);
                if is_explicit_recovery {
                    let _ = ble_tx.send(BleOrchestratorInput::SetExplicitRecoveryInFlight {
                        active: false,
                    });
                    if dispatch_res.is_ok() {
                        let _ = ble_tx.send(BleOrchestratorInput::ClearControlUncertain);
                    }
                }
                let value = dispatch_res?;
                let active = engine.is_activity_active();
                if active != *last_activity_active {
                    *last_activity_active = active;
                    let _ = ble_tx.send(BleOrchestratorInput::SetActivityActive { active });
                }
                serde_json::to_string(&value).map_err(|err| CycleKitMobileError::InvalidState {
                    detail: format!("failed to serialize command result: {err}"),
                })
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
        EngineCommand::HealthSummary { reply_tx } => {
            let res = catch_unwind(AssertUnwindSafe(|| {
                let summary = engine.health_summary();
                serde_json::to_string(&summary).map_err(|err| CycleKitMobileError::InvalidState {
                    detail: format!("failed to serialize health summary: {err}"),
                })
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
        EngineCommand::GetSnapshot { reply_tx } => {
            let res = catch_unwind(AssertUnwindSafe(|| {
                let snap = engine.snapshot(now);
                serde_json::to_string(&snap).map_err(|err| CycleKitMobileError::InvalidState {
                    detail: format!("failed to serialize engine snapshot: {err}"),
                })
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
        EngineCommand::RecoverRecordings { reply_tx } => {
            let res = catch_unwind(AssertUnwindSafe(|| {
                let recovered = engine
                    .recover_recordings()
                    .map_err(CycleKitMobileError::from_core)?;
                serde_json::to_string(&recovered).map_err(|err| CycleKitMobileError::InvalidState {
                    detail: format!("failed to serialize WAL recovery result: {err}"),
                })
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
        EngineCommand::SyncExternalConnected {
            kind,
            device_id,
            label,
            capabilities,
            is_reconnect,
            reply_tx,
        } => {
            if faulted_flag.load(Ordering::Acquire) {
                let _ = reply_tx.send(Err(CycleKitMobileError::InvalidState {
                    detail: "engine thread is faulted after panic; cannot register new device connections".to_string(),
                }));
                return false;
            }
            let res = catch_unwind(AssertUnwindSafe(|| {
                engine
                    .sync_external_device_connected(
                        kind,
                        &device_id,
                        &label,
                        capabilities,
                        is_reconnect,
                        now,
                    )
                    .map_err(CycleKitMobileError::from_core)
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
        EngineCommand::SyncExternalDisconnected {
            kind,
            unexpected,
            reply_tx,
        } => {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                engine.sync_external_device_disconnected(kind, unexpected, now);
            }));
            let _ = reply_tx.send(Ok(()));
            false
        }
        EngineCommand::SyncExternalScanResults { devices, reply_tx } => {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                engine.sync_external_scan_results(devices, now);
            }));
            let _ = reply_tx.send(Ok(()));
            false
        }
        EngineCommand::AdvanceVirtualClock { reply_tx, .. } => {
            let _ = reply_tx.send(Ok(()));
            false
        }
        EngineCommand::FinalizeShutdown {
            release_attempted,
            release_confirmed,
            release_payload,
            reply_tx,
        } => {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                engine.finalize_for_external_shutdown(
                    now,
                    release_attempted,
                    release_confirmed,
                    release_payload,
                );
            }));
            let _ = reply_tx.send(Ok(()));
            true
        }
        EngineCommand::TriggerTestPanic { message, reply_tx } => {
            let res = catch_unwind(AssertUnwindSafe(|| -> Result<(), CycleKitMobileError> {
                panic!("{message}");
            }));
            match res {
                Ok(inner) => {
                    let _ = reply_tx.send(inner);
                }
                Err(payload) => {
                    let msg = format_panic_payload(&*payload);
                    recover_from_engine_panic(
                        &msg,
                        engine,
                        ble_tx,
                        listener,
                        user_data_dir,
                        now,
                        faulted_flag,
                    );
                    let _ = reply_tx.send(Err(CycleKitMobileError::InternalPanic { detail: msg }));
                }
            }
            false
        }
    }
}

fn recover_from_engine_panic(
    panic_msg: &str,
    engine: &mut CycleKitCoreEngine,
    ble_tx: &mpsc::Sender<BleOrchestratorInput>,
    listener: Option<&Arc<dyn MobileRuntimeListener>>,
    user_data_dir: Option<&Path>,
    now: EngineTime,
    faulted_flag: &Arc<AtomicBool>,
) {
    // P2-8: Mark engine thread faulted immediately so no new control/connect/start commands run.
    faulted_flag.store(true, Ordering::Release);
    tracing::error!(
        panic = panic_msg,
        "cyclekit-mobile engine panic caught; marking engine faulted, triggering safe 3-step release and WAL seal"
    );
    append_panic_jsonl(user_data_dir, panic_msg);

    // 1. Best-effort 3-step resistance release so the rider is never trapped in high ERG watts.
    let (rel_tx, rel_rx) = mpsc::channel();
    let ble_outcome = if ble_tx
        .send(BleOrchestratorInput::EmergencyRelease {
            budget_ms: DEFAULT_RELEASE_BRIDGE_TIMEOUT_MS,
            reply_tx: rel_tx,
        })
        .is_ok()
    {
        rel_rx
            .recv_timeout(Duration::from_millis(
                DEFAULT_RELEASE_BRIDGE_TIMEOUT_MS + 300,
            ))
            .ok()
    } else {
        None
    };

    let (release_attempted, release_confirmed, release_payload) = match ble_outcome {
        Some(o) => (
            o.release_attempted,
            o.release_confirmed,
            o.release_summary.as_ref().map(release_summary_to_json),
        ),
        None => (false, false, None),
    };

    // 2. Seal any active FIT WAL recording without panicking again.
    let _ = catch_unwind(AssertUnwindSafe(|| {
        engine.finalize_for_external_shutdown(
            now,
            release_attempted,
            release_confirmed,
            release_payload,
        );
    }));

    // 3. Report recoverable runtime error to host listener (also panic-isolated).
    if let Some(l) = listener {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            l.on_runtime_error("ENGINE_PANIC_RECOVERED".to_string(), panic_msg.to_string());
        }));
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use cyclekit_core::BleSafetyLimits;
    use cyclekit_core::protocols::ftms::{
        FTMS_CONTROL_POINT_UUID, FTMS_FEATURE_UUID, FTMS_INDOOR_BIKE_DATA_UUID, FTMS_SERVICE_UUID,
        FTMS_SUPPORTED_POWER_RANGE_UUID, FtmsControlOpCode,
    };
    use cyclekit_core::protocols::hr::{HR_MEASUREMENT_UUID, HR_SERVICE_UUID};
    use serde_json::{Value, json};

    use crate::ble_orchestrator::BleOrchestratorConfig;
    use crate::uniffi_api::{
        MobileBleIoError, MobileBleIoPort, MobileDiscoveredCharacteristic, MobileRuntimeListener,
        MobileSafetyLimits, CycleKitMobileError, CycleKitMobileSession,
    };
    use crate::MobileRuntimeOptions;

    fn sample_config_json() -> String {
        serde_json::to_string(&json!({
            "schemaVersion": 2,
            "session": { "startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5 },
            "telemetry": {
                "powerFreshnessSeconds": 2.5,
                "cadenceFreshnessSeconds": 2.5,
                "heartRateFreshnessSeconds": 5.0
            },
            "commands": { "responseTimeoutSeconds": 1.0, "rampUpdateIntervalSeconds": 1.0 },
            "devices": { "scanWindowSeconds": 15.0 },
            "diagnostics": { "dashboardEnabled": false },
            "safetyPolicies": {
                "enabled": [
                    "disable_automatic_control_retry",
                    "block_new_control_when_uncertain"
                ]
            }
        }))
        .unwrap()
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum IoCall {
        Connect(String),
        RequestMtu(String, u32),
        DiscoverServices(String),
        Read(String, String),
        Write(String, String, Vec<u8>, bool),
        Subscribe(String, String, bool),
        Disconnect(String),
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum WriteResponseMode {
        NormalAck,
        /// Simulates Android quirk where 0x2AD9 Indication arrives BEFORE onCharacteristicWrite.
        IndicationBeforeWriteCallback,
        /// Write succeeds, but trainer never sends 0x2AD9 Indication (for timeout isolation test).
        DropControlIndication {
            drop_opcode: u8,
        },
    }

    struct MockBlePort {
        session_slot: Mutex<Option<Arc<CycleKitMobileSession>>>,
        calls: Mutex<Vec<IoCall>>,
        ftms_cp_can_indicate: bool,
        write_mode: Mutex<WriteResponseMode>,
    }

    impl MockBlePort {
        fn new(ftms_cp_can_indicate: bool, write_mode: WriteResponseMode) -> Arc<Self> {
            Arc::new(Self {
                session_slot: Mutex::new(None),
                calls: Mutex::new(Vec::new()),
                ftms_cp_can_indicate,
                write_mode: Mutex::new(write_mode),
            })
        }

        fn bind_session(&self, session: Arc<CycleKitMobileSession>) {
            *self.session_slot.lock().unwrap() = Some(session);
        }

        fn session(&self) -> Option<Arc<CycleKitMobileSession>> {
            self.session_slot.lock().unwrap().clone()
        }

        fn recorded_calls(&self) -> Vec<IoCall> {
            self.calls.lock().unwrap().clone()
        }

        fn write_opcodes(&self) -> Vec<u8> {
            self.calls
                .lock()
                .unwrap()
                .iter()
                .filter_map(|c| match c {
                    IoCall::Write(_, uuid, payload, _)
                        if uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID) =>
                    {
                        payload.first().copied()
                    }
                    _ => None,
                })
                .collect()
        }
    }

    impl MobileBleIoPort for MockBlePort {
        fn start_scan(&self, _service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
            Ok(())
        }

        fn stop_scan(&self) -> Result<(), MobileBleIoError> {
            Ok(())
        }

        fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
            self.calls
                .lock()
                .unwrap()
                .push(IoCall::Connect(device_id.clone()));
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    session.on_connected(device_id);
                });
            }
            Ok(())
        }

        fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
            self.calls
                .lock()
                .unwrap()
                .push(IoCall::RequestMtu(device_id.clone(), mtu));
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    session.on_mtu_changed(device_id, mtu, true);
                });
            }
            Ok(())
        }

        fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
            self.calls
                .lock()
                .unwrap()
                .push(IoCall::DiscoverServices(device_id.clone()));
            let cp_can_indicate = self.ftms_cp_can_indicate;
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    let chars = if device_id.starts_with("hr-") {
                        vec![MobileDiscoveredCharacteristic {
                            service_uuid: HR_SERVICE_UUID.to_string(),
                            characteristic_uuid: HR_MEASUREMENT_UUID.to_string(),
                            can_read: false,
                            can_write: false,
                            can_write_without_response: false,
                            can_notify: true,
                            can_indicate: false,
                        }]
                    } else {
                        vec![
                            MobileDiscoveredCharacteristic {
                                service_uuid: FTMS_SERVICE_UUID.to_string(),
                                characteristic_uuid: FTMS_CONTROL_POINT_UUID.to_string(),
                                can_read: false,
                                can_write: true,
                                can_write_without_response: false,
                                can_notify: false,
                                can_indicate: cp_can_indicate,
                            },
                            MobileDiscoveredCharacteristic {
                                service_uuid: FTMS_SERVICE_UUID.to_string(),
                                characteristic_uuid: FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
                                can_read: false,
                                can_write: false,
                                can_write_without_response: false,
                                can_notify: true,
                                can_indicate: false,
                            },
                            MobileDiscoveredCharacteristic {
                                service_uuid: FTMS_SERVICE_UUID.to_string(),
                                characteristic_uuid: FTMS_FEATURE_UUID.to_string(),
                                can_read: true,
                                can_write: false,
                                can_write_without_response: false,
                                can_notify: false,
                                can_indicate: false,
                            },
                            MobileDiscoveredCharacteristic {
                                service_uuid: FTMS_SERVICE_UUID.to_string(),
                                characteristic_uuid: FTMS_SUPPORTED_POWER_RANGE_UUID.to_string(),
                                can_read: true,
                                can_write: false,
                                can_write_without_response: false,
                                can_notify: false,
                                can_indicate: false,
                            },
                        ]
                    };
                    session.on_services_discovered(device_id, chars);
                });
            }
            Ok(())
        }

        fn read_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
        ) -> Result<(), MobileBleIoError> {
            self.calls.lock().unwrap().push(IoCall::Read(
                device_id.clone(),
                characteristic_uuid.clone(),
            ));
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    let payload = if characteristic_uuid.eq_ignore_ascii_case(FTMS_FEATURE_UUID) {
                        // Machine features (cadence + power) + Target features (ERG bit 3 + SIM bit 13)
                        let mf: u32 = (1 << 1) | (1 << 14);
                        let tf: u32 = (1 << 3) | (1 << 13);
                        let mut bytes = Vec::with_capacity(8);
                        bytes.extend_from_slice(&mf.to_le_bytes());
                        bytes.extend_from_slice(&tf.to_le_bytes());
                        bytes
                    } else if characteristic_uuid
                        .eq_ignore_ascii_case(FTMS_SUPPORTED_POWER_RANGE_UUID)
                    {
                        // 0..=1500W, increment 1W
                        let mut bytes = Vec::with_capacity(6);
                        bytes.extend_from_slice(&0i16.to_le_bytes());
                        bytes.extend_from_slice(&1500i16.to_le_bytes());
                        bytes.extend_from_slice(&1u16.to_le_bytes());
                        bytes
                    } else {
                        Vec::new()
                    };
                    session.on_characteristic_read(
                        device_id,
                        characteristic_uuid,
                        payload,
                        true,
                        None,
                    );
                });
            }
            Ok(())
        }

        fn write_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
            payload: Vec<u8>,
            with_response: bool,
        ) -> Result<(), MobileBleIoError> {
            self.calls.lock().unwrap().push(IoCall::Write(
                device_id.clone(),
                characteristic_uuid.clone(),
                payload.clone(),
                with_response,
            ));
            let mode = *self.write_mode.lock().unwrap();
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    let opcode = payload.first().copied().unwrap_or(0);
                    let indication = vec![0x80, opcode, 0x01]; // ResponseCode, opcode, SUCCESS
                    match mode {
                        WriteResponseMode::NormalAck => {
                            session.on_characteristic_write(
                                device_id.clone(),
                                characteristic_uuid.clone(),
                                true,
                                None,
                            );
                            session.on_characteristic_changed(
                                device_id,
                                characteristic_uuid,
                                indication,
                            );
                        }
                        WriteResponseMode::IndicationBeforeWriteCallback => {
                            // Android out-of-order: 0x2AD9 Indication arrives BEFORE onCharacteristicWrite!
                            session.on_characteristic_changed(
                                device_id.clone(),
                                characteristic_uuid.clone(),
                                indication,
                            );
                            thread::sleep(Duration::from_millis(5));
                            session.on_characteristic_write(
                                device_id,
                                characteristic_uuid,
                                true,
                                None,
                            );
                        }
                        WriteResponseMode::DropControlIndication { drop_opcode } => {
                            session.on_characteristic_write(
                                device_id.clone(),
                                characteristic_uuid.clone(),
                                true,
                                None,
                            );
                            if opcode != drop_opcode {
                                session.on_characteristic_changed(
                                    device_id,
                                    characteristic_uuid,
                                    indication,
                                );
                            }
                        }
                    }
                });
            }
            Ok(())
        }

        fn subscribe_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
            use_indication: bool,
        ) -> Result<(), MobileBleIoError> {
            self.calls.lock().unwrap().push(IoCall::Subscribe(
                device_id.clone(),
                characteristic_uuid.clone(),
                use_indication,
            ));
            if let Some(session) = self.session() {
                thread::spawn(move || {
                    session.on_subscribe_result(device_id, characteristic_uuid, true, None);
                });
            }
            Ok(())
        }

        fn unsubscribe_characteristic(
            &self,
            _device_id: String,
            _characteristic_uuid: String,
        ) -> Result<(), MobileBleIoError> {
            Ok(())
        }

        fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
            self.calls
                .lock()
                .unwrap()
                .push(IoCall::Disconnect(device_id));
            Ok(())
        }
    }

    #[derive(Default)]
    struct RecordingListener {
        deltas: Mutex<Vec<String>>,
        errors: Mutex<Vec<(String, String)>>,
    }

    impl MobileRuntimeListener for RecordingListener {
        fn on_telemetry_delta_json(&self, delta_json: String) {
            self.deltas.lock().unwrap().push(delta_json);
        }

        fn on_runtime_error(&self, code: String, message: String) {
            self.errors.lock().unwrap().push((code, message));
        }
    }

    fn wait_until<F: Fn() -> bool>(timeout: Duration, predicate: F) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if predicate() {
                return true;
            }
            thread::sleep(Duration::from_millis(10));
        }
        predicate()
    }

    #[test]
    fn ftms_handshake_mtu_247_indicate_guard_and_erg_safety_limits() {
        // 1. Negative check: missing PROPERTY_INDICATE on 0x2AD9 MUST fail closed and disconnect.
        let bad_port = MockBlePort::new(false, WriteResponseMode::NormalAck);
        let bad_session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                bad_port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        bad_port.bind_session(Arc::clone(&bad_session));
        let err = bad_session
            .connect_ftms_trainer("ftms-bad".to_string(), Some("Bad Trainer".to_string()))
            .unwrap_err();
        assert!(
            matches!(err, CycleKitMobileError::InvalidCharacteristicCapability { .. }),
            "expected InvalidCharacteristicCapability, got {err:?}"
        );
        assert!(
            bad_port
                .recorded_calls()
                .contains(&IoCall::Disconnect("ftms-bad".to_string()))
        );
        let _ = bad_session.shutdown(500);

        // 2. Positive check: connect -> requestMtu(247) -> discover -> subscribe 0x2AD9(indication) & 0x2AD2(notify)
        //    -> ERG 251W rejected by BleSafetyLimits(250W) with ZERO writes -> ERG 220W confirmed!
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let opts = MobileRuntimeOptions::default().with_safety_limits(BleSafetyLimits {
            max_erg_watts: 250,
            ..BleSafetyLimits::default()
        });
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                opts,
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));

        let conn_json = session
            .connect_ftms_trainer("ftms-1".to_string(), Some("Magene T300".to_string()))
            .expect("FTMS connect should succeed");
        let conn: Value = serde_json::from_str(&conn_json).unwrap();
        assert_eq!(conn["negotiated_mtu"], 247);
        assert_eq!(conn["capabilities"]["erg"], true);

        let calls = port.recorded_calls();
        assert!(calls.contains(&IoCall::RequestMtu("ftms-1".to_string(), 247)));
        assert!(calls.contains(&IoCall::Subscribe(
            "ftms-1".to_string(),
            FTMS_CONTROL_POINT_UUID.to_string(),
            true
        )));
        assert!(calls.contains(&IoCall::Subscribe(
            "ftms-1".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            false
        )));

        // ERG 251W exceeds 250W safety cap -> rejected with ZERO GATT writes!
        let writes_before = port.write_opcodes().len();
        let cap_err = session
            .set_erg_target_watts(251)
            .expect_err("251W must be rejected by BleSafetyLimits");
        match cap_err {
            CycleKitMobileError::ControlBlocked { code, .. } => assert_eq!(code, "ERG_CAP_EXCEEDED"),
            other => panic!("expected ControlBlocked(ERG_CAP_EXCEEDED), got {other:?}"),
        }
        assert_eq!(port.write_opcodes().len(), writes_before);

        // ERG 220W succeeds (auto RequestControl 0x00 -> StartOrResume 0x07 -> SetTargetPower 0x05)
        let erg_json = session
            .set_erg_target_watts(220)
            .expect("220W ERG must succeed");
        let erg: Value = serde_json::from_str(&erg_json).unwrap();
        assert_eq!(erg["outcome"], "confirmed");
        assert_eq!(erg["target_watts"], 220);
        assert_eq!(
            port.write_opcodes(),
            vec![
                FtmsControlOpCode::RequestControl.as_u8(),
                FtmsControlOpCode::StartOrResume.as_u8(),
                FtmsControlOpCode::SetTargetPower.as_u8(),
            ]
        );

        let _ = session.shutdown(1_000);
    }

    #[test]
    fn ftms_out_of_order_indication_before_write_callback_settles_cleanly() {
        let port = MockBlePort::new(true, WriteResponseMode::IndicationBeforeWriteCallback);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));

        session
            .connect_ftms_trainer("ftms-ooo".to_string(), None)
            .unwrap();

        // First ERG triggers RequestControl -> StartOrResume -> SetTargetPower all under out-of-order callbacks!
        let r1: Value =
            serde_json::from_str(&session.set_erg_target_watts(180).unwrap()).unwrap();
        assert_eq!(r1["outcome"], "confirmed");

        // Second ERG immediately after confirms late write callbacks did NOT corrupt FIFO tracking!
        let r2: Value =
            serde_json::from_str(&session.set_erg_target_watts(210).unwrap()).unwrap();
        assert_eq!(r2["outcome"], "confirmed");

        let _ = session.shutdown(1_000);
    }

    #[test]
    fn control_timeout_isolation_and_no_deadlock_via_engine_command() {
        let port = MockBlePort::new(
            true,
            WriteResponseMode::DropControlIndication {
                drop_opcode: FtmsControlOpCode::SetTargetPower.as_u8(),
            },
        );
        let opts = MobileRuntimeOptions {
            tick_interval_ms: 20,
            control_bridge_timeout_ms: 1_500,
            release_bridge_timeout_ms: 800,
            ble: BleOrchestratorConfig {
                control_response_timeout_ms: 80,
                ..BleOrchestratorConfig::default()
            },
            ..MobileRuntimeOptions::default()
        };
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                opts,
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-to".to_string(), None)
            .unwrap();

        // Direct ERG call times out cleanly within ~80ms (well before 1.5s bridge timeout) with zero deadlock.
        let started = Instant::now();
        let settled: Value =
            serde_json::from_str(&session.set_erg_target_watts(200).unwrap()).unwrap();
        assert_eq!(settled["outcome"], "timed_out");
        assert!(
            started.elapsed() < Duration::from_millis(800),
            "control timeout must settle promptly without deadlocking"
        );

        // Quarantined opcode (0x05) is now blocked immediately with AMBIGUOUS_OPCODE_QUARANTINED.
        let err = session
            .set_erg_target_watts(190)
            .expect_err("quarantined opcode must be rejected");
        match err {
            CycleKitMobileError::ControlBlocked { code, .. } => {
                assert_eq!(code, "AMBIGUOUS_OPCODE_QUARANTINED");
            }
            other => panic!("expected AMBIGUOUS_OPCODE_QUARANTINED, got {other:?}"),
        }

        // Health & engine commands remain fully responsive after timeout!
        let health: Value = serde_json::from_str(&session.health_summary_json().unwrap()).unwrap();
        assert_eq!(health["ready"], true);

        let _ = session.shutdown(1_000);
    }

    #[test]
    fn three_step_graceful_resistance_release_completes_within_budget() {
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-rel".to_string(), None)
            .unwrap();
        session.set_erg_target_watts(240).unwrap();

        let started = Instant::now();
        let rel_json = session
            .release_trainer_control_graceful(3_800)
            .expect("graceful 3-step release should succeed");
        let elapsed = started.elapsed();
        assert!(elapsed < Duration::from_millis(2_500));

        let rel: Value = serde_json::from_str(&rel_json).unwrap();
        assert_eq!(rel["confirmation"], "confirmed");
        assert_eq!(rel["pruned_for_budget"], false);

        let opcodes = port.write_opcodes();
        // Tail of opcodes must contain Neutral (0x11), Stop (0x08), Reset (0x01) in exact order.
        let n = opcodes.len();
        assert!(n >= 3);
        assert_eq!(
            &opcodes[n - 3..],
            &[
                FtmsControlOpCode::SetIndoorBikeSimulationParameters.as_u8(),
                FtmsControlOpCode::StopOrPause.as_u8(),
                FtmsControlOpCode::Reset.as_u8(),
            ]
        );

        let _ = session.shutdown(1_000);
    }

    #[test]
    fn hr_readonly_sensor_decodes_and_ingests_into_engine_telemetry_with_zero_writes() {
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let listener = Arc::new(RecordingListener::default());
        let opts = MobileRuntimeOptions {
            tick_interval_ms: 20,
            ..MobileRuntimeOptions::default()
        };
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                Some(listener.clone()),
                opts,
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));

        let hr_conn: Value = serde_json::from_str(
            &session
                .connect_hr_sensor("hr-polar-1".to_string(), Some("Polar H10".to_string()))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(hr_conn["kind"], "heart_rate");

        // Zero GATT writes on HR read-only sensor!
        let has_any_write = port
            .recorded_calls()
            .iter()
            .any(|c| matches!(c, IoCall::Write(_, _, _, _)));
        assert!(!has_any_write, "HR sensor MUST perform zero GATT writes");

        // Feed 0x2A37 8-bit Heart Rate packet: flags=0x00, bpm=154
        session.on_characteristic_changed(
            "hr-polar-1".to_string(),
            HR_MEASUREMENT_UUID.to_string(),
            vec![0x00, 154],
        );

        let observed = wait_until(Duration::from_secs(2), || {
            session
                .poll_telemetry_delta_json()
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v["telemetry"]["heart_rate"]["value"].as_f64())
                .is_some_and(|bpm| (bpm - 154.0).abs() < 0.01)
        });
        assert!(observed, "HR 154 bpm should appear in engine TelemetryDelta");
        assert!(
            !listener.deltas.lock().unwrap().is_empty(),
            "listener should receive TelemetryDelta push frames"
        );
        assert!(session.tick_metrics_snapshot().sample_count > 0);

        let _ = session.shutdown(1_000);
    }

    #[test]
    fn engine_thread_catch_unwind_panic_triggers_release_reports_error_and_stays_unpoisoned() {
        let tmp = std::env::temp_dir().join(format!(
            "cyclekit-mobile-panic-test-{}",
            cyclekit_core::domain::new_uuid_v4()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let listener = Arc::new(RecordingListener::default());
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                Some(tmp.to_string_lossy().into_owned()),
                port.clone(),
                Some(listener.clone()),
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-panic".to_string(), None)
            .unwrap();
        session.set_erg_target_watts(200).unwrap();

        let err = session
            .trigger_engine_panic_for_test("simulated engine fault".to_string())
            .expect_err("panic hook must return InternalPanic");
        assert!(matches!(err, CycleKitMobileError::InternalPanic { .. }));

        // Verify 3-step release ran automatically upon panic recovery!
        let opcodes = port.write_opcodes();
        assert!(
            opcodes.contains(&FtmsControlOpCode::StopOrPause.as_u8()),
            "panic recovery MUST attempt FTMS Stop (0x08), opcodes={opcodes:?}"
        );

        // Verify listener received ENGINE_PANIC_RECOVERED error!
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(code, _)| code == "ENGINE_PANIC_RECOVERED"),
            "listener must receive ENGINE_PANIC_RECOVERED, got {errs:?}"
        );

        // Verify panic JSONL was persisted!
        let panic_log = tmp.join("logs").join("cyclekit-mobile-panic.jsonl");
        assert!(panic_log.is_file(), "panic JSONL log should be written");

        // Verify NO mutex poisoning: subsequent health, metrics, and shutdown work cleanly!
        let health: Value = serde_json::from_str(&session.health_summary_json().unwrap()).unwrap();
        assert_eq!(health["ready"], true);
        let _ = session.tick_metrics_snapshot();
        let _ = session.shutdown(1_000).unwrap();

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn startup_recovers_pending_wal_recordings_into_fit_and_ready_marker() {
        let tmp = std::env::temp_dir().join(format!(
            "cyclekit-mobile-wal-recovery-{}",
            cyclekit_core::domain::new_uuid_v4()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let activity_id = cyclekit_core::domain::new_uuid_v4();
        let mut workout_meta = serde_json::Map::new();
        workout_meta.insert("id".to_string(), json!("erg-mobile"));
        workout_meta.insert("title".to_string(), json!("Mobile SIGKILL Recovery"));
        let mut recorder = cyclekit_core::fit::recorder::FitActivityRecorder::new(
            cyclekit_core::fit::recorder::FitRecorderConfig::new(
                activity_id.clone(),
                "guest",
                Some(tmp.clone()),
                workout_meta,
                "2026-12-19T12:00:00+00:00",
            ),
        )
        .unwrap();
        let tele = cyclekit_core::fit::recorder::FitTelemetryInput {
            power_watts: Some(215.0),
            cadence_rpm: Some(90.0),
            heart_rate_bpm: Some(148.0),
            speed_kmh: Some(32.5),
            ..Default::default()
        };
        recorder.on_motion_started(1.0, 1_797_681_600.0, 0, &tele);
        recorder.on_running_tick(2.0, &tele);
        assert!(recorder.flush_wal("2026-12-19T12:00:02+00:00"));
        let wal_path = recorder.wal_path().unwrap();
        let fit_path = recorder.fit_path().unwrap();
        let ready_path = recorder.ready_marker_path().unwrap();
        assert!(wal_path.is_file(), "unfinalized WAL should exist on disk");
        drop(recorder);

        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = CycleKitMobileSession::start(
            sample_config_json(),
            Some(tmp.to_string_lossy().into_owned()),
            port,
            None,
        )
        .expect("CycleKitMobileSession::start should recover pending WAL");

        assert!(fit_path.is_file(), "recovered .fit file must exist");
        assert!(
            ready_path.is_file(),
            "recovered .fit.ready marker must exist"
        );
        assert!(
            !wal_path.exists(),
            "recovered .recording.ndjson must be cleaned up"
        );

        let shutdown_json = session.shutdown(1_000).unwrap();
        let shutdown: Value = serde_json::from_str(&shutdown_json).unwrap();
        // Idle shutdown with no trainer connected must honestly report safe: false.
        assert_eq!(shutdown["safe"], false);

        // Post-shutdown calls must fail with RuntimeStopped.
        assert!(matches!(
            session.health_summary_json(),
            Err(CycleKitMobileError::RuntimeStopped { .. })
        ));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn engine_activity_drives_channel_ble_control_executor_end_to_end_without_deadlock() {
        let tmp = std::env::temp_dir().join(format!(
            "cyclekit-mobile-e2e-activity-{}",
            cyclekit_core::domain::new_uuid_v4()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let opts = MobileRuntimeOptions {
            tick_interval_ms: 20,
            ..MobileRuntimeOptions::default()
        };
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                Some(tmp.to_string_lossy().into_owned()),
                port.clone(),
                None,
                opts,
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-e2e".to_string(), Some("ThinkRider X2".to_string()))
            .unwrap();

        let create_params = json!({
            "owner_scope": "guest",
            "workout": {
                "id": "mobile-erg-smoke",
                "name": "Mobile ERG Smoke",
                "steps": [
                    {
                        "id": "step-1",
                        "label": "Steady",
                        "mode_preset": "erg",
                        "duration_seconds": 300,
                        "target_watts": 195
                    }
                ]
            }
        });
        session
            .dispatch_command_json(
                "activity.create".to_string(),
                create_params.to_string(),
                Some("req-create".to_string()),
            )
            .expect("activity.create should succeed");

        session
            .dispatch_command_json(
                "activity.start".to_string(),
                "{}".to_string(),
                Some("req-start".to_string()),
            )
            .expect("activity.start should succeed");

        // Feed FTMS 0x2AD2 Indoor Bike Data with power=195W + cadence=88rpm (triggers WAITING_FOR_MOTION -> RUNNING
        // and synchronous ChannelBleControlExecutor ERG write on the engine thread without deadlocking!).
        // Flags: 0x0044 -> bit 2 (Instantaneous Cadence, 0.5 rpm) + bit 6 (Instantaneous Power, sint16) + bit 0=0 (Speed present)
        let mut ibd = Vec::new();
        ibd.extend_from_slice(&0x0044u16.to_le_bytes());
        ibd.extend_from_slice(&3000u16.to_le_bytes()); // 30.00 km/h
        ibd.extend_from_slice(&176u16.to_le_bytes()); // 88.0 rpm
        ibd.extend_from_slice(&195i16.to_le_bytes()); // 195 W
        session.on_characteristic_changed(
            "ftms-e2e".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            ibd,
        );

        let erg_sent = wait_until(Duration::from_secs(2), || {
            port.write_opcodes()
                .contains(&FtmsControlOpCode::SetTargetPower.as_u8())
        });
        assert!(
            erg_sent,
            "engine thread should synchronously dispatch FTMS SetTargetPower via ChannelBleControlExecutor; opcodes={:?}",
            port.write_opcodes()
        );

        // End activity: CycleKitCoreEngine synchronously triggers 3-step release via ChannelBleControlExecutor!
        session
            .dispatch_command_json(
                "activity.end".to_string(),
                json!({"reason": "user_end"}).to_string(),
                Some("req-end".to_string()),
            )
            .expect("activity.end should succeed");

        let opcodes = port.write_opcodes();
        assert!(
            opcodes.contains(&FtmsControlOpCode::StopOrPause.as_u8()),
            "activity.end should execute FTMS Stop (0x08), opcodes={opcodes:?}"
        );

        let _ = session.shutdown(1_000);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn unexpected_uniffi_callback_error_maps_to_gatt_failed() {
        let unexpected = uniffi::UnexpectedUniFFICallbackError::new("Kotlin SecurityException");
        let mapped: MobileBleIoError = unexpected.into();
        match mapped {
            MobileBleIoError::GattFailed {
                status_code,
                detail,
            } => {
                assert_eq!(status_code, -1);
                assert!(
                    detail.contains("Kotlin SecurityException"),
                    "unexpected detail: {detail}"
                );
            }
            other => panic!("expected GattFailed, got {other:?}"),
        }
    }

    #[test]
    fn ble_orchestrator_panic_triggers_stop_fallback_and_reports_runtime_error() {
        struct PanickingWritePort {
            inner: Arc<MockBlePort>,
            panic_on_erg: std::sync::atomic::AtomicBool,
            stop_fallback_seen: std::sync::atomic::AtomicBool,
        }

        impl MobileBleIoPort for PanickingWritePort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                if payload.first().copied() == Some(FtmsControlOpCode::SetTargetPower.as_u8())
                    && self
                        .panic_on_erg
                        .swap(false, std::sync::atomic::Ordering::AcqRel)
                {
                    panic!("simulated unguarded BLE port panic");
                }
                if characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                    && payload == vec![FtmsControlOpCode::StopOrPause.as_u8(), 0x01]
                {
                    self.stop_fallback_seen
                        .store(true, std::sync::atomic::Ordering::Release);
                }
                self.inner.write_characteristic(
                    device_id,
                    characteristic_uuid,
                    payload,
                    with_response,
                )
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let port = Arc::new(PanickingWritePort {
            inner: Arc::clone(&inner),
            panic_on_erg: std::sync::atomic::AtomicBool::new(true),
            stop_fallback_seen: std::sync::atomic::AtomicBool::new(false),
        });
        let listener = Arc::new(RecordingListener::default());
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                Some(listener.clone()),
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-ble-panic".to_string(), None)
            .unwrap();

        let err = session
            .set_erg_target_watts(180)
            .expect_err("panicking BLE port must settle in-flight control as InternalPanic");
        assert!(
            matches!(err, CycleKitMobileError::InternalPanic { .. }),
            "expected InternalPanic, got {err:?}"
        );
        assert!(
            port.stop_fallback_seen
                .load(std::sync::atomic::Ordering::Acquire),
            "BLE panic recovery must issue best-effort FTMS Stop [0x08, 0x01]"
        );

        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(code, _)| code == "BLE_ORCHESTRATOR_PANIC"),
            "listener must receive BLE_ORCHESTRATOR_PANIC, got {errs:?}"
        );

        let _ = session.shutdown(500);
    }

    #[test]
    fn disconnect_cleans_zombie_active_control_so_reconnect_erg_succeeds() {
        struct DropWriteCallbackPort {
            inner: Arc<MockBlePort>,
            drop_next_erg_write_cb: std::sync::atomic::AtomicBool,
        }

        impl MobileBleIoPort for DropWriteCallbackPort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                if payload.first().copied() == Some(FtmsControlOpCode::SetTargetPower.as_u8())
                    && self
                        .drop_next_erg_write_cb
                        .swap(false, std::sync::atomic::Ordering::AcqRel)
                {
                    // Simulate Android GATT write whose callback never arrives (zombie active_control).
                    return Ok(());
                }
                self.inner.write_characteristic(
                    device_id,
                    characteristic_uuid,
                    payload,
                    with_response,
                )
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let port = Arc::new(DropWriteCallbackPort {
            inner: Arc::clone(&inner),
            drop_next_erg_write_cb: std::sync::atomic::AtomicBool::new(true),
        });
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-zombie".to_string(), None)
            .unwrap();

        let s_bg = Arc::clone(&session);
        let erg_handle = thread::spawn(move || s_bg.set_erg_target_watts(190));

        // Give the ERG write a moment to enter active_control, then simulate disconnect.
        thread::sleep(Duration::from_millis(80));
        session.on_disconnected("ftms-zombie".to_string(), 8);

        let first_res = erg_handle.join().unwrap();
        assert!(
            matches!(
                first_res,
                Err(CycleKitMobileError::BleIo { ref code, .. }) if code == "BLE_DISCONNECTED"
            ) || first_res.as_ref().is_ok_and(|json_str| json_str.contains("disconnected")),
            "in-flight ERG must settle on disconnect instead of hanging, got {first_res:?}"
        );

        // Reconnect and send a new ERG command: MUST NOT fail with CONTROL_COMMAND_IN_FLIGHT!
        session
            .connect_ftms_trainer("ftms-zombie".to_string(), None)
            .unwrap();
        let second_json = session
            .set_erg_target_watts(210)
            .expect("ERG after reconnect must succeed without CONTROL_COMMAND_IN_FLIGHT");
        let parsed: Value = serde_json::from_str(&second_json).unwrap();
        assert_eq!(parsed["outcome"], "confirmed");
        assert_eq!(parsed["target_watts"], 210);

        let _ = session.shutdown(500);
    }

    #[test]
    fn production_config_json_starts_with_validated_safety_limits_and_rejects_invalid() {
        let config_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("config")
            .join("cyclekit-runtime.json");
        let prod_config = std::fs::read_to_string(&config_path)
            .expect("config/cyclekit-runtime.json must exist in repository");

        // 1. RuntimeConfig::from_json_bytes must accept production config.
        cyclekit_core::config::RuntimeConfig::from_json_bytes(prod_config.as_bytes())
            .expect("production config/cyclekit-runtime.json must parse cleanly");

        // 2. CycleKitMobileSession::start_with_limits accepts production config + 400W M0 cap.
        let limits = MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        };
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = CycleKitMobileSession::start_with_limits(
            prod_config.clone(),
            None,
            limits,
            port.clone(),
            None,
        )
        .expect("start_with_limits must succeed on production config/cyclekit-runtime.json");
        assert_eq!(session.safety_limits(), limits);
        let _ = session.shutdown(500);

        // 3. Simplified invalid JSON (like legacy {"mode":"mobile_m0"}) MUST fail closed with InvalidConfig.
        let bad_cfg_err = CycleKitMobileSession::start_with_limits(
            r#"{"mode":"mobile_m0"}"#.to_string(),
            None,
            limits,
            port.clone(),
            None,
        )
        .err()
        .expect("simplified config JSON must be rejected");
        assert!(
            matches!(bad_cfg_err, CycleKitMobileError::InvalidConfig { .. }),
            "expected InvalidConfig, got {bad_cfg_err:?}"
        );

        // 4. Out-of-bounds MobileSafetyLimits MUST fail closed with InvalidConfig.
        for bad_limits in [
            MobileSafetyLimits {
                max_erg_watts: 0,
                min_sim_grade_percent: -10.0,
                max_sim_grade_percent: 20.0,
            },
            MobileSafetyLimits {
                max_erg_watts: 2001,
                min_sim_grade_percent: -10.0,
                max_sim_grade_percent: 20.0,
            },
            MobileSafetyLimits {
                max_erg_watts: 400,
                min_sim_grade_percent: 15.0,
                max_sim_grade_percent: 10.0,
            },
            MobileSafetyLimits {
                max_erg_watts: 400,
                min_sim_grade_percent: f64::NAN,
                max_sim_grade_percent: 20.0,
            },
            MobileSafetyLimits {
                max_erg_watts: 400,
                min_sim_grade_percent: -15.0,
                max_sim_grade_percent: 20.0,
            },
            MobileSafetyLimits {
                max_erg_watts: 400,
                min_sim_grade_percent: -10.0,
                max_sim_grade_percent: 25.0,
            },
        ] {
            let err = CycleKitMobileSession::start_with_limits(
                prod_config.clone(),
                None,
                bad_limits,
                port.clone(),
                None,
            )
            .err()
            .expect("out-of-bounds safety limits must fail closed");
            assert!(
                matches!(err, CycleKitMobileError::InvalidConfig { .. }),
                "expected InvalidConfig for {bad_limits:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn trainer_min_power_above_safety_cap_fails_closed_with_zero_writes() {
        struct HighMinPowerPort {
            inner: Arc<MockBlePort>,
        }

        impl MobileBleIoPort for HighMinPowerPort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                if characteristic_uuid.eq_ignore_ascii_case(FTMS_SUPPORTED_POWER_RANGE_UUID) {
                    // Advertise min=500W, max=1000W, inc=10W (exceeds 400W safety cap!).
                    let mut payload = Vec::with_capacity(6);
                    payload.extend_from_slice(&500i16.to_le_bytes());
                    payload.extend_from_slice(&1000i16.to_le_bytes());
                    payload.extend_from_slice(&10u16.to_le_bytes());
                    if let Some(s) = self.inner.session_slot.lock().unwrap().clone() {
                        s.on_characteristic_read(
                            device_id,
                            characteristic_uuid,
                            payload,
                            true,
                            None,
                        );
                    }
                    return Ok(());
                }
                self.inner
                    .read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner.write_characteristic(
                    device_id,
                    characteristic_uuid,
                    payload,
                    with_response,
                )
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let port = Arc::new(HighMinPowerPort {
            inner: Arc::clone(&inner),
        });
        let limits = MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        };
        let session = Arc::new(
            CycleKitMobileSession::start_with_limits(
                sample_config_json(),
                None,
                limits,
                port.clone(),
                None,
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-high-min".to_string(), None)
            .unwrap();

        let err = session
            .set_erg_target_watts(300)
            .expect_err("trainer min_power (500W) > max_erg_watts (400W) MUST fail closed");
        assert!(
            matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "ERG_CAP_EXCEEDED"),
            "expected ERG_CAP_EXCEEDED, got {err:?}"
        );
        assert!(
            inner.write_opcodes().is_empty(),
            "zero GATT writes permitted when trainer_min_power > max_erg_watts"
        );

        let _ = session.shutdown(500);
    }

    #[test]
    fn set_sim_and_set_manual_validate_bounds_and_finiteness_fail_closed() {
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-sim-manual".to_string(), None)
            .unwrap();

        let send_ctrl = |op: crate::ble_orchestrator::MobileBleControlOp| {
            let (tx, rx) = std::sync::mpsc::channel();
            session
                .inner
                .ble_tx
                .send(crate::ble_orchestrator::BleOrchestratorInput::ControlCommand {
                    op,
                    reply_tx: tx,
                })
                .unwrap();
            rx.recv_timeout(Duration::from_secs(2)).unwrap()
        };

        for bad_sim in [
            crate::ble_orchestrator::MobileBleControlOp::SetSim {
                wind_mps: f64::NAN,
                grade_percent: 2.0,
                crr: 0.004,
                cw: 0.51,
                control_epoch: None,
            },
            crate::ble_orchestrator::MobileBleControlOp::SetSim {
                wind_mps: 50.0,
                grade_percent: 2.0,
                crr: 0.004,
                cw: 0.51,
                control_epoch: None,
            },
            crate::ble_orchestrator::MobileBleControlOp::SetSim {
                wind_mps: 0.0,
                grade_percent: 2.0,
                crr: -0.001,
                cw: 0.51,
                control_epoch: None,
            },
            crate::ble_orchestrator::MobileBleControlOp::SetSim {
                wind_mps: 0.0,
                grade_percent: 2.0,
                crr: 0.004,
                cw: f64::INFINITY,
                control_epoch: None,
            },
        ] {
            let err = send_ctrl(bad_sim).expect_err("invalid SIM params must fail closed");
            assert!(
                matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "INVALID_SIM_PARAMS"),
                "expected INVALID_SIM_PARAMS, got {err:?}"
            );
        }

        for bad_manual in [-1, 1001, i32::MAX] {
            let err = send_ctrl(crate::ble_orchestrator::MobileBleControlOp::SetManual {
                level: bad_manual,
                control_epoch: None,
            })
            .expect_err("invalid manual level must fail closed");
            assert!(
                matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "INVALID_MANUAL_LEVEL"),
                "expected INVALID_MANUAL_LEVEL, got {err:?}"
            );
        }

        assert!(
            port.write_opcodes().is_empty(),
            "zero GATT writes permitted for invalid SIM/Manual parameters"
        );

        let _ = session.shutdown(500);
    }

    #[test]
    fn connection_generation_sync_preserves_telemetry_across_reconnect() {
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let opts = MobileRuntimeOptions {
            tick_interval_ms: 20,
            ..MobileRuntimeOptions::default()
        };
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                opts,
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));

        // Connect #1 -> disconnect -> Connect #2 (engine advances connection_generation).
        let c1: Value = serde_json::from_str(
            &session
                .connect_ftms_trainer("ftms-gen".to_string(), None)
                .unwrap(),
        )
        .unwrap();
        let gen1 = c1["connection_generation"].as_u64().unwrap();
        session.on_disconnected("ftms-gen".to_string(), 19);
        thread::sleep(Duration::from_millis(50));

        let c2: Value = serde_json::from_str(
            &session
                .connect_ftms_trainer("ftms-gen".to_string(), None)
                .unwrap(),
        )
        .unwrap();
        let gen2 = c2["connection_generation"].as_u64().unwrap();
        assert!(
            gen2 > gen1,
            "engine generation should advance across reconnect ({gen1} -> {gen2})"
        );

        session
            .connect_hr_sensor("hr-gen".to_string(), None)
            .unwrap();

        // Emit FTMS Indoor Bike Data (power=245W, cadence=92rpm, speed=34.0km/h) + HR=162bpm.
        let mut ibd = Vec::new();
        ibd.extend_from_slice(&0x0044u16.to_le_bytes());
        ibd.extend_from_slice(&3400u16.to_le_bytes()); // 34.00 km/h
        ibd.extend_from_slice(&184u16.to_le_bytes()); // 92.0 rpm
        ibd.extend_from_slice(&245i16.to_le_bytes()); // 245 W
        session.on_characteristic_changed(
            "ftms-gen".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            ibd,
        );
        session.on_characteristic_changed(
            "hr-gen".to_string(),
            HR_MEASUREMENT_UUID.to_string(),
            vec![0x00, 162],
        );

        let observed = wait_until(Duration::from_secs(2), || {
            let Some(raw) = session.poll_telemetry_delta_json().ok().flatten() else {
                return false;
            };
            let Ok(v) = serde_json::from_str::<Value>(&raw) else {
                return false;
            };
            let p = v["telemetry"]["power"]["value"].as_f64().unwrap_or(0.0);
            let c = v["telemetry"]["cadence"]["value"].as_f64().unwrap_or(0.0);
            let hr = v["telemetry"]["heart_rate"]["value"]
                .as_f64()
                .unwrap_or(0.0);
            (p - 245.0).abs() < 0.01 && (c - 92.0).abs() < 0.01 && (hr - 162.0).abs() < 0.01
        });
        assert!(
            observed,
            "TelemetryDelta JSON must contain non-zero power=245, cadence=92, heart_rate=162 after reconnect generation sync"
        );

        let _ = session.shutdown(500);
    }

    #[test]
    fn faulted_engine_rejects_new_control_and_connect_but_allows_release_and_queries() {
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-fault".to_string(), None)
            .unwrap();

        let err = session
            .trigger_engine_panic_for_test("forced fault".to_string())
            .expect_err("panic hook must return InternalPanic");
        assert!(matches!(err, CycleKitMobileError::InternalPanic { .. }));

        // New control, connect, and dispatch commands MUST be rejected with InvalidState.
        assert!(matches!(
            session.set_erg_target_watts(150),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.connect_ftms_trainer("ftms-new".to_string(), None),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.connect_hr_sensor("hr-new".to_string(), None),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.dispatch_command_json("activity.start".to_string(), "{}".to_string(), None),
            Err(CycleKitMobileError::InvalidState { .. })
        ));

        // Release, read-only queries, and shutdown MUST remain available!
        assert!(session.release_trainer_control_graceful(1_000).is_ok());
        assert!(session.health_summary_json().is_ok());
        let _ = session.tick_metrics_snapshot();
        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn stale_erg_epoch_rejected_after_release_with_zero_writes() {
        // Part A: Entry fence (#1) + BLE orchestrator queue fence (#2) + synced epoch recovery.
        let port = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        port.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-epoch".to_string(), None)
            .unwrap();

        assert_eq!(session.current_control_epoch(), 1);
        assert_eq!(session.advance_control_epoch(2), 2);
        // Monotonic: advancing with a smaller value must never move backwards.
        assert_eq!(session.advance_control_epoch(1), 2);

        // release_trainer_control_graceful atomically bumps min_control_epoch (2 -> 3).
        session.release_trainer_control_graceful(1_000).unwrap();
        assert_eq!(session.current_control_epoch(), 3);

        let writes_before_stale = port.write_opcodes().len();

        // Interception Point #1 (entry before ble_tx): stale epochs 1 and 2 rejected with 0 writes.
        for stale_epoch in [1u64, 2u64] {
            let err = session
                .set_erg_target_watts_guarded(220, stale_epoch)
                .expect_err("stale epoch must be rejected after release");
            assert!(
                matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
                "expected ControlBlocked(STALE_AFTER_RELEASE), got {err:?}"
            );
        }
        assert_eq!(
            port.write_opcodes().len(),
            writes_before_stale,
            "zero 0x2AD9 GATT writes permitted for stale epoch at entry fence"
        );

        // Interception Point #2 (inside BleOrchestratorState::handle_control_command):
        // even if a stale SetErg was already enqueued onto ble_tx before release, 0 GATT writes occur.
        let (tx, rx) = std::sync::mpsc::channel();
        session
            .inner
            .ble_tx
            .send(crate::ble_orchestrator::BleOrchestratorInput::ControlCommand {
                op: crate::ble_orchestrator::MobileBleControlOp::SetErg {
                    watts: 220,
                    control_epoch: Some(2),
                },
                reply_tx: tx,
            })
            .unwrap();
        let queued_err = rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .expect_err("stale queued SetErg must be rejected by orchestrator fence");
        assert!(
            matches!(queued_err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
            "expected ControlBlocked(STALE_AFTER_RELEASE), got {queued_err:?}"
        );
        assert_eq!(
            port.write_opcodes().len(),
            writes_before_stale,
            "zero 0x2AD9 GATT writes permitted for stale epoch at orchestrator fence"
        );

        // Syncing to current_control_epoch() succeeds and emits SetTargetPower (0x05).
        let synced_epoch = session.current_control_epoch();
        let res_json = session
            .set_erg_target_watts_guarded(185, synced_epoch)
            .expect("ERG with synced control_epoch must succeed");
        let res_val: Value = serde_json::from_str(&res_json).unwrap();
        assert_eq!(res_val["target_watts"], 185);
        assert!(
            port.write_opcodes()[writes_before_stale..]
                .contains(&FtmsControlOpCode::SetTargetPower.as_u8()),
            "synced ERG must write 0x05 SetTargetPower"
        );

        let _ = session.shutdown(500);

        // Part B: Interception Point #3 (multi-step auto-acquire continuation 0x00 -> 0x07 -> 0x05).
        // Advance epoch mid-flight when 0x00 RequestControl is written so 0x07/0x05 are NEVER written!
        struct MidFlightEpochBumpPort {
            inner: Arc<MockBlePort>,
            session: Mutex<Option<Arc<CycleKitMobileSession>>>,
            bumped: std::sync::atomic::AtomicBool,
        }

        impl MobileBleIoPort for MidFlightEpochBumpPort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                if payload.first().copied() == Some(FtmsControlOpCode::RequestControl.as_u8())
                    && !self.bumped.swap(true, std::sync::atomic::Ordering::SeqCst)
                    && let Some(sess) = self.session.lock().unwrap().as_ref().cloned()
                {
                    let cur = sess.current_control_epoch();
                    sess.advance_control_epoch(cur + 1);
                }
                self.inner.write_characteristic(
                    device_id,
                    characteristic_uuid,
                    payload,
                    with_response,
                )
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner2 = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let port2 = Arc::new(MidFlightEpochBumpPort {
            inner: Arc::clone(&inner2),
            session: Mutex::new(None),
            bumped: std::sync::atomic::AtomicBool::new(false),
        });
        let session2 = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port2.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner2.bind_session(Arc::clone(&session2));
        *port2.session.lock().unwrap() = Some(Arc::clone(&session2));
        session2
            .connect_ftms_trainer("ftms-epoch-mid".to_string(), None)
            .unwrap();

        let initial_epoch = session2.current_control_epoch();
        let mid_err = session2
            .set_erg_target_watts_guarded(210, initial_epoch)
            .expect_err("mid-flight epoch bump during 0x00 RequestControl must abort continuation");
        assert!(
            matches!(mid_err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
            "expected ControlBlocked(STALE_AFTER_RELEASE), got {mid_err:?}"
        );
        assert_eq!(
            inner2.write_opcodes(),
            vec![FtmsControlOpCode::RequestControl.as_u8()],
            "after mid-flight epoch advance, ZERO 0x07 StartOrResume or 0x05 SetTargetPower writes are permitted"
        );

        let _ = session2.shutdown(500);
    }

    #[test]
    fn ble_orchestrator_panic_autonomously_sets_faulted_and_blocks_new_erg() {
        struct PanickingErgPort {
            inner: Arc<MockBlePort>,
            panic_on_erg: std::sync::atomic::AtomicBool,
            stop_fallback_seen: std::sync::atomic::AtomicBool,
        }

        impl MobileBleIoPort for PanickingErgPort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                if payload.first().copied() == Some(FtmsControlOpCode::SetTargetPower.as_u8())
                    && self
                        .panic_on_erg
                        .swap(false, std::sync::atomic::Ordering::SeqCst)
                {
                    panic!("simulated BLE orchestrator panic for autonomous fail-closed test");
                }
                if characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                    && payload == vec![FtmsControlOpCode::StopOrPause.as_u8(), 0x01]
                {
                    self.stop_fallback_seen
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
                self.inner.write_characteristic(
                    device_id,
                    characteristic_uuid,
                    payload,
                    with_response,
                )
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let port = Arc::new(PanickingErgPort {
            inner: Arc::clone(&inner),
            panic_on_erg: std::sync::atomic::AtomicBool::new(true),
            stop_fallback_seen: std::sync::atomic::AtomicBool::new(false),
        });
        let listener = Arc::new(RecordingListener::default());
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                Some(listener.clone()),
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-ble-failclosed".to_string(), None)
            .unwrap();

        let epoch = session.current_control_epoch();
        let panic_err = session
            .set_erg_target_watts_guarded(180, epoch)
            .expect_err("panicking BLE write must settle as InternalPanic");
        assert!(
            matches!(panic_err, CycleKitMobileError::InternalPanic { .. }),
            "expected InternalPanic, got {panic_err:?}"
        );
        assert!(
            port.stop_fallback_seen
                .load(std::sync::atomic::Ordering::SeqCst),
            "BLE panic recovery must issue best-effort FTMS Stop [0x08, 0x01]"
        );
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(code, _)| code == "BLE_ORCHESTRATOR_PANIC"),
            "listener must receive BLE_ORCHESTRATOR_PANIC, got {errs:?}"
        );

        // Even WITHOUT host calling disconnect / on_disconnected, Rust MUST autonomously
        // fail-closed and reject all new ERG / connect / dispatch calls with ZERO GATT writes!
        let writes_after_panic = inner.write_opcodes().len();

        assert!(matches!(
            session.set_erg_target_watts_guarded(200, session.current_control_epoch()),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.set_erg_target_watts(200),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.connect_ftms_trainer("ftms-new".to_string(), None),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert!(matches!(
            session.dispatch_command_json("activity.start".to_string(), "{}".to_string(), None),
            Err(CycleKitMobileError::InvalidState { .. })
        ));
        assert_eq!(
            inner.write_opcodes().len(),
            writes_after_panic,
            "zero additional GATT writes permitted after BLE orchestrator panic fail-closed"
        );

        // Read-only queries and shutdown remain available.
        assert!(session.health_summary_json().is_ok());
        assert!(session.shutdown(500).is_ok());
    }

    // -----------------------------------------------------------------------
    // M1 Track 1 Tests: Multi-protocol (FE-C), Aux sensors (CPS/CSC),
    // 4 Mobile Safety Capabilities (DIS quirk, 0x2ADA loss, 7s zombie, controllable switch),
    // Dynamic ERG cap, Snapshot/WAL recovery, and Bounded Auto-Reconnect (#11)
    // -----------------------------------------------------------------------

    struct M1MockBlePort {
        session_slot: Mutex<Option<Arc<CycleKitMobileSession>>>,
        writes: Mutex<Vec<(String, String, Vec<u8>)>>,
        write_flags: Mutex<Vec<(String, bool)>>,
        subscribes: Mutex<Vec<(String, String, bool)>>,
        connects: Mutex<Vec<String>>,
        disconnects: Mutex<Vec<String>>,
        dis_manufacturer: Option<Vec<u8>>,
        dis_model: Option<Vec<u8>>,
        dis_firmware: Option<Vec<u8>>,
        dis_read_fails: bool,
        fec_rx_write_no_response_only: AtomicBool,
        auto_ack_subscribes: AtomicBool,
    }

    impl M1MockBlePort {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                session_slot: Mutex::new(None),
                writes: Mutex::new(Vec::new()),
                write_flags: Mutex::new(Vec::new()),
                subscribes: Mutex::new(Vec::new()),
                connects: Mutex::new(Vec::new()),
                disconnects: Mutex::new(Vec::new()),
                dis_manufacturer: Some(b"Wahoo Fitness\0".to_vec()),
                dis_model: Some(b"KICKR CORE".to_vec()),
                dis_firmware: Some(b"1.5.36".to_vec()),
                dis_read_fails: false,
                fec_rx_write_no_response_only: AtomicBool::new(false),
                auto_ack_subscribes: AtomicBool::new(true),
            })
        }

        fn bind_session(&self, session: Arc<CycleKitMobileSession>) {
            *self.session_slot.lock().unwrap() = Some(session);
        }

        fn session(&self) -> Option<Arc<CycleKitMobileSession>> {
            self.session_slot.lock().unwrap().clone()
        }
    }

    impl MobileBleIoPort for M1MockBlePort {
        fn start_scan(&self, _service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
            Ok(())
        }
        fn stop_scan(&self) -> Result<(), MobileBleIoError> {
            Ok(())
        }
        fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
            self.connects.lock().unwrap().push(device_id.clone());
            if let Some(s) = self.session() {
                s.on_connected(device_id);
            }
            Ok(())
        }
        fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
            if let Some(s) = self.session() {
                s.on_mtu_changed(device_id, mtu, true);
            }
            Ok(())
        }
        fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
            use cyclekit_core::protocols::cps::{CPS_FEATURE_UUID, CPS_MEASUREMENT_UUID, CPS_SERVICE_UUID};
            use cyclekit_core::protocols::csc::{CSC_FEATURE_UUID, CSC_MEASUREMENT_UUID, CSC_SERVICE_UUID};
            use cyclekit_core::protocols::fec::{FEC_RX_UUID, FEC_SERVICE_UUID, FEC_TX_UUID};
            use cyclekit_core::protocols::ftms::FTMS_STATUS_UUID;
            use crate::quirk_registry::{
                DIS_FIRMWARE_REVISION_UUID, DIS_MANUFACTURER_NAME_UUID, DIS_MODEL_NUMBER_UUID,
                DIS_SERVICE_UUID,
            };

            let chars = if device_id.starts_with("fec-") {
                vec![
                    MobileDiscoveredCharacteristic {
                        service_uuid: FEC_SERVICE_UUID.to_string(),
                        characteristic_uuid: FEC_TX_UUID.to_string(),
                        can_read: false,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: true,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: FEC_SERVICE_UUID.to_string(),
                        characteristic_uuid: FEC_RX_UUID.to_string(),
                        can_read: false,
                        can_write: !self.fec_rx_write_no_response_only.load(Ordering::SeqCst),
                        can_write_without_response: true,
                        can_notify: false,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: DIS_SERVICE_UUID.to_string(),
                        characteristic_uuid: DIS_MANUFACTURER_NAME_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                ]
            } else if device_id.starts_with("cps-") {
                vec![
                    MobileDiscoveredCharacteristic {
                        service_uuid: CPS_SERVICE_UUID.to_string(),
                        characteristic_uuid: CPS_MEASUREMENT_UUID.to_string(),
                        can_read: false,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: true,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: CPS_SERVICE_UUID.to_string(),
                        characteristic_uuid: CPS_FEATURE_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                ]
            } else if device_id.starts_with("csc-") {
                vec![
                    MobileDiscoveredCharacteristic {
                        service_uuid: CSC_SERVICE_UUID.to_string(),
                        characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
                        can_read: false,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: true,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: CSC_SERVICE_UUID.to_string(),
                        characteristic_uuid: CSC_FEATURE_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                ]
            } else {
                vec![
                    MobileDiscoveredCharacteristic {
                        service_uuid: FTMS_SERVICE_UUID.to_string(),
                        characteristic_uuid: FTMS_CONTROL_POINT_UUID.to_string(),
                        can_read: false,
                        can_write: true,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: true,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: FTMS_SERVICE_UUID.to_string(),
                        characteristic_uuid: FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
                        can_read: false,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: true,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: FTMS_SERVICE_UUID.to_string(),
                        characteristic_uuid: FTMS_STATUS_UUID.to_string(),
                        can_read: false,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: true,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: DIS_SERVICE_UUID.to_string(),
                        characteristic_uuid: DIS_MANUFACTURER_NAME_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: DIS_SERVICE_UUID.to_string(),
                        characteristic_uuid: DIS_MODEL_NUMBER_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                    MobileDiscoveredCharacteristic {
                        service_uuid: DIS_SERVICE_UUID.to_string(),
                        characteristic_uuid: DIS_FIRMWARE_REVISION_UUID.to_string(),
                        can_read: true,
                        can_write: false,
                        can_write_without_response: false,
                        can_notify: false,
                        can_indicate: false,
                    },
                ]
            };
            if let Some(s) = self.session() {
                s.on_services_discovered(device_id, chars);
            }
            Ok(())
        }
        fn read_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
        ) -> Result<(), MobileBleIoError> {
            use crate::quirk_registry::{
                DIS_FIRMWARE_REVISION_UUID, DIS_MANUFACTURER_NAME_UUID, DIS_MODEL_NUMBER_UUID,
            };
            if let Some(s) = self.session() {
                if self.dis_read_fails {
                    s.on_characteristic_read(
                        device_id,
                        characteristic_uuid,
                        Vec::new(),
                        false,
                        Some("read_denied".to_string()),
                    );
                    return Ok(());
                }
                let val = if characteristic_uuid.eq_ignore_ascii_case(DIS_MANUFACTURER_NAME_UUID) {
                    self.dis_manufacturer.clone().unwrap_or_default()
                } else if characteristic_uuid.eq_ignore_ascii_case(DIS_MODEL_NUMBER_UUID) {
                    self.dis_model.clone().unwrap_or_default()
                } else if characteristic_uuid.eq_ignore_ascii_case(DIS_FIRMWARE_REVISION_UUID) {
                    self.dis_firmware.clone().unwrap_or_default()
                } else {
                    vec![0x00, 0x00, 0x00, 0x00]
                };
                s.on_characteristic_read(device_id, characteristic_uuid, val, true, None);
            }
            Ok(())
        }
        fn write_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
            payload: Vec<u8>,
            _with_response: bool,
        ) -> Result<(), MobileBleIoError> {
            use cyclekit_core::protocols::fec::{
                FEC_MSG_BROADCAST_DATA, FEC_PAGE_COMMAND_STATUS, FEC_RX_UUID, FEC_TX_UUID,
                build_fec_frame_with_header,
            };
            self.writes
                .lock()
                .unwrap()
                .push((device_id.clone(), characteristic_uuid.clone(), payload.clone()));
            self.write_flags
                .lock()
                .unwrap()
                .push((characteristic_uuid.clone(), _with_response));
            if let Some(s) = self.session() {
                s.on_characteristic_write(
                    device_id.clone(),
                    characteristic_uuid.clone(),
                    true,
                    None,
                );
                if characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                    && let Some(&opcode) = payload.first()
                {
                    s.on_characteristic_changed(
                        device_id,
                        FTMS_CONTROL_POINT_UUID.to_string(),
                        vec![0x80, opcode, 0x01],
                    );
                } else if characteristic_uuid.eq_ignore_ascii_case(FEC_RX_UUID)
                    && payload.len() >= 12
                {
                    let last_cmd = payload[4];
                    let page47 = [FEC_PAGE_COMMAND_STATUS, last_cmd, 0x01, 0x00, 0xFF, 0xFF, 0xFF, 0xFF];
                    let frame = build_fec_frame_with_header(&page47, FEC_MSG_BROADCAST_DATA, 0x05).unwrap();
                    s.on_characteristic_changed(device_id, FEC_TX_UUID.to_string(), frame);
                }
            }
            Ok(())
        }
        fn subscribe_characteristic(
            &self,
            device_id: String,
            characteristic_uuid: String,
            use_indication: bool,
        ) -> Result<(), MobileBleIoError> {
            self.subscribes.lock().unwrap().push((
                device_id.clone(),
                characteristic_uuid.clone(),
                use_indication,
            ));
            if self.auto_ack_subscribes.load(Ordering::SeqCst)
                && let Some(s) = self.session()
            {
                s.on_subscribe_result(device_id, characteristic_uuid, true, None);
            }
            Ok(())
        }
        fn unsubscribe_characteristic(
            &self,
            _device_id: String,
            _characteristic_uuid: String,
        ) -> Result<(), MobileBleIoError> {
            Ok(())
        }
        fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
            self.disconnects.lock().unwrap().push(device_id);
            Ok(())
        }
    }

    #[test]
    fn dis_fingerprint_ftms_status_loss_reassert_and_controllable_switch() {
        use cyclekit_core::protocols::ftms::FTMS_STATUS_UUID;

        let ble = M1MockBlePort::new();
        let listener = Arc::new(RecordingListener::default());
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                Some(listener.clone()),
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));

        let connect_json = session
            .connect_ftms_trainer("ftms-wahoo".to_string(), Some("KICKR CORE".to_string()))
            .unwrap();
        let parsed: Value = serde_json::from_str(&connect_json).unwrap();
        assert_eq!(parsed["protocol"], "ftms");
        assert_eq!(parsed["trainer_quirk"]["brand"], "Wahoo");

        let quirk = session.trainer_quirk_profile().expect("quirk must be populated");
        assert_eq!(quirk.brand, "Wahoo");
        assert_eq!(quirk.manufacturer.as_deref(), Some("Wahoo Fitness"));
        assert_eq!(quirk.model.as_deref(), Some("KICKR CORE"));
        assert_eq!(quirk.firmware.as_deref(), Some("1.5.36"));

        // Verify 0x2ADA was subscribed automatically.
        assert!(
            ble.subscribes
                .lock()
                .unwrap()
                .iter()
                .any(|(_, uuid, _)| uuid.eq_ignore_ascii_case(FTMS_STATUS_UUID)),
            "FTMS 0x2ADA status characteristic must be subscribed automatically"
        );

        // Engage ERG control first so trainer_had_active_control = true.
        assert!(session.set_erg_target_watts(180).is_ok());
        let writes_before_loss = ble.writes.lock().unwrap().len();

        // Simulate 0x2ADA Control Permission Lost (0xFF) -> emits FTMS_CONTROL_LOST and re-asserts 0x00.
        session.on_characteristic_changed(
            "ftms-wahoo".to_string(),
            FTMS_STATUS_UUID.to_string(),
            vec![0xFF],
        );
        thread::sleep(Duration::from_millis(80));
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(c, _)| c == "FTMS_CONTROL_LOST"),
            "expected FTMS_CONTROL_LOST, got {errs:?}"
        );
        let writes_after_loss = ble.writes.lock().unwrap().clone();
        assert!(
            writes_after_loss.len() > writes_before_loss
                && writes_after_loss.last().unwrap().2.first() == Some(&0x00),
            "expected 0x00 RequestControl re-assertion after 0x2ADA 0xFF"
        );

        // Safety Capability #4: Disable controllable resistance -> blocks ERG/SIM/Manual with ZERO GATT writes!
        assert!(!session.set_controllable_enabled(false));
        assert!(!session.is_controllable_enabled());
        let writes_before_blocked = ble.writes.lock().unwrap().len();

        for res in [
            session.set_erg_target_watts(200),
            session.set_sim_grade_percent(5.0),
            session.set_manual_level(3),
        ] {
            match res {
                Err(CycleKitMobileError::ControlBlocked { code, .. }) => {
                    assert_eq!(code, "CONTROLLABLE_DISABLED");
                }
                other => panic!("expected CONTROLLABLE_DISABLED, got {other:?}"),
            }
        }
        assert_eq!(
            ble.writes.lock().unwrap().len(),
            writes_before_blocked,
            "zero GATT writes allowed when controllable_enabled == false"
        );

        // Release and read-only queries still work when controllable_enabled == false!
        assert!(session.get_engine_snapshot_json().is_ok());
        assert!(session.recover_pending_wal_json().is_ok());
        assert!(session.release_trainer_control_graceful(1_000).is_ok());

        // Dynamic safety max ERG watts validation (1..=2000, unified with BleSafetyLimits).
        assert!(session.set_safety_max_erg_watts(-1).is_err());
        assert!(session.set_safety_max_erg_watts(0).is_err());
        assert!(session.set_safety_max_erg_watts(2500).is_err());
        assert_eq!(session.set_safety_max_erg_watts(1).unwrap().max_erg_watts, 1);
        let updated = session.set_safety_max_erg_watts(600).unwrap();
        assert_eq!(updated.max_erg_watts, 600);

        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn fec_trainer_and_readonly_cps_csc_sensors_work_end_to_end() {
        use cyclekit_core::protocols::cps::CPS_MEASUREMENT_UUID;
        use cyclekit_core::protocols::csc::CSC_MEASUREMENT_UUID;
        use cyclekit_core::protocols::fec::{
            FEC_MSG_BROADCAST_DATA, FEC_PAGE_SPECIFIC_TRAINER_DATA, FEC_TX_UUID,
            build_fec_frame_with_header,
        };

        let ble = M1MockBlePort::new();
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));

        // 1. Connect FE-C trainer & verify ERG/SIM/Manual writes succeed.
        let fec_json = session
            .connect_ftms_trainer("fec-tacx".to_string(), Some("Tacx NEO 2T".to_string()))
            .unwrap();
        let parsed: Value = serde_json::from_str(&fec_json).unwrap();
        assert_eq!(parsed["protocol"], "fec");

        assert!(session.set_erg_target_watts(220).is_ok());
        assert!(session.set_sim_grade_percent(4.5).is_ok());
        assert!(session.set_manual_level(25).is_ok());

        // Feed FE-C Page 0x19 (power = 215W, cadence = 88rpm)
        let p_raw: u16 = 215;
        let page19 = [
            FEC_PAGE_SPECIFIC_TRAINER_DATA,
            0x01,
            88,
            0x00,
            0x00,
            (p_raw & 0xFF) as u8,
            ((p_raw >> 8) & 0x0F) as u8,
            0x00,
        ];
        let fec_frame = build_fec_frame_with_header(&page19, FEC_MSG_BROADCAST_DATA, 0x05).unwrap();
        session.on_characteristic_changed("fec-tacx".to_string(), FEC_TX_UUID.to_string(), fec_frame);

        // 2. Connect read-only CPS & CSC sensors — verify ZERO writes to CPS/CSC!
        let writes_before_aux = ble.writes.lock().unwrap().len();
        assert!(
            session
                .connect_cps_sensor("cps-assioma".to_string(), Some("Assioma Duo".to_string()))
                .is_ok()
        );
        assert!(
            session
                .connect_csc_sensor("csc-wahoo".to_string(), Some("Wahoo RPM".to_string()))
                .is_ok()
        );
        assert_eq!(
            ble.writes.lock().unwrap().len(),
            writes_before_aux,
            "CPS and CSC auxiliary sensors must perform ZERO control writes"
        );

        // Feed CPS 0x2A63 (flags=0x0000, power=245W)
        session.on_characteristic_changed(
            "cps-assioma".to_string(),
            CPS_MEASUREMENT_UUID.to_string(),
            vec![0x00, 0x00, 245, 0x00],
        );
        // Feed CSC 0x2A5B (flags=0x02 crank only, 2 samples for delta cadence)
        session.on_characteristic_changed(
            "csc-wahoo".to_string(),
            CSC_MEASUREMENT_UUID.to_string(),
            vec![0x02, 10, 0, 0, 0],
        );
        session.on_characteristic_changed(
            "csc-wahoo".to_string(),
            CSC_MEASUREMENT_UUID.to_string(),
            vec![0x02, 11, 0, 0, 4], // +1 rev in 1024 ticks = 60 RPM
        );

        thread::sleep(Duration::from_millis(90));
        let snap: Value = serde_json::from_str(&session.get_engine_snapshot_json().unwrap()).unwrap();
        assert!(snap["telemetry"]["power"]["value"].as_f64().unwrap_or(0.0) >= 200.0);
        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn zombie_telemetry_watchdog_fires_and_triggers_bounded_resubscribe() {
        let ble = M1MockBlePort::new();
        let listener = Arc::new(RecordingListener::default());
        let mut opts = MobileRuntimeOptions::default();
        opts.ble.zombie_watchdog_timeout_ms = 120;

        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                Some(listener.clone()),
                opts,
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-zombie".to_string(), None)
            .unwrap();

        // P1-1: Idle standby (0 telemetry frames received, no active activity) must NOT false-alarm.
        let subs_idle = ble.subscribes.lock().unwrap().len();
        thread::sleep(Duration::from_millis(180));
        assert!(
            !listener
                .errors
                .lock()
                .unwrap()
                .iter()
                .any(|(c, _)| c == "BLE_TELEMETRY_ZOMBIE"),
            "idle trainer without any telemetry frame or active activity must not false-alarm"
        );
        assert_eq!(ble.subscribes.lock().unwrap().len(), subs_idle);

        // Once >= 1 telemetry frame arrives and then stream goes silent, watchdog fires.
        session.on_characteristic_changed(
            "ftms-zombie".to_string(),
            cyclekit_core::protocols::ftms::FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            vec![0x44, 0x00, 0x00, 0x00, 0xA0, 0x00, 0x96, 0x00],
        );
        let subs_before = ble.subscribes.lock().unwrap().len();
        thread::sleep(Duration::from_millis(240));

        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(c, _)| c == "BLE_TELEMETRY_ZOMBIE"),
            "expected BLE_TELEMETRY_ZOMBIE alert, got {errs:?}"
        );
        assert!(
            ble.subscribes.lock().unwrap().len() > subs_before,
            "zombie watchdog must attempt bounded resubscribe"
        );
        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn bounded_auto_reconnect_recovers_trainer_during_active_activity() {
        let ble = M1MockBlePort::new();
        let listener = Arc::new(RecordingListener::default());
        let mut opts = MobileRuntimeOptions::default();
        opts.ble.reconnect_policy.backoff_schedule_ms = vec![40, 80];
        opts.ble.reconnect_policy.max_attempts = 2;

        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                Some(listener.clone()),
                opts,
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-reconn".to_string(), Some("KICKR".to_string()))
            .unwrap();

        // Create & start an activity so reconnect FSM is active.
        let create_params = json!({
            "owner_scope": "guest",
            "workout": {
                "id": "mobile-reconn-smoke",
                "name": "Mobile Reconnect Smoke",
                "steps": [
                    {
                        "id": "step-1",
                        "label": "Steady",
                        "mode_preset": "erg",
                        "duration_seconds": 300,
                        "target_watts": 150
                    }
                ]
            }
        });
        session
            .dispatch_command_json(
                "activity.create".to_string(),
                create_params.to_string(),
                Some("req-create-reconn".to_string()),
            )
            .expect("activity.create should succeed");
        session
            .dispatch_command_json(
                "activity.start".to_string(),
                "{}".to_string(),
                Some("req-start-reconn".to_string()),
            )
            .expect("activity.start should succeed");
        thread::sleep(Duration::from_millis(80));
        let connects_before = ble.connects.lock().unwrap().len();

        // Unexpected disconnect -> bounded auto-reconnect fires and reconnects cleanly.
        session.on_disconnected("ftms-reconn".to_string(), 8);
        thread::sleep(Duration::from_millis(200));

        assert!(
            ble.connects.lock().unwrap().len() > connects_before,
            "bounded auto-reconnect must attempt reconnect after unexpected disconnect during activity"
        );
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(c, _)| c == "TRAINER_RECONNECTED_RECOVERY"),
            "expected TRAINER_RECONNECTED_RECOVERY without blind ERG replay, got {errs:?}"
        );
        assert!(session.shutdown(500).is_ok());
    }

    // -----------------------------------------------------------------------
    // M1 Audit Closure Tests (P0-1, P0-2, P0-3, P0-4, P1-1, P1-2, P1-3)
    // -----------------------------------------------------------------------

    #[test]
    fn p0_1_control_epoch_fences_sim_manual_request_control_and_fec() {
        // 1. FTMS trainer: stale control_epoch must block SetSim, SetManual, RequestControl with 0 writes.
        let ble = M1MockBlePort::new();
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-epoch-all".to_string(), None)
            .unwrap();

        let stale_epoch = session.current_control_epoch();
        session.release_trainer_control_graceful(1_000).unwrap();
        let new_epoch = session.current_control_epoch();
        assert!(new_epoch > stale_epoch);

        let writes_before = ble.writes.lock().unwrap().len();

        // Guarded UniFFI entrypoints for SIM and Manual
        let sim_err = session
            .set_sim_grade_percent_guarded(6.5, stale_epoch)
            .expect_err("stale SIM epoch must be blocked");
        assert!(
            matches!(sim_err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
            "expected STALE_AFTER_RELEASE for SIM, got {sim_err:?}"
        );

        let manual_err = session
            .set_manual_level_guarded(40, stale_epoch)
            .expect_err("stale Manual epoch must be blocked");
        assert!(
            matches!(manual_err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
            "expected STALE_AFTER_RELEASE for Manual, got {manual_err:?}"
        );

        // Direct orchestrator ops (simulating queued commands that passed lib.rs before release)
        let send_ctrl = |op: crate::ble_orchestrator::MobileBleControlOp| {
            let (tx, rx) = std::sync::mpsc::channel();
            session
                .inner
                .ble_tx
                .send(crate::ble_orchestrator::BleOrchestratorInput::ControlCommand {
                    op,
                    reply_tx: tx,
                })
                .unwrap();
            rx.recv_timeout(Duration::from_secs(2)).unwrap()
        };

        for op in [
            crate::ble_orchestrator::MobileBleControlOp::RequestControl {
                control_epoch: Some(stale_epoch),
            },
            crate::ble_orchestrator::MobileBleControlOp::SetSim {
                wind_mps: 0.0,
                grade_percent: 5.0,
                crr: 0.004,
                cw: 0.51,
                control_epoch: Some(stale_epoch),
            },
            crate::ble_orchestrator::MobileBleControlOp::SetManual {
                level: 30,
                control_epoch: Some(stale_epoch),
            },
        ] {
            let err = send_ctrl(op).expect_err("stale orchestrator op must be blocked");
            assert!(
                matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "STALE_AFTER_RELEASE"),
                "expected STALE_AFTER_RELEASE, got {err:?}"
            );
        }

        assert_eq!(
            ble.writes.lock().unwrap().len(),
            writes_before,
            "ZERO GATT writes permitted for stale SetSim/SetManual/RequestControl"
        );

        // Current epoch succeeds for SIM on FTMS (Manual on FE-C below where supports_manual == true).
        assert!(session.set_sim_grade_percent_guarded(4.0, new_epoch).is_ok());
        assert!(session.shutdown(500).is_ok());

        // 2. FE-C trainer: stale epoch also blocked with 0 writes; current epoch succeeds for SIM & Manual.
        let fec_ble = M1MockBlePort::new();
        let fec_session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                fec_ble.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        fec_ble.bind_session(Arc::clone(&fec_session));
        fec_session
            .connect_ftms_trainer("fec-epoch".to_string(), None)
            .unwrap();
        let fec_stale = fec_session.current_control_epoch();
        fec_session.release_trainer_control_graceful(1_000).unwrap();
        let fec_new_epoch = fec_session.current_control_epoch();
        let fec_writes_before = fec_ble.writes.lock().unwrap().len();
        assert!(matches!(
            fec_session.set_sim_grade_percent_guarded(3.0, fec_stale),
            Err(CycleKitMobileError::ControlBlocked { ref code, .. }) if code == "STALE_AFTER_RELEASE"
        ));
        assert!(matches!(
            fec_session.set_manual_level_guarded(15, fec_stale),
            Err(CycleKitMobileError::ControlBlocked { ref code, .. }) if code == "STALE_AFTER_RELEASE"
        ));
        assert_eq!(
            fec_ble.writes.lock().unwrap().len(),
            fec_writes_before,
            "ZERO FE-C GATT writes permitted for stale epoch"
        );
        assert!(fec_session.set_sim_grade_percent_guarded(3.0, fec_new_epoch).is_ok());
        assert!(fec_session.set_manual_level_guarded(15, fec_new_epoch).is_ok());
        assert!(fec_session.shutdown(500).is_ok());
    }

    #[test]
    fn p0_2_control_lost_after_release_triggers_zero_reassert_and_limit_stops() {
        use cyclekit_core::protocols::ftms::{FTMS_STATUS_UUID, FtmsControlOpCode};

        let ble = M1MockBlePort::new();
        let listener = Arc::new(RecordingListener::default());
        let mut opts = MobileRuntimeOptions::default();
        opts.ble.control_lost_reassert_cooldown_ms = 20;

        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                Some(listener.clone()),
                opts,
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-2ada-guard".to_string(), None)
            .unwrap();

        // Establish active control, then perform graceful 3-step release.
        session.set_erg_target_watts(180).unwrap();
        session.release_trainer_control_graceful(1_000).unwrap();

        let writes_after_release = ble.writes.lock().unwrap().len();

        // Trainer reports 0x2ADA: 0xFF (Control Permission Lost) right after Reset (0x01).
        session.on_characteristic_changed(
            "ftms-2ada-guard".to_string(),
            FTMS_STATUS_UUID.to_string(),
            vec![0xFF],
        );
        thread::sleep(Duration::from_millis(60));

        assert_eq!(
            ble.writes.lock().unwrap().len(),
            writes_after_release,
            "0x2ADA: 0xFF after graceful 3-step release must trigger ZERO 0x00 RequestControl writes"
        );

        // Now re-establish active control and verify bounded reassert limit (max 2) + CONTROL_LOST_REACQUIRE_LIMIT.
        session.set_erg_target_watts(200).unwrap();
        let count_req_ctrl = || {
            ble.writes
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, uuid, payload)| {
                    uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                        && payload.first() == Some(&FtmsControlOpCode::RequestControl.as_u8())
                })
                .count()
        };
        let req_ctrl_before = count_req_ctrl();

        // 1st loss -> reassert #1
        session.on_characteristic_changed(
            "ftms-2ada-guard".to_string(),
            FTMS_STATUS_UUID.to_string(),
            vec![0xFF],
        );
        thread::sleep(Duration::from_millis(45));
        assert_eq!(count_req_ctrl(), req_ctrl_before + 1);

        // 2nd loss after cooldown -> reassert #2
        session.on_characteristic_changed(
            "ftms-2ada-guard".to_string(),
            FTMS_STATUS_UUID.to_string(),
            vec![0xFF],
        );
        thread::sleep(Duration::from_millis(45));
        assert_eq!(count_req_ctrl(), req_ctrl_before + 2);

        // 3rd loss -> limit reached: 0 additional 0x00 writes + CONTROL_LOST_REACQUIRE_LIMIT emitted!
        session.on_characteristic_changed(
            "ftms-2ada-guard".to_string(),
            FTMS_STATUS_UUID.to_string(),
            vec![0xFF],
        );
        thread::sleep(Duration::from_millis(45));
        assert_eq!(
            count_req_ctrl(),
            req_ctrl_before + 2,
            "re-assertion must stop after hitting max limit (2)"
        );
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter().any(|(c, _)| c == "CONTROL_LOST_REACQUIRE_LIMIT"),
            "expected CONTROL_LOST_REACQUIRE_LIMIT alert, got {errs:?}"
        );

        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn p0_3_controllable_disabled_mid_pipeline_aborts_subsequent_steps() {
        use cyclekit_core::protocols::ftms::FtmsControlOpCode;

        struct MidPipelineDisablePort {
            inner: Arc<M1MockBlePort>,
            disable_after_req_ctrl: AtomicBool,
        }

        impl MobileBleIoPort for MidPipelineDisablePort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner.read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                let is_req_ctrl = characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
                    && payload.first() == Some(&FtmsControlOpCode::RequestControl.as_u8());
                if is_req_ctrl
                    && self.disable_after_req_ctrl.swap(false, Ordering::SeqCst)
                    && let Some(s) = self.inner.session()
                {
                    // Flip controllable_enabled = false BEFORE 0x00 indication settles 0x07/0x05!
                    s.set_controllable_enabled(false);
                }
                self.inner
                    .write_characteristic(device_id, characteristic_uuid, payload, with_response)
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = M1MockBlePort::new();
        let port = Arc::new(MidPipelineDisablePort {
            inner: Arc::clone(&inner),
            disable_after_req_ctrl: AtomicBool::new(true),
        });
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port,
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-mid-disable".to_string(), None)
            .unwrap();

        let err = session
            .set_erg_target_watts(210)
            .expect_err("mid-pipeline disable must abort before 0x07/0x05");
        assert!(
            matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "CONTROLLABLE_DISABLED"),
            "expected CONTROLLABLE_DISABLED, got {err:?}"
        );

        let opcodes: Vec<u8> = inner
            .writes
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(_, _, p)| p.first().copied())
            .collect();
        assert_eq!(
            opcodes,
            vec![FtmsControlOpCode::RequestControl.as_u8()],
            "only 0x00 should have been written; 0x07 and 0x05 must be aborted, got {opcodes:?}"
        );
        assert!(session.shutdown(500).is_ok());
    }


    #[test]
    fn p1_1_zombie_watchdog_async_subscribe_failure_and_grace_timeout_disconnect() {
        use cyclekit_core::protocols::ftms::FTMS_INDOOR_BIKE_DATA_UUID;

        // Part A: Async on_subscribe_result(ok = false) triggers real ble_io.disconnect.
        let ble_a = M1MockBlePort::new();
        let mut opts_a = MobileRuntimeOptions::default();
        opts_a.ble.zombie_watchdog_timeout_ms = 80;
        opts_a.ble.zombie_resubscribe_grace_ms = 5_000;
        let session_a = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble_a.clone(),
                None,
                opts_a,
            )
            .unwrap(),
        );
        ble_a.bind_session(Arc::clone(&session_a));
        session_a
            .connect_ftms_trainer("ftms-zombie-async".to_string(), None)
            .unwrap();
        ble_a.auto_ack_subscribes.store(false, Ordering::SeqCst);

        // Deliver 1 telemetry frame to arm watchdog, then wait for resubscribe.
        session_a.on_characteristic_changed(
            "ftms-zombie-async".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            vec![0x44, 0x00, 0x00, 0x00, 0xA0, 0x00, 0x96, 0x00],
        );
        thread::sleep(Duration::from_millis(140));
        assert!(ble_a.disconnects.lock().unwrap().is_empty());

        // Async subscribe failure arrives outside pending_handshakes -> must call ble_io.disconnect!
        session_a.on_subscribe_result(
            "ftms-zombie-async".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            false,
            Some("GATT_TIMEOUT".to_string()),
        );
        thread::sleep(Duration::from_millis(60));
        assert!(
            ble_a
                .disconnects
                .lock()
                .unwrap()
                .iter()
                .any(|d| d == "ftms-zombie-async"),
            "async subscribe failure during zombie recovery must trigger ble_io.disconnect"
        );
        assert!(session_a.shutdown(500).is_ok());

        // Part B: Resubscribe succeeds but remains silent for secondary grace period -> disconnect!
        let ble_b = M1MockBlePort::new();
        let mut opts_b = MobileRuntimeOptions::default();
        opts_b.ble.zombie_watchdog_timeout_ms = 80;
        opts_b.ble.zombie_resubscribe_grace_ms = 100;
        let session_b = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble_b.clone(),
                None,
                opts_b,
            )
            .unwrap(),
        );
        ble_b.bind_session(Arc::clone(&session_b));
        session_b
            .connect_ftms_trainer("ftms-zombie-grace".to_string(), None)
            .unwrap();
        session_b.on_characteristic_changed(
            "ftms-zombie-grace".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            vec![0x44, 0x00, 0x00, 0x00, 0xA0, 0x00, 0x96, 0x00],
        );
        thread::sleep(Duration::from_millis(280));
        assert!(
            ble_b
                .disconnects
                .lock()
                .unwrap()
                .iter()
                .any(|d| d == "ftms-zombie-grace"),
            "secondary silent grace timeout after resubscribe must trigger ble_io.disconnect"
        );
        assert!(session_b.shutdown(500).is_ok());
    }

    #[test]
    fn p1_2_reconnect_blocks_direct_control_until_recovery_respects_scan_active_and_notifies() {
        let ble = M1MockBlePort::new();
        let listener = Arc::new(RecordingListener::default());
        let mut opts = MobileRuntimeOptions::default();
        opts.ble.reconnect_policy.backoff_schedule_ms = vec![40, 80];
        opts.ble.reconnect_policy.max_attempts = 2;

        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                Some(listener.clone()),
                opts,
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("ftms-p1-2".to_string(), Some("KICKR".to_string()))
            .unwrap();

        // Start an activity so #11 reconnect is armed.
        session
            .dispatch_command_json(
                "activity.create".to_string(),
                json!({
                    "owner_scope": "guest",
                    "workout": {
                        "id": "p1-2-reconn",
                        "name": "P1-2 Reconnect",
                        "steps": [{"id": "s1", "duration_seconds": 300, "target_watts": 150, "mode_preset": "erg"}]
                    }
                })
                .to_string(),
                None,
            )
            .unwrap();
        session
            .dispatch_command_json("activity.start".to_string(), "{}".to_string(), None)
            .unwrap();
        thread::sleep(Duration::from_millis(60));

        // Activate scan avoidance BEFORE disconnect: reconnect must be deferred while scanning.
        session.set_scan_active(true);
        let connects_before = ble.connects.lock().unwrap().len();
        session.on_disconnected("ftms-p1-2".to_string(), 8);
        thread::sleep(Duration::from_millis(120));
        assert_eq!(
            ble.connects.lock().unwrap().len(),
            connects_before,
            "reconnect must be deferred while scan_active == true"
        );

        // Stop scan -> reconnect proceeds and emits TRAINER_RECONNECTED with device_id.
        session.set_scan_active(false);
        thread::sleep(Duration::from_millis(180));
        assert!(ble.connects.lock().unwrap().len() > connects_before);
        let errs = listener.errors.lock().unwrap().clone();
        assert!(
            errs.iter()
                .any(|(c, m)| c == "TRAINER_RECONNECTED" && m == "ftms-p1-2"),
            "expected TRAINER_RECONNECTED(ftms-p1-2), got {errs:?}"
        );

        // Direct UniFFI resistance writes MUST be blocked with CONTROL_RECOVERY_REQUIRED and 0 writes!
        let writes_before = ble.writes.lock().unwrap().len();
        assert!(matches!(
            session.set_erg_target_watts(180),
            Err(CycleKitMobileError::ControlBlocked { ref code, .. }) if code == "CONTROL_RECOVERY_REQUIRED"
        ));
        assert!(matches!(
            session.set_sim_grade_percent(3.0),
            Err(CycleKitMobileError::ControlBlocked { ref code, .. }) if code == "CONTROL_RECOVERY_REQUIRED"
        ));
        assert!(matches!(
            session.set_manual_level(20),
            Err(CycleKitMobileError::ControlBlocked { ref code, .. }) if code == "CONTROL_RECOVERY_REQUIRED"
        ));
        assert_eq!(
            ble.writes.lock().unwrap().len(),
            writes_before,
            "zero GATT writes permitted while trainer is in CONTROL_RECOVERY_REQUIRED state"
        );

        // Explicit graceful release with full budget (2500ms) confirms 3-step release and clears uncertain state.
        let rel_json = session.release_trainer_control_graceful(2_500).unwrap();
        session
            .set_erg_target_watts(180)
            .unwrap_or_else(|e| panic!("expected set_erg_target_watts to succeed after release ({rel_json}), got {e:?}"));
        assert!(session.shutdown(500).is_ok());
    }

    #[test]
    fn p1_3_fec_panic_writes_neutral_resistance_and_respects_write_no_response() {
        use cyclekit_core::protocols::fec::{FEC_RX_UUID, encode_basic_resistance};

        struct PanickingFecPort {
            inner: Arc<M1MockBlePort>,
            panic_next_fec_write: AtomicBool,
        }

        impl MobileBleIoPort for PanickingFecPort {
            fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
                self.inner.start_scan(service_uuids)
            }
            fn stop_scan(&self) -> Result<(), MobileBleIoError> {
                self.inner.stop_scan()
            }
            fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.connect(device_id)
            }
            fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
                self.inner.request_mtu(device_id, mtu)
            }
            fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.discover_services(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner.read_characteristic(device_id, characteristic_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                payload: Vec<u8>,
                with_response: bool,
            ) -> Result<(), MobileBleIoError> {
                if characteristic_uuid.eq_ignore_ascii_case(FEC_RX_UUID)
                    && self.panic_next_fec_write.swap(false, Ordering::SeqCst)
                {
                    panic!("simulated FE-C BLE panic");
                }
                self.inner
                    .write_characteristic(device_id, characteristic_uuid, payload, with_response)
            }
            fn subscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
                use_indication: bool,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .subscribe_characteristic(device_id, characteristic_uuid, use_indication)
            }
            fn unsubscribe_characteristic(
                &self,
                device_id: String,
                characteristic_uuid: String,
            ) -> Result<(), MobileBleIoError> {
                self.inner
                    .unsubscribe_characteristic(device_id, characteristic_uuid)
            }
            fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
                self.inner.disconnect(device_id)
            }
        }

        let inner = M1MockBlePort::new();
        inner
            .fec_rx_write_no_response_only
            .store(true, Ordering::SeqCst);
        let port = Arc::new(PanickingFecPort {
            inner: Arc::clone(&inner),
            panic_next_fec_write: AtomicBool::new(false),
        });
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                port.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        inner.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("fec-no-resp".to_string(), Some("Tacx".to_string()))
            .unwrap();

        // 1. Normal FE-C write must use with_response == false when FEC_RX lacks can_write.
        session.set_erg_target_watts(200).unwrap();
        {
            let flags = inner.write_flags.lock().unwrap();
            assert!(!flags.is_empty());
            assert!(
                flags
                    .iter()
                    .all(|(uuid, wr)| uuid.eq_ignore_ascii_case(FEC_RX_UUID) && !*wr),
                "FE-C RX with WRITE_NO_RESPONSE only must write with with_response=false, got {flags:?}"
            );
        }

        // 2. Panic on FE-C trainer must write neutral FEC_RX basic_resistance(0) (NOT FTMS 0x2AD9).
        let writes_before_panic = inner.writes.lock().unwrap().len();
        port.panic_next_fec_write.store(true, Ordering::SeqCst);
        let err = session
            .set_erg_target_watts(220)
            .expect_err("simulated panic must return InternalPanic");
        assert!(matches!(err, CycleKitMobileError::InternalPanic { .. }));

        let expected_neutral = encode_basic_resistance(0).unwrap();
        let post_writes: Vec<_> = inner.writes.lock().unwrap()[writes_before_panic..].to_vec();
        assert!(
            post_writes
                .iter()
                .any(|(_, uuid, payload)| uuid.eq_ignore_ascii_case(FEC_RX_UUID)
                    && payload == &expected_neutral),
            "FE-C panic fallback must write encode_basic_resistance(0) to FEC_RX_UUID, got {post_writes:?}"
        );
        assert!(
            !post_writes
                .iter()
                .any(|(_, uuid, _)| uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)),
            "FE-C panic fallback must NOT write FTMS 0x2AD9"
        );
        assert!(session.shutdown(500).is_ok());
    }


    #[test]
    fn ios_item268_official_cache_planned_inline_ramp_and_freeride_payloads_drive_real_erg_and_t600_ftms() {
        use cyclekit_core::config::RuntimeConfig;
        use cyclekit_core::control_session::ReleaseConfirmationLevel;
        use cyclekit_core::domain::{CapabilitySummary, DeviceKind, DeviceProtocol, PowerRange, TelemetryMetric};
        use cyclekit_core::engine::{
            EngineOptions, EngineTime, ExternalControlExecutor, ExternalControlOutcome,
            ExternalControlRequest, CycleKitCoreEngine,
        };

        #[derive(Debug, Default)]
        struct RecordingControlExecutor {
            requests: Mutex<Vec<ExternalControlRequest>>,
        }

        impl ExternalControlExecutor for RecordingControlExecutor {
            fn execute(&self, request: ExternalControlRequest) -> ExternalControlOutcome {
                let is_release = matches!(
                    request,
                    ExternalControlRequest::Release { .. } | ExternalControlRequest::SetFreeRide
                );
                self.requests.lock().unwrap().push(request);
                ExternalControlOutcome {
                    response_code: "SUCCESS".to_string(),
                    timed_out: false,
                    error_code: None,
                    error: None,
                    release_confirmation: is_release
                        .then_some(ReleaseConfirmationLevel::Confirmed),
                    release_steps: Vec::new(),
                }
            }
        }

        let cfg = RuntimeConfig::from_json_bytes(sample_config_json().as_bytes()).unwrap();
        let mk_time = |mono: f64| EngineTime::new(mono, 1_767_000_000.0 + mono, 28_800);
        let mut engine = CycleKitCoreEngine::with_options(
            cfg,
            EngineOptions {
                user_data_dir: None,
                training_state_path: None,
                fixture_dir: None,
                initial_time: Some(mk_time(0.0)),
            },
        );
        let exec = Arc::new(RecordingControlExecutor::default());
        engine.attach_external_control(Arc::clone(&exec) as Arc<dyn ExternalControlExecutor>);

        let caps = CapabilitySummary {
            erg: true,
            free_ride: true,
            sim: true,
            supports_simulation: true,
            manual: true,
            protocol: Some(DeviceProtocol::Ftms),
            power_range: Some(PowerRange {
                minimum: 50.0,
                maximum: 2000.0,
                increment: 5.0,
            }),
            resistance_range: None,
            unsupported_reasons: std::collections::HashMap::new(),
        };
        let trainer_gen = engine
            .sync_external_device_connected(
                DeviceKind::Trainer,
                "t600-42862",
                "T600_42862",
                Some(caps),
                false,
                mk_time(1.0),
            )
            .expect("T600 trainer sync must succeed");

        // 1. iOS Level-2 Cloud Official Workout (official-workouts.json canonicalPayload shape)
        let official_params = json!({
            "owner_scope": "guest",
            "workout": {
                "schemaVersion": 1,
                "id": "official-cloud-sst-245",
                "revision": 2,
                "name": "云端甜区进阶 2×15′",
                "metrics": {
                    "durationSeconds": 900,
                    "stepCount": 2,
                    "trainingLoad": 32,
                    "intensityFactor": 0.88
                },
                "steps": [
                    {
                        "id": "s1",
                        "name": "热身",
                        "phase": "WARMUP",
                        "durationSeconds": 300,
                        "powerTarget": { "basis": "FTP_RATIO", "shape": "RAMP", "start": 0.50, "end": 0.70 },
                        "controlModePreset": null,
                        "cadenceTarget": null,
                        "cues": []
                    },
                    {
                        "id": "s2",
                        "name": "甜区主段",
                        "phase": "WORK",
                        "durationSeconds": 600,
                        "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.90 },
                        "controlModePreset": null,
                        "cadenceTarget": null,
                        "cues": []
                    }
                ]
            },
            "setup": {
                "workout_id": "official-cloud-sst-245",
                "baseline_ftp_watts": 250,
                "intensity_percent": 100,
                "global_control_mode": "erg",
                "rider_weight_kg": 70.0,
                "virtual_route_id": "alpine-lakeside"
            }
        });
        engine
            .dispatch_command("activity.create", &official_params, mk_time(2.0), None)
            .expect("iOS official-cache workout activity.create must succeed");
        engine
            .dispatch_command("activity.start", &json!({}), mk_time(2.5), None)
            .expect("iOS official-cache workout activity.start must succeed");
        let _ = engine.observe_telemetry(
            TelemetryMetric::Power,
            135.0,
            "trainer",
            Some(trainer_gen),
            mk_time(3.0),
        );
        let _ = engine.observe_telemetry(
            TelemetryMetric::Cadence,
            85.0,
            "trainer",
            Some(trainer_gen),
            mk_time(3.0),
        );
        let _ = engine.tick(mk_time(3.1));
        assert!(
            exec.requests
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, ExternalControlRequest::SetErg { watts } if *watts > 0)),
            "official cloud workout must trigger real ExternalControlRequest::SetErg on motion"
        );
        engine
            .dispatch_command(
                "activity.end",
                &json!({"reason": "user_finished"}),
                mk_time(4.0),
                Some("end-official-1"),
            )
            .expect("official workout end must succeed");

        // 2. iOS Level-3 Cloud Planned Inline Workout (`buildInlineCatalogWorkoutObject` preserving RAMP + STEADY + FREE_RIDE)
        exec.requests.lock().unwrap().clear();
        let planned_inline_params = json!({
            "owner_scope": "guest",
            "workout": {
                "schemaVersion": 1,
                "id": "planned:plan-2026-12-27",
                "revision": 1,
                "name": "今日计划 · 渐进阈值",
                "metrics": {
                    "durationSeconds": 660,
                    "stepCount": 3,
                    "trainingLoad": 18,
                    "intensityFactor": 0.82
                },
                "steps": [
                    {
                        "id": "p-warm",
                        "name": "渐进热身",
                        "phase": "WARMUP",
                        "durationSeconds": 180,
                        "powerTarget": { "basis": "FTP_RATIO", "shape": "RAMP", "start": 0.45, "end": 0.65 },
                        "controlModePreset": "ERG",
                        "cadenceTarget": { "minRpm": 85, "maxRpm": 95 },
                        "cues": []
                    },
                    {
                        "id": "p-work",
                        "name": "阈值段",
                        "phase": "WORK",
                        "durationSeconds": 360,
                        "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.95 },
                        "controlModePreset": "ERG",
                        "cadenceTarget": null,
                        "cues": []
                    },
                    {
                        "id": "p-free",
                        "name": "放松自由踩",
                        "phase": "COOLDOWN",
                        "durationSeconds": 120,
                        "powerTarget": null,
                        "controlModePreset": "FREE_RIDE",
                        "cadenceTarget": null,
                        "cues": []
                    }
                ]
            },
            "setup": {
                "workout_id": "planned:plan-2026-12-27",
                "baseline_ftp_watts": 260,
                "intensity_percent": 100,
                "global_control_mode": "erg",
                "rider_weight_kg": 68.0,
                "virtual_route_id": "alpine-lakeside"
            }
        });
        engine
            .dispatch_command("activity.create", &planned_inline_params, mk_time(10.0), None)
            .expect("iOS planned inline RAMP workout activity.create must succeed");
        engine
            .dispatch_command("activity.start", &json!({}), mk_time(10.5), None)
            .expect("iOS planned inline workout activity.start must succeed");
        let _ = engine.observe_telemetry(
            TelemetryMetric::Power,
            130.0,
            "trainer",
            Some(trainer_gen),
            mk_time(11.0),
        );
        let _ = engine.observe_telemetry(
            TelemetryMetric::Cadence,
            88.0,
            "trainer",
            Some(trainer_gen),
            mk_time(11.0),
        );
        let _ = engine.tick(mk_time(11.1));
        assert!(
            exec.requests
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, ExternalControlRequest::SetErg { watts } if *watts >= 110 && *watts <= 170)),
            "planned inline RAMP workout must trigger SetErg starting near 0.45*260W (~115-120W), got {:?}",
            *exec.requests.lock().unwrap()
        );
        engine
            .dispatch_command(
                "activity.end",
                &json!({"reason": "user_finished"}),
                mk_time(12.0),
                Some("end-planned-1"),
            )
            .expect("planned inline workout end must succeed");

        // 3. iOS Fixed `buildFreeRideCreateParamsJson` (`schemaVersion: 1` + `metrics` + `FREE_RIDE` + `setup`)
        exec.requests.lock().unwrap().clear();
        let freeride_params = json!({
            "owner_scope": "guest",
            "workout": {
                "schemaVersion": 1,
                "id": "free-ride",
                "revision": 1,
                "name": "自由骑行",
                "metrics": {
                    "durationSeconds": 3600,
                    "stepCount": 1,
                    "trainingLoad": 0,
                    "intensityFactor": 0.0
                },
                "steps": [
                    {
                        "id": "free-ride-1",
                        "name": "自由骑行",
                        "phase": "WORK",
                        "durationSeconds": 3600,
                        "controlModePreset": "FREE_RIDE",
                        "powerTarget": null,
                        "cadenceTarget": null,
                        "cues": []
                    }
                ]
            },
            "setup": {
                "workout_id": "free-ride",
                "baseline_ftp_watts": 250,
                "intensity_percent": 100,
                "global_control_mode": "free_ride",
                "rider_weight_kg": 70.0,
                "virtual_route_id": "alpine-lakeside"
            }
        });
        engine
            .dispatch_command("activity.create", &freeride_params, mk_time(20.0), None)
            .expect("fixed iOS buildFreeRideCreateParamsJson must be accepted by CycleKitCoreEngine");
        engine
            .dispatch_command("activity.start", &json!({}), mk_time(20.5), None)
            .expect("fixed iOS FreeRide activity.start must succeed");
        let _ = engine.observe_telemetry(
            TelemetryMetric::Power,
            180.0,
            "trainer",
            Some(trainer_gen),
            mk_time(21.0),
        );
        let _ = engine.observe_telemetry(
            TelemetryMetric::Cadence,
            82.0,
            "trainer",
            Some(trainer_gen),
            mk_time(21.0),
        );
        let _ = engine.tick(mk_time(21.1));
        assert!(
            exec.requests
                .lock()
                .unwrap()
                .iter()
                .any(|r| matches!(r, ExternalControlRequest::SetFreeRide)),
            "FreeRide start on motion must dispatch SetFreeRide cleanly"
        );
        engine
            .dispatch_command(
                "activity.end",
                &json!({"reason": "user_finished"}),
                mk_time(22.0),
                Some("end-freeride-1"),
            )
            .expect("FreeRide end must succeed");

        // 4. End-to-end CycleKitMobileSession with Magene T600_42862 verifies 0x00 -> 0x07 -> 0x05 ERG chain
        let ble = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        let connect_json = session
            .connect_ftms_trainer("t600-ble-1".to_string(), Some("T600_42862".to_string()))
            .expect("T600 connect_ftms_trainer must succeed");
        let connect_val: Value = serde_json::from_str(&connect_json).unwrap();
        assert_eq!(connect_val["trainer_quirk"]["brand"], "Magene");
        session
            .dispatch_command_json(
                "activity.create".to_string(),
                official_params.to_string(),
                Some("t600-create".to_string()),
            )
            .expect("CycleKitMobileSession official workout create must succeed");
        session
            .dispatch_command_json(
                "activity.start".to_string(),
                "{}".to_string(),
                Some("t600-start".to_string()),
            )
            .expect("CycleKitMobileSession official workout start must succeed");
        // Send 0x2AD2 Indoor Bike Data frame: flags=0x0044 (instSpeed + instCadence + instPower),
        // speed=28.00 km/h (2800=0x0AF0), cadence=88 rpm (176=0x00B0), power=160W (0x00A0)
        session.on_characteristic_changed(
            "t600-ble-1".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            vec![0x44, 0x00, 0xF0, 0x0A, 0xB0, 0x00, 0xA0, 0x00],
        );
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if ble
                .write_opcodes()
                .contains(&FtmsControlOpCode::SetTargetPower.as_u8())
            {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let opcodes = ble.write_opcodes();
        assert!(
            opcodes.contains(&FtmsControlOpCode::RequestControl.as_u8())
                && opcodes.contains(&FtmsControlOpCode::StartOrResume.as_u8())
                && opcodes.contains(&FtmsControlOpCode::SetTargetPower.as_u8()),
            "T600_42862 official cloud ERG workout must emit 0x00 -> 0x07 -> 0x05 on 0x2AD9, got {opcodes:?}"
        );
        let _ = session.shutdown(1_500);
    }

    #[test]
    fn in_ride_hr_scan_and_hot_connect_preserves_trainer_and_activity() {
        let ble = MockBlePort::new(true, WriteResponseMode::NormalAck);
        let session = Arc::new(
            CycleKitMobileSession::start_with_options(
                sample_config_json(),
                None,
                ble.clone(),
                None,
                MobileRuntimeOptions::default(),
            )
            .unwrap(),
        );
        ble.bind_session(Arc::clone(&session));
        session
            .connect_ftms_trainer("trainer-1".to_string(), Some("KICKR CORE".to_string()))
            .expect("trainer connect must succeed");
        session
            .dispatch_command_json(
                "activity.create".to_string(),
                json!({
                    "ftp_watts": 260,
                    "weight_kg": 68.0,
                    "workout": {
                        "id": "hr-hot-test",
                        "name": "HR Hot Connect Test",
                        "steps": [
                            { "id": "s1", "name": "Steady", "duration_seconds": 600, "target_watts": 195 }
                        ]
                    }
                })
                .to_string(),
                Some("create-1".to_string()),
            )
            .expect("create free_ride must succeed");
        session
            .dispatch_command_json(
                "activity.start".to_string(),
                "{}".to_string(),
                Some("start-1".to_string()),
            )
            .expect("start activity must succeed");
        // Drive motion so activity enters running state
        session.on_characteristic_changed(
            "trainer-1".to_string(),
            FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
            vec![0x44, 0x00, 0xF0, 0x0A, 0xB0, 0x00, 0xD2, 0x00],
        );
        thread::sleep(Duration::from_millis(120));

        // In-ride targeted HR scan (<=12s) must succeed while trainer scan remains blocked
        session
            .dispatch_command_json(
                "devices.scan".to_string(),
                json!({ "kind": "heart_rate", "timeout_seconds": 12.0 }).to_string(),
                Some("scan-hr".to_string()),
            )
            .expect("in-ride targeted HR scan must succeed");
        let trainer_scan = session.dispatch_command_json(
            "devices.scan".to_string(),
            json!({ "kind": "trainer", "timeout_seconds": 10.0 }).to_string(),
            Some("scan-trainer".to_string()),
        );
        assert!(
            trainer_scan.is_err(),
            "in-ride trainer scan must remain blocked"
        );

        // Hot-connect HR strap during running ride without disrupting trainer or activity
        let hr_res = session
            .connect_hr_sensor("hr-polar-hot".to_string(), Some("Polar H10".to_string()))
            .expect("in-ride HR hot-connect must succeed");
        let hr_val: Value = serde_json::from_str(&hr_res).unwrap();
        assert_eq!(hr_val["kind"], "heart_rate");
        assert_eq!(hr_val["device_id"], "hr-polar-hot");

        // Feed live HR measurement packet (flags=0x00, 8-bit bpm=152)
        session.on_characteristic_changed(
            "hr-polar-hot".to_string(),
            HR_MEASUREMENT_UUID.to_string(),
            vec![0x00, 152],
        );
        let observed = wait_until(Duration::from_secs(2), || {
            session
                .get_engine_snapshot_json()
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v["telemetry"]["heart_rate"]["value"].as_f64())
                .is_some_and(|bpm| (bpm - 152.0).abs() < 0.01)
        });
        assert!(observed, "in-ride hot-connected HR 152 bpm must appear in engine telemetry");

        let snap: Value =
            serde_json::from_str(&session.get_engine_snapshot_json().unwrap()).unwrap();
        assert_eq!(snap["devices"]["trainer_connection"], "connected");
        assert_eq!(snap["devices"]["hr_connection"], "connected");
        assert!(matches!(
            snap["activity"]["state"].as_str(),
            Some("running" | "waiting_for_motion")
        ));
        let _ = session.shutdown(1_500);
    }
}
