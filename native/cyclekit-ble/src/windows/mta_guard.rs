//! Windows WinRT MTA initialization, MTA worker dispatch, and pre-disconnect cleanup (`WP-M2-03`).
//!
//! `BtleplugBackend::new()` invokes [`ensure_mta_initialized`] before creating the WinRT
//! adapter, and `BtleplugBackend::disconnect()` explicitly unsubscribes active characteristics
//! then awaits [`post_unsubscribe_settle`] (`POST_UNSUBSCRIBE_SETTLE_MS = 50`).
//!
//! Additionally provides:
//! - Structured WinRT `HRESULT` classification ([`MtaInitOutcome`]) distinguishing `S_OK`,
//!   `S_FALSE`, and `RPC_E_CHANGED_MODE` (STA conflict);
//! - Dedicated MTA thread execution ([`MtaWorkerPool`] and [`spawn_mta_blocking`]) so calls
//!   originating on Electron/UI STA threads can safely run WinRT operations without crashing;
//! - Deterministic pre-disconnect unsubscribe & settle orchestration ([`DisconnectCleanupPlan`]).

use std::cell::Cell;
use std::collections::BTreeSet;
use std::future::Future;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::transport::{BleError, uuids};

/// Win32 `S_OK` (`0x00000000`): apartment initialized on this thread.
pub const HRESULT_S_OK: i32 = 0x0000_0000;

/// Win32 `S_FALSE` (`0x00000001`): apartment was already initialized with the same mode.
pub const HRESULT_S_FALSE: i32 = 0x0000_0001;

/// Win32 `RPC_E_CHANGED_MODE` (`0x80010106`): thread is already initialized as STA.
pub const HRESULT_RPC_E_CHANGED_MODE: i32 = 0x8001_0106_u32 as i32;

/// Default post-unsubscribe settle window (milliseconds) before WinRT `disconnect()`,
/// allowing `CCCD::None` writes to flush on Windows BLE controllers.
pub const DEFAULT_POST_UNSUBSCRIBE_SETTLE_MS: u64 = 50;

/// Hook constant preserved for `BtleplugBackend::disconnect()`.
pub const POST_UNSUBSCRIBE_SETTLE_MS: u64 = DEFAULT_POST_UNSUBSCRIBE_SETTLE_MS;

/// Default bounded timeout (milliseconds) for each characteristic `unsubscribe()` call.
pub const DEFAULT_UNSUBSCRIBE_TIMEOUT_MS: u64 = 250;

/// Upper bound (milliseconds) for per-characteristic unsubscribe timeouts during disconnect.
pub const MAX_UNSUBSCRIBE_TIMEOUT_MS: u64 = 1_500;

thread_local! {
    static THREAD_MTA_INITIALIZED: Cell<bool> = const { Cell::new(false) };
}

/// Structured outcome of `RoInitialize(RO_INIT_MULTITHREADED)` on a thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MtaInitOutcome {
    /// `S_OK`: WinRT Multi-Threaded Apartment was freshly initialized on this thread.
    Initialized,
    /// `S_FALSE`: this thread was already initialized in the WinRT MTA.
    AlreadyInitializedMta,
    /// `RPC_E_CHANGED_MODE`: this thread is already bound to a Single-Threaded Apartment (STA).
    /// WinRT BLE operations must be offloaded via [`MtaWorkerPool`] or [`spawn_mta_blocking`].
    WrongApartmentModeSta,
    /// Unexpected WinRT failure `HRESULT`.
    Failed { hresult: i32 },
}

impl MtaInitOutcome {
    /// Returns `true` when the calling thread is ready for WinRT MTA calls.
    pub const fn is_mta_ready(self) -> bool {
        matches!(self, Self::Initialized | Self::AlreadyInitializedMta)
    }

    /// Returns `true` when initialization failed because the thread is already STA.
    pub const fn is_sta_conflict(self) -> bool {
        matches!(self, Self::WrongApartmentModeSta)
    }

