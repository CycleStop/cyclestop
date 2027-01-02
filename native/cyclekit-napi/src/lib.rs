#![deny(clippy::all)]

pub mod ble_host;
pub mod bridge;
#[cfg(feature = "fake-adapter")]
pub mod env_fake;
#[cfg(test)]
mod rigsim_tests;
pub mod runtime_log;

use std::any::Any;
use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, Once, RwLock as StdRwLock, mpsc as std_mpsc};
use std::time::{Duration, Instant};

use napi::bindgen_prelude::*;
#[cfg(not(test))]
use napi::threadsafe_function::ThreadsafeFunctionCallMode;
use napi_derive::napi;
use cyclekit_ble::UnifiedHardwareManager;
use cyclekit_ble::btleplug_backend::BtleplugBackend;
use cyclekit_ble::rigsim_transport::{
    RIGSIM_HR_DEVICE_ID, RIGSIM_TRAINER_DEVICE_ID, RigSimBleTransport, RigSimTransportOptions,
    is_rigsim_device_id,
};
use cyclekit_ble::transport::{BleTransport, BoxFuture};
use cyclekit_core::config::RuntimeConfig;
use cyclekit_core::control_session::ControlCommandOutcome;
use cyclekit_core::domain::{
    ActivityState, CapabilitySummary, ConnectionState, DeviceKind, ScanStatus,
};
use cyclekit_core::engine::{
    EngineOptions, EnginePushEvent, EngineTime, ExternalControlExecutor, ExternalControlOutcome,
    ExternalControlRequest, CycleKitCoreEngine,
};
use cyclekit_core::error::CycleKitCoreError;
#[cfg(feature = "fake-adapter")]
use cyclekit_core::fake::FakeTransport;
use cyclekit_core::protocols::ftms::FtmsControlResultCode;
use cyclekit_core::{CONFIG_SCHEMA_VERSION, RUNTIME_API_SCHEMA_VERSION, RUNTIME_VERSION};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex as TokioMutex, mpsc as tokio_mpsc, watch};
use tokio::task::JoinHandle;

#[cfg(test)]
use crate::ble_host::BleRuntimeHost;
use crate::ble_host::{
    AutoReconnectIoResult, BleHostError, BleSafetyLimits, BleTrainerControlOp, DesktopBleTransport,
    LazyBleHost, PreparedAutoReconnectAttempt, PreparedSensorAutoReconnectAttempt,
    SensorAutoReconnectIoResult, apply_engine_events, honest_idle_shutdown_facts,
    run_auto_reconnect_io, run_sensor_auto_reconnect_io,
};
use crate::bridge::BridgePushEvent;
#[cfg(feature = "fake-adapter")]
use crate::env_fake::resolve_fake_adapter_config;

/// Default runtime shutdown budget within Electron's 5,000ms `before-quit` budget:
/// 3,800ms runtime release/disconnect + 700ms worker exit wait + 500ms hard kill.
pub const DEFAULT_SHUTDOWN_BUDGET_MS: u32 = 3_800;

/// Segment mode tick period (20Hz = 50ms) matching `kinematics::DT`.
const SEGMENT_TICK_INTERVAL_MS: u64 = 50;
/// Workout / idle tick period (10Hz = 100ms).
const WORKOUT_TICK_INTERVAL_MS: u64 = 100;

/// Bounded Tokio worker thread count for Electron UtilityProcess so background
/// BLE/engine tasks never contend with Chromium/Dawn multi-core shader compilation.
pub const TOKIO_WORKER_THREADS: usize = 2;
/// Bounded Tokio blocking thread pool cap for `spawn_blocking` command/tick calls.
pub const TOKIO_MAX_BLOCKING_THREADS: usize = 4;

fn build_bounded_tokio_runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(TOKIO_WORKER_THREADS)
        .max_blocking_threads(TOKIO_MAX_BLOCKING_THREADS)
        .thread_name("cyclekit-napi-rt")
        .enable_all()
        .build()
}

#[cfg(not(test))]
#[napi_derive::module_init]
fn init_bounded_tokio_runtime() {
    if let Ok(rt) = build_bounded_tokio_runtime() {
        napi::bindgen_prelude::create_custom_tokio_runtime(rt);
    }
}

type PushSink = Arc<dyn Fn(String) + Send + Sync>;

static PANIC_HOOK_ONCE: Once = Once::new();

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct StructuredError {
    code: String,
    stage: String,
    message: String,
}

impl StructuredError {
    fn new(code: &str, stage: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            stage: stage.to_string(),
            message: message.into(),
        }
    }

    fn from_core(err: CycleKitCoreError) -> Self {
        Self::new(err.code(), err.stage(), err.to_string())
    }

    fn from_ble_host(err: BleHostError) -> Self {
        Self {
            code: err.code,
            stage: err.stage,
            message: err.message,
        }
    }

    fn to_json_string(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| {
            r#"{"code":"SERIALIZATION_FAILED","stage":"runtime","message":"error serialization failed"}"#
                .to_string()
        })
    }

    fn into_napi(self) -> Error {
        Error::new(Status::GenericFailure, self.to_json_string())
    }
}

type CoreResult<T> = std::result::Result<T, StructuredError>;

fn set_panic_log_path(path: Option<PathBuf>) {
    runtime_log::set_log_path(path);
}

fn current_wall_unix_s() -> f64 {
    runtime_log::current_wall_unix_s()
}

fn append_panic_jsonl(message: &str, location: Option<String>, thread_name: Option<&str>) {
    runtime_log::append_panic_jsonl(message, location, thread_name);
}

fn install_panic_hook() {
    PANIC_HOOK_ONCE.call_once(|| {
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let payload_msg = format_panic_payload(info.payload());
            let location = info
                .location()
                .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()));
            let thread = std::thread::current();
            append_panic_jsonl(&payload_msg, location, thread.name());
            prev(info);
        }));
    });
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

fn catch_panic_inner<T, F: FnOnce() -> CoreResult<T>>(f: F) -> CoreResult<T> {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(res) => res,
        Err(payload) => {
            let msg = format_panic_payload(&*payload);
            Err(StructuredError::new(
                "INTERNAL_PANIC",
                "runtime",
                format!("native panic caught: {msg}"),
            ))
        }
    }
}

/// Guards any async N-API boundary so a panic inside an async task never aborts Electron (`P1-4`).
async fn guard_async_panic<F>(fut: F) -> CoreResult<String>
where
    F: std::future::Future<Output = CoreResult<String>> + Send + 'static,
{
    match tokio::spawn(fut).await {
        Ok(res) => res,
        Err(join_err) if join_err.is_panic() => {
            let msg = format_panic_payload(&*join_err.into_panic());
            Err(StructuredError::new(
                "INTERNAL_PANIC",
                "runtime",
                format!("native async panic caught: {msg}"),
            ))
        }
        Err(join_err) => Err(StructuredError::new(
            "INTERNAL_ERROR",
            "runtime",
            format!("native async task failed: {join_err}"),
        )),
    }
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddonInfo {
    pub runtime_version: String,
    pub api_schema_version: u32,
    pub config_schema_version: u32,
    pub platform: String,
    pub arch: String,
    pub ant_plus_supported: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InitOptions {
    config_path: String,
    #[serde(default)]
    fixture_dir: Option<String>,
    #[serde(default)]
    log_path: Option<String>,
    #[serde(default)]
    training_state_path: Option<String>,
    #[serde(default)]
    user_data_dir: Option<String>,
    adapter: String,
    #[serde(default)]
    fake_failures: Option<String>,
    #[serde(default)]
    fake_delays: Option<String>,
    #[serde(default)]
    utc_offset_seconds: Option<i32>,
    #[serde(default, alias = "rigsim_options")]
    rigsim_options: Option<RigSimTransportOptions>,
}

/// Synchronous in-memory engine state — NEVER held across async BLE awaits (`P0-3`).
struct EngineState {
    engine: Option<CycleKitCoreEngine>,
    hardware: UnifiedHardwareManager,
    boot_instant: Instant,
    virtual_time_offset_ms: u64,
    utc_offset_seconds: i32,
    adapter_kind: String,
    fixture_dir: Option<String>,
    log_path: Option<String>,
    training_state_path: Option<String>,
    user_data_dir: Option<String>,
    stopped: bool,
    buffered_pushes: Vec<String>,
}

impl EngineState {
    fn new() -> Self {
        Self {
            engine: None,
            hardware: UnifiedHardwareManager::new(),
            boot_instant: Instant::now(),
            virtual_time_offset_ms: 0,
            utc_offset_seconds: 0,
            adapter_kind: String::new(),
            fixture_dir: None,
            log_path: None,
            training_state_path: None,
            user_data_dir: None,
            stopped: false,
            buffered_pushes: Vec::new(),
        }
    }

    fn now_time(&self) -> EngineTime {
        let extra_s = (self.virtual_time_offset_ms as f64) / 1000.0;
        EngineTime::new(
            self.boot_instant.elapsed().as_secs_f64() + extra_s,
            current_wall_unix_s() + extra_s,
            self.utc_offset_seconds,
        )
    }

    fn buffer_frames(&mut self, frames: &[String]) {
        self.buffered_pushes.extend(frames.iter().cloned());
        if self.buffered_pushes.len() > 256 {
            let drop_count = self.buffered_pushes.len() - 128;
            self.buffered_pushes.drain(..drop_count);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanStopKind {
    Running,
    PausedForConnect,
    Cancelled,
}

struct ActiveScanHandle {
    generation: u64,
    deadline: Instant,
    cancel_tx: watch::Sender<bool>,
    stop_tx: watch::Sender<ScanStopKind>,
    task: JoinHandle<()>,
}

struct BackgroundTasks {
    tick_shutdown_tx: Option<watch::Sender<bool>>,
    tick_task: Option<JoinHandle<()>>,
    ble_worker_task: Option<JoinHandle<()>>,
    active_scan: Option<ActiveScanHandle>,
}

impl BackgroundTasks {
    fn new() -> Self {
        Self {
            tick_shutdown_tx: None,
            tick_task: None,
            ble_worker_task: None,
            active_scan: None,
        }
    }
}

struct BleControlCall {
    request: ExternalControlRequest,
    reply_tx: std_mpsc::Sender<ExternalControlOutcome>,
}

/// Bridges synchronous `CycleKitCoreEngine::execute_control` into the async BLE worker task
/// without introducing OS/tokio dependencies into `cyclekit-core` (`P0-1`, `P0-3`).
#[derive(Debug)]
struct ChannelBleControlExecutor {
    tx: tokio_mpsc::UnboundedSender<BleControlCall>,
    stopped_flag: Arc<AtomicBool>,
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
        let (reply_tx, reply_rx) = std_mpsc::channel();
        if self.tx.send(BleControlCall { request, reply_tx }).is_err() {
            return ExternalControlOutcome {
                response_code: "DISCONNECTED".to_string(),
                timed_out: false,
                error_code: Some("BLE_WORKER_STOPPED".to_string()),
                error: Some("BLE control worker is not running".to_string()),
                release_confirmation: None,
                release_steps: Vec::new(),
            };
        }
        match reply_rx.recv_timeout(Duration::from_secs(12)) {
            Ok(outcome) => outcome,
            Err(_) => ExternalControlOutcome {
                response_code: "TIMEOUT".to_string(),
                timed_out: true,
                error_code: Some("timeout".to_string()),
                error: Some("BLE control bridge timed out waiting for worker".to_string()),
                release_confirmation: None,
                release_steps: Vec::new(),
            },
        }
    }
}

fn map_request_to_ble_op(req: ExternalControlRequest) -> BleTrainerControlOp {
    match req {
        ExternalControlRequest::RequestControl => BleTrainerControlOp::RequestControl,
        ExternalControlRequest::SetErg { watts } => BleTrainerControlOp::SetErg { watts },
        ExternalControlRequest::SetFreeRide => BleTrainerControlOp::Release {
            reacquire: false,
            remaining_budget_ms: None,
        },
        ExternalControlRequest::SetSim {
            wind_mps,
            grade_percent,
            crr,
            cw,
        } => BleTrainerControlOp::SetSim {
            wind_mps,
            grade_percent,
            crr,
            cw,
        },
        ExternalControlRequest::SetManual { level } => BleTrainerControlOp::SetManual { level },
        ExternalControlRequest::Release { reacquire } => BleTrainerControlOp::Release {
            reacquire,
            remaining_budget_ms: None,
        },
    }
}

fn spawn_ble_control_worker<T: BleTransport + 'static>(
    ble_slot: Arc<TokioMutex<Option<LazyBleHost<T>>>>,
    mut rx: tokio_mpsc::UnboundedReceiver<BleControlCall>,
    mut cancel_rx: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            let call = tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        break;
                    }
                    continue;
                }
                maybe = rx.recv() => {
                    match maybe {
                        Some(c) => c,
                        None => break,
                    }
                }
            };

            let op = map_request_to_ble_op(call.request);
            let outcome = {
                let mut ble_guard = ble_slot.lock().await;
                if let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut) {
                    match ble.execute_trainer_control_decoupled(op, true).await {
                        Ok(settled) => {
                            let (response_code, timed_out, error_code, error) = match settled
                                .outcome
                            {
                                ControlCommandOutcome::Confirmed => {
                                    ("SUCCESS".to_string(), false, None, None)
                                }
                                ControlCommandOutcome::Rejected => {
                                    let code = settled
                                        .result_code
                                        .map(|c| {
                                            FtmsControlResultCode::from_u8(c)
                                                .oracle_name()
                                                .to_string()
                                        })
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
                            let (release_confirmation, release_steps) =
                                match settled.release_summary {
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
                        Err(err) => ExternalControlOutcome {
                            response_code: err.code.clone(),
                            timed_out: err.code == "BLE_TIMEOUT",
                            error_code: Some(err.code),
                            error: Some(err.message),
                            release_confirmation: None,
                            release_steps: Vec::new(),
                        },
                    }
                } else {
                    ExternalControlOutcome {
                        response_code: "TRAINER_NOT_CONNECTED".to_string(),
                        timed_out: false,
                        error_code: Some("TRAINER_NOT_CONNECTED".to_string()),
                        error: Some("BLE trainer is not connected".to_string()),
                        release_confirmation: None,
                        release_steps: Vec::new(),
                    }
                }
            };
            let _ = call.reply_tx.send(outcome);
        }
    })
}

fn node_platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

fn node_arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    }
}

fn serialize_push_events(events: Vec<EnginePushEvent>) -> Vec<String> {
    events
        .into_iter()
        .filter_map(|ev| serde_json::to_string(&BridgePushEvent::from(ev)).ok())
        .collect()
}

fn dispatch_push_frames(callback_slot: &StdRwLock<Option<PushSink>>, frames: Vec<String>) {
    if frames.is_empty() {
        return;
    }
    let cb = callback_slot.read().ok().and_then(|g| g.clone());
    if let Some(sink) = cb {
        for frame in frames {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                sink(frame);
            }));
        }
    }
}

#[cfg(feature = "fake-adapter")]
fn build_fake_transport(options: &InitOptions) -> CoreResult<FakeTransport> {
    let fake_cfg = resolve_fake_adapter_config(
        options.fake_failures.as_deref(),
        options.fake_delays.as_deref(),
    )
    .map_err(StructuredError::from_core)?;
    Ok(FakeTransport::new(fake_cfg))
}

fn parse_device_kind_param(raw: &str) -> CoreResult<DeviceKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "trainer" => Ok(DeviceKind::Trainer),
        "heart_rate" | "hr" => Ok(DeviceKind::HeartRate),
        "power_meter" | "cps" => Ok(DeviceKind::PowerMeter),
        "cadence_speed" | "cadence_sensor" | "csc" => Ok(DeviceKind::CadenceSpeed),
        other => Err(StructuredError::new(
            "INVALID_PARAMS",
            "device",
            format!("unsupported device kind: {other}"),
        )),
    }
}

fn validate_adapter_options(options: &InitOptions) -> CoreResult<()> {
    match options.adapter.as_str() {
        "fake" => {
            #[cfg(feature = "fake-adapter")]
            {
                let _ = resolve_fake_adapter_config(
                    options.fake_failures.as_deref(),
                    options.fake_delays.as_deref(),
                )
                .map_err(StructuredError::from_core)?;
                Ok(())
            }
            #[cfg(not(feature = "fake-adapter"))]
            {
                let _ = (&options.fake_failures, &options.fake_delays);
                Err(StructuredError::new(
                    "FAKE_ADAPTER_DISABLED",
                    "runtime",
                    "fake adapter is disabled in this production build",
                ))
            }
        }
        "ble" | "rigsim" => Ok(()),
        other => Err(StructuredError::new(
            "UNSUPPORTED_ADAPTER",
            "runtime",
            format!("unsupported adapter: {other}"),
        )),
    }
}

/// Acquires `engine_state` from async Tokio tasks without ever blocking a Tokio worker thread.
///
/// Fast-paths via `try_lock()` when uncontended; when a `spawn_blocking` command/tick currently
/// holds `engine_state` (for example while awaiting a synchronous `ExternalControlExecutor` reply
/// from `ble_worker_task`), yields the Tokio thread and waits on Tokio's blocking pool so
/// `ble_worker_task` is never starved or deadlocked (even on a single-threaded Tokio runtime).
async fn with_engine_state<F, R>(engine_state: &Arc<StdMutex<EngineState>>, f: F) -> CoreResult<R>
where
    F: FnOnce(&mut EngineState) -> CoreResult<R> + Send + 'static,
    R: Send + 'static,
{
    match engine_state.try_lock() {
        Ok(mut guard) => return f(&mut guard),
        Err(std::sync::TryLockError::Poisoned(_)) => {
            return Err(StructuredError::new(
                "LOCK_POISONED",
                "runtime",
                "engine lock poisoned",
            ));
        }
        Err(std::sync::TryLockError::WouldBlock) => {}
    }
    let eng_arc = Arc::clone(engine_state);
    tokio::task::spawn_blocking(move || {
        let mut guard = eng_arc.lock().map_err(|_| {
            StructuredError::new("LOCK_POISONED", "runtime", "engine lock poisoned")
        })?;
        f(&mut guard)
    })
    .await
    .map_err(|err| {
        StructuredError::new(
            "INTERNAL_ERROR",
            "runtime",
            format!("engine state task failed: {err}"),
        )
    })?
}

