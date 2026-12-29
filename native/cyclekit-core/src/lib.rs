//! Pure Rust core for CycleStop (`C2-Full`).
//!
//! Zero OS, zero UI, zero Node.js, and zero async runtime dependencies.
//! Designed for both Electron `UtilityProcess` (via `cyclekit-napi`) and future
//! iPadOS Swift `.xcframework` export (via optional `uniffi` feature).

pub mod activity;
pub mod ble_limits;
pub mod config;
pub use ble_limits::BleSafetyLimits;
pub mod control_arbiter;
pub mod control_session;
pub mod domain;
pub mod engine;
pub mod error;
#[cfg(feature = "fake-adapter")]
pub mod fake;
pub mod fit;
pub mod kinematics;
pub mod protocols;
pub mod reconnect;
pub mod result;
pub mod segment;
pub mod targets;
pub mod telemetry;
pub mod training_context;
#[cfg(feature = "uniffi")]
pub mod uniffi_api;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();

/// Runtime semantic version aligned with Python Oracle `config.py:31`.
pub const RUNTIME_VERSION: &str = "1.0.0";
/// Host/Runtime handshake schema version (`runtimeClient.ts:64` requires `1`).
pub const RUNTIME_API_SCHEMA_VERSION: u32 = 1;
/// `config/cyclekit-runtime.json` schema version (`config.py:49` requires `2`).
pub const CONFIG_SCHEMA_VERSION: u32 = 2;
