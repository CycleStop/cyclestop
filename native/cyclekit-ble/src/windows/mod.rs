//! Windows BLE platform guard & escape-hatch module (`WP-M2-03`).
//!
//! Per Owner's 2026-12-11 BLE Option 1 architecture, Windows wraps `btleplug 0.13.5`
//! WinRT backend with targeted platform guards in [`mta_guard`]:
//! - WinRT Multi-Threaded Apartment (MTA) initialization (`RoInitialize(RO_INIT_MULTITHREADED)`)
//!   plus dedicated MTA worker dispatch ([`MtaWorkerPool`] / [`spawn_mta_blocking`]) so
//!   Electron/UI threads initialized as STA (`RPC_E_CHANGED_MODE`) never crash WinRT BLE calls;
//! - Explicit per-characteristic pre-disconnect unsubscribe (`CCCD::None`) with bounded
//!   per-characteristic timeout and post-unsubscribe settle delay ([`DisconnectCleanupPlan`]).
//!
//! ## Windows Escape Hatch Seam (`VS-03` 10x Reconnect Stress Gate)
//!
//! If M2 Week-1 physical Windows hardware testing (`VS-03`: 10 consecutive disconnect ->
//! rediscover -> reconnect cycles) exposes `btleplug 0.13.5` ghost ACL links or `AccessDenied`
//! locks due to missing explicit `GattSession::Close()`, ONLY this `windows/` module swaps
//! to a custom `windows-rs` MTA implementation of [`WindowsEscapeHatchTransport`] (a strict
//! supertrait of [`BleTransport`]). `cyclekit-core`, `cyclekit-napi`, `sensor_session`, `reconnect`,
//! and macOS remain 100% untouched.

pub mod mta_guard;

use serde::{Deserialize, Serialize};

use crate::transport::{BleError, BleTransport, BoxFuture};

pub use mta_guard::{
    DEFAULT_POST_UNSUBSCRIBE_SETTLE_MS, DEFAULT_UNSUBSCRIBE_TIMEOUT_MS, DisconnectCleanupPlan,
    DisconnectCleanupReport, HRESULT_RPC_E_CHANGED_MODE, HRESULT_S_FALSE, HRESULT_S_OK,
    MAX_UNSUBSCRIBE_TIMEOUT_MS, MtaInitOutcome, MtaWorkerPool, POST_UNSUBSCRIBE_SETTLE_MS,
    classify_mta_init_hresult, ensure_mta_initialized, initialize_current_thread_mta,
    post_unsubscribe_settle, post_unsubscribe_settle_for, spawn_mta_blocking,
};

/// Active Windows BLE backend identifier (M2 Option 1: guarded `btleplug 0.13.5`).
pub const BACKEND_NAME: &str = "windows-btleplug-mta-guarded";

/// Escape-hatch Windows BLE backend identifier if custom `windows-rs` MTA is activated.
pub const ESCAPE_HATCH_BACKEND_NAME: &str = "windows-winrt-custom-mta";

/// Required consecutive disconnect/reconnect cycles in M2 Week-1 `VS-03` hardware stress gate.
pub const WINDOWS_RECONNECT_STRESS_CYCLES: usize = 10;

/// Identifies which Windows BLE transport implementation is active behind [`BleTransport`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowsBleBackendKind {
    /// Default Option 1 backend: `btleplug 0.13.5` + MTA guard + explicit unsubscribe/settle.
    BtleplugMtaGuarded,
    /// Escape-hatch backend: custom `windows-rs` WinRT MTA backend with explicit `GattSession::Close()`.
    CustomWinRtMta,
}

impl WindowsBleBackendKind {
    /// Stable diagnostic name for telemetry and safety-gate evidence logs.
    pub const fn backend_name(self) -> &'static str {
        match self {
            Self::BtleplugMtaGuarded => BACKEND_NAME,
            Self::CustomWinRtMta => ESCAPE_HATCH_BACKEND_NAME,
        }
    }
}

