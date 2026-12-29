//! macOS CoreBluetooth TCC authorization probe (`WP-M2-02`).
//!
//! `btleplug 0.13.5` maps `CBManagerState::Unauthorized` to `CentralState::Unknown`.
//! `BtleplugBackend::adapter_state()` calls [`query_bluetooth_authorization`] before
//! reading `CentralState` so TCC denials and parental/MDM restrictions are accurately
//! reported as [`BleAdapterState::Unauthorized`].

use objc2_core_bluetooth::{CBManager, CBManagerAuthorization};
use serde::{Deserialize, Serialize};

use crate::transport::BleAdapterState;

/// Typed representation of macOS `CBManagerAuthorization` for diagnostics and mapping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MacOsBluetoothAuthorization {
    /// User has not yet made a Bluetooth TCC choice for this app.
    NotDetermined,
    /// Bluetooth usage is restricted by system policy (e.g. MDM / Screen Time).
    Restricted,
    /// User explicitly denied Bluetooth permission for this app.
    Denied,
    /// User granted Bluetooth permission for this app.
    AllowedAlways,
    /// Forward-compatible fallback for unrecognized raw `NSInteger` values.
    Unknown(isize),
}

impl MacOsBluetoothAuthorization {
    /// Converts this authorization status into a [`BleAdapterState`] override when
    /// CoreBluetooth access is blocked, or `None` to delegate to `btleplug`'s `CentralState`.
    pub const fn to_adapter_state_override(self) -> Option<BleAdapterState> {
        match self {
            Self::Denied | Self::Restricted => Some(BleAdapterState::Unauthorized),
            Self::AllowedAlways | Self::NotDetermined | Self::Unknown(_) => None,
        }
    }

    /// Returns `true` if macOS TCC actively blocks Bluetooth access.
    pub const fn is_denied_or_restricted(self) -> bool {
        matches!(self, Self::Denied | Self::Restricted)
    }

    /// Returns `true` if the user has granted `AllowedAlways`.
    pub const fn is_allowed(self) -> bool {
        matches!(self, Self::AllowedAlways)
    }

    /// Stable snake_case diagnostic label.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotDetermined => "not_determined",
            Self::Restricted => "restricted",
            Self::Denied => "denied",
            Self::AllowedAlways => "allowed_always",
            Self::Unknown(_) => "unknown",
        }
    }
}

/// Converts a raw `objc2-core-bluetooth` [`CBManagerAuthorization`] value into our
/// typed [`MacOsBluetoothAuthorization`] enum.
pub fn from_cb_authorization(status: CBManagerAuthorization) -> MacOsBluetoothAuthorization {
    if status == CBManagerAuthorization::NotDetermined {
        MacOsBluetoothAuthorization::NotDetermined
    } else if status == CBManagerAuthorization::Restricted {
        MacOsBluetoothAuthorization::Restricted
    } else if status == CBManagerAuthorization::Denied {
        MacOsBluetoothAuthorization::Denied
    } else if status == CBManagerAuthorization::AllowedAlways {
        MacOsBluetoothAuthorization::AllowedAlways
    } else {
        MacOsBluetoothAuthorization::Unknown(status.0)
    }
}

/// Maps an `objc2-core-bluetooth` [`CBManagerAuthorization`] status to [`BleAdapterState`]
/// when authorization is explicitly denied or restricted.
///
/// - `Denied` / `Restricted` -> `Some(BleAdapterState::Unauthorized)`
/// - `AllowedAlways` / `NotDetermined` / unknown -> `None` (delegate to `CentralState`)
pub fn map_cb_authorization(status: CBManagerAuthorization) -> Option<BleAdapterState> {
    from_cb_authorization(status).to_adapter_state_override()
}

/// Checks via Objective-C runtime metadata (`class_respondsToSelector` on the
/// `CBManager` metaclass) whether `+[CBManager authorization]` exists on this macOS version.
///
/// Guards `< macOS 10.15` against calling an unrecognized selector while NEVER allocating
/// a `CBCentralManager` or triggering a macOS TCC Bluetooth permission prompt.
#[cfg(target_os = "macos")]
fn cb_manager_responds_to_authorization_class() -> bool {
    use std::ffi::{c_char, c_void};

    unsafe extern "C" {
        fn objc_getClass(name: *const c_char) -> *const c_void;
        fn object_getClass(obj: *const c_void) -> *const c_void;
        fn sel_registerName(name: *const c_char) -> *const c_void;
        fn class_respondsToSelector(cls: *const c_void, sel: *const c_void) -> bool;
    }

    // SAFETY: Pure Objective-C runtime metadata lookups on the `CBManager` class object;
    // never allocates `CBCentralManager` and never triggers a TCC prompt.
    unsafe {
        let cls = objc_getClass(c"CBManager".as_ptr());
        if cls.is_null() {
            return false;
        }
        let meta_cls = object_getClass(cls);
        if meta_cls.is_null() {
            return false;
        }
        let sel = sel_registerName(c"authorization".as_ptr());
        if sel.is_null() {
            return false;
        }
        class_respondsToSelector(meta_cls, sel)
    }
}