    /// Converts this initialization outcome into a `Result<(), BleError>`.
    pub fn into_result(self) -> Result<(), BleError> {
        match self {
            Self::Initialized | Self::AlreadyInitializedMta => Ok(()),
            Self::WrongApartmentModeSta => Err(BleError::AdapterUnavailable {
                message: "Windows WinRT MTA initialization failed with RPC_E_CHANGED_MODE (0x80010106): thread is already initialized as STA; offload WinRT BLE calls to MtaWorkerPool or spawn_mta_blocking".to_string(),
            }),
            Self::Failed { hresult } => Err(BleError::AdapterUnavailable {
                message: format!(
                    "Windows WinRT RoInitialize(RO_INIT_MULTITHREADED) failed with HRESULT 0x{:08X}",
                    hresult as u32
                ),
            }),
        }
    }
}

/// Classifies a raw Win32/WinRT `HRESULT` returned by `RoInitialize(RO_INIT_MULTITHREADED)`.
pub const fn classify_mta_init_hresult(hresult: i32) -> MtaInitOutcome {
    match hresult {
        HRESULT_S_OK => MtaInitOutcome::Initialized,
        HRESULT_S_FALSE => MtaInitOutcome::AlreadyInitializedMta,
        HRESULT_RPC_E_CHANGED_MODE => MtaInitOutcome::WrongApartmentModeSta,
        hr if hr >= 0 => MtaInitOutcome::AlreadyInitializedMta,
        hr => MtaInitOutcome::Failed { hresult: hr },
    }
}

#[cfg(target_os = "windows")]
fn raw_ro_initialize_mta() -> MtaInitOutcome {
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize};

    // SAFETY: `RoInitialize(RO_INIT_MULTITHREADED)` takes only an enum value and is safe
    // to call on any OS thread to initialize or join the process WinRT MTA.
    match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
        Ok(()) => MtaInitOutcome::Initialized,
        Err(err) if err.code() == RPC_E_CHANGED_MODE => MtaInitOutcome::WrongApartmentModeSta,
        Err(err) => classify_mta_init_hresult(err.code().0),
    }
}

#[cfg(not(target_os = "windows"))]
fn raw_ro_initialize_mta() -> MtaInitOutcome {
    MtaInitOutcome::Initialized
}

#[cfg(target_os = "windows")]
fn raw_ro_uninitialize() {
    use windows::Win32::System::WinRT::RoUninitialize;

    // SAFETY: Only invoked by `MtaThreadLease::drop` on a dedicated worker thread whose
    // matching `RoInitialize(RO_INIT_MULTITHREADED)` succeeded on that exact same thread.
    unsafe { RoUninitialize() };
}

#[cfg(not(target_os = "windows"))]
fn raw_ro_uninitialize() {}

/// RAII WinRT MTA lease owned by a dedicated worker thread so `RoInitialize` and
/// `RoUninitialize` are strictly balanced before the dedicated OS thread exits.
struct MtaThreadLease {
    active: bool,
}

impl MtaThreadLease {
    fn acquire() -> Result<Self, BleError> {
        let outcome = raw_ro_initialize_mta();
        outcome.into_result()?;
        THREAD_MTA_INITIALIZED.with(|flag| flag.set(true));
        Ok(Self { active: true })
    }
}

impl Drop for MtaThreadLease {
    fn drop(&mut self) {
        if self.active {
            THREAD_MTA_INITIALIZED.with(|flag| flag.set(false));
            raw_ro_uninitialize();
            self.active = false;
        }
    }
}

