//! macOS BLE platform guard module (`WP-M2-02`).
//!
//! Per Owner's 2026-12-11 BLE Option 1 architecture, macOS wraps `btleplug 0.13.5`
//! (which natively uses `objc2-core-bluetooth 0.3.2`, `within_autorelease_pool`,
//! and `retrieveConnectedPeripheralsWithServices:`) with two targeted guards:
//! - Direct read-only `CBManager::authorization_class()` probe in [`auth`] so
//!   macOS TCC `Denied`/`Restricted` states surface as [`BleAdapterState::Unauthorized`]
//!   instead of being collapsed into [`BleAdapterState::Unknown`];
//! - User-actionable macOS TCC Bluetooth permission guidance referencing
//!   `CycleStop` and `System Settings -> Privacy & Security -> Bluetooth`.

pub mod auth;

use crate::transport::{BleAdapterState, BleError};

pub use auth::{
    MacOsBluetoothAuthorization, current_authorization, from_cb_authorization,
    map_cb_authorization, query_bluetooth_authorization, resolve_authorization_with_selector_check,
};

/// Human-readable backend identifier for diagnostics and telemetry logs.
pub const BACKEND_NAME: &str = "macos-btleplug-guarded";

/// Returns actionable macOS Bluetooth / TCC guidance for a given [`BleAdapterState`].
///
/// Returns `None` when the adapter is [`BleAdapterState::PoweredOn`].
pub fn describe_tcc_permission_hint(state: BleAdapterState) -> Option<&'static str> {
    match state {
        BleAdapterState::Unauthorized => Some(
            "Bluetooth permission for CycleStop is denied or restricted. Open System Settings -> Privacy & Security -> Bluetooth, enable CycleStop, and relaunch the app.",
        ),
        BleAdapterState::PoweredOff => Some(
            "Bluetooth is turned off on this Mac. Enable Bluetooth in System Settings -> Bluetooth before connecting trainers or sensors.",
        ),
        BleAdapterState::Unsupported => Some(
            "This Mac does not report Bluetooth Low Energy hardware support required by CycleStop.",
        ),
        BleAdapterState::Unknown => Some(
            "macOS Bluetooth adapter state is still initializing. If prompted, allow Bluetooth access for CycleStop in System Settings -> Privacy & Security -> Bluetooth.",
        ),
        BleAdapterState::PoweredOn => None,
    }
}

/// Converts a blocked macOS TCC authorization state into a structured [`BleError::PermissionDenied`]
/// containing System Settings guidance for `CycleStop`.
pub fn authorization_error_if_blocked(auth: MacOsBluetoothAuthorization) -> Result<(), BleError> {
    if auth.is_denied_or_restricted() {
        let hint = describe_tcc_permission_hint(BleAdapterState::Unauthorized)
            .unwrap_or("Bluetooth permission for CycleStop is denied.");
        return Err(BleError::PermissionDenied {
            message: format!("macOS Bluetooth authorization is {}: {hint}", auth.as_str()),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tcc_permission_hint_covers_every_adapter_state_without_touching_os() {
        let unauthorized = describe_tcc_permission_hint(BleAdapterState::Unauthorized)
            .expect("Unauthorized must return actionable TCC guidance");
        assert!(unauthorized.contains("CycleStop"));
        assert!(unauthorized.contains("System Settings -> Privacy & Security -> Bluetooth"));

        let powered_off = describe_tcc_permission_hint(BleAdapterState::PoweredOff)
            .expect("PoweredOff must return guidance");
        assert!(powered_off.contains("System Settings -> Bluetooth"));

        let unsupported = describe_tcc_permission_hint(BleAdapterState::Unsupported)
            .expect("Unsupported must return guidance");
        assert!(unsupported.contains("CycleStop"));

        let unknown = describe_tcc_permission_hint(BleAdapterState::Unknown)
            .expect("Unknown must return guidance");
        assert!(unknown.contains("CycleStop"));
        assert!(unknown.contains("System Settings -> Privacy & Security -> Bluetooth"));

        assert_eq!(
            describe_tcc_permission_hint(BleAdapterState::PoweredOn),
            None
        );
    }

    #[test]
    fn authorization_error_blocks_denied_and_restricted_only() {
        for blocked in [
            MacOsBluetoothAuthorization::Denied,
            MacOsBluetoothAuthorization::Restricted,
        ] {
            let err = authorization_error_if_blocked(blocked)
                .expect_err("denied/restricted must return PermissionDenied");
            match err {
                BleError::PermissionDenied { message } => {
                    assert!(message.contains("CycleStop"));
                    assert!(message.contains("System Settings -> Privacy & Security -> Bluetooth"));
                    assert!(message.contains(blocked.as_str()));
                }
                other => panic!("expected PermissionDenied, got {other:?}"),
            }
        }

        for allowed_or_pending in [
            MacOsBluetoothAuthorization::AllowedAlways,
            MacOsBluetoothAuthorization::NotDetermined,
            MacOsBluetoothAuthorization::Unknown(42),
        ] {
            assert!(authorization_error_if_blocked(allowed_or_pending).is_ok());
        }
    }
}