fn spawn_tick_loop<T: BleTransport + 'static>(
    engine_state: Arc<StdMutex<EngineState>>,
    ble_slot: Arc<TokioMutex<Option<LazyBleHost<T>>>>,
    push_callback: Arc<StdRwLock<Option<PushSink>>>,
    stopped_flag: Arc<AtomicBool>,
    cancel_tx: Arc<watch::Sender<bool>>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let (auto_reconn_tx, mut auto_reconn_rx) =
            tokio_mpsc::unbounded_channel::<(PreparedAutoReconnectAttempt, AutoReconnectIoResult)>(
            );
        // Persist completed auto-reconnect results across ticks (`R2-02`) so a busy `ble_slot.try_lock()`
        // NEVER drops a completion or wedges `auto_reconnect_in_flight = true`.
        let mut pending_reconn_completions: VecDeque<(
            PreparedAutoReconnectAttempt,
            AutoReconnectIoResult,
        )> = VecDeque::new();
        // Dedicated non-blocking channel for auxiliary sensor (Polar HR / CPS / CSC) auto-reconnect
        // so sensor recovery works both during active rides and idle without touching trainer control.
        let (sensor_reconn_tx, mut sensor_reconn_rx) = tokio_mpsc::unbounded_channel::<(
            PreparedSensorAutoReconnectAttempt,
            SensorAutoReconnectIoResult,
        )>();
        let mut pending_sensor_reconn_completions: VecDeque<(
            PreparedSensorAutoReconnectAttempt,
            SensorAutoReconnectIoResult,
        )> = VecDeque::new();

        loop {
            let interval_ms = {
                if stopped_flag.load(Ordering::Acquire) || *shutdown_rx.borrow() {
                    break;
                }
                match engine_state.try_lock() {
                    Ok(guard) => {
                        if guard.stopped {
                            break;
                        }
                        match guard.engine.as_ref() {
                            Some(engine) if engine.is_segment_mode() => SEGMENT_TICK_INTERVAL_MS,
                            _ => WORKOUT_TICK_INTERVAL_MS,
                        }
                    }
                    Err(std::sync::TryLockError::WouldBlock) => WORKOUT_TICK_INTERVAL_MS,
                    Err(std::sync::TryLockError::Poisoned(_)) => break,
                }
            };

            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(interval_ms)) => {}
            }

            if stopped_flag.load(Ordering::Acquire) || *shutdown_rx.borrow() {
                break;
            }

            // 1. Non-blocking BLE drain + off-tick-loop `#11` auto-reconnect scheduling
            // (`P0-3`, `AUD-05`, `R2-02`, `R2-03`, `R2-04`).
            // `tick_loop` NEVER awaits BLE connect, subscribe, or disconnect cleanup; all I/O runs
            // on a spawned task and delivers its result back into `pending_reconn_completions`,
            // which is drained ONLY when `ble_slot.try_lock()` succeeds and applied synchronously.
            let mut ble_events = Vec::new();
            while let Ok(done) = auto_reconn_rx.try_recv() {
                pending_reconn_completions.push_back(done);
            }
            while let Ok(done) = sensor_reconn_rx.try_recv() {
                pending_sensor_reconn_completions.push_back(done);
            }
            if let Ok(mut ble_guard) = ble_slot.try_lock()
                && let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut)
            {
                let drain_res = catch_panic_inner(|| Ok(ble.drain_transport_events_buffered()));
                if let Ok(ev) = drain_res {
                    ble_events = ev;
                }
                while let Some((req, io_res)) = pending_reconn_completions.pop_front() {
                    if let Some(reconn_ev) = ble.complete_auto_reconnect_attempt(req, io_res) {
                        ble_events.push(reconn_ev);
                    }
                }
                while let Some((req, io_res)) = pending_sensor_reconn_completions.pop_front() {
                    if let Some(reconn_ev) = ble.complete_sensor_auto_reconnect_attempt(req, io_res)
                    {
                        ble_events.push(reconn_ev);
                    }
                }
                if !stopped_flag.load(Ordering::Acquire) {
                    if let Some((transport, req, attempt_cancel_rx)) =
                        ble.prepare_due_auto_reconnect()
                    {
                        let tx = auto_reconn_tx.clone();
                        let cancel_rx = cancel_tx.subscribe();
                        tokio::spawn(async move {
                            let io_res = run_auto_reconnect_io(
                                transport,
                                req.clone(),
                                cancel_rx,
                                attempt_cancel_rx,
                            )
                            .await;
                            let _ = tx.send((req, io_res));
                        });
                    }
                    for (transport, req, attempt_cancel_rx) in
                        ble.prepare_due_sensor_auto_reconnects()
                    {
                        let tx = sensor_reconn_tx.clone();
                        let cancel_rx = cancel_tx.subscribe();
                        tokio::spawn(async move {
                            let io_res = run_sensor_auto_reconnect_io(
                                transport,
                                req.clone(),
                                cancel_rx,
                                attempt_cancel_rx,
                            )
                            .await;
                            let _ = tx.send((req, io_res));
                        });
                    }
                }
            }

            // 2. Run engine tick inside `spawn_blocking` so 1Hz RAMP / SIM / completion control
            // writes through `ExternalControlExecutor` NEVER block Tokio workers (`P0-1`, `P1-4`).
            let eng_arc = Arc::clone(&engine_state);
            let cb_arc = Arc::clone(&push_callback);
            let tick_out = tokio::task::spawn_blocking(move || {
                catch_panic_inner(|| {
                    let mut guard = eng_arc.lock().map_err(|_| {
                        StructuredError::new("LOCK_POISONED", "runtime", "engine lock poisoned")
                    })?;
                    if guard.stopped {
                        return Ok((Vec::new(), false));
                    }
                    let now = guard.now_time();
                    let has_callback = cb_arc.read().ok().is_some_and(|slot| slot.is_some());
                    let mut drained = Vec::new();
                    let mut activity_active = false;
                    if let Some(engine) = guard.engine.as_mut() {
                        if !ble_events.is_empty() {
                            apply_engine_events(ble_events, engine, now);
                        }
                        let should_tick = engine.activity().is_some_and(|a| {
                            matches!(
                                a.state,
                                ActivityState::WaitingForMotion | ActivityState::Running
                            )
                        });
                        #[cfg(feature = "fake-adapter")]
                        {
                            let _ = engine.pump_fake_telemetry(now);
                        }
                        if should_tick {
                            let _ = engine.tick(now);
                        }
                        activity_active = engine.is_activity_active();
                        drained = serialize_push_events(engine.drain_push_events());
                    }
                    if !has_callback && !drained.is_empty() {
                        guard.buffer_frames(&drained);
                        Ok((Vec::new(), activity_active))
                    } else {
                        Ok((drained, activity_active))
                    }
                })
            })
            .await;

            let (frames, activity_active) = match tick_out {
                Ok(Ok(pair)) => pair,
                Ok(Err(err)) => {
                    let warning = BridgePushEvent::Warning {
                        code: err.code,
                        message: err.message,
                        details: None,
                    };
                    let warn_frames = serde_json::to_string(&warning).into_iter().collect();
                    (warn_frames, false)
                }
                Err(join_err) => {
                    let msg = if join_err.is_panic() {
                        format_panic_payload(&*join_err.into_panic())
                    } else {
                        join_err.to_string()
                    };
                    let warning = BridgePushEvent::Warning {
                        code: "INTERNAL_PANIC".to_string(),
                        message: format!("tick loop panic caught: {msg}"),
                        details: None,
                    };
                    let warn_frames = serde_json::to_string(&warning).into_iter().collect();
                    (warn_frames, false)
                }
            };

            if let Ok(mut ble_guard) = ble_slot.try_lock()
                && let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut)
            {
                ble.set_activity_active(activity_active);
            }

            dispatch_push_frames(&push_callback, frames);
        }
    })
}

#[napi]
pub fn addon_info() -> AddonInfo {
    match catch_unwind(AssertUnwindSafe(|| {
        install_panic_hook();
        let hardware = UnifiedHardwareManager::new();
        AddonInfo {
            runtime_version: RUNTIME_VERSION.to_string(),
            api_schema_version: RUNTIME_API_SCHEMA_VERSION,
            config_schema_version: CONFIG_SCHEMA_VERSION,
            platform: node_platform().to_string(),
            arch: node_arch().to_string(),
            ant_plus_supported: hardware.ant_plus_supported(),
        }
    })) {
        Ok(info) => info,
        Err(_) => AddonInfo {
            runtime_version: RUNTIME_VERSION.to_string(),
            api_schema_version: RUNTIME_API_SCHEMA_VERSION,
            config_schema_version: CONFIG_SCHEMA_VERSION,
            platform: node_platform().to_string(),
            arch: node_arch().to_string(),
            ant_plus_supported: false,
        },
    }
}

/// Contract-test helper returning serialized wire frames for Node/Vitest validation.
#[cfg(feature = "fake-adapter")]
#[napi]
pub fn contract_sample_push_frames_json() -> Result<String> {
    catch_panic_inner(|| {
        let frames = bridge::sample_contract_push_frames();
        serde_json::to_string(&frames)
            .map_err(|err| StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string()))
    })
    .map_err(StructuredError::into_napi)
}

trait LazyBleInitializer: BleTransport + Sized + 'static {
    fn ensure_lazy_ready<'a>(
        lazy: &'a mut LazyBleHost<Self>,
        cancel_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'a, std::result::Result<(), BleHostError>>;

    fn as_rigsim(&self) -> Option<&RigSimBleTransport> {
        None
    }
}

impl LazyBleInitializer for BtleplugBackend {
    fn ensure_lazy_ready<'a>(
        lazy: &'a mut LazyBleHost<Self>,
        cancel_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'a, std::result::Result<(), BleHostError>> {
        Box::pin(async move { lazy.ensure_ready_with_cancel(cancel_rx).await.map(|_| ()) })
    }
}

impl LazyBleInitializer for DesktopBleTransport {
    fn ensure_lazy_ready<'a>(
        lazy: &'a mut LazyBleHost<Self>,
        cancel_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'a, std::result::Result<(), BleHostError>> {
        Box::pin(async move { lazy.ensure_ready_with_cancel(cancel_rx).await.map(|_| ()) })
    }

    fn as_rigsim(&self) -> Option<&RigSimBleTransport> {
        DesktopBleTransport::as_rigsim(self)
    }
}

/// Generic host core shared by production `CycleKitNativeHost` (`BtleplugBackend`) and
/// `--no-default-features` mock-`BleTransport` end-to-end tests (`P0-1`, `P0-3`).
struct CycleKitNativeHostCore<T: BleTransport + 'static> {
    engine_state: Arc<StdMutex<EngineState>>,
    ble_slot: Arc<TokioMutex<Option<LazyBleHost<T>>>>,
    push_callback: Arc<StdRwLock<Option<PushSink>>>,
    stopped_flag: Arc<AtomicBool>,
    cancel_tx: Arc<watch::Sender<bool>>,
    tasks: Arc<TokioMutex<BackgroundTasks>>,
}

impl<T: BleTransport + 'static> Clone for CycleKitNativeHostCore<T> {
    fn clone(&self) -> Self {
        Self {
            engine_state: Arc::clone(&self.engine_state),
            ble_slot: Arc::clone(&self.ble_slot),
            push_callback: Arc::clone(&self.push_callback),
            stopped_flag: Arc::clone(&self.stopped_flag),
            cancel_tx: Arc::clone(&self.cancel_tx),
            tasks: Arc::clone(&self.tasks),
        }
    }
}