/// Initializes the current OS thread in WinRT Multi-Threaded Apartment (MTA) mode.
///
/// Uses thread-local state so repeated calls on the same Tokio worker thread are idempotent
/// and never accumulate unbalanced WinRT apartment refcounts.
pub fn initialize_current_thread_mta() -> MtaInitOutcome {
    if THREAD_MTA_INITIALIZED.with(Cell::get) {
        return MtaInitOutcome::AlreadyInitializedMta;
    }
    let outcome = raw_ro_initialize_mta();
    if outcome.is_mta_ready() {
        THREAD_MTA_INITIALIZED.with(|flag| flag.set(true));
    }
    outcome
}

/// Ensures the calling thread is initialized in a WinRT Multi-Threaded Apartment (MTA).
///
/// Hook invoked by `BtleplugBackend::new()` on Windows before initializing the WinRT adapter.
pub fn ensure_mta_initialized() -> Result<(), BleError> {
    initialize_current_thread_mta().into_result()
}

/// Runs a blocking closure on a fresh OS thread explicitly initialized in WinRT MTA mode,
/// returning its result asynchronously without blocking the Tokio executor or colliding
/// with an STA caller thread.
pub async fn spawn_mta_blocking<F, R>(op: F) -> Result<R, BleError>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let (tx, rx) = oneshot::channel::<Result<R, BleError>>();
    thread::Builder::new()
        .name("cyclekit-ble-winrt-mta-oneshot".to_string())
        .spawn(move || {
            let outcome = match MtaThreadLease::acquire() {
                Ok(_lease) => match catch_unwind(AssertUnwindSafe(op)) {
                    Ok(value) => Ok(value),
                    Err(_) => Err(BleError::GattFailed {
                        message: "WinRT MTA worker task panicked".to_string(),
                    }),
                },
                Err(err) => Err(err),
            };
            let _ = tx.send(outcome);
        })
        .map_err(|err| BleError::AdapterUnavailable {
            message: format!("failed to spawn Windows MTA worker thread: {err}"),
        })?;

    rx.await.map_err(|_| BleError::AdapterUnavailable {
        message: "Windows MTA worker thread terminated before returning a result".to_string(),
    })?
}

type MtaJob = Box<dyn FnOnce() + Send + 'static>;

/// Dedicated single-thread WinRT MTA worker pool for dispatching Windows BLE operations
/// safely away from Electron/UI STA threads.
///
/// Thread-safe (`Send + Sync`) and non-blocking on `Drop` (signals worker exit and detaches
/// the thread handle instead of synchronously calling `JoinHandle::join()` on a Tokio worker).
pub struct MtaWorkerPool {
    tx: Mutex<Option<std_mpsc::Sender<MtaJob>>>,
    handle: Mutex<Option<JoinHandle<()>>>,
    alive: Arc<AtomicBool>,
}