/// Pure testable helper guarding `CBManager::authorization_class()` behind a
/// `respondsToSelector:` check so `< macOS 10.15` falls back safely to `NotDetermined`
/// without invoking the unavailable selector.
pub fn resolve_authorization_with_selector_check<F>(
    responds_to_authorization: bool,
    query_fn: F,
) -> MacOsBluetoothAuthorization
where
    F: FnOnce() -> CBManagerAuthorization,
{
    if !responds_to_authorization {
        return MacOsBluetoothAuthorization::NotDetermined;
    }
    from_cb_authorization(query_fn())
}

/// Queries macOS CoreBluetooth authorization via the read-only class property
/// `+[CBManager authorization]` after verifying `respondsToSelector:` support.
///
/// Unlike allocating a `CBCentralManager`, calling `CBManager::authorization_class()`
/// does NOT trigger a macOS TCC Bluetooth permission prompt. On `< macOS 10.15` where
/// `+[CBManager authorization]` is absent, returns [`MacOsBluetoothAuthorization::NotDetermined`].
#[cfg(target_os = "macos")]
pub fn current_authorization() -> MacOsBluetoothAuthorization {
    resolve_authorization_with_selector_check(cb_manager_responds_to_authorization_class(), || {
        // SAFETY: Verified above via `class_respondsToSelector` on `CBManager`'s metaclass
        // that `+[CBManager authorization]` is supported (macOS 10.15+); read-only class
        // property that reads TCC state without allocating `CBCentralManager`.
        unsafe { CBManager::authorization_class() }
    })
}

/// Platform hook invoked by `BtleplugBackend::adapter_state()` on macOS before
/// reading `btleplug`'s `CentralState`.
pub fn query_bluetooth_authorization() -> Option<BleAdapterState> {
    current_authorization().to_adapter_state_override()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_every_cb_manager_authorization_variant_accurately() {
        assert_eq!(
            from_cb_authorization(CBManagerAuthorization::Denied),
            MacOsBluetoothAuthorization::Denied
        );
        assert_eq!(
            map_cb_authorization(CBManagerAuthorization::Denied),
            Some(BleAdapterState::Unauthorized)
        );

        assert_eq!(
            from_cb_authorization(CBManagerAuthorization::Restricted),
            MacOsBluetoothAuthorization::Restricted
        );
        assert_eq!(
            map_cb_authorization(CBManagerAuthorization::Restricted),
            Some(BleAdapterState::Unauthorized)
        );

        assert_eq!(
            from_cb_authorization(CBManagerAuthorization::AllowedAlways),
            MacOsBluetoothAuthorization::AllowedAlways
        );
        assert_eq!(
            map_cb_authorization(CBManagerAuthorization::AllowedAlways),
            None
        );

        assert_eq!(
            from_cb_authorization(CBManagerAuthorization::NotDetermined),
            MacOsBluetoothAuthorization::NotDetermined
        );
        assert_eq!(
            map_cb_authorization(CBManagerAuthorization::NotDetermined),
            None
        );

        let future_raw = CBManagerAuthorization(99);
        assert_eq!(
            from_cb_authorization(future_raw),
            MacOsBluetoothAuthorization::Unknown(99)
        );
        assert_eq!(map_cb_authorization(future_raw), None);
    }

    #[test]
    fn authorization_enum_helpers_and_labels_are_consistent() {
        assert!(MacOsBluetoothAuthorization::Denied.is_denied_or_restricted());
        assert!(!MacOsBluetoothAuthorization::Denied.is_allowed());
        assert_eq!(MacOsBluetoothAuthorization::Denied.as_str(), "denied");

        assert!(MacOsBluetoothAuthorization::Restricted.is_denied_or_restricted());
        assert!(!MacOsBluetoothAuthorization::Restricted.is_allowed());
        assert_eq!(
            MacOsBluetoothAuthorization::Restricted.as_str(),
            "restricted"
        );

        assert!(!MacOsBluetoothAuthorization::AllowedAlways.is_denied_or_restricted());
        assert!(MacOsBluetoothAuthorization::AllowedAlways.is_allowed());
        assert_eq!(
            MacOsBluetoothAuthorization::AllowedAlways.as_str(),
            "allowed_always"
        );

        assert!(!MacOsBluetoothAuthorization::NotDetermined.is_denied_or_restricted());
        assert!(!MacOsBluetoothAuthorization::NotDetermined.is_allowed());
        assert_eq!(
            MacOsBluetoothAuthorization::NotDetermined.as_str(),
            "not_determined"
        );

        let unknown = MacOsBluetoothAuthorization::Unknown(-1);
        assert!(!unknown.is_denied_or_restricted());
        assert!(!unknown.is_allowed());
        assert_eq!(unknown.as_str(), "unknown");
    }

    #[test]
    fn selector_guard_skips_authorization_class_when_unavailable_on_older_macos() {
        let mut called = false;
        let result = resolve_authorization_with_selector_check(false, || {
            called = true;
            CBManagerAuthorization::Denied
        });
        assert!(
            !called,
            "query_fn MUST NOT run when CBManager does not respond to +authorization"
        );
        assert_eq!(result, MacOsBluetoothAuthorization::NotDetermined);
        assert_eq!(result.to_adapter_state_override(), None);

        let denied =
            resolve_authorization_with_selector_check(true, || CBManagerAuthorization::Denied);
        assert_eq!(denied, MacOsBluetoothAuthorization::Denied);
        assert_eq!(
            denied.to_adapter_state_override(),
            Some(BleAdapterState::Unauthorized)
        );
    }
}