impl<T: BleTransport + 'static> CycleKitNativeHostCore<T> {
    fn new() -> Self {
        install_panic_hook();
        let (cancel_tx, _) = watch::channel(false);
        Self {
            engine_state: Arc::new(StdMutex::new(EngineState::new())),
            ble_slot: Arc::new(TokioMutex::new(None)),
            push_callback: Arc::new(StdRwLock::new(None)),
            stopped_flag: Arc::new(AtomicBool::new(false)),
            cancel_tx: Arc::new(cancel_tx),
            tasks: Arc::new(TokioMutex::new(BackgroundTasks::new())),
        }
    }

    #[cfg(test)]
    fn with_ready_ble(ble_host: BleRuntimeHost<T>, cancel_tx: watch::Sender<bool>) -> Self {
        install_panic_hook();
        Self {
            engine_state: Arc::new(StdMutex::new(EngineState::new())),
            ble_slot: Arc::new(TokioMutex::new(Some(LazyBleHost::Ready(Box::new(
                ble_host,
            ))))),
            push_callback: Arc::new(StdRwLock::new(None)),
            stopped_flag: Arc::new(AtomicBool::new(false)),
            cancel_tx: Arc::new(cancel_tx),
            tasks: Arc::new(TokioMutex::new(BackgroundTasks::new())),
        }
    }

    fn set_push_sink(&self, sink: Option<PushSink>) -> CoreResult<()> {
        catch_panic_inner(|| {
            if self.stopped_flag.load(Ordering::Acquire) && sink.is_some() {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            if let Ok(mut slot) = self.push_callback.write() {
                *slot = sink;
            }
            Ok(())
        })
    }

    fn ping_inner(&self) -> CoreResult<String> {
        catch_panic_inner(|| {
            if self.stopped_flag.load(Ordering::Acquire) {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            Ok("pong".to_string())
        })
    }

    async fn drain_push_frames_inner(&self) -> CoreResult<String> {
        catch_panic_inner(|| {
            let mut guard = self.engine_state.lock().map_err(|_| {
                StructuredError::new("LOCK_POISONED", "runtime", "engine lock poisoned")
            })?;
            if guard.stopped {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            let mut frames = std::mem::take(&mut guard.buffered_pushes);
            if let Some(ref mut engine) = guard.engine {
                frames.extend(serialize_push_events(engine.drain_push_events()));
            }
            let parsed: Vec<serde_json::Value> = frames
                .into_iter()
                .filter_map(|s| serde_json::from_str(&s).ok())
                .collect();
            serde_json::to_string(&parsed).map_err(|err| {
                StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
            })
        })
    }

    async fn init_with_ble_initializer<F>(
        &self,
        options_json: Option<String>,
        preserve_existing_ble: bool,
        make_lazy_ble: F,
    ) -> CoreResult<String>
    where
        F: FnOnce() -> Option<LazyBleHost<T>>,
    {
        if self.stopped_flag.load(Ordering::Acquire) {
            return Err(StructuredError::new(
                "RUNTIME_STOPPED",
                "runtime",
                "runtime host has been shut down and cannot be re-initialized; spawn a new host",
            ));
        }
        let raw_options = options_json.unwrap_or_default();
        if raw_options.trim().is_empty() {
            return Err(StructuredError::new(
                "INVALID_INIT_OPTIONS",
                "runtime",
                "init options JSON is required",
            ));
        }
        let options: InitOptions = serde_json::from_str(&raw_options).map_err(|err| {
            StructuredError::new(
                "INVALID_INIT_OPTIONS",
                "runtime",
                format!("invalid init options JSON: {err}"),
            )
        })?;

        if options.config_path.trim().is_empty() {
            return Err(StructuredError::new(
                "INVALID_CONFIG",
                "runtime",
                "configPath must be a non-empty file path",
            ));
        }
        let config = RuntimeConfig::from_file(Path::new(&options.config_path))
            .map_err(StructuredError::from_core)?;

        validate_adapter_options(&options)?;

        // Install global zero-dep tracing -> runtime.jsonl bridge once and configure shared log path.
        runtime_log::install_tracing_subscriber();
        if let Some(ref lp) = options.log_path {
            set_panic_log_path(Some(PathBuf::from(lp)));
        }

        // `R2-01`: Validate `CYCLEKIT_BLE_MAX_ERG_WATTS` / `CYCLEKIT_BLE_MAX_ERG_WATTS` strictly at
        // BLE/RigSim runtime init so invalid values fail closed immediately with `INVALID_SAFETY_LIMIT`.
        let is_ble = options.adapter == "ble" || options.adapter == "rigsim";
        let max_erg_watts = if is_ble {
            let limits = BleSafetyLimits::from_env().map_err(|err| {
                let structured = StructuredError::from_ble_host(err);
                runtime_log::error(
                    "cyclekit-napi",
                    "runtime.init",
                    serde_json::json!({
                        "adapter": options.adapter,
                        "fake_adapter_compiled": cfg!(feature = "fake-adapter"),
                        "error_code": structured.code,
                    }),
                );
                structured
            })?;
            Some(limits.max_erg_watts)
        } else {
            None
        };

        let boot_instant = Instant::now();
        let utc_offset = options.utc_offset_seconds.unwrap_or(0);
        let initial_time = EngineTime::new(0.0, current_wall_unix_s(), utc_offset);

        let engine_opts = EngineOptions {
            user_data_dir: options.user_data_dir.as_deref().map(PathBuf::from),
            training_state_path: options.training_state_path.as_deref().map(PathBuf::from),
            fixture_dir: options.fixture_dir.as_deref().map(PathBuf::from),
            initial_time: Some(initial_time),
        };

        let (ble_ctrl_tx, ble_ctrl_rx) = if is_ble {
            let (tx, rx) = tokio_mpsc::unbounded_channel();
            (Some(tx), Some(rx))
        } else {
            (None, None)
        };

        let adapter_for_log = options.adapter.clone();
        let (engine, summary_json) = catch_panic_inner(|| {
            let mut engine = CycleKitCoreEngine::with_options(config, engine_opts);
            if let Some(tx) = ble_ctrl_tx {
                engine.attach_external_control(Arc::new(ChannelBleControlExecutor {
                    tx,
                    stopped_flag: Arc::clone(&self.stopped_flag),
                }));
            }
            #[cfg(feature = "fake-adapter")]
            if options.adapter == "fake" {
                let transport = build_fake_transport(&options)?;
                engine.attach_fake_transport(transport);
            }
            let summary = engine.health_summary();
            let summary_json = serde_json::to_string(&summary).map_err(|err| {
                StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
            })?;
            Ok((engine, summary_json))
        })?;

        // Tear down any previous background tasks before installing the new engine.
        self.cancel_active_scan().await;
        {
            let mut tasks = self.tasks.lock().await;
            if let Some(tx) = tasks.tick_shutdown_tx.take() {
                let _ = tx.send(true);
            }
            if let Some(handle) = tasks.tick_task.take() {
                handle.abort();
            }
            if let Some(handle) = tasks.ble_worker_task.take() {
                handle.abort();
            }
        }

        if !preserve_existing_ble {
            let mut ble_guard = self.ble_slot.lock().await;
            *ble_guard = if is_ble { make_lazy_ble() } else { None };
        }

        {
            let mut guard = self.engine_state.lock().map_err(|_| {
                StructuredError::new("LOCK_POISONED", "runtime", "engine lock poisoned")
            })?;
            if guard.stopped {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime host has been shut down and cannot be re-initialized; spawn a new host",
                ));
            }
            guard.engine = Some(engine);
            guard.boot_instant = boot_instant;
            guard.virtual_time_offset_ms = 0;
            guard.utc_offset_seconds = utc_offset;
            guard.adapter_kind = options.adapter;
            guard.fixture_dir = options.fixture_dir;
            guard.log_path = options.log_path;
            guard.training_state_path = options.training_state_path;
            guard.user_data_dir = options.user_data_dir;
            guard.buffered_pushes.clear();
            let _ = (
                guard.hardware.ant_plus_supported(),
                &guard.adapter_kind,
                &guard.fixture_dir,
                &guard.log_path,
                &guard.training_state_path,
                &guard.user_data_dir,
            );
        }

        {
            let mut tasks = self.tasks.lock().await;
            if let Some(rx) = ble_ctrl_rx {
                tasks.ble_worker_task = Some(spawn_ble_control_worker(
                    Arc::clone(&self.ble_slot),
                    rx,
                    self.cancel_tx.subscribe(),
                ));
            }
            let (shutdown_tx, shutdown_rx) = watch::channel(false);
            tasks.tick_shutdown_tx = Some(shutdown_tx);
            tasks.tick_task = Some(spawn_tick_loop(
                Arc::clone(&self.engine_state),
                Arc::clone(&self.ble_slot),
                Arc::clone(&self.push_callback),
                Arc::clone(&self.stopped_flag),
                Arc::clone(&self.cancel_tx),
                shutdown_rx,
            ));
        }

        runtime_log::info(
            "cyclekit-napi",
            "runtime.init",
            serde_json::json!({
                "adapter": adapter_for_log,
                "max_erg_watts": max_erg_watts,
                "fake_adapter_compiled": cfg!(feature = "fake-adapter"),
            }),
        );

        Ok(summary_json)
    }

    async fn health_inner(&self) -> CoreResult<String> {
        with_engine_state(&self.engine_state, |guard| {
            catch_panic_inner(|| {
                if guard.stopped {
                    return Err(StructuredError::new(
                        "RUNTIME_STOPPED",
                        "runtime",
                        "runtime has already been shut down",
                    ));
                }
                let engine = guard.engine.as_ref().ok_or_else(|| {
                    StructuredError::new(
                        "RUNTIME_NOT_INITIALIZED",
                        "runtime",
                        "runtime must be initialized before querying health",
                    )
                })?;
                serde_json::to_string(&engine.health_summary()).map_err(|err| {
                    StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                })
            })
        })
        .await
    }

    async fn flush_buffered_ble_events_into_engine(&self) {
        let events = if let Ok(mut ble_guard) = self.ble_slot.try_lock()
            && let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut)
        {
            ble.drain_transport_events_buffered()
        } else {
            Vec::new()
        };
        if !events.is_empty() {
            // Execute `apply_engine_events` inside `spawn_blocking` because telemetry transitions
            // (e.g. `WaitingForMotion -> Running`) can synchronously invoke
            // `ExternalControlExecutor::execute` (`reply_rx.recv_timeout`), which MUST never
            // block a Tokio async worker thread or starve `ble_worker_task`.
            let eng_arc = Arc::clone(&self.engine_state);
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut guard) = eng_arc.lock()
                    && !guard.stopped
                {
                    let now = guard.now_time();
                    if let Some(engine) = guard.engine.as_mut() {
                        apply_engine_events(events, engine, now);
                    }
                }
            })
            .await;
        }
    }

    async fn dispatch_engine_command(
        &self,
        method: String,
        params: serde_json::Value,
        request_id: Option<String>,
    ) -> CoreResult<String> {
        if matches!(
            method.as_str(),
            "activity.create" | "activity.create_segment" | "activity.start"
        ) {
            // Ensure any resumed background BLE discovery scan stops cleanly before entering
            // an activity so `ble_slot` is immediately free for ERG/SIM control writes (`HG-01`).
            self.cancel_active_scan().await;
        }

        // Flush any buffered BLE telemetry/disconnects before dispatching engine command.
        self.flush_buffered_ble_events_into_engine().await;

        let eng_arc = Arc::clone(&self.engine_state);
        let cb_arc = Arc::clone(&self.push_callback);

        // Execute inside `spawn_blocking` so any synchronous `ExternalControlExecutor::execute`
        // call safely awaits the async BLE worker without blocking Tokio worker threads (`P0-1`, `P0-3`).
        let join_res = tokio::task::spawn_blocking(move || {
            catch_panic_inner(|| {
                let mut guard = eng_arc.lock().map_err(|_| {
                    StructuredError::new("LOCK_POISONED", "runtime", "engine lock poisoned")
                })?;
                if guard.stopped {
                    return Err(StructuredError::new(
                        "RUNTIME_STOPPED",
                        "runtime",
                        "runtime has already been shut down",
                    ));
                }
                let now = guard.now_time();
                let has_callback = cb_arc.read().ok().is_some_and(|slot| slot.is_some());
                let engine = guard.engine.as_mut().ok_or_else(|| {
                    StructuredError::new(
                        "RUNTIME_NOT_INITIALIZED",
                        "runtime",
                        "runtime must be initialized before dispatching commands",
                    )
                })?;
                let res = engine.dispatch_command(&method, &params, now, request_id.as_deref());
                let events = engine.drain_push_events();
                let activity_active = engine.is_activity_active();
                let val = res.map_err(StructuredError::from_core)?;
                let lifecycle_facts =
                    capture_activity_lifecycle_facts(&method, &params, &val, engine, now);
                let frames = serialize_push_events(events);
                if !has_callback {
                    guard.buffer_frames(&frames);
                }
                let json_str = serde_json::to_string(&val).map_err(|err| {
                    StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                })?;
                Ok((
                    json_str,
                    lifecycle_facts,
                    if has_callback { frames } else { Vec::new() },
                    activity_active,
                ))
            })
        })
        .await;

        let (result_json, lifecycle_facts, push_frames, activity_active) = match join_res {
            Ok(res) => res?,
            Err(join_err) if join_err.is_panic() => {
                let msg = format_panic_payload(&*join_err.into_panic());
                return Err(StructuredError::new(
                    "INTERNAL_PANIC",
                    "runtime",
                    format!("native command panic caught: {msg}"),
                ));
            }
            Err(join_err) => {
                return Err(StructuredError::new(
                    "INTERNAL_ERROR",
                    "runtime",
                    format!("command task failed: {join_err}"),
                ));
            }
        };

        if let Some(facts) = lifecycle_facts {
            emit_activity_lifecycle_logs(facts);
        }

        // Sync activity_active & flush any events received during control settlement.
        if let Ok(mut ble_guard) = self.ble_slot.try_lock()
            && let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut)
        {
            ble.set_activity_active(activity_active);
        }
        self.flush_buffered_ble_events_into_engine().await;
        dispatch_push_frames(&self.push_callback, push_frames);
        Ok(result_json)
    }

    async fn finalize_ble_device_result(&self, val: serde_json::Value) -> CoreResult<String> {
        let cb_arc = Arc::clone(&self.push_callback);
        let (json_str, push_frames) = with_engine_state(&self.engine_state, move |guard| {
            let has_callback = cb_arc.read().ok().is_some_and(|slot| slot.is_some());
            let events = guard
                .engine
                .as_mut()
                .map(CycleKitCoreEngine::drain_push_events)
                .unwrap_or_default();
            let frames = serialize_push_events(events);
            if !has_callback {
                guard.buffer_frames(&frames);
            }
            let json_str = serde_json::to_string(&val).map_err(|err| {
                StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
            })?;
            Ok((json_str, if has_callback { frames } else { Vec::new() }))
        })
        .await?;
        dispatch_push_frames(&self.push_callback, push_frames);
        Ok(json_str)
    }

    async fn cancel_active_scan(&self) {
        let active = {
            let mut tasks = self.tasks.lock().await;
            tasks.active_scan.take()
        };
        if let Some(handle) = active {
            let _ = handle.stop_tx.send(ScanStopKind::Cancelled);
            let _ = handle.cancel_tx.send(true);
            let _ = tokio::time::timeout(Duration::from_millis(400), handle.task).await;
        }
    }

    /// Pauses an active background streaming scan around `devices.connect` WITHOUT finalizing
    /// `scan.status = Completed`, returning `(generation, deadline)` so the scan can automatically
    /// resume for its remaining window once `devices.connect` returns (`HG-01`).
    async fn pause_active_scan_for_connect(&self) -> Option<(u64, Instant)> {
        let active = {
            let mut tasks = self.tasks.lock().await;
            tasks.active_scan.take()
        };
        let handle = active?;
        if handle.task.is_finished() {
            let _ = handle.task.await;
            return None;
        }
        let generation = handle.generation;
        let deadline = handle.deadline;
        let _ = handle.stop_tx.send(ScanStopKind::PausedForConnect);
        let _ = handle.cancel_tx.send(true);
        let _ = tokio::time::timeout(Duration::from_millis(400), handle.task).await;
        Some((generation, deadline))
    }

    async fn spawn_streaming_scan_task(
        &self,
        generation: u64,
        timeout_ms: u64,
        deadline: Instant,
        preserve_discovered: bool,
    ) {
        let (scan_cancel_tx, scan_cancel_rx) = watch::channel(false);
        let (stop_tx, stop_rx) = watch::channel(ScanStopKind::Running);
        let (progress_tx, mut progress_rx) = tokio_mpsc::unbounded_channel();
        let eng_progress = Arc::clone(&self.engine_state);
        let cb_progress = Arc::clone(&self.push_callback);
        let progress_task = tokio::spawn(async move {
            while let Some(devices) = progress_rx.recv().await {
                let cb_inner = Arc::clone(&cb_progress);
                let Ok(Some(frames)) = with_engine_state(&eng_progress, move |guard| {
                    if guard.stopped {
                        return Ok(None);
                    }
                    let now = guard.now_time();
                    let has_callback = cb_inner.read().ok().is_some_and(|slot| slot.is_some());
                    let frames = if let Some(engine) = guard.engine.as_mut() {
                        if engine.update_external_scan_progress(generation, devices, now) {
                            serialize_push_events(engine.drain_push_events())
                        } else {
                            Vec::new()
                        }
                    } else {
                        Vec::new()
                    };
                    if !has_callback {
                        guard.buffer_frames(&frames);
                        Ok(Some(Vec::new()))
                    } else {
                        Ok(Some(frames))
                    }
                })
                .await
                else {
                    break;
                };
                dispatch_push_frames(&cb_progress, frames);
            }
        });

        let ble_slot_bg = Arc::clone(&self.ble_slot);
        let eng_bg = Arc::clone(&self.engine_state);
        let cb_bg = Arc::clone(&self.push_callback);
        let stopped_bg = Arc::clone(&self.stopped_flag);
        let scan_task = tokio::spawn(async move {
            let (scan_result, final_devices) = {
                let mut ble_guard = ble_slot_bg.lock().await;
                if let Some(ready) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut) {
                    let res = ready
                        .run_streaming_scan_with_options(
                            timeout_ms,
                            scan_cancel_rx,
                            Some(progress_tx),
                            preserve_discovered,
                        )
                        .await;
                    let devices = ready.discovered_devices();
                    (res, devices)
                } else {
                    drop(progress_tx);
                    (
                        Err(BleHostError::device(
                            "RUNTIME_NOT_INITIALIZED",
                            "BLE host not initialized",
                        )),
                        Vec::new(),
                    )
                }
            };
            // Wait briefly for incremental progress updates to flush before emitting final status.
            let _ = tokio::time::timeout(Duration::from_millis(150), progress_task).await;

            if stopped_bg.load(Ordering::Acquire) {
                return;
            }
            if *stop_rx.borrow() == ScanStopKind::PausedForConnect {
                // Paused around `devices.connect` (`HG-01`): keep `scan.status = Scanning` intact
                // so `resume_paused_scan_after_connect` can continue under the same generation.
                return;
            }
            let final_status = match &scan_result {
                Ok(_) => ScanStatus::Completed,
                Err(e) if e.code == "SCAN_CANCELLED" => ScanStatus::Completed,
                Err(e) if e.code == "SHUTDOWN_CANCELLED" => return,
                Err(_) => ScanStatus::Error,
            };
            let cb_inner = Arc::clone(&cb_bg);
            let Ok(Some(frames)) = with_engine_state(&eng_bg, move |guard| {
                if guard.stopped {
                    return Ok(None);
                }
                let now = guard.now_time();
                let has_callback = cb_inner.read().ok().is_some_and(|slot| slot.is_some());
                let frames = if let Some(engine) = guard.engine.as_mut() {
                    if engine.finish_external_scan(
                        generation,
                        Some(final_devices),
                        final_status,
                        now,
                    ) {
                        serialize_push_events(engine.drain_push_events())
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                };
                if !has_callback {
                    guard.buffer_frames(&frames);
                    Ok(Some(Vec::new()))
                } else {
                    Ok(Some(frames))
                }
            })
            .await
            else {
                return;
            };
            dispatch_push_frames(&cb_bg, frames);
        });

        let mut tasks = self.tasks.lock().await;
        tasks.active_scan = Some(ActiveScanHandle {
            generation,
            deadline,
            cancel_tx: scan_cancel_tx,
            stop_tx,
            task: scan_task,
        });
    }

    async fn resume_paused_scan_after_connect(&self, generation: u64, deadline: Instant) {
        if self.stopped_flag.load(Ordering::Acquire) {
            return;
        }
        let Ok(still_scanning_same_gen) = with_engine_state(&self.engine_state, move |guard| {
            if guard.stopped {
                return Ok(false);
            }
            Ok(guard.engine.as_ref().is_some_and(|engine| {
                !engine.activity_is_ending()
                    && engine.devices().scan_status == ScanStatus::Scanning
                    && engine.devices().scan_generation == generation
            }))
        })
        .await
        else {
            return;
        };
        if !still_scanning_same_gen {
            return;
        }

        // If another scan was already installed concurrently, leave it untouched.
        if self.tasks.lock().await.active_scan.is_some() {
            return;
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining > Duration::from_millis(250) {
            let rem_ms = remaining.as_millis().min(u128::from(u64::MAX)) as u64;
            self.spawn_streaming_scan_task(generation, rem_ms, deadline, true)
                .await;
            return;
        }

        // Remaining scan window <= 250ms (or already expired): finalize cleanly as Completed.
        let final_devices = {
            let mut ble_guard = self.ble_slot.lock().await;
            ble_guard
                .as_mut()
                .and_then(LazyBleHost::as_ready_mut)
                .map(|ble| ble.discovered_devices())
                .unwrap_or_default()
        };
        let cb_arc = Arc::clone(&self.push_callback);
        let Ok(Some(frames)) = with_engine_state(&self.engine_state, move |guard| {
            if guard.stopped {
                return Ok(None);
            }
            let now = guard.now_time();
            let has_callback = cb_arc.read().ok().is_some_and(|slot| slot.is_some());
            let frames = if let Some(engine) = guard.engine.as_mut() {
                if engine.finish_external_scan(
                    generation,
                    Some(final_devices),
                    ScanStatus::Completed,
                    now,
                ) {
                    serialize_push_events(engine.drain_push_events())
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            };
            if !has_callback {
                guard.buffer_frames(&frames);
                Ok(Some(Vec::new()))
            } else {
                Ok(Some(frames))
            }
        })
        .await
        else {
            return;
        };
        dispatch_push_frames(&self.push_callback, frames);
    }

    async fn shutdown_inner(&self, budget_ms: Option<u32>) -> CoreResult<String> {
        let shutdown_started = Instant::now();
        let effective_budget_ms = budget_ms.unwrap_or(DEFAULT_SHUTDOWN_BUDGET_MS);

        // 1. Signal immediate cancellation BEFORE waiting on any mutex (`P0-3`):
        // cancels any in-flight scan (10s), connect (10s), reconnect (30s), or control write (< 1ms)!
        self.stopped_flag.store(true, Ordering::Release);
        let _ = self.cancel_tx.send(true);
        self.cancel_active_scan().await;

        // Drop JS push callback so Node's event loop is never kept alive post-shutdown.
        if let Ok(mut slot) = self.push_callback.write() {
            *slot = None;
        }

        let (tick_task, ble_worker_task) = {
            let mut tasks = self.tasks.lock().await;
            if let Some(tx) = tasks.tick_shutdown_tx.take() {
                let _ = tx.send(true);
            }
            (tasks.tick_task.take(), tasks.ble_worker_task.take())
        };

        // 2. Check current trainer control_uncertain flag & adapter mode without holding engine_state across BLE await.
        let (is_ble, trainer_uncertain, now_time) =
            with_engine_state(&self.engine_state, |guard| {
                guard.stopped = true;
                guard.buffered_pushes.clear();
                let is_ble = guard.adapter_kind == "ble" || guard.adapter_kind == "rigsim";
                let uncertain = guard
                    .engine
                    .as_ref()
                    .is_some_and(|e| e.devices().control_uncertain);
                if let Some(ref mut engine) = guard.engine {
                    // Detach external control executor so no late synchronous write can fire post-shutdown.
                    engine.detach_external_control();
                }
                Ok((is_ble, uncertain, guard.now_time()))
            })
            .await?;

        // 3. Execute bounded BLE release + disconnect WITHOUT holding engine_state (`P0-3`, `P1-5`).
        let ble_slot_taken = {
            let mut ble_guard = self.ble_slot.lock().await;
            ble_guard.take()
        };

        let mut wal_flushed = false;
        let mut shutdown_fit_finalized: Option<serde_json::Value> = None;
        let (payload_json, facts_val) = match ble_slot_taken {
            Some(LazyBleHost::Ready(mut ble)) => {
                let outcome = ble
                    .shutdown_ble_only(effective_budget_ms, trainer_uncertain)
                    .await;
                let release_attempted = outcome.release_attempted;
                let release_confirmed = outcome.release_confirmed;
                let release_payload = outcome.release_payload;
                let (flushed, fit_fin) = with_engine_state(&self.engine_state, move |guard| {
                    let mut flushed = false;
                    let mut fit_fin = None;
                    if let Some(mut engine) = guard.engine.take() {
                        let final_now = guard.now_time();
                        let was_active = engine.is_activity_active();
                        // `P1-5`: finalize active workout / FIT WAL with exact BLE release truth!
                        engine.finalize_for_external_shutdown(
                            final_now,
                            release_attempted,
                            release_confirmed,
                            release_payload,
                        );
                        if was_active {
                            fit_fin = engine
                                .snapshot(final_now)
                                .get("fit_recording")
                                .filter(|v| v.is_object())
                                .cloned();
                        }
                        flushed = true;
                    }
                    Ok((flushed, fit_fin))
                })
                .await?;
                wal_flushed = flushed;
                shutdown_fit_finalized = fit_fin;
                let json = serde_json::to_string(&outcome.facts).map_err(|err| {
                    StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                })?;
                (json, outcome.facts)
            }
            Some(LazyBleHost::Uninitialized) => {
                // `P1-5`: Even if BLE was never initialized, still finalize any active engine WAL!
                let (flushed, fit_fin) = with_engine_state(&self.engine_state, |guard| {
                    let mut flushed = false;
                    let mut fit_fin = None;
                    if let Some(mut engine) = guard.engine.take() {
                        let final_now = guard.now_time();
                        let was_active = engine.is_activity_active();
                        engine.finalize_for_external_shutdown(final_now, false, false, None);
                        if was_active {
                            fit_fin = engine
                                .snapshot(final_now)
                                .get("fit_recording")
                                .filter(|v| v.is_object())
                                .cloned();
                        }
                        flushed = true;
                    }
                    Ok((flushed, fit_fin))
                })
                .await?;
                wal_flushed = flushed;
                shutdown_fit_finalized = fit_fin;
                let facts = honest_idle_shutdown_facts(effective_budget_ms, true);
                let json = serde_json::to_string(&facts).map_err(|err| {
                    StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                })?;
                (json, facts)
            }
            None => {
                let engine_opt =
                    with_engine_state(&self.engine_state, |guard| Ok(guard.engine.take())).await?;
                match engine_opt {
                    Some(mut engine) if !is_ble => {
                        wal_flushed = true;
                        catch_panic_inner(|| {
                            let was_active = engine.is_activity_active();
                            let facts = engine.shutdown(now_time, None, Some(effective_budget_ms));
                            if was_active {
                                shutdown_fit_finalized = engine
                                    .snapshot(now_time)
                                    .get("fit_recording")
                                    .filter(|v| v.is_object())
                                    .cloned();
                            }
                            let json = serde_json::to_string(&facts).map_err(|err| {
                                StructuredError::new(
                                    "SERIALIZATION_FAILED",
                                    "runtime",
                                    err.to_string(),
                                )
                            })?;
                            Ok((json, facts))
                        })?
                    }
                    Some(mut engine) => {
                        let was_active = engine.is_activity_active();
                        engine.finalize_for_external_shutdown(now_time, false, false, None);
                        if was_active {
                            shutdown_fit_finalized = engine
                                .snapshot(now_time)
                                .get("fit_recording")
                                .filter(|v| v.is_object())
                                .cloned();
                        }
                        wal_flushed = true;
                        let facts = honest_idle_shutdown_facts(effective_budget_ms, true);
                        let json = serde_json::to_string(&facts).map_err(|err| {
                            StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                        })?;
                        (json, facts)
                    }
                    None => {
                        let facts = honest_idle_shutdown_facts(effective_budget_ms, false);
                        let json = serde_json::to_string(&facts).map_err(|err| {
                            StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                        })?;
                        (json, facts)
                    }
                }
            }
        };

        if let Some(handle) = ble_worker_task {
            let _ = tokio::time::timeout(Duration::from_millis(150), handle).await;
        }
        if let Some(handle) = tick_task {
            let _ = tokio::time::timeout(Duration::from_millis(250), handle).await;
        }

        if let Some(ref fit_obj) = shutdown_fit_finalized {
            runtime_log::info(
                "cyclekit-napi",
                "activity.lifecycle",
                serde_json::json!({
                    "action": "fit_finalized",
                    "source": "shutdown",
                    "activity_id": fit_obj.get("activity_id").and_then(serde_json::Value::as_str),
                    "fit_available": fit_obj
                        .get("fit_available")
                        .and_then(serde_json::Value::as_bool),
                    "record_count": fit_obj
                        .get("record_count")
                        .and_then(serde_json::Value::as_u64),
                    "wal_status": fit_obj
                        .get("wal_status")
                        .and_then(serde_json::Value::as_str),
                }),
            );
        }

        let release_status = facts_val
            .get("release")
            .and_then(|r| r.get("status"))
            .and_then(serde_json::Value::as_str);
        let release_steps: Vec<String> = facts_val
            .get("release")
            .and_then(|r| r.get("steps"))
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|s| {
                        if let Some(phase) = s.get("phase").and_then(serde_json::Value::as_str) {
                            if let Some(resp) =
                                s.get("response_code").and_then(serde_json::Value::as_str)
                            {
                                Some(format!("{phase}:{resp}"))
                            } else {
                                Some(phase.to_string())
                            }
                        } else {
                            s.get("command")
                                .or_else(|| s.get("command_name"))
                                .or_else(|| s.get("step"))
                                .and_then(serde_json::Value::as_str)
                                .map(str::to_string)
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        runtime_log::info(
            "cyclekit-napi",
            "runtime.shutdown",
            serde_json::json!({
                "budget_ms": effective_budget_ms,
                "elapsed_ms": shutdown_started.elapsed().as_millis() as u64,
                "safe": facts_val.get("safe").and_then(serde_json::Value::as_bool),
                "trainer_disconnect_confirmed": facts_val
                    .get("shutdown")
                    .and_then(|s| s.get("trainer_disconnect_confirmed"))
                    .and_then(serde_json::Value::as_bool),
                "release_status": release_status,
                "release_steps": release_steps,
                "wal_flushed": wal_flushed,
            }),
        );

        Ok(payload_json)
    }

    /// Executes a BLE device command (`devices.scan`/`discover`/`connect`/`reconnect`/`disconnect`)
    /// NEVER holding `engine_state` across BLE awaits!
    async fn dispatch_ble_device_command(
        &self,
        method: &str,
        params: &serde_json::Value,
    ) -> CoreResult<String>
    where
        T: LazyBleInitializer,
    {
        // Pre-flight checks under brief `engine_state` lock without blocking Tokio threads.
        let method_owned = method.to_string();
        let params_owned = params.clone();
        let pre_now = with_engine_state(&self.engine_state, move |guard| {
            if guard.stopped {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            let engine = guard.engine.as_ref().ok_or_else(|| {
                StructuredError::new(
                    "RUNTIME_NOT_INITIALIZED",
                    "runtime",
                    "runtime must be initialized before dispatching commands",
                )
            })?;
            if matches!(
                method_owned.as_str(),
                "devices.scan" | "devices.discover" | "devices.connect" | "devices.disconnect"
            ) {
                let kind_param = params_owned
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .map(parse_device_kind_param)
                    .transpose()?;
                let blocked = match (method_owned.as_str(), kind_param) {
                    ("devices.scan" | "devices.connect" | "devices.disconnect", Some(kind)) => {
                        engine.activity_blocks_sensor_change(kind)
                    }
                    _ => engine.activity_blocks_device_changes(),
                };
                if blocked {
                    return Err(StructuredError::new(
                        "INVALID_STATE",
                        "device",
                        "device changes are unavailable during an active workout",
                    ));
                }
            }
            if method_owned == "devices.reconnect" {
                let kind_str = params_owned
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("trainer");
                let kind = parse_device_kind_param(kind_str)?;
                let device_id = params_owned
                    .get("device_id")
                    .or_else(|| params_owned.get("deviceId"))
                    .and_then(serde_json::Value::as_str)
                    .ok_or_else(|| {
                        StructuredError::new(
                            "INVALID_PARAMS",
                            "device",
                            "devices.reconnect requires device_id",
                        )
                    })?;
                let expected = match kind {
                    DeviceKind::Trainer => engine.devices().trainer_id.as_deref(),
                    DeviceKind::HeartRate => engine.devices().hr_id.as_deref(),
                    DeviceKind::PowerMeter => engine.devices().power_meter_id.as_deref(),
                    DeviceKind::CadenceSpeed => engine.devices().cadence_speed_id.as_deref(),
                };
                if let Some(bound) = expected
                    && bound != device_id
                {
                    return Err(StructuredError::new(
                        "RECONNECT_DEVICE_MISMATCH",
                        "device",
                        format!(
                            "reconnect target '{device_id}' does not match bound {} '{bound}'",
                            kind.as_str()
                        ),
                    ));
                }
            }
            Ok(guard.now_time())
        })
        .await?;
        let _ = pre_now;

        // Pause active streaming scan around `devices.connect` so it resumes for its remaining
        // window under the same generation (`HG-01`); cancel active scan for all other commands.
        let paused_scan = if method == "devices.connect" {
            self.pause_active_scan_for_connect().await
        } else {
            self.cancel_active_scan().await;
            None
        };

        match method {
            "devices.scan" => {
                let sensor_kind = params
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .map(parse_device_kind_param)
                    .transpose()?;
                let timeout_s = params
                    .get("timeout")
                    .or_else(|| params.get("timeout_seconds"))
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(if sensor_kind == Some(DeviceKind::HeartRate) { 12.0 } else { 15.0 });
                let clamped_s = if sensor_kind == Some(DeviceKind::HeartRate) {
                    timeout_s.clamp(0.1, 12.0)
                } else {
                    timeout_s.clamp(0.1, 15.0)
                };
                let timeout_ms = (clamped_s * 1_000.0) as u64;

                // Ensure BLE backend is ready and powered on before spawning streaming discovery
                // so permission / power-off errors surface synchronously.
                {
                    let mut ble_guard = self.ble_slot.lock().await;
                    let lazy = ble_guard.as_mut().ok_or_else(|| {
                        StructuredError::new(
                            "RUNTIME_NOT_INITIALIZED",
                            "runtime",
                            "BLE host is not initialized",
                        )
                    })?;
                    T::ensure_lazy_ready(lazy, self.cancel_tx.subscribe())
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                    let ready = lazy.as_ready_mut().expect("ensured ready");
                    ready
                        .check_adapter_powered_on()
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                }

                // Mark `scan_status = Scanning`, bump generation, clear discovered, push snapshot!
                let cb_arc = Arc::clone(&self.push_callback);
                let (generation, response, initial_frames) =
                    with_engine_state(&self.engine_state, move |guard| {
                        let now = guard.now_time();
                        let has_callback = cb_arc.read().ok().is_some_and(|slot| slot.is_some());
                        let engine = guard.engine.as_mut().ok_or_else(|| {
                            StructuredError::new(
                                "RUNTIME_NOT_INITIALIZED",
                                "runtime",
                                "runtime must be initialized before dispatching commands",
                            )
                        })?;
                        let (gen_id, resp) = engine
                            .begin_external_scan_for_kind(clamped_s, sensor_kind, now)
                            .map_err(StructuredError::from_core)?;
                        let frames = serialize_push_events(engine.drain_push_events());
                        if !has_callback {
                            guard.buffer_frames(&frames);
                        }
                        Ok((gen_id, resp, if has_callback { frames } else { Vec::new() }))
                    })
                    .await?;
                dispatch_push_frames(&self.push_callback, initial_frames);

                let deadline = Instant::now() + Duration::from_millis(timeout_ms);
                self.spawn_streaming_scan_task(generation, timeout_ms, deadline, false)
                    .await;

                serde_json::to_string(&response).map_err(|err| {
                    StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
                })
            }
            "devices.discover" => {
                let timeout_s = params
                    .get("timeout")
                    .or_else(|| params.get("timeout_seconds"))
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(5.0);
                let timeout_ms = (timeout_s.clamp(0.1, 30.0) * 1_000.0) as u64;
                let (val, discovered) = {
                    let mut ble_guard = self.ble_slot.lock().await;
                    let lazy = ble_guard.as_mut().ok_or_else(|| {
                        StructuredError::new(
                            "RUNTIME_NOT_INITIALIZED",
                            "runtime",
                            "BLE host is not initialized",
                        )
                    })?;
                    T::ensure_lazy_ready(lazy, self.cancel_tx.subscribe())
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                    let ready = lazy.as_ready_mut().expect("ensured ready");
                    let val = ready
                        .scan(timeout_ms)
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                    let discovered = ready.discovered_devices();
                    (val, discovered)
                };
                with_engine_state(&self.engine_state, move |guard| {
                    let now = guard.now_time();
                    if let Some(engine) = guard.engine.as_mut() {
                        engine.sync_external_scan_results(discovered, now);
                    }
                    Ok(())
                })
                .await?;
                self.finalize_ble_device_result(val).await
            }
            "devices.connect" => {
                let connect_result: CoreResult<String> =
                    async {
                        let adapter_kind = with_engine_state(&self.engine_state, |guard| {
                            Ok(guard.adapter_kind.clone())
                        })
                        .await?;
                        let kind_str = params
                            .get("kind")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("trainer");
                        let kind = parse_device_kind_param(kind_str)?;
                        let explicit_device_id = params
                            .get("device_id")
                            .or_else(|| params.get("deviceId"))
                            .and_then(serde_json::Value::as_str);
                        let device_id_owned = match explicit_device_id {
                            Some(id) => id.to_string(),
                            None if adapter_kind == "rigsim" => match kind {
                                DeviceKind::Trainer => RIGSIM_TRAINER_DEVICE_ID.to_string(),
                                DeviceKind::HeartRate => RIGSIM_HR_DEVICE_ID.to_string(),
                                _ => {
                                    return Err(StructuredError::new(
                                        "INVALID_PARAMS",
                                        "device",
                                        "devices.connect requires device_id",
                                    ));
                                }
                            },
                            None => {
                                return Err(StructuredError::new(
                                    "INVALID_PARAMS",
                                    "device",
                                    "devices.connect requires device_id",
                                ));
                            }
                        };
                        if adapter_kind == "ble" && is_rigsim_device_id(&device_id_owned) {
                            return Err(StructuredError::new(
                                "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE",
                                "device",
                                format!(
                                    "rigsim device_id '{device_id_owned}' is forbidden on real BLE adapter"
                                ),
                            ));
                        }
                        let device_id = device_id_owned.as_str();
                        let timeout_ms = params
                            .get("timeout_ms")
                            .or_else(|| params.get("timeoutMs"))
                            .and_then(serde_json::Value::as_u64)
                            .unwrap_or(10_000);

                        let response_timeout_ms = with_engine_state(&self.engine_state, |guard| {
                            Ok(guard
                                .engine
                                .as_ref()
                                .map(|e| e.config().response_timeout_ms()))
                        })
                        .await
                        .ok()
                        .flatten();

                        let (val, label, caps): (
                            serde_json::Value,
                            String,
                            Option<CapabilitySummary>,
                        ) = {
                            let mut ble_guard = self.ble_slot.lock().await;
                            let lazy = ble_guard.as_mut().ok_or_else(|| {
                                StructuredError::new(
                                    "RUNTIME_NOT_INITIALIZED",
                                    "runtime",
                                    "BLE host is not initialized",
                                )
                            })?;
                            T::ensure_lazy_ready(lazy, self.cancel_tx.subscribe())
                                .await
                                .map_err(StructuredError::from_ble_host)?;
                            let ready = lazy.as_ready_mut().expect("ensured ready");
                            if let Some(ms) = response_timeout_ms {
                                ready.set_control_response_timeout_ms(ms);
                            }
                            let val = ready
                                .connect_device(kind, device_id, timeout_ms)
                                .await
                                .map_err(StructuredError::from_ble_host)?;
                            let label = val
                                .get("label")
                                .and_then(serde_json::Value::as_str)
                                .map(str::to_string)
                                .or_else(|| ready.trainer_label())
                                .unwrap_or_else(|| format!("BLE {}", kind.as_str()));
                            let caps = if kind == DeviceKind::Trainer {
                                Some(ready.trainer_capabilities())
                            } else {
                                None
                            };
                            (val, label, caps)
                        };

                        let already_connected = val
                            .get("already_connected")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(false);
                        let device_id_owned = device_id.to_string();
                        with_engine_state(&self.engine_state, move |guard| {
                            let now = guard.now_time();
                            if let Some(engine) = guard.engine.as_mut() {
                                let engine_already_connected_same = already_connected
                                    && match kind {
                                        DeviceKind::Trainer => {
                                            engine.devices().trainer_connection
                                                == ConnectionState::Connected
                                                && engine.devices().trainer_id.as_deref()
                                                    == Some(device_id_owned.as_str())
                                        }
                                        DeviceKind::HeartRate => {
                                            engine.devices().hr_connection
                                                == ConnectionState::Connected
                                                && engine.devices().hr_id.as_deref()
                                                    == Some(device_id_owned.as_str())
                                        }
                                        DeviceKind::PowerMeter => {
                                            engine.devices().power_meter_connection
                                                == ConnectionState::Connected
                                                && engine.devices().power_meter_id.as_deref()
                                                    == Some(device_id_owned.as_str())
                                        }
                                        DeviceKind::CadenceSpeed => {
                                            engine.devices().cadence_speed_connection
                                                == ConnectionState::Connected
                                                && engine.devices().cadence_speed_id.as_deref()
                                                    == Some(device_id_owned.as_str())
                                        }
                                    };
                                if !engine_already_connected_same {
                                    engine
                                        .sync_external_device_connected(
                                            kind,
                                            &device_id_owned,
                                            &label,
                                            caps,
                                            false,
                                            now,
                                        )
                                        .map_err(StructuredError::from_core)?;
                                }
                            }
                            Ok(())
                        })
                        .await?;
                        self.finalize_ble_device_result(val).await
                    }
                    .await;

                if let Some((gen_id, deadline)) = paused_scan {
                    self.resume_paused_scan_after_connect(gen_id, deadline)
                        .await;
                }
                connect_result
            }
            "devices.reconnect" => {
                let adapter_kind =
                    with_engine_state(&self.engine_state, |guard| Ok(guard.adapter_kind.clone()))
                        .await?;
                let kind_str = params
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("trainer");
                let kind = parse_device_kind_param(kind_str)?;
                let device_id = params
                    .get("device_id")
                    .or_else(|| params.get("deviceId"))
                    .and_then(serde_json::Value::as_str)
                    .ok_or_else(|| {
                        StructuredError::new(
                            "INVALID_PARAMS",
                            "device",
                            "devices.reconnect requires device_id",
                        )
                    })?;
                if adapter_kind == "ble" && is_rigsim_device_id(device_id) {
                    return Err(StructuredError::new(
                        "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE",
                        "device",
                        format!(
                            "rigsim device_id '{device_id}' is forbidden on real BLE adapter"
                        ),
                    ));
                }

                let response_timeout_ms = with_engine_state(&self.engine_state, |guard| {
                    Ok(guard
                        .engine
                        .as_ref()
                        .map(|e| e.config().response_timeout_ms()))
                })
                .await
                .ok()
                .flatten();

                let (val, label, caps): (serde_json::Value, String, Option<CapabilitySummary>) = {
                    let mut ble_guard = self.ble_slot.lock().await;
                    let lazy = ble_guard.as_mut().ok_or_else(|| {
                        StructuredError::new(
                            "RUNTIME_NOT_INITIALIZED",
                            "runtime",
                            "BLE host is not initialized",
                        )
                    })?;
                    T::ensure_lazy_ready(lazy, self.cancel_tx.subscribe())
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                    let ready = lazy.as_ready_mut().expect("ensured ready");
                    if let Some(ms) = response_timeout_ms {
                        ready.set_control_response_timeout_ms(ms);
                    }
                    let val = ready
                        .reconnect_device(kind, device_id)
                        .await
                        .map_err(StructuredError::from_ble_host)?;
                    let label = val
                        .get("label")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_string)
                        .or_else(|| ready.trainer_label())
                        .unwrap_or_else(|| format!("BLE {}", kind.as_str()));
                    let caps = if kind == DeviceKind::Trainer {
                        Some(ready.trainer_capabilities())
                    } else {
                        None
                    };
                    (val, label, caps)
                };

                let device_id_owned = device_id.to_string();
                with_engine_state(&self.engine_state, move |guard| {
                    let now = guard.now_time();
                    if let Some(engine) = guard.engine.as_mut() {
                        engine
                            .sync_external_device_connected(
                                kind,
                                &device_id_owned,
                                &label,
                                caps,
                                true,
                                now,
                            )
                            .map_err(StructuredError::from_core)?;
                    }
                    Ok(())
                })
                .await?;
                self.finalize_ble_device_result(val).await
            }
            "devices.disconnect" => {
                let kind_str = params
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("trainer");
                let kind = parse_device_kind_param(kind_str)?;
                let val = {
                    let mut ble_guard = self.ble_slot.lock().await;
                    if let Some(ready) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut) {
                        ready
                            .disconnect_device(kind)
                            .await
                            .map_err(StructuredError::from_ble_host)?
                    } else {
                        serde_json::json!({ "success": true, "kind": kind.as_str() })
                    }
                };
                with_engine_state(&self.engine_state, move |guard| {
                    let now = guard.now_time();
                    if let Some(engine) = guard.engine.as_mut() {
                        engine.sync_external_device_disconnected(kind, false, now);
                    }
                    Ok(())
                })
                .await?;
                self.finalize_ble_device_result(val).await
            }
            _ => unreachable!(),
        }
    }

    async fn command_inner(&self, method: String, params_json: Option<String>) -> CoreResult<String>
    where
        T: LazyBleInitializer,
    {
        if self.stopped_flag.load(Ordering::Acquire) {
            return Err(StructuredError::new(
                "RUNTIME_STOPPED",
                "runtime",
                "runtime has already been shut down",
            ));
        }
        match method.as_str() {
            "runtime.ping" => {
                self.ping_inner()?;
                return Ok(serde_json::json!({ "pong": true }).to_string());
            }
            "runtime.health" => return self.health_inner().await,
            "runtime.shutdown" => {
                let budget_ms = params_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
                    .and_then(|v| {
                        v.get("budgetMs")
                            .or_else(|| v.get("budget_ms"))
                            .or_else(|| v.get("timeoutMs"))
                            .or_else(|| v.get("timeout_ms"))
                            .and_then(serde_json::Value::as_u64)
                    })
                    .map(|n| n.min(u64::from(u32::MAX)) as u32);
                return self.shutdown_inner(budget_ms).await;
            }
            _ => {}
        }

        let params: serde_json::Value = match params_json.as_deref() {
            None => serde_json::json!({}),
            Some(raw) if raw.trim().is_empty() => serde_json::json!({}),
            Some(raw) => serde_json::from_str(raw).map_err(|err| {
                StructuredError::new(
                    "INVALID_PARAMS",
                    "runtime",
                    format!("invalid command params JSON: {err}"),
                )
            })?,
        };
        let request_id = params
            .get("request_id")
            .or_else(|| params.get("requestId"))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string);

        let method_check = method.clone();
        let (adapter_kind, is_ble_device_cmd) = with_engine_state(&self.engine_state, move |guard| {
            if guard.stopped {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            if guard.engine.is_none() {
                return Err(StructuredError::new(
                    "RUNTIME_NOT_INITIALIZED",
                    "runtime",
                    "runtime must be initialized before dispatching commands",
                ));
            }
            let is_ble_cmd = (guard.adapter_kind == "ble" || guard.adapter_kind == "rigsim")
                && matches!(
                    method_check.as_str(),
                    "devices.scan"
                        | "devices.discover"
                        | "devices.connect"
                        | "devices.reconnect"
                        | "devices.disconnect"
                );
            Ok((guard.adapter_kind.clone(), is_ble_cmd))
        })
        .await?;

        let cmd_name = method.clone();
        let res = if method.starts_with("rigsim.") {
            if adapter_kind != "rigsim" {
                Err(StructuredError::new(
                    "RIGSIM_NOT_ACTIVE",
                    "runtime",
                    "rigsim commands require adapter 'rigsim'",
                ))
            } else {
                self.dispatch_rigsim_command(&method, &params).await
            }
        } else if is_ble_device_cmd {
            self.dispatch_ble_device_command(&method, &params).await
        } else {
            self.dispatch_engine_command(method, params, request_id)
                .await
        };
        if let Err(ref err) = res {
            runtime_log::warn(
                "cyclekit-napi",
                "command.error",
                serde_json::json!({
                    "command": cmd_name,
                    "code": err.code,
                    "stage": err.stage,
                }),
            );
        }
        res
    }
    async fn dispatch_rigsim_command(
        &self,
        method: &str,
        params: &serde_json::Value,
    ) -> CoreResult<String>
    where
        T: LazyBleInitializer,
    {
        if method == "rigsim.auto_connect" {
            let include_hr = params
                .get("include_hr")
                .or_else(|| params.get("includeHr"))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true);
            let _ = self
                .dispatch_ble_device_command("devices.discover", &serde_json::json!({ "timeout": 1.0 }))
                .await?;
            let trainer_raw = self
                .dispatch_ble_device_command(
                    "devices.connect",
                    &serde_json::json!({
                        "kind": "trainer",
                        "device_id": RIGSIM_TRAINER_DEVICE_ID,
                    }),
                )
                .await?;
            let trainer_val: serde_json::Value =
                serde_json::from_str(&trainer_raw).unwrap_or(serde_json::Value::Null);
            let hr_val = if include_hr {
                let hr_raw = self
                    .dispatch_ble_device_command(
                        "devices.connect",
                        &serde_json::json!({
                            "kind": "heart_rate",
                            "device_id": RIGSIM_HR_DEVICE_ID,
                        }),
                    )
                    .await?;
                serde_json::from_str(&hr_raw).unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            };
            let out = serde_json::json!({
                "ok": true,
                "adapter": "rigsim",
                "trainer": trainer_val,
                "heart_rate": hr_val,
            });
            return serde_json::to_string(&out).map_err(|err| {
                StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
            });
        }

        let rigsim = {
            let mut ble_guard = self.ble_slot.lock().await;
            let ready = ble_guard
                .as_mut()
                .and_then(LazyBleHost::as_ready_mut)
                .ok_or_else(|| {
                    StructuredError::new(
                        "RIGSIM_NOT_ACTIVE",
                        "runtime",
                        "rigsim transport is not initialized",
                    )
                })?;
            ready
                .transport_ref()
                .as_rigsim()
                .cloned()
                .ok_or_else(|| {
                    StructuredError::new(
                        "RIGSIM_NOT_ACTIVE",
                        "runtime",
                        "rigsim commands require adapter 'rigsim'",
                    )
                })?
        };

        let val = match method {
            "rigsim.status" => rigsim.status_json(),
            "rigsim.set_rider" => rigsim
                .set_rider(params)
                .map_err(|e| StructuredError::from_ble_host(BleHostError::from_ble(e)))?,
            "rigsim.inject_fault" => {
                let res = rigsim
                    .inject_fault(params)
                    .map_err(|e| StructuredError::from_ble_host(BleHostError::from_ble(e)))?;
                self.flush_buffered_ble_events_into_engine().await;
                res
            }
            "rigsim.advance_clock" => {
                let delta_ms = params
                    .get("delta_ms")
                    .or_else(|| params.get("deltaMs"))
                    .and_then(serde_json::Value::as_u64)
                    .ok_or_else(|| {
                        StructuredError::new(
                            "INVALID_PARAMS",
                            "runtime",
                            "rigsim.advance_clock requires delta_ms (u64)",
                        )
                    })?;
                let total_ms = delta_ms.min(600_000);
                let mut remaining = total_ms;
                let mut last_res = rigsim.status_json();
                while remaining > 0 {
                    let step = remaining.min(250);
                    remaining -= step;
                    last_res = rigsim.advance_clock_ms(step);
                    self.flush_buffered_ble_events_into_engine().await;
                    let eng_arc = Arc::clone(&self.engine_state);
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(mut guard) = eng_arc.lock()
                            && !guard.stopped
                        {
                            let mut sub_rem = step;
                            while sub_rem > 0 {
                                let sub = sub_rem.min(50);
                                sub_rem -= sub;
                                guard.virtual_time_offset_ms =
                                    guard.virtual_time_offset_ms.saturating_add(sub);
                                let now = guard.now_time();
                                if let Some(engine) = guard.engine.as_mut() {
                                    let should_tick = engine.activity().is_some_and(|a| {
                                        matches!(
                                            a.state,
                                            ActivityState::WaitingForMotion
                                                | ActivityState::Running
                                        )
                                    });
                                    if should_tick {
                                        let _ = engine.tick(now);
                                    }
                                    let _ = engine.drain_push_events();
                                }
                            }
                        }
                    })
                    .await;
                }
                last_res
            }
            other => {
                return Err(StructuredError::new(
                    "UNSUPPORTED_COMMAND",
                    "runtime",
                    format!("unsupported rigsim command: {other}"),
                ));
            }
        };

        serde_json::to_string(&val).map_err(|err| {
            StructuredError::new("SERIALIZATION_FAILED", "runtime", err.to_string())
        })
    }
}