impl MtaWorkerPool {
    /// Spawns a dedicated OS thread, initializes WinRT MTA on it, and verifies startup
    /// before returning.
    pub fn new() -> Result<Self, BleError> {
        let (job_tx, job_rx) = std_mpsc::channel::<MtaJob>();
        let (ready_tx, ready_rx) = std_mpsc::sync_channel::<Result<(), BleError>>(1);
        let alive = Arc::new(AtomicBool::new(false));
        let alive_worker = Arc::clone(&alive);

        let handle = thread::Builder::new()
            .name("cyclekit-ble-winrt-mta".to_string())
            .spawn(move || {
                let lease = match MtaThreadLease::acquire() {
                    Ok(lease) => {
                        alive_worker.store(true, Ordering::Release);
                        let _ = ready_tx.send(Ok(()));
                        lease
                    }
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return;
                    }
                };

                while let Ok(job) = job_rx.recv() {
                    let _ = catch_unwind(AssertUnwindSafe(job));
                }

                alive_worker.store(false, Ordering::Release);
                drop(lease);
            })
            .map_err(|err| BleError::AdapterUnavailable {
                message: format!("failed to spawn dedicated Windows MTA worker pool: {err}"),
            })?;

        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Self {
                tx: Mutex::new(Some(job_tx)),
                handle: Mutex::new(Some(handle)),
                alive,
            }),
            Ok(Err(err)) => {
                let _ = handle.join();
                Err(err)
            }
            Err(_) => {
                let _ = handle.join();
                Err(BleError::AdapterUnavailable {
                    message: "Windows MTA worker thread exited during startup".to_string(),
                })
            }
        }
    }

    /// Returns `true` while the dedicated MTA worker thread is alive and accepting jobs.
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    /// Dispatches a synchronous closure onto the dedicated MTA worker thread and awaits
    /// its result asynchronously.
    pub async fn run<F, R>(&self, op: F) -> Result<R, BleError>
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        let (reply_tx, reply_rx) = oneshot::channel::<Result<R, BleError>>();
        let job: MtaJob = Box::new(move || {
            let outcome = match catch_unwind(AssertUnwindSafe(op)) {
                Ok(value) => Ok(value),
                Err(_) => Err(BleError::GattFailed {
                    message: "Windows MTA worker job panicked".to_string(),
                }),
            };
            let _ = reply_tx.send(outcome);
        });

        {
            let guard = self.tx.lock().map_err(|_| BleError::AdapterUnavailable {
                message: "Windows MTA worker pool lock poisoned".to_string(),
            })?;
            let tx = guard.as_ref().ok_or_else(|| BleError::AdapterUnavailable {
                message: "Windows MTA worker pool has been shut down".to_string(),
            })?;
            tx.send(job).map_err(|_| BleError::AdapterUnavailable {
                message: "Windows MTA worker pool channel closed".to_string(),
            })?;
        }

        reply_rx.await.map_err(|_| BleError::AdapterUnavailable {
            message: "Windows MTA worker job dropped before replying".to_string(),
        })?
    }

    /// Signals the worker thread to exit without blocking the caller.
    pub fn signal_shutdown(&self) {
        if let Ok(mut guard) = self.tx.lock() {
            guard.take();
        }
    }

    /// Explicitly shuts down the worker thread and awaits thread termination off the
    /// Tokio async worker pool via `spawn_blocking`.
    pub async fn shutdown(self) {
        self.signal_shutdown();
        let handle = self.handle.lock().ok().and_then(|mut g| g.take());
        if let Some(handle) = handle {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = handle.join();
            })
            .await;
        }
    }
}

impl Drop for MtaWorkerPool {
    fn drop(&mut self) {
        // Signal channel close and detach the thread handle so dropping `MtaWorkerPool`
        // inside a Tokio async worker NEVER synchronously blocks the executor.
        self.signal_shutdown();
        if let Ok(mut guard) = self.handle.lock() {
            let _ = guard.take();
        }
    }
}

/// Async settle delay executed after explicit per-characteristic `unsubscribe()` before `disconnect()`.
pub async fn post_unsubscribe_settle() {
    post_unsubscribe_settle_for(Duration::from_millis(POST_UNSUBSCRIBE_SETTLE_MS)).await;
}

/// Async settle delay for a custom duration (no-op when zero).
pub async fn post_unsubscribe_settle_for(duration: Duration) {
    if !duration.is_zero() {
        tokio::time::sleep(duration).await;
    }
}

/// Summary produced by [`DisconnectCleanupPlan::execute`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisconnectCleanupReport {
    /// Characteristic UUIDs attempted in exact execution order.
    pub attempted: Vec<String>,
    /// Characteristic UUIDs whose `unsubscribe()` completed cleanly within timeout.
    pub succeeded: Vec<String>,
    /// Characteristic UUIDs whose `unsubscribe()` exceeded `per_char_timeout`.
    pub timed_out: Vec<String>,
    /// Characteristic UUIDs whose `unsubscribe()` returned an error `(uuid, error_message)`.
    pub failed: Vec<(String, String)>,
    /// Whether the post-unsubscribe settle delay was awaited before returning.
    pub settle_executed: bool,
    /// Actual settle delay milliseconds applied when `settle_executed == true`.
    pub settle_delay_ms: u64,
}

