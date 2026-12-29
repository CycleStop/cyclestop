//! Unified hardware transport crate for CycleStop (`C2-Full`).
//!
//! Per Owner's 2026-12-11 BLE Option 1 decision, wraps `btleplug 0.13.5` behind
//! our own [`transport::BleTransport`] trait with four platform safety guards
//! (non-blocking mpsc(1024) drain task, macOS TCC authorization probe, Windows MTA +
//! explicit pre-disconnect unsubscribe, and pre-subscribe GATT property checks),
//! while keeping `windows/` cleanly swappable to a custom `windows-rs` MTA backend
//! if M2 Week-1 hardware stress testing exposes WinRT `gatt_session` ghost links.
//!
//! Safety-critical trainer arbitration (`_ambiguous_opcodes` quarantine, indication
//! matching, and 3-step resistance release) lives exclusively in `cyclekit-core`'s
//! Sans-I/O [`cyclekit_core::control_session::TrainerControlSession`].
//! Proprietary voice BLE is excluded; ANT+ is reserved via [`ant_plus::AntPlusTransport`].

pub mod ant_plus;
pub mod btleplug_backend;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod readonly_cli;
pub mod reconnect;
pub mod rigsim_transport;
pub mod sensor_session;
pub mod transport;
#[cfg(target_os = "windows")]
pub mod windows;

pub use tracing;

use ant_plus::{AntPlusTransport, NoopAntPlusTransport};

/// High-level hardware transport coordinator frozen in M0 and wired in M2.
pub struct UnifiedHardwareManager {
    ant_plus: Box<dyn AntPlusTransport>,
}

impl Default for UnifiedHardwareManager {
    fn default() -> Self {
        Self::new()
    }
}

impl UnifiedHardwareManager {
    pub fn new() -> Self {
        Self {
            ant_plus: Box::new(NoopAntPlusTransport),
        }
    }

    pub fn ant_plus_supported(&self) -> bool {
        self.ant_plus.is_supported()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserved_ant_plus_defaults_to_noop() {
        let mgr = UnifiedHardwareManager::new();
        assert!(!mgr.ant_plus_supported());
    }
}