enum ActivityLifecycleFacts {
    Start {
        activity_id: Option<String>,
        state: Option<String>,
    },
    End {
        is_fallback: bool,
        activity_id: Option<String>,
        status: Option<String>,
        termination_reason: Option<String>,
        control_safe: Option<bool>,
        release_confirmed: Option<bool>,
        fit_recording: Option<serde_json::Value>,
    },
    WalRecovery {
        recovered_count: Option<usize>,
    },
}

fn capture_activity_lifecycle_facts(
    method: &str,
    params: &serde_json::Value,
    val: &serde_json::Value,
    engine: &CycleKitCoreEngine,
    now: EngineTime,
) -> Option<ActivityLifecycleFacts> {
    match method {
        "activity.start" => {
            let activity_id = engine.session_id().map(str::to_string);
            let state = engine.activity().and_then(|a| {
                serde_json::to_value(a.state)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string))
            });
            Some(ActivityLifecycleFacts::Start { activity_id, state })
        }
        "activity.end" => {
            let is_fallback = params
                .get("fallback")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
                || params
                    .get("reason")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|r| r.contains("fallback"));
            let result_opt = engine.activity_result();
            let last_end_opt = engine.last_end();
            let activity_id = result_opt
                .map(|r| r.activity_id.clone())
                .or_else(|| engine.session_id().map(str::to_string));
            let termination_reason = result_opt.map(|r| r.timing.end_reason.clone());
            let control_safe = result_opt.map(|r| r.closeout.control_safe);
            let release_confirmed = result_opt.map(|r| r.closeout.release_confirmed);
            let status = last_end_opt
                .and_then(|v| v.get("status").and_then(serde_json::Value::as_str))
                .map(str::to_string)
                .or_else(|| {
                    engine.activity().and_then(|a| {
                        serde_json::to_value(a.state)
                            .ok()
                            .and_then(|v| v.as_str().map(str::to_string))
                    })
                });
            let fit_recording = engine
                .snapshot(now)
                .get("fit_recording")
                .filter(|v| v.is_object())
                .cloned();
            Some(ActivityLifecycleFacts::End {
                is_fallback,
                activity_id,
                status,
                termination_reason,
                control_safe,
                release_confirmed,
                fit_recording,
            })
        }
        "activity.recover_recordings"
        | "history.recover"
        | "history.recover_wal"
        | "fit.recover" => {
            let recovered_count = val
                .get("recovered")
                .or_else(|| val.get("results"))
                .and_then(serde_json::Value::as_array)
                .map(Vec::len);
            Some(ActivityLifecycleFacts::WalRecovery { recovered_count })
        }
        _ => None,
    }
}