impl DisconnectCleanupReport {
    /// Returns `true` when every attempted characteristic unsubscribed cleanly.
    pub fn all_succeeded(&self) -> bool {
        self.timed_out.is_empty() && self.failed.is_empty()
    }

    /// Returns `true` when at least one active characteristic subscription was cleaned up.
    pub fn had_subscriptions(&self) -> bool {
        !self.attempted.is_empty()
    }
}

fn is_control_priority_characteristic(uuid: &str) -> bool {
    uuid == uuids::FTMS_CONTROL_POINT || uuid == uuids::FEC_TX
}

/// Deterministic pre-disconnect unsubscribe & settle coordinator for Windows BLE peripherals.
///
/// Normalizes and deduplicates subscribed characteristic UUIDs, prioritizes trainer control
/// point characteristics (`0x2AD9`, FE-C `TX`) ahead of telemetry notifications, enforces a
/// bounded per-characteristic unsubscribe timeout, and awaits the post-unsubscribe settle
/// window only when at least one subscription existed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisconnectCleanupPlan {
    characteristics: Vec<String>,
    per_char_timeout: Duration,
    settle_delay: Duration,
    last_unsubscribe_at: Option<Instant>,
}

impl DisconnectCleanupPlan {
    /// Builds a cleanup plan from a set or iterator of subscribed characteristic UUIDs.
    pub fn from_uuids<I, S>(uuids_iter: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut unique = BTreeSet::new();
        for raw in uuids_iter {
            let normalized = raw.as_ref().trim().to_ascii_lowercase();
            if !normalized.is_empty() {
                unique.insert(normalized);
            }
        }

        let mut control_first = Vec::new();
        let mut telemetry = Vec::new();
        for uuid in unique {
            if is_control_priority_characteristic(&uuid) {
                control_first.push(uuid);
            } else {
                telemetry.push(uuid);
            }
        }
        control_first.extend(telemetry);

        Self {
            characteristics: control_first,
            per_char_timeout: Duration::from_millis(DEFAULT_UNSUBSCRIBE_TIMEOUT_MS),
            settle_delay: Duration::from_millis(DEFAULT_POST_UNSUBSCRIBE_SETTLE_MS),
            last_unsubscribe_at: None,
        }
    }

    /// Records the timestamp of the most recent explicit `unsubscribe()` for this device so
    /// [`Self::execute`] still honors any remaining settle window even when `characteristics`
    /// is already empty.
    pub fn with_last_unsubscribe_at(mut self, last_unsubscribe_at: Option<Instant>) -> Self {
        self.last_unsubscribe_at = last_unsubscribe_at;
        self
    }

    /// Overrides the per-characteristic unsubscribe timeout (clamped to `[1ms, MAX_UNSUBSCRIBE_TIMEOUT_MS]`).
    pub fn with_per_char_timeout(mut self, timeout: Duration) -> Self {
        let min_timeout = Duration::from_millis(1);
        let max_timeout = Duration::from_millis(MAX_UNSUBSCRIBE_TIMEOUT_MS);
        self.per_char_timeout = timeout.clamp(min_timeout, max_timeout);
        self
    }

    /// Overrides the post-unsubscribe settle window.
    pub fn with_settle_delay(mut self, delay: Duration) -> Self {
        self.settle_delay = delay;
        self
    }

    /// Ordered characteristic UUIDs to unsubscribe before calling WinRT `disconnect()`.
    pub fn ordered_characteristics(&self) -> &[String] {
        &self.characteristics
    }

    /// Configured bounded timeout per characteristic `unsubscribe()`.
    pub fn per_char_timeout(&self) -> Duration {
        self.per_char_timeout
    }

    /// Configured post-unsubscribe settle delay.
    pub fn settle_delay(&self) -> Duration {
        self.settle_delay
    }

