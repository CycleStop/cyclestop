//! Platform BLE peripheral host abstraction and headless mock implementation.

use std::sync::Mutex;

use rigsim_core::{GattServerSpec, PeripheralEffect};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Errors surfaced by a platform BLE peripheral host.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum HostError {
    #[error("peripheral host unavailable: {0}")]
    Unsupported(String),
    #[error("failed to start peripheral host: {0}")]
    StartFailed(String),
    #[error("failed to apply peripheral effect: {0}")]
    EffectFailed(String),
}

/// Live runtime status reported by a platform BLE peripheral host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostRuntimeStatus {
    pub platform: String,
    pub broadcast_name: String,
    pub is_advertising: bool,
    pub peripheral_supported: bool,
    pub warnings: Vec<String>,
}

/// Platform-agnostic BLE peripheral host port implemented by OS backends (CoreBluetooth, WinRT)
/// and by [`HeadlessMockHost`] for cross-platform dry-run and automated testing.
///
/// Implementors should be safe to invoke without holding the [`rigsim_core::PeripheralEngine`]
/// mutex; [`crate::runtime::RigSimRuntime`] guarantees that the engine lock is released before
/// calling any method on this trait.
pub trait PeripheralHostPort: Send + Sync {
    /// Registers GATT services from `spec` and begins BLE advertising.
    fn start(&self, spec: &GattServerSpec) -> Result<(), HostError>;

    /// Stops BLE advertising and releases active host peripheral resources.
    fn stop(&self);

    /// Executes declarative side effects emitted by [`rigsim_core::PeripheralEngine`].
    fn apply_effects(
        &self,
        effects: &[PeripheralEffect],
        spec: &GattServerSpec,
    ) -> Result<(), HostError>;

    /// Returns a point-in-time snapshot of the host's advertising and capability state.
    fn status(&self) -> HostRuntimeStatus;
}

#[derive(Debug, Default)]
struct MockHostState {
    broadcast_name: String,
    is_advertising: bool,
    warnings: Vec<String>,
    start_count: usize,
    stop_count: usize,
    rebuild_count: usize,
    disconnect_count: usize,
    last_spec: Option<GattServerSpec>,
    applied_effects: Vec<PeripheralEffect>,
}

/// Pure-Rust in-memory [`PeripheralHostPort`] for headless CLI execution and automated testing.
#[derive(Debug)]
pub struct HeadlessMockHost {
    platform: String,
    peripheral_supported: bool,
    state: Mutex<MockHostState>,
}

impl Default for HeadlessMockHost {
    fn default() -> Self {
        Self::new()
    }
}

impl HeadlessMockHost {
    const MAX_RECORDED_EFFECTS: usize = 2048;

    /// Creates a new headless mock host reporting full peripheral support.
    pub fn new() -> Self {
        Self {
            platform: "headless-mock".to_string(),
            peripheral_supported: true,
            state: Mutex::new(MockHostState::default()),
        }
    }

    /// Creates a headless mock host with custom platform label and capability flag.
    pub fn with_platform(platform: impl Into<String>, peripheral_supported: bool) -> Self {
        Self {
            platform: platform.into(),
            peripheral_supported,
            state: Mutex::new(MockHostState::default()),
        }
    }

    /// Replaces the current host warning list (useful for testing warning propagation).
    pub fn set_warnings(&self, warnings: Vec<String>) {
        let mut guard = self.state.lock().expect("mock host mutex poisoned");
        guard.warnings = warnings;
    }

    /// Returns a clone of all effects applied to this mock host so far.
    pub fn applied_effects(&self) -> Vec<PeripheralEffect> {
        let guard = self.state.lock().expect("mock host mutex poisoned");
        guard.applied_effects.clone()
    }

    /// Drains and returns all recorded effects.
    pub fn take_applied_effects(&self) -> Vec<PeripheralEffect> {
        let mut guard = self.state.lock().expect("mock host mutex poisoned");
        std::mem::take(&mut guard.applied_effects)
    }

    /// Returns how many times `start` was called.
    pub fn start_count(&self) -> usize {
        self.state
            .lock()
            .expect("mock host mutex poisoned")
            .start_count
    }

    /// Returns how many times `stop` was called.
    pub fn stop_count(&self) -> usize {
        self.state
            .lock()
            .expect("mock host mutex poisoned")
            .stop_count
    }