fn emit_activity_lifecycle_logs(facts: ActivityLifecycleFacts) {
    match facts {
        ActivityLifecycleFacts::Start { activity_id, state } => {
            runtime_log::info(
                "cyclekit-napi",
                "activity.lifecycle",
                serde_json::json!({
                    "action": "start",
                    "activity_id": activity_id,
                    "state": state,
                }),
            );
        }
        ActivityLifecycleFacts::End {
            is_fallback,
            activity_id,
            status,
            termination_reason,
            control_safe,
            release_confirmed,
            fit_recording,
        } => {
            runtime_log::info(
                "cyclekit-napi",
                "activity.lifecycle",
                serde_json::json!({
                    "action": if is_fallback { "end_fallback" } else { "end" },
                    "activity_id": activity_id,
                    "status": status,
                    "termination_reason": termination_reason,
                    "control_safe": control_safe,
                    "release_confirmed": release_confirmed,
                }),
            );
            if let Some(fit_obj) = fit_recording {
                runtime_log::info(
                    "cyclekit-napi",
                    "activity.lifecycle",
                    serde_json::json!({
                        "action": "fit_finalized",
                        "source": "activity.end",
                        "activity_id": fit_obj
                            .get("activity_id")
                            .and_then(serde_json::Value::as_str)
                            .or(activity_id.as_deref()),
                        "fit_available": fit_obj
                            .get("fit_available")
                            .and_then(serde_json::Value::as_bool),
                        "record_count": fit_obj
                            .get("record_count")
                            .and_then(serde_json::Value::as_u64),
                        "wal_status": fit_obj
                            .get("wal_status")
                            .and_then(serde_json::Value::as_str),
                    }),
                );
            }
        }
        ActivityLifecycleFacts::WalRecovery { recovered_count } => {
            runtime_log::info(
                "cyclekit-napi",
                "activity.lifecycle",
                serde_json::json!({
                    "action": "wal_recovery",
                    "recovered_count": recovered_count,
                }),
            );
        }
    }
}

impl CycleKitNativeHostCore<DesktopBleTransport> {
    async fn init_inner(&self, options_json: Option<String>) -> CoreResult<String> {
        let parsed = options_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<InitOptions>(raw).ok());
        let is_rigsim = parsed
            .as_ref()
            .is_some_and(|opts| opts.adapter == "rigsim");
        let rigsim_opts = parsed
            .and_then(|opts| opts.rigsim_options)
            .unwrap_or_default();
        let auto_connect = is_rigsim && rigsim_opts.auto_connect;
        let cancel_rx = self.cancel_tx.subscribe();
        let summary = self
            .init_with_ble_initializer(options_json, false, move || {
                if is_rigsim {
                    let limits = BleSafetyLimits::from_env().unwrap_or_default();
                    Some(LazyBleHost::ready_rigsim(rigsim_opts, limits, cancel_rx))
                } else {
                    Some(LazyBleHost::Uninitialized)
                }
            })
            .await?;
        if auto_connect {
            let _ = self
                .dispatch_rigsim_command(
                    "rigsim.auto_connect",
                    &serde_json::json!({ "include_hr": true }),
                )
                .await?;
        }
        Ok(summary)
    }
}

/// Thin N-API host object instantiated exclusively inside Electron `UtilityProcess`.
#[napi]
pub struct CycleKitNativeHost {
    core: CycleKitNativeHostCore<DesktopBleTransport>,
}

impl Default for CycleKitNativeHost {
    fn default() -> Self {
        Self::new()
    }
}

#[napi]
impl CycleKitNativeHost {
    #[napi(constructor)]
    pub fn new() -> Self {
        match catch_unwind(AssertUnwindSafe(|| Self {
            core: CycleKitNativeHostCore::new(),
        })) {
            Ok(host) => host,
            Err(_) => Self {
                core: CycleKitNativeHostCore::new(),
            },
        }
    }

    #[napi]
    pub fn ping(&self) -> Result<String> {
        self.core.ping_inner().map_err(StructuredError::into_napi)
    }

    /// Registers a JS callback `(frameJson: string) => void` for real-time push delivery
    /// (`state_snapshot`, `telemetry_delta` at 20Hz/10Hz, `command_settled`, `device_event`, `warning`).
    #[cfg(not(test))]
    #[napi]
    pub fn set_push_callback(&self, callback: Function<'_, String, ()>) -> Result<()> {
        catch_panic_inner(|| {
            if self.core.stopped_flag.load(Ordering::Acquire) {
                return Err(StructuredError::new(
                    "RUNTIME_STOPPED",
                    "runtime",
                    "runtime has already been shut down",
                ));
            }
            let tsfn = callback
                .build_threadsafe_function::<String>()
                .weak::<true>()
                .build()
                .map_err(|err| {
                    StructuredError::new("PUSH_CALLBACK_FAILED", "runtime", err.to_string())
                })?;
            let sink: PushSink = Arc::new(move |frame: String| {
                let _ = tsfn.call(frame, ThreadsafeFunctionCallMode::NonBlocking);
            });
            self.core.set_push_sink(Some(sink))
        })
        .map_err(StructuredError::into_napi)
    }

    /// Clears the registered push callback so no further push frames are delivered to JS.
    #[napi]
    pub fn clear_push_callback(&self) -> Result<()> {
        self.core
            .set_push_sink(None)
            .map_err(StructuredError::into_napi)
    }

    /// Drains any buffered push frames (when no callback is attached) as a JSON array string.
    #[napi]
    pub async fn drain_push_frames_json(&self) -> Result<String> {
        let core = self.core.clone();
        guard_async_panic(async move { core.drain_push_frames_inner().await })
            .await
            .map_err(StructuredError::into_napi)
    }

    #[napi]
    pub async fn init(&self, options_json: Option<String>) -> Result<String> {
        let core = self.core.clone();
        guard_async_panic(async move { core.init_inner(options_json).await })
            .await
            .map_err(StructuredError::into_napi)
    }

    #[napi]
    pub async fn health(&self) -> Result<String> {
        let core = self.core.clone();
        guard_async_panic(async move { core.health_inner().await })
            .await
            .map_err(StructuredError::into_napi)
    }

    #[napi]
    pub async fn command(&self, method: String, params_json: Option<String>) -> Result<String> {
        let core = self.core.clone();
        guard_async_panic(async move { core.command_inner(method, params_json).await })
            .await
            .map_err(StructuredError::into_napi)
    }

