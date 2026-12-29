//! Pure-Rust Sans-I/O core for CycleStop RigSim (BLE trainer & heart-rate peripheral simulator).
//!
//! Zero OS dependencies and zero async runtime dependencies so the exact same engine compiles
//! cleanly for macOS, iOS/iPadOS, Android (via UniFFI 0.33), and Windows (direct Rust linkage).

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();

pub mod advertising;
pub mod backpressure;
pub mod engine;
pub mod faults;
pub mod physics;
pub mod profiles;
pub mod protocols;
pub mod script;
#[cfg(feature = "uniffi")]
pub mod uniffi_api;
pub mod uuids;

pub use advertising::{AdvertisingNameResult, MAX_ADV_NAME_BYTES, sanitize_advertising_name};
pub use backpressure::{
    BackpressureEnqueueResult, BackpressurePruneResult, BleBackpressureQueue,
    DEFAULT_MAX_CRITICAL_DEPTH, DEFAULT_MAX_NON_CRITICAL_DEPTH, QueuedBleUpdate,
};
pub use engine::{
    CliAction, EngineConfig, GattCharProperties, GattCharSpec, GattServerSpec, GattServiceSpec,
    LogDirection, PeripheralEffect, PeripheralEngine, ProtocolLogEntry, ReadOutcome, SimCommand,
    SimUiSnapshot, cli_help_text, parse_cli_command,
};
pub use faults::FaultConfig;
pub use physics::{HeartRateEngine, HeartRateMode, RiderPhysics, TrainerControlMode};
pub use profiles::{
    DeviceInfoSpec, DeviceRole, ProfileSpec, SimPowerRange, SimProfile, SimResistanceRange,
};
pub use script::{PedalScriptRunner, ScriptPreset, ScriptStep, validate_script_steps};
#[cfg(feature = "uniffi")]
pub use uniffi_api::{
    RigSimError, RigSimSession, rigsim_canonical_uuid, rigsim_sanitize_advertising_name,
    rigsim_short_uuid,
};