/// Objective M2 Week-1 trigger criteria determining whether the Windows escape hatch
/// (`CustomWinRtMta`) must replace `BtleplugMtaGuarded`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowsEscapeHatchCriteria {
    /// Number of consecutive disconnect -> rediscover -> reconnect cycles required (`VS-03` = 10).
    pub required_reconnect_cycles: usize,
    /// Maximum allowed ghost ACL link or `AccessDenied` occurrences across the stress run (0).
    pub max_allowed_ghost_links: usize,
    /// Whether `post_unsubscribe_settle` must be enabled before evaluating the escape hatch.
    pub require_unsubscribe_settle_guard: bool,
}

/// Returns the frozen M2 Week-1 `VS-03` escape-hatch evaluation criteria.
pub const fn default_escape_hatch_criteria() -> WindowsEscapeHatchCriteria {
    WindowsEscapeHatchCriteria {
        required_reconnect_cycles: WINDOWS_RECONNECT_STRESS_CYCLES,
        max_allowed_ghost_links: 0,
        require_unsubscribe_settle_guard: true,
    }
}

impl WindowsEscapeHatchCriteria {
    /// Evaluates physical stress-test results and returns `true` if the Windows escape hatch
    /// MUST be triggered (switching only `cyclekit-ble/src/windows/` to custom `windows-rs` MTA).
    pub const fn should_trigger_escape_hatch(
        self,
        completed_cycles: usize,
        ghost_link_failures: usize,
    ) -> bool {
        ghost_link_failures > self.max_allowed_ghost_links
            || completed_cycles < self.required_reconnect_cycles
    }
}

/// Zero-upper-layer-impact Windows BLE escape-hatch seam.
///
/// Any custom `windows-rs` WinRT MTA transport activated by a `VS-03` ghost-link failure
/// implements this supertrait of [`BleTransport`] inside `cyclekit-ble/src/windows/`, exposing
/// explicit WinRT `GattSession::Close()` cleanup while keeping every upper layer (`cyclekit-core`,
/// `cyclekit-napi`, `sensor_session`, `reconnect`, and macOS) completely unchanged.
pub trait WindowsEscapeHatchTransport: BleTransport {
    /// Reports whether this adapter is the default guarded `btleplug` path or custom WinRT MTA.
    fn backend_kind(&self) -> WindowsBleBackendKind;

    /// Returns `true` if the backend explicitly invokes WinRT `GattSession::Close()` and
    /// `BluetoothLEDevice::Close()` on disconnect.
    fn closes_gatt_session_explicitly(&self) -> bool;

    /// Returns `true` if WinRT calls are safe when invoked from STA threads (via MTA offload).
    fn supports_mta_offload(&self) -> bool {
        true
    }

    /// Explicit WinRT GATT session release hook called after [`DisconnectCleanupPlan`] completes.
    fn release_gatt_session<'a>(
        &'a self,
        device_id: &'a str,
    ) -> BoxFuture<'a, Result<(), BleError>>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_kind_names_match_constants() {
        assert_eq!(
            WindowsBleBackendKind::BtleplugMtaGuarded.backend_name(),
            BACKEND_NAME
        );
        assert_eq!(
            WindowsBleBackendKind::CustomWinRtMta.backend_name(),
            ESCAPE_HATCH_BACKEND_NAME
        );
    }

    #[test]
    fn escape_hatch_criteria_matches_vs03_10x_zero_ghost_link_gate() {
        let criteria = default_escape_hatch_criteria();
        assert_eq!(criteria.required_reconnect_cycles, 10);
        assert_eq!(criteria.max_allowed_ghost_links, 0);
        assert!(criteria.require_unsubscribe_settle_guard);

        assert!(!criteria.should_trigger_escape_hatch(10, 0));
        assert!(!criteria.should_trigger_escape_hatch(12, 0));
        assert!(criteria.should_trigger_escape_hatch(10, 1));
        assert!(criteria.should_trigger_escape_hatch(9, 0));
    }
}