    /// Async shutdown that NEVER blocks the UtilityProcess event loop, IMMEDIATELY cancels
    /// in-flight BLE scan/connect/reconnect, and NEVER fabricates device-safe facts (`P0-3`, `P1-5`).
    #[napi]
    pub async fn shutdown(&self, budget_ms: Option<u32>) -> Result<String> {
        let core = self.core.clone();
        guard_async_panic(async move { core.shutdown_inner(budget_ms).await })
            .await
            .map_err(StructuredError::into_napi)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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

    use std::sync::atomic::AtomicUsize;

    use cyclekit_ble::transport::{
        BleAdapterState, BleDeviceInfo, BleError, BoxFuture, GattCharacteristicInfo,
        GattCharacteristicProperties, GattWriteMode, TransportEvent, uuids,
    };
    use cyclekit_core::domain::DeviceProtocol;
    use cyclekit_core::reconnect::{ReconnectPhase, ReconnectPolicy};

    #[test]
    fn addon_info_uses_node_platform_and_arch_conventions() {
        let info = addon_info();
        assert!(
            matches!(info.platform.as_str(), "darwin" | "win32" | "linux"),
            "unexpected platform {}",
            info.platform
        );
        assert!(
            matches!(info.arch.as_str(), "arm64" | "x64"),
            "unexpected arch {}",
            info.arch
        );
        assert!(!info.ant_plus_supported);
    }

    #[test]
    fn panic_capture_returns_internal_panic_and_writes_jsonl_log() {
        let _serial = runtime_log::TEST_LOG_SERIAL_LOCK.blocking_lock();
        install_panic_hook();
        let tmp_log = std::env::temp_dir().join(format!(
            "cyclekit-napi-panic-test-{}.jsonl",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&tmp_log);
        set_panic_log_path(Some(tmp_log.clone()));

        let err = catch_panic_inner::<(), _>(|| {
            panic!("simulated native engine panic");
        })
        .expect_err("panic must be converted into structured error");

        set_panic_log_path(None);

        let parsed: serde_json::Value =
            serde_json::from_str(&err.to_json_string()).expect("error reason must be JSON");
        assert_eq!(parsed["code"], "INTERNAL_PANIC");
        assert_eq!(parsed["stage"], "runtime");
        assert!(
            parsed["message"]
                .as_str()
                .unwrap_or("")
                .contains("simulated native engine panic"),
            "unexpected message: {:?}",
            parsed["message"]
        );

        let log_content = std::fs::read_to_string(&tmp_log).expect("panic JSONL file created");
        let _ = std::fs::remove_file(&tmp_log);
        let matching_entry = log_content
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find(|entry| entry["message"] == "simulated native engine panic")
            .expect("expected matching JSONL panic entry");
        assert_eq!(matching_entry["code"], "INTERNAL_PANIC");
        assert_eq!(matching_entry["stage"], "runtime");
    }

    #[tokio::test]
    async fn guard_async_panic_converts_spawned_panic_into_internal_panic() {
        let err = guard_async_panic(async {
            panic!("simulated async boundary panic");
        })
        .await
        .expect_err("async panic must be caught cleanly");
        assert_eq!(err.code, "INTERNAL_PANIC");
        assert_eq!(err.stage, "runtime");
        assert!(err.message.contains("simulated async boundary panic"));
    }

    #[tokio::test]
    async fn lazy_ble_host_initializes_and_shuts_down_honestly_without_touching_hardware() {
        let host = CycleKitNativeHost::new();
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");

        // Unsupported adapter still rejects cleanly.
        let bad_err = host
            .core
            .init_inner(Some(
                serde_json::json!({
                    "configPath": config_path,
                    "adapter": "invalid-adapter"
                })
                .to_string(),
            ))
            .await
            .expect_err("unknown adapter must reject");
        assert_eq!(bad_err.code, "UNSUPPORTED_ADAPTER");

        // Lazy adapter="ble" succeeds in BOTH default and --no-default-features builds
        // WITHOUT initializing CoreBluetooth/WinRT or triggering macOS TCC!
        let init_str = host
            .core
            .init_inner(Some(
                serde_json::json!({
                    "configPath": config_path,
                    "adapter": "ble"
                })
                .to_string(),
            ))
            .await
            .expect("lazy BLE init must succeed");
        let init_val: serde_json::Value = serde_json::from_str(&init_str).unwrap();
        assert_eq!(init_val["ready"], true);
        assert_eq!(host.core.ping_inner().unwrap(), "pong");
        let health_val: serde_json::Value =
            serde_json::from_str(&host.core.health_inner().await.unwrap()).unwrap();
        assert_eq!(health_val["config_hash"], init_val["config_hash"]);

        // Verify LazyBleHost stayed Uninitialized (zero OS BLE hardware calls).
        {
            let guard = host.core.ble_slot.lock().await;
            assert!(
                guard.as_ref().is_some_and(|b| !b.is_initialized()),
                "BLE hardware MUST remain lazily uninitialized during init/ping/health"
            );
        }

        // Idle BLE shutdown honestly reports unconfirmed & locks host terminally.
        let shutdown_val: serde_json::Value =
            serde_json::from_str(&host.core.shutdown_inner(Some(3800)).await.unwrap()).unwrap();
        assert_eq!(shutdown_val["safe"], false);
        assert_eq!(shutdown_val["release"]["status"], "unconfirmed");
        assert_eq!(
            shutdown_val["shutdown"]["trainer_disconnect_confirmed"],
            false
        );
        assert_eq!(shutdown_val["budget_ms"], 3800);
        assert_eq!(host.core.ping_inner().unwrap_err().code, "RUNTIME_STOPPED");
    }

    type MockWriteLog = Arc<StdMutex<Vec<(String, Vec<u8>)>>>;

    /// Mock BLE transport for full `--no-default-features` end-to-end `CycleKitNativeHostCore` tests!
    struct MockHostBleTransport {
        event_tx: tokio_mpsc::Sender<TransportEvent>,
        writes: MockWriteLog,
        write_count: Arc<AtomicUsize>,
        disconnected: Arc<StdMutex<Vec<String>>>,
        fail_subscribe_0x2ad9: Arc<AtomicBool>,
        fail_subscribes_remaining: Arc<AtomicUsize>,
        stop_scan_called: Arc<AtomicBool>,
        connect_delay_ms: Arc<AtomicUsize>,
        subscribe_delay_ms: Arc<AtomicUsize>,
        disconnect_delay_ms: Arc<AtomicUsize>,
        connected_peripherals: Arc<StdMutex<Vec<BleDeviceInfo>>>,
        staggered_trainer_after_resume: Arc<AtomicBool>,
        scan_calls: Arc<AtomicUsize>,
        connect_calls: Arc<AtomicUsize>,
    }

    impl MockHostBleTransport {
        fn new(event_tx: tokio_mpsc::Sender<TransportEvent>) -> Self {
            Self {
                event_tx,
                writes: Arc::new(StdMutex::new(Vec::new())),
                write_count: Arc::new(AtomicUsize::new(0)),
                disconnected: Arc::new(StdMutex::new(Vec::new())),
                fail_subscribe_0x2ad9: Arc::new(AtomicBool::new(false)),
                fail_subscribes_remaining: Arc::new(AtomicUsize::new(0)),
                stop_scan_called: Arc::new(AtomicBool::new(false)),
                connect_delay_ms: Arc::new(AtomicUsize::new(0)),
                subscribe_delay_ms: Arc::new(AtomicUsize::new(0)),
                disconnect_delay_ms: Arc::new(AtomicUsize::new(0)),
                connected_peripherals: Arc::new(StdMutex::new(Vec::new())),
                staggered_trainer_after_resume: Arc::new(AtomicBool::new(false)),
                scan_calls: Arc::new(AtomicUsize::new(0)),
                connect_calls: Arc::new(AtomicUsize::new(0)),
            }
        }
    }

    impl BleTransport for MockHostBleTransport {
        fn adapter_state(&self) -> BoxFuture<'_, std::result::Result<BleAdapterState, BleError>> {
            Box::pin(async { Ok(BleAdapterState::PoweredOn) })
        }

        fn start_scan(
            &self,
            _service_uuids: Vec<String>,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            let tx = self.event_tx.clone();
            let call_idx = self.scan_calls.fetch_add(1, Ordering::SeqCst);
            let staggered = self.staggered_trainer_after_resume.load(Ordering::SeqCst);
            Box::pin(async move {
                if staggered {
                    if call_idx == 0 {
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(30)).await;
                            let _ = tx
                                .send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
                                    id: "ble-hr-1".to_string(),
                                    kind: DeviceKind::HeartRate,
                                    label: "Mock Forerunner HR".to_string(),
                                    protocol: Some(DeviceProtocol::HeartRate),
                                    already_connected: false,
                                }))
                                .await;
                        });
                    } else if call_idx == 1 {
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(80)).await;
                            let _ = tx
                                .send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
                                    id: "ble-kickr-1".to_string(),
                                    kind: DeviceKind::Trainer,
                                    label: "Mock KICKR ROLLR".to_string(),
                                    protocol: Some(DeviceProtocol::Ftms),
                                    already_connected: false,
                                }))
                                .await;
                        });
                    }
                    return Ok(());
                }
                let _ = tx
                    .send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
                        id: "ble-kickr-1".to_string(),
                        kind: DeviceKind::Trainer,
                        label: "Mock KICKR FTMS".to_string(),
                        protocol: Some(DeviceProtocol::Ftms),
                        already_connected: false,
                    }))
                    .await;
                let _ = tx
                    .send(TransportEvent::DeviceDiscovered(BleDeviceInfo {
                        id: "ble-hr-1".to_string(),
                        kind: DeviceKind::HeartRate,
                        label: "Mock TICKR HR".to_string(),
                        protocol: Some(DeviceProtocol::HeartRate),
                        already_connected: false,
                    }))
                    .await;
                Ok(())
            })
        }

        fn stop_scan(&self) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            self.stop_scan_called.store(true, Ordering::SeqCst);
            Box::pin(async { Ok(()) })
        }

        fn retrieve_connected(
            &self,
            _service_uuids: Vec<String>,
        ) -> BoxFuture<'_, std::result::Result<Vec<BleDeviceInfo>, BleError>> {
            let list = self.connected_peripherals.lock().unwrap().clone();
            Box::pin(async move { Ok(list) })
        }

        fn connect(
            &self,
            device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, std::result::Result<Vec<GattCharacteristicInfo>, BleError>> {
            self.connect_calls.fetch_add(1, Ordering::SeqCst);
            let id = device_id.to_string();
            let delay_ms = self.connect_delay_ms.load(Ordering::SeqCst) as u64;
            Box::pin(async move {
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                match id.as_str() {
                    "ble-kickr-1" => Ok(vec![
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
                    "ble-hr-1" => Ok(vec![GattCharacteristicInfo {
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

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            let delay_ms = self.disconnect_delay_ms.load(Ordering::SeqCst) as u64;
            let disconnected = Arc::clone(&self.disconnected);
            let id = device_id.to_string();
            Box::pin(async move {
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                disconnected.lock().unwrap().push(id);
                Ok(())
            })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, std::result::Result<Vec<u8>, BleError>> {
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
        ) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            self.write_count.fetch_add(1, Ordering::SeqCst);
            self.writes
                .lock()
                .unwrap()
                .push((char_uuid.to_string(), data.clone()));
            let tx = self.event_tx.clone();
            let dev_id = device_id.to_string();
            let cu = char_uuid.to_string();
            Box::pin(async move {
                if cu.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT) && !data.is_empty() {
                    let opcode = data[0];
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
            _device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            let fail_once = char_uuid.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                && self
                    .fail_subscribes_remaining
                    .try_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                        if v > 0 { Some(v - 1) } else { None }
                    })
                    .is_ok();
            let fail = fail_once
                || (self.fail_subscribe_0x2ad9.load(Ordering::SeqCst)
                    && char_uuid.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT));
            let delay_ms = self.subscribe_delay_ms.load(Ordering::SeqCst) as u64;
            Box::pin(async move {
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                if fail {
                    Err(BleError::InvalidCharacteristicCapability {
                        message: "simulated 0x2AD9 subscribe failure".to_string(),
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
        ) -> BoxFuture<'_, std::result::Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }
    }

    impl LazyBleInitializer for MockHostBleTransport {
        fn ensure_lazy_ready<'a>(
            _lazy: &'a mut LazyBleHost<Self>,
            _cancel_rx: watch::Receiver<bool>,
        ) -> BoxFuture<'a, std::result::Result<(), BleHostError>> {
            Box::pin(async { Ok(()) })
        }
    }

    async fn mock_cmd(
        core: &CycleKitNativeHostCore<MockHostBleTransport>,
        method: &str,
        params: serde_json::Value,
    ) -> CoreResult<serde_json::Value> {
        let s = core
            .command_inner(method.to_string(), Some(params.to_string()))
            .await?;
        Ok(serde_json::from_str(&s).unwrap())
    }

    /// Full `--no-default-features`-compatible E2E test proving `P0-1`, `P0-5`, `P1-1`, `P1-5`:
    /// `devices.scan` -> `devices.connect` -> `activity.create` -> `activity.start` -> pedaling
    /// -> `activity.intensity` (real FTMS ERG bytes!) -> `activity.mode("free_ride")` (3-step release!)
    /// -> disconnect/reconnect (`control_uncertain=true` & `recovery_required=true`, bound ID check)
    /// -> `activity.recover_control` -> `activity.end` -> `shutdown`!
    #[tokio::test]
    async fn production_ble_end_to_end_live_riding_control_reconnect_and_shutdown() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(128);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-ble-e2e-host-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let init_str = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json")
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble host");
        let init_val: serde_json::Value = serde_json::from_str(&init_str).unwrap();
        assert_eq!(init_val["ready"], true);

        // 1. devices.scan returns IMMEDIATELY ("scanning") and streams discoveries into engine.devices!
        let t_scan = Instant::now();
        let scan = mock_cmd(
            &core,
            "devices.scan",
            serde_json::json!({ "timeout": 10.0 }),
        )
        .await
        .expect("devices.scan");
        assert!(
            t_scan.elapsed() < Duration::from_millis(250),
            "streaming devices.scan must return immediately"
        );
        assert_eq!(scan["accepted"], true);
        assert_eq!(scan["status"], "scanning");
        tokio::time::sleep(Duration::from_millis(80)).await;
        let snap_scan = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .expect("snapshot during scan");
        assert_eq!(
            snap_scan["devices"]["scan"]["devices"]
                .as_array()
                .unwrap()
                .len(),
            2,
            "streaming scan MUST push discovered devices BEFORE the 10s deadline"
        );

        // 2. devices.connect immediately cancels the 10s background scan and syncs trainer_connection == "connected"
        let t_conn = Instant::now();
        let conn = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .expect("devices.connect trainer");
        assert!(
            t_conn.elapsed() < Duration::from_millis(500),
            "devices.connect must cancel active scan without waiting 10s"
        );
        assert_eq!(conn["success"], true);
        let snap = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .expect("snapshot");
        assert_eq!(snap["devices"]["trainer_connection"], "connected");
        assert_eq!(snap["devices"]["trainer"]["id"], "ble-kickr-1");

        // 3. activity.create + activity.start (works in --no-default-features BLE mode!)
        let _ = mock_cmd(
            &core,
            "activity.create",
            serde_json::json!({
                "fixture": "csp-test-ride-5.json",
                "setup": {
                    "workoutId": "csp-test-ride-5",
                    "baselineFtpWatts": 250,
                    "intensityPercent": 100,
                    "globalControlMode": "erg"
                }
            }),
        )
        .await
        .expect("activity.create");
        let _ = mock_cmd(&core, "activity.start", serde_json::json!({}))
            .await
            .expect("activity.start");

        // Active workout MUST block devices.connect & devices.disconnect BEFORE touching BLE (`P0-1`).
        let blocked_disc = mock_cmd(
            &core,
            "devices.disconnect",
            serde_json::json!({ "kind": "trainer" }),
        )
        .await
        .expect_err("disconnect must be blocked during active workout");
        assert_eq!(blocked_disc.code, "INVALID_STATE");

        // Send pedaling telemetry via FTMS 0x2AD2 (power=160W, cadence=88rpm) to transition WaitingForMotion -> Running!
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-kickr-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                received_mono_ms: 200,
            })
            .await
            .unwrap();
        // Poll until engine transitions to Running AND the initial FTMS ERG write has settled
        // (avoids busy CI VM race where `activity.intensity` hits the single in-flight command lock).
        let run_deadline = Instant::now() + Duration::from_millis(2_000);
        let mut snap_run = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .expect("snapshot running");
        loop {
            let is_running = snap_run["activity"]["state"] == "running";
            let initial_erg_written = {
                let writes = transport.writes.lock().unwrap();
                writes.iter().any(|(u, bytes)| {
                    u.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                        && bytes.first() == Some(&0x05)
                })
            };
            let not_in_flight = snap_run["devices"]["control_in_flight"] != true
                && snap_run["control"]["in_flight"].is_null();
            if (is_running && initial_erg_written && not_in_flight)
                || Instant::now() >= run_deadline
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            snap_run = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .expect("snapshot running");
        }
        assert_eq!(snap_run["activity"]["state"], "running");

        // 4. activity.intensity (+5% -> 105%) writes real FTMS Set Target Power (0x05) bytes!
        let int_res = mock_cmd(
            &core,
            "activity.intensity",
            serde_json::json!({ "percent": 105 }),
        )
        .await
        .expect("activity.intensity");
        assert_eq!(int_res["accepted"], true);
        assert_eq!(
            int_res["command"]["status"], "confirmed",
            "expected confirmed intensity command, got {int_res}"
        );
        {
            let writes = transport.writes.lock().unwrap();
            assert!(
                writes.iter().any(|(u, bytes)| {
                    u.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                        && bytes.first() == Some(&0x05)
                }),
                "expected real FTMS 0x05 Set Target Power write, got {:?}",
                *writes
            );
        }

        // 5. activity.mode("free_ride") runs 3-step FTMS release (Neutral 0x11 -> Stop 0x08 -> Reset 0x01)!
        let fr_res = mock_cmd(
            &core,
            "activity.mode",
            serde_json::json!({ "mode": "free_ride" }),
        )
        .await
        .expect("activity.mode free_ride");
        assert_eq!(fr_res["accepted"], true);
        assert_eq!(fr_res["command"]["status"], "confirmed");
        assert_eq!(
            fr_res["command"]["release_metadata"]["confirmation"],
            "confirmed"
        );
        {
            let writes = transport.writes.lock().unwrap();
            let opcodes: Vec<u8> = writes
                .iter()
                .filter(|(u, _)| u.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT))
                .filter_map(|(_, b)| b.first().copied())
                .collect();
            assert!(
                opcodes.contains(&0x11) && opcodes.contains(&0x08) && opcodes.contains(&0x01),
                "expected 3-step FTMS release opcodes [0x11, 0x08, 0x01], got {opcodes:?}"
            );
        }

        // 6. Unexpected disconnect -> mismatched reconnect rejected -> valid reconnect preserves
        // `control_uncertain = true` & `recovery_required = true` (`P0-5`) with ZERO GATT writes!
        ev_tx
            .send(TransportEvent::Disconnected {
                device_id: "ble-kickr-1".to_string(),
                reason: "link_loss".to_string(),
            })
            .await
            .unwrap();
        core.flush_buffered_ble_events_into_engine().await;
        let snap_disc = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .expect("snapshot disconnected");
        assert_eq!(snap_disc["devices"]["trainer_connection"], "disconnected");

        let mismatch_err = mock_cmd(
            &core,
            "devices.reconnect",
            serde_json::json!({ "kind": "trainer", "device_id": "other-trainer-99" }),
        )
        .await
        .expect_err("wrong device_id reconnect MUST reject");
        assert_eq!(mismatch_err.code, "RECONNECT_DEVICE_MISMATCH");

        let writes_before = transport.write_count.load(Ordering::SeqCst);
        let reconn = mock_cmd(
            &core,
            "devices.reconnect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .expect("reconnect bound trainer");
        assert_eq!(reconn["success"], true);
        assert_eq!(reconn["recovery_required"], true);
        assert_eq!(reconn["control_uncertain"], true);
        assert_eq!(transport.write_count.load(Ordering::SeqCst), writes_before);

        let snap_reconn = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .expect("snapshot reconnected");
        assert_eq!(snap_reconn["devices"]["trainer_connection"], "connected");
        assert_eq!(snap_reconn["devices"]["control_uncertain"], true);
        assert_eq!(snap_reconn["devices"]["recovery_required"], true);
        assert_eq!(snap_reconn["devices"]["control_blocked"], true);

        // 7. activity.recover_control clears uncertain/recovery_required, then activity.end + shutdown!
        let _ = mock_cmd(&core, "activity.recover_control", serde_json::json!({}))
            .await
            .expect("recover_control");
        let _ = mock_cmd(
            &core,
            "activity.end",
            serde_json::json!({ "reason": "user_end", "request_id": "req-end-1" }),
        )
        .await
        .expect("activity.end");

        let shutdown_val: serde_json::Value =
            serde_json::from_str(&core.shutdown_inner(Some(3800)).await.unwrap()).unwrap();
        assert_eq!(shutdown_val["safe"], true);
        assert_eq!(shutdown_val["release"]["status"], "confirmed");
        assert_eq!(
            shutdown_val["shutdown"]["trainer_disconnect_confirmed"],
            true
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    /// Proves Owner streaming BLE discovery UX + `P0-3` shutdown cancellation:
    /// `devices.scan(10s)` returns in `< 100ms` with `status == "scanning"`, streams
    /// `retrieve_connected` + `DeviceDiscovered` via `state_snapshot` pushes BEFORE the 10s
    /// deadline, and `shutdown_inner` immediately cancels the background scan and calls `stop_scan()`.
    #[tokio::test]
    async fn shutdown_immediately_cancels_inflight_ten_second_ble_scan() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(32);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx));
        transport
            .connected_peripherals
            .lock()
            .unwrap()
            .push(BleDeviceInfo {
                id: "ble-already-connected-1".to_string(),
                kind: DeviceKind::Trainer,
                label: "Already Connected KICKR".to_string(),
                protocol: Some(DeviceProtocol::Ftms),
                already_connected: true,
            });
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let pushed = Arc::new(StdMutex::new(Vec::<serde_json::Value>::new()));
        let pushed_clone = Arc::clone(&pushed);
        core.set_push_sink(Some(Arc::new(move |frame: String| {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&frame) {
                pushed_clone.lock().unwrap().push(v);
            }
        })))
        .expect("attach push sink");

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble"
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble");

        let t_scan = Instant::now();
        let scan_resp = mock_cmd(
            &core,
            "devices.scan",
            serde_json::json!({ "timeout": 10.0 }),
        )
        .await
        .expect("streaming devices.scan returns immediately");
        assert!(
            t_scan.elapsed() < Duration::from_millis(150),
            "devices.scan must return in < 150ms, took {:?}",
            t_scan.elapsed()
        );
        assert_eq!(scan_resp["status"], "scanning");

        // Wait briefly (< 150ms, way before 10s deadline!) and assert streaming state_snapshot pushes arrived!
        tokio::time::sleep(Duration::from_millis(120)).await;
        {
            let frames = pushed.lock().unwrap();
            let has_streamed_devices = frames.iter().any(|f| {
                f["kind"] == "state_snapshot"
                    && f["snapshot"]["devices"]["scan"]["devices"]
                        .as_array()
                        .is_some_and(|arr| arr.len() >= 3)
            });
            assert!(
                has_streamed_devices,
                "expected streamed retrieve_connected + DeviceDiscovered state_snapshot pushes BEFORE 10s deadline"
            );
        }

        let t_shut = Instant::now();
        let _ = core.shutdown_inner(Some(3800)).await.expect("shutdown");
        let elapsed = t_shut.elapsed();
        assert!(
            elapsed < Duration::from_millis(600),
            "shutdown MUST cancel 10s background scan immediately, took {elapsed:?}"
        );
        assert!(transport.stop_scan_called.load(Ordering::SeqCst));
    }

    /// Exact Codex `AUD-05` repro: a slow 350ms background auto-reconnect attempt during an
    /// active ride MUST NOT freeze `tick_loop`, HR telemetry ingestion, FIT WAL, or push frames!
    #[tokio::test]
    async fn aud_05_slow_background_auto_reconnect_never_freezes_tick_loop_telemetry_or_fit_wal() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(128);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 2_000,
            max_window_ms: 10_000,
            max_attempts: 5,
        };
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            fast_policy,
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let delta_count = Arc::new(AtomicUsize::new(0));
        let delta_count_cb = Arc::clone(&delta_count);
        core.set_push_sink(Some(Arc::new(move |frame: String| {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&frame)
                && v["kind"] == "telemetry_delta"
            {
                delta_count_cb.fetch_add(1, Ordering::SeqCst);
            }
        })))
        .expect("attach push sink");

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-aud05-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json")
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble");

        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "heart_rate", "device_id": "ble-hr-1" }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(
            &core,
            "activity.create",
            serde_json::json!({
                "fixture": "csp-test-ride-5.json",
                "setup": {
                    "workoutId": "csp-test-ride-5",
                    "baselineFtpWatts": 250,
                    "intensityPercent": 100,
                    "globalControlMode": "erg"
                }
            }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(&core, "activity.start", serde_json::json!({}))
            .await
            .unwrap();

        // Transition WaitingForMotion -> Running with FTMS pedaling packet
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-kickr-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                received_mono_ms: 100,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;

        // Make next reconnect slow (350ms) and drop trainer link!
        transport.connect_delay_ms.store(350, Ordering::SeqCst);
        let deltas_at_drop = delta_count.load(Ordering::SeqCst);
        ev_tx
            .send(TransportEvent::Disconnected {
                device_id: "ble-kickr-1".to_string(),
                reason: "link_loss".to_string(),
            })
            .await
            .unwrap();

        // Feed fresh HR samples DURING the 350ms reconnect window (at 80ms and 180ms)!
        tokio::time::sleep(Duration::from_millis(80)).await;
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-hr-1".to_string(),
                characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                payload: vec![0x00, 152],
                received_mono_ms: 400,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(140)).await;

        // Still INSIDE the 350ms reconnect window: tick_loop MUST have emitted multiple
        // telemetry_delta push frames AND ingested HR = 152 bpm WITHOUT freezing!
        let deltas_mid_reconnect = delta_count.load(Ordering::SeqCst);
        assert!(
            deltas_mid_reconnect > deltas_at_drop,
            "tick_loop MUST keep emitting telemetry_delta frames during slow reconnect (before={deltas_at_drop}, during={deltas_mid_reconnect})"
        );
        let snap_mid = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_mid["telemetry"]["heart_rate"]["value"], 152.0,
            "HR telemetry MUST keep flowing during slow trainer auto-reconnect"
        );
        assert_eq!(snap_mid["devices"]["trainer_connection"], "disconnected");

        // Wait for the 350ms background auto-reconnect to finish and deliver AutoReconnected
        // (poll with bounded deadline so slower CI runners never flake on 100ms tick scheduling).
        let deadline = Instant::now() + Duration::from_millis(2_000);
        let mut snap_after = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        while snap_after["devices"]["trainer_connection"] != "connected"
            && Instant::now() < deadline
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
            snap_after = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
        }
        assert_eq!(snap_after["devices"]["trainer_connection"], "connected");
        assert_eq!(snap_after["devices"]["control_uncertain"], true);
        assert_eq!(snap_after["devices"]["recovery_required"], true);

        let _ = core.shutdown_inner(Some(3800)).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    /// Exact Codex `R2-02` repro: when `ble_slot` is held by another command across the exact
    /// ticks where an off-tick-loop `#11` auto-reconnect completes, `tick_loop` MUST retain the
    /// completion in `pending_reconn_completions` and apply it as soon as `ble_slot` unlocks —
    /// NEVER dropping it or wedging `auto_reconnect_in_flight = true`!
    #[tokio::test]
    async fn r2_02_busy_ble_slot_never_drops_auto_reconnect_completion() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(64);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![1, 1, 1],
            single_attempt_timeout_ms: 2_000,
            max_window_ms: 10_000,
            max_attempts: 5,
        };
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            fast_policy,
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let delta_count = Arc::new(AtomicUsize::new(0));
        let delta_count_cb = Arc::clone(&delta_count);
        core.set_push_sink(Some(Arc::new(move |frame: String| {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&frame)
                && v["kind"] == "telemetry_delta"
            {
                delta_count_cb.fetch_add(1, Ordering::SeqCst);
            }
        })))
        .expect("attach push sink");

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-r2-02-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json")
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble");

        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(
            &core,
            "activity.create",
            serde_json::json!({
                "fixture": "csp-test-ride-5.json",
                "setup": {
                    "workoutId": "csp-test-ride-5",
                    "baselineFtpWatts": 250,
                    "intensityPercent": 100,
                    "globalControlMode": "erg"
                }
            }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(&core, "activity.start", serde_json::json!({}))
            .await
            .unwrap();
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-kickr-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                received_mono_ms: 100,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;

        // 350ms slow connect -> drop trainer link and wait until FSM enters Attempting!
        transport.connect_delay_ms.store(350, Ordering::SeqCst);
        ev_tx
            .send(TransportEvent::Disconnected {
                device_id: "ble-kickr-1".to_string(),
                reason: "link_loss".to_string(),
            })
            .await
            .unwrap();

        let mut entered_attempting = false;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let mut ble_guard = core.ble_slot.lock().await;
            if let Some(ble) = ble_guard.as_mut().and_then(LazyBleHost::as_ready_mut)
                && ble
                    .reconnect_executor()
                    .status(DeviceKind::Trainer)
                    .is_some_and(|s| s.phase == ReconnectPhase::Attempting)
            {
                entered_attempting = true;
                break;
            }
        }
        assert!(
            entered_attempting,
            "expected auto-reconnect to enter Attempting phase"
        );

        // Hold `core.ble_slot` across the 350ms connect completion AND multiple ticks (650ms total)!
        let deltas_before_hold = delta_count.load(Ordering::SeqCst);
        let held_guard = core.ble_slot.lock().await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        let deltas_during_hold = delta_count.load(Ordering::SeqCst);
        assert!(
            deltas_during_hold > deltas_before_hold,
            "tick_loop MUST keep advancing telemetry_delta while ble_slot is held (before={deltas_before_hold}, during={deltas_during_hold})"
        );
        tokio::time::sleep(Duration::from_millis(350)).await;
        drop(held_guard);

        // Wait 300ms after releasing `ble_slot`: retained completion MUST now be applied!
        tokio::time::sleep(Duration::from_millis(300)).await;
        let snap_after = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_after["devices"]["trainer_connection"], "connected",
            "retained auto-reconnect completion MUST NOT be dropped when ble_slot was busy"
        );
        assert_eq!(snap_after["devices"]["control_uncertain"], true);
        assert_eq!(snap_after["devices"]["recovery_required"], true);

        let _ = core.shutdown_inner(Some(3800)).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    /// Exact Codex `R2-04` repro: slow post-connect `subscribe` (2 x 350ms = 700ms) AND failing
    /// `subscribe` with slow 400ms disconnect cleanup MUST execute completely off `tick_loop` /
    /// `ble_slot` so `telemetry_delta` pushes, live HR updates, and real 1Hz FIT WAL records keep
    /// advancing uninterrupted!
    #[tokio::test]
    async fn r2_04_slow_subscribe_and_failing_subscribe_cleanup_never_block_tick_loop_or_fit_wal() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(64);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let fast_policy = ReconnectPolicy {
            backoff_schedule_ms: vec![10, 10, 10],
            single_attempt_timeout_ms: 2_500,
            max_window_ms: 15_000,
            max_attempts: 5,
        };
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            fast_policy,
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let delta_count = Arc::new(AtomicUsize::new(0));
        let delta_count_cb = Arc::clone(&delta_count);
        core.set_push_sink(Some(Arc::new(move |frame: String| {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&frame)
                && v["kind"] == "telemetry_delta"
            {
                delta_count_cb.fetch_add(1, Ordering::SeqCst);
            }
        })))
        .expect("attach push sink");

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-r2-04-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json")
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble");

        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "heart_rate", "device_id": "ble-hr-1" }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(
            &core,
            "activity.create",
            serde_json::json!({
                "fixture": "csp-test-ride-5.json",
                "setup": {
                    "workoutId": "csp-test-ride-5",
                    "baselineFtpWatts": 250,
                    "intensityPercent": 100,
                    "globalControlMode": "erg"
                }
            }),
        )
        .await
        .unwrap();
        let _ = mock_cmd(&core, "activity.start", serde_json::json!({}))
            .await
            .unwrap();

        // Transition WaitingForMotion -> Running so FIT WAL recording starts!
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-kickr-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                received_mono_ms: 100,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;

        let snap_before_sub = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        let fit_records_before = snap_before_sub["fit_recording"]["record_count"]
            .as_u64()
            .unwrap_or(0);

        // Part A: Fast connect (20ms) + slow subscribe (2 x 550ms = 1100ms, spanning a real 1Hz FIT second!)
        transport.connect_delay_ms.store(20, Ordering::SeqCst);
        transport.subscribe_delay_ms.store(550, Ordering::SeqCst);
        let deltas_before_sub = delta_count.load(Ordering::SeqCst);
        ev_tx
            .send(TransportEvent::Disconnected {
                device_id: "ble-kickr-1".to_string(),
                reason: "link_loss_a".to_string(),
            })
            .await
            .unwrap();

        // Feed fresh HR packets during the 1100ms slow subscribe window!
        tokio::time::sleep(Duration::from_millis(250)).await;
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-hr-1".to_string(),
                characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                payload: vec![0x00, 158],
                received_mono_ms: 500,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(750)).await;
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-hr-1".to_string(),
                characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                payload: vec![0x00, 161],
                received_mono_ms: 1_250,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;

        // Still inside or right at the end of slow subscribe: telemetry_delta, HR, AND 1Hz FIT
        // WAL record_count MUST all have advanced without stalling!
        let deltas_mid_sub = delta_count.load(Ordering::SeqCst);
        assert!(
            deltas_mid_sub >= deltas_before_sub + 5,
            "tick_loop MUST keep pushing telemetry_delta during slow subscribe (before={deltas_before_sub}, mid={deltas_mid_sub})"
        );
        let snap_mid_sub = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_mid_sub["telemetry"]["heart_rate"]["value"], 161.0,
            "live HR telemetry MUST flow during slow post-connect subscribe"
        );
        let fit_records_mid = snap_mid_sub["fit_recording"]["record_count"]
            .as_u64()
            .unwrap_or(0);
        assert!(
            fit_records_mid > fit_records_before,
            "1Hz FIT WAL record_count MUST advance during slow subscribe (before={fit_records_before}, mid={fit_records_mid})"
        );

        // Wait for slow subscribe to finish -> trainer reconnects with recovery_required == true!
        let mut snap_after_a = serde_json::Value::Null;
        for _ in 0..25 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            snap_after_a = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            if snap_after_a["devices"]["trainer_connection"] == "connected" {
                break;
            }
        }
        assert_eq!(snap_after_a["devices"]["trainer_connection"], "connected");
        assert_eq!(snap_after_a["devices"]["recovery_required"], true);

        // Part B: Failing subscribe (once) + slow 400ms disconnect cleanup MUST ALSO stay off tick_loop,
        // count as an attempt failure, and succeed on retry #2!
        transport.subscribe_delay_ms.store(100, Ordering::SeqCst);
        transport.disconnect_delay_ms.store(400, Ordering::SeqCst);
        transport
            .fail_subscribes_remaining
            .store(1, Ordering::SeqCst);
        let deltas_before_b = delta_count.load(Ordering::SeqCst);
        let disconnects_before_b = transport.disconnected.lock().unwrap().len();

        ev_tx
            .send(TransportEvent::Disconnected {
                device_id: "ble-kickr-1".to_string(),
                reason: "link_loss_b".to_string(),
            })
            .await
            .unwrap();

        tokio::time::sleep(Duration::from_millis(300)).await;
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-hr-1".to_string(),
                characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                payload: vec![0x00, 166],
                received_mono_ms: 2_000,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        let deltas_during_b = delta_count.load(Ordering::SeqCst);
        assert!(
            deltas_during_b >= deltas_before_b + 3,
            "tick_loop MUST keep advancing during failing-subscribe disconnect cleanup (before={deltas_before_b}, during={deltas_during_b})"
        );
        let snap_during_b = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(snap_during_b["telemetry"]["heart_rate"]["value"], 166.0);

        // Wait for attempt 1 cleanup + attempt 2 subscribe retry to finish cleanly!
        let mut snap_after_b = serde_json::Value::Null;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            snap_after_b = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            if snap_after_b["devices"]["trainer_connection"] == "connected" {
                break;
            }
        }
        assert!(
            transport.disconnected.lock().unwrap().len() > disconnects_before_b,
            "failed subscribe MUST trigger background disconnect cleanup"
        );
        assert_eq!(
            snap_after_b["devices"]["trainer_connection"], "connected",
            "bounded retry #2 after failed subscribe cleanup MUST reconnect cleanly"
        );
        assert_eq!(snap_after_b["devices"]["recovery_required"], true);

        transport.disconnect_delay_ms.store(0, Ordering::SeqCst);
        let _ = core.shutdown_inner(Some(3800)).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn fake_host_lifecycle_commands_push_sink_and_honest_shutdown() {
        let host = CycleKitNativeHost::new();
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");

        #[cfg(not(feature = "fake-adapter"))]
        {
            let err = host
                .core
                .init_inner(Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "fake"
                    })
                    .to_string(),
                ))
                .await
                .expect_err("fake must reject under --no-default-features");
            assert_eq!(err.code, "FAKE_ADAPTER_DISABLED");
        }

        #[cfg(feature = "fake-adapter")]
        {
            let tmp_dir = std::env::temp_dir()
                .join(format!("cyclekit-napi-lifecycle-test-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&tmp_dir);
            std::fs::create_dir_all(&tmp_dir).unwrap();

            let pushed = Arc::new(StdMutex::new(Vec::<String>::new()));
            let pushed_clone = Arc::clone(&pushed);
            host.core
                .set_push_sink(Some(Arc::new(move |frame: String| {
                    pushed_clone.lock().unwrap().push(frame);
                })))
                .expect("attach push sink");

            let health_str = host
                .core
                .init_inner(Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "fake",
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json")
                    })
                    .to_string(),
                ))
                .await
                .expect("init fake");
            let health: serde_json::Value = serde_json::from_str(&health_str).unwrap();
            assert_eq!(health["ready"], true);

            // Connect fake trainer -> scan -> snapshot -> shutdown confirms real release & disconnect.
            let scan_str = host
                .core
                .command_inner("devices.scan".to_string(), Some("{}".to_string()))
                .await
                .expect("devices.scan");
            let scan: serde_json::Value = serde_json::from_str(&scan_str).unwrap();
            assert!(scan["devices"].as_array().is_some_and(|a| !a.is_empty()));

            let conn_str = host
                .core
                .command_inner(
                    "devices.connect".to_string(),
                    Some(
                        serde_json::json!({
                            "kind": "trainer",
                            "device_id": "fake-trainer"
                        })
                        .to_string(),
                    ),
                )
                .await
                .expect("devices.connect");
            let conn: serde_json::Value = serde_json::from_str(&conn_str).unwrap();
            assert_eq!(conn["success"], true);

            // Verify push sink received a real `state_snapshot` wire frame on connect!
            {
                let frames = pushed.lock().unwrap();
                assert!(
                    frames.iter().any(|f| {
                        serde_json::from_str::<serde_json::Value>(f)
                            .ok()
                            .and_then(|v| {
                                v.get("kind").and_then(|k| k.as_str()).map(str::to_string)
                            })
                            .as_deref()
                            == Some("state_snapshot")
                    }),
                    "expected state_snapshot push frame, got {:?}",
                    *frames
                );
            }

            let snap_str = host
                .core
                .command_inner("runtime.snapshot".to_string(), None)
                .await
                .expect("runtime.snapshot");
            let snap: serde_json::Value = serde_json::from_str(&snap_str).unwrap();
            assert_eq!(snap["devices"]["trainer_connection"], "connected");

            let shutdown_str = host
                .core
                .shutdown_inner(Some(3800))
                .await
                .expect("shutdown");
            let shutdown_val: serde_json::Value = serde_json::from_str(&shutdown_str).unwrap();
            assert_eq!(shutdown_val["safe"], true);
            assert_eq!(
                shutdown_val["shutdown"]["trainer_disconnect_confirmed"],
                true
            );

            // Terminal post-shutdown rejection.
            let ping_err = host
                .core
                .ping_inner()
                .expect_err("post-shutdown ping must fail");
            assert_eq!(ping_err.code, "RUNTIME_STOPPED");

            let _ = std::fs::remove_dir_all(&tmp_dir);
        }
    }

    #[tokio::test]
    async fn runtime_jsonl_logger_records_init_ble_activity_errors_and_shutdown() {
        let _serial = runtime_log::TEST_LOG_SERIAL_LOCK.lock().await;
        let (ev_tx, ev_rx) = tokio_mpsc::channel(64);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir = std::env::temp_dir().join(format!(
            "cyclekit-napi-runtime-log-e2e-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let log_path = tmp_dir.join("logs/runtime.jsonl");

        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json"),
                        "logPath": log_path,
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble with logPath");

        let _ = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .expect("connect trainer");

        let create_snap = mock_cmd(
            &core,
            "activity.create",
            serde_json::json!({
                "fixture": "csp-test-ride-5.json",
                "setup": {
                    "workoutId": "csp-test-ride-5",
                    "baselineFtpWatts": 250,
                    "intensityPercent": 100,
                    "globalControlMode": "erg"
                }
            }),
        )
        .await
        .expect("activity.create");
        let my_activity_id = create_snap["activity"]["session_id"]
            .as_str()
            .or_else(|| create_snap["fit_recording"]["activity_id"].as_str())
            .expect("activity.create must assign session_id")
            .to_string();

        let _ = mock_cmd(&core, "activity.start", serde_json::json!({}))
            .await
            .expect("activity.start");

        // Feed pedaling FTMS packets until FIT recorder has >= 2 1Hz records so `activity.end`
        // deterministically produces a real finalized `.fit` file (`fit_available == true`).
        let mut fit_ready = false;
        for step in 0..15u64 {
            ev_tx
                .send(TransportEvent::CharacteristicValue {
                    device_id: "ble-kickr-1".to_string(),
                    characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                    payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                    received_mono_ms: 100 + step * 200,
                })
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
            let snap = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            if snap["fit_recording"]["record_count"].as_u64().unwrap_or(0) >= 2 {
                fit_ready = true;
                break;
            }
        }
        assert!(
            fit_ready,
            "expected >= 2 1Hz FIT records before activity.end"
        );

        // Trigger a structured command error to confirm `command.error` logging.
        let _ = core
            .command_inner("unknown.command".to_string(), Some("{}".to_string()))
            .await
            .expect_err("unknown command must fail");

        let _ = mock_cmd(
            &core,
            "activity.end",
            serde_json::json!({ "request_id": "req-end-1" }),
        )
        .await
        .expect("activity.end");

        let _ = core.shutdown_inner(Some(3800)).await.expect("shutdown");
        set_panic_log_path(None);

        let raw = std::fs::read_to_string(&log_path).expect("runtime.jsonl must exist");
        let entries: Vec<serde_json::Value> = raw
            .lines()
            .map(|line| {
                serde_json::from_str(line).expect("each runtime.jsonl line must be valid JSON")
            })
            .collect();

        assert!(
            entries.iter().any(|e| {
                e["event"] == "runtime.init"
                    && e["fields"]["adapter"] == "ble"
                    && e["fields"]["max_erg_watts"] == 2000
            }),
            "expected runtime.init entry in {entries:?}"
        );
        assert!(
            entries
                .iter()
                .any(|e| e["event"] == "ble.connect" && e["fields"]["kind"] == "trainer"),
            "expected ble.connect entry"
        );
        let trainer_connected = entries
            .iter()
            .find(|e| e["event"] == "ble.trainer_connected")
            .expect("expected ble.trainer_connected diagnostic entry");
        assert_eq!(trainer_connected["fields"]["protocol"], "ftms");
        assert!(trainer_connected["fields"]["label"].is_string());
        assert!(trainer_connected["fields"]["power_range"].is_object());
        assert!(trainer_connected["fields"]["capabilities"]["erg"].is_boolean());
        assert!(trainer_connected["fields"]["control_point_props"]["indicate"].is_boolean());

        let start_resume_entry = entries
            .iter()
            .find(|e| e["event"] == "ble.ftms_start_or_resume")
            .expect("expected ble.ftms_start_or_resume diagnostic entry");
        assert_eq!(start_resume_entry["fields"]["outcome"], "confirmed");
        assert_eq!(start_resume_entry["fields"]["result_code"], 1);
        assert!(start_resume_entry["fields"]["elapsed_ms"].is_u64());

        let release_entry = entries
            .iter()
            .find(|e| e["event"] == "ble.release_complete")
            .expect("expected ble.release_complete diagnostic entry");
        assert_eq!(release_entry["fields"]["protocol"], "ftms");
        assert_eq!(release_entry["fields"]["confirmation"], "confirmed");
        assert!(release_entry["fields"]["trainer_label"].is_string());
        assert!(release_entry["fields"]["steps"].is_array());
        let start_entry = entries
            .iter()
            .find(|e| {
                e["event"] == "activity.lifecycle"
                    && e["fields"]["action"] == "start"
                    && e["fields"]["activity_id"] == my_activity_id
            })
            .expect("expected activity.lifecycle start entry for this activity");
        assert!(
            start_entry["fields"]["state"]
                .as_str()
                .is_some_and(|s| !s.is_empty()),
            "start entry must have non-null state: {start_entry:?}"
        );

        let end_entry = entries
            .iter()
            .find(|e| {
                e["event"] == "activity.lifecycle"
                    && e["fields"]["action"] == "end"
                    && e["fields"]["activity_id"] == my_activity_id
            })
            .expect("expected activity.lifecycle end entry for this activity");
        assert!(
            end_entry["fields"]["termination_reason"]
                .as_str()
                .is_some_and(|s| !s.is_empty()),
            "end entry must have non-null termination_reason: {end_entry:?}"
        );
        assert_eq!(end_entry["fields"]["control_safe"], true);
        assert_eq!(end_entry["fields"]["release_confirmed"], true);

        let fit_entry = entries
            .iter()
            .find(|e| {
                e["event"] == "activity.lifecycle"
                    && e["fields"]["action"] == "fit_finalized"
                    && e["fields"]["activity_id"] == my_activity_id
            })
            .expect("expected activity.lifecycle fit_finalized entry for this activity");
        assert_eq!(
            fit_entry["fields"]["fit_available"], true,
            "fit_entry={fit_entry:?}"
        );
        assert!(
            fit_entry["fields"]["record_count"].as_u64().unwrap_or(0) >= 2,
            "fit_finalized must record >= 2 samples: {fit_entry:?}"
        );
        assert!(
            fit_entry["fields"]["wal_status"].is_string(),
            "fit_finalized must include wal_status: {fit_entry:?}"
        );

        assert!(
            entries
                .iter()
                .any(|e| e["event"] == "command.error"
                    && e["fields"]["command"] == "unknown.command"),
            "expected command.error entry"
        );
        let shutdown_entry = entries
            .iter()
            .rev()
            .find(|e| e["event"] == "runtime.shutdown")
            .expect("expected runtime.shutdown entry");
        assert_eq!(shutdown_entry["fields"]["budget_ms"], 3800);
        assert_eq!(shutdown_entry["fields"]["wal_flushed"], true);
        let shutdown_steps = shutdown_entry["fields"]["release_steps"]
            .as_array()
            .expect("release_steps must be array");
        assert!(
            !shutdown_steps.is_empty()
                && shutdown_steps
                    .iter()
                    .any(|s| s.as_str().is_some_and(|st| st.starts_with("stop:"))),
            "runtime.shutdown release_steps must record real BLE release phases (e.g. stop:*), got {shutdown_steps:?}"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    /// Exact `HG-01` live macOS regression test:
    /// 1. Start streaming `devices.scan` (`timeout=1.1s`) -> HR advertises at ~30ms.
    /// 2. `devices.connect(heart_rate)` pauses scan, connects HR, and **automatically resumes**
    ///    the scan under the **SAME generation** (preserving previously discovered HR!).
    /// 3. Resumed scan discovers delayed trainer (`ble-kickr-1`) at ~80ms, then completes cleanly
    ///    with BOTH HR and trainer present in `devices.scan.devices`!
    /// 4. Duplicate `devices.connect` for an already-connected HR or trainer is idempotent
    ///    (`already_connected == true`, ZERO extra `transport.connect` calls).
    #[tokio::test]
    async fn hg_01_devices_connect_pauses_and_resumes_streaming_scan_and_is_idempotent() {
        let (ev_tx, ev_rx) = tokio_mpsc::channel(64);
        let transport = Arc::new(MockHostBleTransport::new(ev_tx.clone()));
        transport
            .staggered_trainer_after_resume
            .store(true, Ordering::SeqCst);
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let ble_host = BleRuntimeHost::with_transport_and_cancel(
            Arc::clone(&transport),
            ev_rx,
            ReconnectPolicy::default(),
            cancel_rx,
        );
        let core = CycleKitNativeHostCore::with_ready_ble(ble_host, cancel_tx);

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let config_path = repo_root.join("config/cyclekit-runtime.json");
        let tmp_dir =
            std::env::temp_dir().join(format!("cyclekit-napi-hg01-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let _ = core
            .init_with_ble_initializer(
                Some(
                    serde_json::json!({
                        "configPath": config_path,
                        "adapter": "ble",
                        "fixtureDir": synthetic_workout_fixture_dir(&tmp_dir),
                        "userDataDir": tmp_dir,
                        "trainingStatePath": tmp_dir.join("training-state.json"),
                    })
                    .to_string(),
                ),
                true,
                || None,
            )
            .await
            .expect("init ble");

        // 1. Start streaming scan (1.1s window).
        let scan_resp = mock_cmd(&core, "devices.scan", serde_json::json!({ "timeout": 1.1 }))
            .await
            .expect("devices.scan");
        assert_eq!(scan_resp["status"], "scanning");
        let gen_id = scan_resp["generation"]
            .as_u64()
            .expect("scan generation present");

        // Wait until HR (`ble-hr-1`) is discovered during the first scan segment.
        let mut hr_discovered = false;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let snap = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            let list = snap["devices"]["scan"]["devices"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if list.iter().any(|d| d["id"] == "ble-hr-1") {
                hr_discovered = true;
                break;
            }
        }
        assert!(
            hr_discovered,
            "expected HR to advertise during initial scan"
        );

        // 2. Connect HR while scan is active: scan MUST pause and automatically resume under SAME generation!
        let hr_conn1 = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "heart_rate", "device_id": "ble-hr-1" }),
        )
        .await
        .expect("connect heart_rate");
        assert_eq!(hr_conn1["success"], true);
        let calls_after_hr1 = transport.connect_calls.load(Ordering::SeqCst);
        let snap_after_hr1 = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        let hr_gen_after_hr1 = snap_after_hr1["devices"]["heart_rate"]["connection_generation"]
            .as_u64()
            .expect("heart_rate connection_generation present");

        // Idempotent duplicate connect for already-connected HR MUST NOT re-call transport.connect
        // OR bump engine `hr_operation_generation`!
        let hr_conn2 = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "heart_rate", "device_id": "ble-hr-1" }),
        )
        .await
        .expect("idempotent heart_rate connect");
        assert_eq!(hr_conn2["success"], true);
        assert_eq!(hr_conn2["already_connected"], true);
        assert_eq!(
            transport.connect_calls.load(Ordering::SeqCst),
            calls_after_hr1,
            "duplicate connect for already-connected HR must be a zero-BLE no-op"
        );
        let snap_after_hr2 = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_after_hr2["devices"]["heart_rate"]["connection_generation"]
                .as_u64()
                .expect("heart_rate connection_generation present"),
            hr_gen_after_hr1,
            "duplicate HR connect MUST NOT desync engine heart_rate.connection_generation"
        );

        let snap_resumed = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_resumed["devices"]["scan"]["status"], "scanning",
            "scan MUST remain scanning after devices.connect(heart_rate)"
        );
        assert_eq!(
            snap_resumed["devices"]["scan"]["generation"], gen_id,
            "resumed scan MUST keep the exact same generation"
        );

        // 3. Resumed scan discovers delayed trainer (`ble-kickr-1`) AND preserves `ble-hr-1`!
        let mut trainer_discovered = false;
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let snap = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            let list = snap["devices"]["scan"]["devices"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if list.iter().any(|d| d["id"] == "ble-kickr-1") {
                assert!(
                    list.iter().any(|d| d["id"] == "ble-hr-1"),
                    "resumed scan MUST preserve previously discovered HR alongside trainer"
                );
                trainer_discovered = true;
                break;
            }
        }
        assert!(
            trainer_discovered,
            "resumed streaming scan MUST discover delayed trainer after HR connect"
        );

        // 4. Wait for the 1.1s scan deadline -> completes cleanly with BOTH devices discovered!
        let mut completed_snap = serde_json::Value::Null;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(30)).await;
            completed_snap = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
                .await
                .unwrap();
            if completed_snap["devices"]["scan"]["status"] == "completed" {
                break;
            }
        }
        assert_eq!(completed_snap["devices"]["scan"]["status"], "completed");
        assert_eq!(completed_snap["devices"]["scan"]["generation"], gen_id);
        let final_devs = completed_snap["devices"]["scan"]["devices"]
            .as_array()
            .expect("scan devices array");
        assert!(
            final_devs.iter().any(|d| d["id"] == "ble-hr-1")
                && final_devs.iter().any(|d| d["id"] == "ble-kickr-1"),
            "completed scan MUST retain BOTH HR and trainer, got {final_devs:?}"
        );

        // 5. Connect trainer + sleep 160ms across idle ticks (`set_activity_active(false)`) +
        // verify idempotent duplicate trainer connect does ZERO extra BLE connects, preserves
        // engine `connection_generation`, and live telemetry is NOT dropped as stale!
        let tr1 = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .expect("connect trainer");
        assert_eq!(tr1["success"], true);
        let tr_gen1 = tr1["connection_generation"].as_u64().unwrap();
        let calls_after_tr1 = transport.connect_calls.load(Ordering::SeqCst);
        let snap_after_tr1 = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        let engine_gen_after_tr1 = snap_after_tr1["devices"]["trainer"]["connection_generation"]
            .as_u64()
            .expect("trainer connection_generation present");

        // Wait across multiple idle 100ms ticks (calling `ble.set_activity_active(false)`).
        tokio::time::sleep(Duration::from_millis(160)).await;

        let tr2 = mock_cmd(
            &core,
            "devices.connect",
            serde_json::json!({ "kind": "trainer", "device_id": "ble-kickr-1" }),
        )
        .await
        .expect("idempotent trainer connect");
        assert_eq!(tr2["success"], true);
        assert_eq!(tr2["already_connected"], true);
        assert_eq!(tr2["connection_generation"].as_u64().unwrap(), tr_gen1);
        assert_eq!(
            transport.connect_calls.load(Ordering::SeqCst),
            calls_after_tr1,
            "duplicate connect for already-connected trainer must be a zero-BLE no-op even after idle ticks"
        );
        let snap_after_tr2 = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_after_tr2["devices"]["trainer"]["connection_generation"]
                .as_u64()
                .expect("trainer connection_generation present"),
            engine_gen_after_tr1,
            "duplicate trainer connect MUST NOT desync engine trainer.connection_generation"
        );

        // Verify live trainer & HR telemetry STILL ingests cleanly (not dropped as stale generation!).
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-kickr-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0xB8, 0x0B, 0xB0, 0x00, 0xA0, 0x00],
                received_mono_ms: 500,
            })
            .await
            .unwrap();
        ev_tx
            .send(TransportEvent::CharacteristicValue {
                device_id: "ble-hr-1".to_string(),
                characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                payload: vec![0x00, 148],
                received_mono_ms: 500,
            })
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;
        let snap_live = mock_cmd(&core, "runtime.snapshot", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(
            snap_live["telemetry"]["power"]["value"], 160.0,
            "live trainer power MUST NOT be dropped after idempotent duplicate connect"
        );
        assert_eq!(
            snap_live["telemetry"]["heart_rate"]["value"], 148.0,
            "live HR MUST NOT be dropped after idempotent duplicate connect"
        );

        let _ = core.shutdown_inner(Some(3800)).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn bounded_tokio_runtime_limits_worker_and_blocking_threads() {
        assert_eq!(TOKIO_WORKER_THREADS, 2);
        assert_eq!(TOKIO_MAX_BLOCKING_THREADS, 4);
        let rt = build_bounded_tokio_runtime().expect("bounded tokio runtime should build");
        let async_val = rt.block_on(async {
            let blocking = tokio::task::spawn_blocking(|| 42u32)
                .await
                .expect("spawn_blocking should succeed");
            blocking + 1
        });
        assert_eq!(async_val, 43);
        rt.shutdown_timeout(Duration::from_millis(200));
    }
}
