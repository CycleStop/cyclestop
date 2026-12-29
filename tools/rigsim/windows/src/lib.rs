//! Windows WinRT `GattServiceProvider` BLE peripheral host for CycleStop RigSim.
//!
//! Architecture highlights:
//! - [`mta`]: Dedicated WinRT Multi-Threaded Apartment (`RoInitialize(RO_INIT_MULTITHREADED)`)
//!   worker thread that isolates all WinRT BLE operations from STA GUI/caller threads.
//! - [`preflight`]: Platform-agnostic adapter preflight diagnostics (`IsPeripheralRoleSupported`
//!   validation, USB BLE 5.x adapter recommendations, Windows hostname broadcast guidance, and
//!   `StartedWithoutAllAdvertisementData` truncation classification).
//! - [`host`]: Pure-Rust WinRT GATT registration planner (`plan_winrt_gatt_registration`) and
//!   the live Windows `GattServiceProvider` peripheral host (`WinRtPeripheralHost`) backed by
//!   `rigsim-core`'s Sans-I/O `PeripheralEngine` and bounded `BleBackpressureQueue`.

pub mod host;
pub mod mta;
pub mod preflight;

pub use host::{
    LEGACY_BLE_ADV_PAYLOAD_BUDGET_BYTES, WinRtCharFlags, WinRtCharPlan, WinRtGattPlan,
    WinRtHostConfig, WinRtHostError, WinRtHostStatus, WinRtPeripheralHost, WinRtServicePlan,
    plan_winrt_gatt_registration, plan_winrt_gatt_registration_for_host,
};
pub use mta::{
    HRESULT_RPC_E_CHANGED_MODE, HRESULT_S_FALSE, HRESULT_S_OK, MtaError, MtaInitOutcome, MtaWorker,
    classify_mta_init_hresult, initialize_current_thread_mta,
};
pub use preflight::{
    AdvertisementStatusAssessment, PeripheralPreflightReport, PreflightSeverity,
    RECOMMENDED_USB_DONGLE_GUIDANCE, WINDOWS_LOCAL_NAME_GUIDANCE, WinRtAdvertisementStatus,
    WindowsBleAdapterInfo, classify_advertisement_status, evaluate_peripheral_preflight,
};