    /// Returns how many `RebuildGattAndAdvertise` effects have been applied.
    pub fn rebuild_count(&self) -> usize {
        self.state
            .lock()
            .expect("mock host mutex poisoned")
            .rebuild_count
    }

    /// Returns how many `DisconnectAll` effects have been applied.
    pub fn disconnect_count(&self) -> usize {
        self.state
            .lock()
            .expect("mock host mutex poisoned")
            .disconnect_count
    }

    /// Returns the most recently registered [`GattServerSpec`], if any.
    pub fn last_spec(&self) -> Option<GattServerSpec> {
        self.state
            .lock()
            .expect("mock host mutex poisoned")
            .last_spec
            .clone()
    }
}

impl PeripheralHostPort for HeadlessMockHost {
    fn start(&self, spec: &GattServerSpec) -> Result<(), HostError> {
        if !self.peripheral_supported {
            return Err(HostError::Unsupported(
                "peripheral role is not supported on this mock host".to_string(),
            ));
        }
        let mut guard = self.state.lock().expect("mock host mutex poisoned");
        guard.broadcast_name = spec.advertising_name.clone();
        guard.is_advertising = true;
        guard.start_count += 1;
        guard.last_spec = Some(spec.clone());
        Ok(())
    }

    fn stop(&self) {
        let mut guard = self.state.lock().expect("mock host mutex poisoned");
        guard.is_advertising = false;
        guard.stop_count += 1;
    }

    fn apply_effects(
        &self,
        effects: &[PeripheralEffect],
        spec: &GattServerSpec,
    ) -> Result<(), HostError> {
        if effects.is_empty() {
            return Ok(());
        }
        let mut guard = self.state.lock().expect("mock host mutex poisoned");
        for effect in effects {
            match effect {
                PeripheralEffect::NotifyOrIndicate { .. } => {}
                PeripheralEffect::RebuildGattAndAdvertise { .. } => {
                    guard.rebuild_count += 1;
                    guard.broadcast_name = spec.advertising_name.clone();
                    guard.is_advertising = true;
                    guard.last_spec = Some(spec.clone());
                }
                PeripheralEffect::DisconnectAll {
                    resume_after_ms, ..
                } => {
                    guard.disconnect_count += 1;
                    guard.is_advertising = resume_after_ms.is_some();
                }
            }
            if guard.applied_effects.len() >= Self::MAX_RECORDED_EFFECTS {
                guard.applied_effects.remove(0);
            }
            guard.applied_effects.push(effect.clone());
        }
        Ok(())
    }

    fn status(&self) -> HostRuntimeStatus {
        let guard = self.state.lock().expect("mock host mutex poisoned");
        HostRuntimeStatus {
            platform: self.platform.clone(),
            broadcast_name: guard.broadcast_name.clone(),
            is_advertising: guard.is_advertising,
            peripheral_supported: self.peripheral_supported,
            warnings: guard.warnings.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use rigsim_core::{EngineConfig, PeripheralEngine, SimCommand};

    use super::*;

    #[test]
    fn mock_host_tracks_lifecycle_and_effects() {
        let mut engine = PeripheralEngine::new(EngineConfig::default());
        let host = HeadlessMockHost::new();

        let initial_spec = engine.gatt_spec();
        host.start(&initial_spec).unwrap();
        let status = host.status();
        assert!(status.is_advertising);
        assert!(status.peripheral_supported);
        assert_eq!(status.broadcast_name, initial_spec.advertising_name);
        assert_eq!(host.start_count(), 1);

        let effects = engine.apply_command(SimCommand::SetFaultGuard4 { enabled: true });
        let updated_spec = engine.gatt_spec();
        host.apply_effects(&effects, &updated_spec).unwrap();
        assert_eq!(host.rebuild_count(), 1);
        assert_eq!(host.applied_effects().len(), 1);

        let drop_effects = engine.apply_command(SimCommand::DropConnection {
            resume_after_ms: None,
        });
        host.apply_effects(&drop_effects, &engine.gatt_spec())
            .unwrap();
        assert_eq!(host.disconnect_count(), 1);
        assert!(!host.status().is_advertising);

        host.stop();
        assert_eq!(host.stop_count(), 1);
    }
}
