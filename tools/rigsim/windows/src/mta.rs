//! WinRT Multi-Threaded Apartment (MTA) initialization and dedicated MTA worker thread.
//!
//! Windows WinRT BLE APIs (`BluetoothAdapter`, `GattServiceProvider`, `GattLocalCharacteristic`)
//! must execute on an MTA thread to avoid `RPC_E_CHANGED_MODE` (`0x80010106`) apartment conflicts
//! when invoked from STA GUI or host threads.

use std::cell::Cell;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use thiserror::Error;

/// Win32 `S_OK` (`0x00000000`): WinRT MTA freshly initialized on this thread.
pub const HRESULT_S_OK: i32 = 0x0000_0000;

/// Win32 `S_FALSE` (`0x00000001`): thread was already initialized with the same apartment mode.
pub const HRESULT_S_FALSE: i32 = 0x0000_0001;

/// Win32 `RPC_E_CHANGED_MODE` (`0x80010106`): thread is already bound to an STA apartment.
pub const HRESULT_RPC_E_CHANGED_MODE: i32 = 0x8001_0106_u32 as i32;

thread_local! {
    static THREAD_MTA_INITIALIZED: Cell<bool> = const { Cell::new(false) };
}

/// Errors produced by WinRT MTA initialization or dedicated worker dispatch.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum MtaError {
    #[error(
        "WinRT MTA initialization failed with RPC_E_CHANGED_MODE (0x80010106): calling thread is already STA; offload WinRT BLE calls to MtaWorker"
    )]
    StaConflict,
    #[error("WinRT RoInitialize(RO_INIT_MULTITHREADED) failed with HRESULT 0x{hresult:08X}")]
    InitFailed { hresult: u32 },
    #[error("failed to spawn dedicated WinRT MTA worker thread: {0}")]
    SpawnFailed(String),
    #[error("WinRT MTA worker thread exited before startup completed")]
    WorkerExited,
    #[error("WinRT MTA worker job panicked")]
    WorkerPanicked,
    #[error("WinRT MTA worker channel is closed or has been shut down")]
    ChannelClosed,
}

/// Structured classification of `RoInitialize(RO_INIT_MULTITHREADED)` outcomes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MtaInitOutcome {
    /// `S_OK`: MTA freshly initialized on the current thread.
    Initialized,
    /// `S_FALSE` (or non-negative non-`S_OK`): thread is already initialized in MTA mode.
    AlreadyInitializedMta,
    /// `RPC_E_CHANGED_MODE`: thread is already bound to a Single-Threaded Apartment (STA).
    WrongApartmentModeSta,
    /// Unexpected negative failure `HRESULT`.
    Failed { hresult: i32 },
}

impl MtaInitOutcome {
    /// Returns `true` when the thread is ready to invoke WinRT MTA APIs.
    pub const fn is_mta_ready(self) -> bool {
        matches!(self, Self::Initialized | Self::AlreadyInitializedMta)
    }

    /// Returns `true` when initialization failed due to an STA apartment mismatch.
    pub const fn is_sta_conflict(self) -> bool {
        matches!(self, Self::WrongApartmentModeSta)
    }

    /// Converts this outcome into a [`Result<(), MtaError>`].
    pub const fn into_result(self) -> Result<(), MtaError> {
        match self {
            Self::Initialized | Self::AlreadyInitializedMta => Ok(()),
            Self::WrongApartmentModeSta => Err(MtaError::StaConflict),
            Self::Failed { hresult } => Err(MtaError::InitFailed {
                hresult: hresult as u32,
            }),
        }
    }
}

/// Classifies a raw Win32/WinRT `HRESULT` from `RoInitialize(RO_INIT_MULTITHREADED)`.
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

    // SAFETY: Invoked solely by `MtaThreadLease::drop` on the dedicated worker thread
    // whose matching `RoInitialize(RO_INIT_MULTITHREADED)` succeeded on that exact thread.
    unsafe { RoUninitialize() };
}

#[cfg(not(target_os = "windows"))]
fn raw_ro_uninitialize() {}

/// RAII lease ensuring `RoInitialize` and `RoUninitialize` remain balanced on the worker thread.
struct MtaThreadLease {
    active: bool,
}