    /// Computes the remaining settle duration at `now`:
    /// - Full `settle_delay` if this plan will unsubscribe at least one characteristic;
    /// - Remaining `settle_delay - (now - last_unsubscribe_at)` if an explicit `unsubscribe()`
    ///   happened recently even though `characteristics` is empty;
    /// - `Duration::ZERO` otherwise.
    pub fn remaining_settle_delay_at(&self, now: Instant) -> Duration {
        if self.settle_delay.is_zero() {
            return Duration::ZERO;
        }
        if !self.characteristics.is_empty() {
            return self.settle_delay;
        }
        match self.last_unsubscribe_at {
            Some(ts) => self
                .settle_delay
                .saturating_sub(now.saturating_duration_since(ts)),
            None => Duration::ZERO,
        }
    }

    /// Returns `true` if any settle delay should execute before `disconnect()`.
    pub fn should_settle(&self) -> bool {
        !self.remaining_settle_delay_at(Instant::now()).is_zero()
    }

    /// Executes best-effort bounded per-characteristic unsubscribes followed by the
    /// post-unsubscribe settle delay when subscriptions were present or an explicit
    /// `unsubscribe()` occurred within the settle window.
    pub async fn execute<F, Fut>(&self, mut unsubscribe_fn: F) -> DisconnectCleanupReport
    where
        F: FnMut(&str) -> Fut,
        Fut: Future<Output = Result<(), BleError>>,
    {
        let mut report = DisconnectCleanupReport {
            attempted: Vec::with_capacity(self.characteristics.len()),
            succeeded: Vec::new(),
            timed_out: Vec::new(),
            failed: Vec::new(),
            settle_executed: false,
            settle_delay_ms: 0,
        };

        for char_uuid in &self.characteristics {
            report.attempted.push(char_uuid.clone());
            match tokio::time::timeout(self.per_char_timeout, unsubscribe_fn(char_uuid)).await {
                Ok(Ok(())) => report.succeeded.push(char_uuid.clone()),
                Ok(Err(err)) => report.failed.push((char_uuid.clone(), err.to_string())),
                Err(_) => report.timed_out.push(char_uuid.clone()),
            }
        }

        let settle_needed = self.remaining_settle_delay_at(Instant::now());
        if !settle_needed.is_zero() {
            post_unsubscribe_settle_for(settle_needed).await;
            report.settle_executed = true;
            report.settle_delay_ms = (settle_needed.as_millis() as u64).max(1);
        }

        report
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_winrt_mta_hresults_accurately() {
        assert_eq!(
            classify_mta_init_hresult(HRESULT_S_OK),
            MtaInitOutcome::Initialized
        );
        assert!(MtaInitOutcome::Initialized.is_mta_ready());
        assert!(!MtaInitOutcome::Initialized.is_sta_conflict());
        assert!(MtaInitOutcome::Initialized.into_result().is_ok());

        assert_eq!(
            classify_mta_init_hresult(HRESULT_S_FALSE),
            MtaInitOutcome::AlreadyInitializedMta
        );
        assert!(MtaInitOutcome::AlreadyInitializedMta.is_mta_ready());
        assert!(MtaInitOutcome::AlreadyInitializedMta.into_result().is_ok());

        assert_eq!(
            classify_mta_init_hresult(HRESULT_RPC_E_CHANGED_MODE),
            MtaInitOutcome::WrongApartmentModeSta
        );
        assert!(!MtaInitOutcome::WrongApartmentModeSta.is_mta_ready());
        assert!(MtaInitOutcome::WrongApartmentModeSta.is_sta_conflict());
        let sta_err = MtaInitOutcome::WrongApartmentModeSta
            .into_result()
            .expect_err("STA conflict must return BleError");
        match sta_err {
            BleError::AdapterUnavailable { message } => {
                assert!(message.contains("RPC_E_CHANGED_MODE"));
                assert!(message.contains("0x80010106"));
                assert!(message.contains("MtaWorkerPool"));
            }
            other => panic!("expected AdapterUnavailable, got {other:?}"),
        }

        let e_outofmemory = 0x8007_000E_u32 as i32;
        assert_eq!(
            classify_mta_init_hresult(e_outofmemory),
            MtaInitOutcome::Failed {
                hresult: e_outofmemory
            }
        );
        let generic_err = classify_mta_init_hresult(e_outofmemory)
            .into_result()
            .expect_err("negative HRESULT must fail");
        match generic_err {
            BleError::AdapterUnavailable { message } => {
                assert!(message.contains("0x8007000E"));
            }
            other => panic!("expected AdapterUnavailable, got {other:?}"),
        }
    }

    #[test]
    fn ensure_mta_initialized_is_idempotent_on_current_thread() {
        assert!(ensure_mta_initialized().is_ok());
        assert_eq!(
            initialize_current_thread_mta(),
            MtaInitOutcome::AlreadyInitializedMta
        );
    }

    #[tokio::test]
    async fn mta_worker_pool_and_spawn_mta_blocking_execute_jobs_and_survive_panics() {
        let val = spawn_mta_blocking(|| 21 * 2)
            .await
            .expect("oneshot MTA task should succeed");
        assert_eq!(val, 42);

        let pool = MtaWorkerPool::new().expect("MTA worker pool should start cleanly");
        assert!(pool.is_alive());

        let sum = pool
            .run(|| 10 + 15)
            .await
            .expect("MTA pool job should succeed");
        assert_eq!(sum, 25);

        let panic_err = pool
            .run::<_, ()>(|| panic!("simulated winrt failure"))
            .await
            .expect_err("panicking job should return BleError instead of crashing pool");
        assert!(matches!(panic_err, BleError::GattFailed { .. }));
        assert!(pool.is_alive());

        let after_panic = pool
            .run(|| "recovered")
            .await
            .expect("pool must remain usable after caught job panic");
        assert_eq!(after_panic, "recovered");
    }

    #[test]
    fn disconnect_cleanup_plan_orders_control_points_first_and_clamps_timeout() {
        let plan = DisconnectCleanupPlan::from_uuids([
            uuids::FTMS_INDOOR_BIKE_DATA,
            "  00002AD9-0000-1000-8000-00805F9B34FB ",
            uuids::HR_MEASUREMENT,
            uuids::FTMS_CONTROL_POINT, // duplicate in lowercase
            uuids::FEC_TX,
            "",
        ])
        .with_per_char_timeout(Duration::from_secs(10));

        assert_eq!(
            plan.ordered_characteristics(),
            &[
                uuids::FTMS_CONTROL_POINT.to_string(),
                uuids::FEC_TX.to_string(),
                uuids::HR_MEASUREMENT.to_string(),
                uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
            ]
        );
        assert_eq!(
            plan.per_char_timeout(),
            Duration::from_millis(MAX_UNSUBSCRIBE_TIMEOUT_MS)
        );
        assert_eq!(
            plan.settle_delay(),
            Duration::from_millis(DEFAULT_POST_UNSUBSCRIBE_SETTLE_MS)
        );
        assert!(plan.should_settle());
    }

    #[tokio::test]
    async fn disconnect_cleanup_plan_executes_bounded_unsubscribe_and_settle() {
        let plan = DisconnectCleanupPlan::from_uuids([
            uuids::FTMS_INDOOR_BIKE_DATA,
            uuids::FTMS_CONTROL_POINT,
            uuids::HR_MEASUREMENT,
        ])
        .with_per_char_timeout(Duration::from_millis(15))
        .with_settle_delay(Duration::from_millis(5));

        let report = plan
            .execute(|uuid| {
                let uuid = uuid.to_string();
                async move {
                    if uuid == uuids::HR_MEASUREMENT {
                        tokio::time::sleep(Duration::from_millis(80)).await;
                        Ok(())
                    } else if uuid == uuids::FTMS_INDOOR_BIKE_DATA {
                        Err(BleError::GattFailed {
                            message: "characteristic already closed".to_string(),
                        })
                    } else {
                        Ok(())
                    }
                }
            })
            .await;

        assert_eq!(
            report.attempted,
            vec![
                uuids::FTMS_CONTROL_POINT.to_string(),
                uuids::HR_MEASUREMENT.to_string(),
                uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
            ]
        );
        assert_eq!(
            report.succeeded,
            vec![uuids::FTMS_CONTROL_POINT.to_string()]
        );
        assert_eq!(report.timed_out, vec![uuids::HR_MEASUREMENT.to_string()]);
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].0, uuids::FTMS_INDOOR_BIKE_DATA);
        assert!(!report.all_succeeded());
        assert!(report.had_subscriptions());
        assert!(report.settle_executed);
        assert_eq!(report.settle_delay_ms, 5);
    }

    #[tokio::test]
    async fn disconnect_cleanup_plan_skips_settle_when_no_subscriptions() {
        let plan = DisconnectCleanupPlan::from_uuids(Vec::<&str>::new())
            .with_settle_delay(Duration::from_millis(50));
        assert!(!plan.should_settle());

        let report = plan.execute(|_| async { Ok(()) }).await;
        assert!(report.all_succeeded());
        assert!(!report.had_subscriptions());
        assert!(!report.settle_executed);
        assert_eq!(report.settle_delay_ms, 0);
    }

    #[test]
    fn mta_worker_pool_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<MtaWorkerPool>();
    }

    #[tokio::test]
    async fn mta_worker_pool_drop_does_not_block_tokio_worker_when_job_is_slow() {
        let pool = MtaWorkerPool::new().expect("MTA worker pool should start cleanly");
        let (started_tx, started_rx) = oneshot::channel::<()>();
        let slow_task = tokio::spawn({
            let pool = Arc::new(pool);
            let pool_for_job = Arc::clone(&pool);
            async move {
                let job = tokio::spawn(async move {
                    let _ = pool_for_job
                        .run(move || {
                            let _ = started_tx.send(());
                            thread::sleep(Duration::from_millis(120));
                        })
                        .await;
                });
                let _ = started_rx.await;
                let drop_started = Instant::now();
                drop(pool);
                let drop_elapsed = drop_started.elapsed();
                assert!(
                    drop_elapsed < Duration::from_millis(50),
                    "MtaWorkerPool::drop must not synchronously join worker thread (took {drop_elapsed:?})"
                );
                let _ = job.await;
            }
        });
        slow_task
            .await
            .expect("non-blocking drop test must succeed");
    }

    #[tokio::test]
    async fn disconnect_cleanup_plan_honors_remaining_settle_after_explicit_unsubscribe() {
        let t0 = Instant::now();
        let settle = Duration::from_millis(50);

        let plan_recent = DisconnectCleanupPlan::from_uuids(Vec::<&str>::new())
            .with_settle_delay(settle)
            .with_last_unsubscribe_at(Some(t0));
        assert_eq!(
            plan_recent.remaining_settle_delay_at(t0 + Duration::from_millis(15)),
            Duration::from_millis(35)
        );
        assert_eq!(
            plan_recent.remaining_settle_delay_at(t0 + Duration::from_millis(55)),
            Duration::ZERO
        );

        let live_plan = DisconnectCleanupPlan::from_uuids(Vec::<&str>::new())
            .with_settle_delay(Duration::from_millis(25))
            .with_last_unsubscribe_at(Some(Instant::now()));
        let report = live_plan.execute(|_| async { Ok(()) }).await;
        assert!(report.all_succeeded());
        assert!(!report.had_subscriptions());
        assert!(
            report.settle_executed,
            "disconnect after recent explicit unsubscribe must still await remaining settle window"
        );
        assert!(report.settle_delay_ms >= 1);
    }
}