impl MtaThreadLease {
    fn acquire() -> Result<Self, MtaError> {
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

/// Initializes the current OS thread in WinRT MTA mode (idempotent per thread).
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

type MtaJob = Box<dyn FnOnce() + Send + 'static>;

/// Dedicated single-thread WinRT MTA worker for isolating Windows BLE operations
/// from STA caller threads.
///
/// On non-Windows platforms this still spawns a dedicated OS thread with identical
/// panic-recovery and lifecycle semantics so cross-platform unit tests exercise the
/// exact dispatch path.
pub struct MtaWorker {
    tx: Mutex<Option<mpsc::Sender<MtaJob>>>,
    handle: Mutex<Option<JoinHandle<()>>>,
    alive: Arc<AtomicBool>,
}

impl MtaWorker {
    /// Spawns a dedicated OS thread initialized in WinRT MTA mode and waits until
    /// apartment initialization completes.
    pub fn new() -> Result<Self, MtaError> {
        let (job_tx, job_rx) = mpsc::channel::<MtaJob>();
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), MtaError>>(1);
        let alive = Arc::new(AtomicBool::new(false));
        let alive_worker = Arc::clone(&alive);

        let handle = thread::Builder::new()
            .name("rigsim-winrt-mta".to_string())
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
            .map_err(|err| MtaError::SpawnFailed(err.to_string()))?;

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
                Err(MtaError::WorkerExited)
            }
        }
    }

    /// Returns `true` while the dedicated MTA worker thread is alive and accepting jobs.
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    /// Executes `op` synchronously on the dedicated MTA worker thread and returns its result.
    pub fn run<F, R>(&self, op: F) -> Result<R, MtaError>
    where
        F: FnOnce() -> R + Send + 'static,
        R: Send + 'static,
    {
        let (reply_tx, reply_rx) = mpsc::sync_channel::<Result<R, MtaError>>(1);
        let job: MtaJob = Box::new(move || {
            let outcome = match catch_unwind(AssertUnwindSafe(op)) {
                Ok(value) => Ok(value),
                Err(_) => Err(MtaError::WorkerPanicked),
            };
            let _ = reply_tx.send(outcome);
        });

        self.enqueue_job(job)?;
        reply_rx.recv().map_err(|_| MtaError::ChannelClosed)?
    }

    /// Dispatches a fire-and-forget closure onto the dedicated MTA worker thread.
    pub fn dispatch<F>(&self, op: F) -> Result<(), MtaError>
    where
        F: FnOnce() + Send + 'static,
    {
        let job: MtaJob = Box::new(op);
        self.enqueue_job(job)
    }

    /// Signals the worker thread to exit without blocking the caller.
    pub fn signal_shutdown(&self) {
        if let Ok(mut guard) = self.tx.lock() {
            guard.take();
        }
    }

    /// Signals shutdown and joins the worker thread until clean termination.
    pub fn shutdown(self) {
        self.signal_shutdown();
        let handle = self.handle.lock().ok().and_then(|mut g| g.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }

    fn enqueue_job(&self, job: MtaJob) -> Result<(), MtaError> {
        let guard = self.tx.lock().map_err(|_| MtaError::ChannelClosed)?;
        let tx = guard.as_ref().ok_or(MtaError::ChannelClosed)?;
        tx.send(job).map_err(|_| MtaError::ChannelClosed)
    }
}

impl Drop for MtaWorker {
    fn drop(&mut self) {
        self.signal_shutdown();
        if let Ok(mut guard) = self.handle.lock() {
            let _ = guard.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_mta_init_hresults_accurately() {
        assert_eq!(
            classify_mta_init_hresult(HRESULT_S_OK),
            MtaInitOutcome::Initialized
        );
        assert!(MtaInitOutcome::Initialized.is_mta_ready());
        assert!(!MtaInitOutcome::Initialized.is_sta_conflict());
        assert_eq!(MtaInitOutcome::Initialized.into_result(), Ok(()));

        assert_eq!(
            classify_mta_init_hresult(HRESULT_S_FALSE),
            MtaInitOutcome::AlreadyInitializedMta
        );
        assert!(MtaInitOutcome::AlreadyInitializedMta.is_mta_ready());
        assert_eq!(MtaInitOutcome::AlreadyInitializedMta.into_result(), Ok(()));

        assert_eq!(
            classify_mta_init_hresult(HRESULT_RPC_E_CHANGED_MODE),
            MtaInitOutcome::WrongApartmentModeSta
        );
        assert!(!MtaInitOutcome::WrongApartmentModeSta.is_mta_ready());
        assert!(MtaInitOutcome::WrongApartmentModeSta.is_sta_conflict());
        assert_eq!(
            MtaInitOutcome::WrongApartmentModeSta.into_result(),
            Err(MtaError::StaConflict)
        );

        let e_outofmemory = 0x8007_000E_u32 as i32;
        assert_eq!(
            classify_mta_init_hresult(e_outofmemory),
            MtaInitOutcome::Failed {
                hresult: e_outofmemory
            }
        );
        assert!(!classify_mta_init_hresult(e_outofmemory).is_mta_ready());
        assert_eq!(
            classify_mta_init_hresult(e_outofmemory).into_result(),
            Err(MtaError::InitFailed {
                hresult: 0x8007_000E
            })
        );
    }

    #[test]
    fn current_thread_mta_init_is_idempotent() {
        let first = initialize_current_thread_mta();
        assert!(first.is_mta_ready());
        let second = initialize_current_thread_mta();
        assert_eq!(second, MtaInitOutcome::AlreadyInitializedMta);
    }

    #[test]
    fn mta_worker_executes_jobs_and_recovers_from_panics() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<MtaWorker>();

        let worker = MtaWorker::new().expect("MTA worker should start cleanly");
        assert!(worker.is_alive());

        let result = worker.run(|| 21 * 2).expect("worker job should succeed");
        assert_eq!(result, 42);

        let worker_thread_name = worker
            .run(|| thread::current().name().unwrap_or_default().to_string())
            .expect("should read worker thread name");
        assert_eq!(worker_thread_name, "rigsim-winrt-mta");

        let panic_err = worker
            .run::<_, ()>(|| panic!("simulated WinRT exception"))
            .expect_err("panicking job must surface MtaError::WorkerPanicked");
        assert_eq!(panic_err, MtaError::WorkerPanicked);
        assert!(worker.is_alive());

        let recovered = worker
            .run(|| "still-healthy")
            .expect("worker must remain usable after caught panic");
        assert_eq!(recovered, "still-healthy");

        worker.shutdown();
    }
}
