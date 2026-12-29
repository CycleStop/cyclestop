//! UniFFI 0.33 surface exported to Apple (Swift) and Android (Kotlin JNA).

use std::sync::Mutex;

use thiserror::Error;

use crate::advertising::{AdvertisingNameResult, sanitize_advertising_name};
use crate::engine::{
    CliAction, EngineConfig, GattServerSpec, PeripheralEffect, PeripheralEngine, ProtocolLogEntry,
    ReadOutcome, SimCommand, SimUiSnapshot, parse_cli_command,
};
use crate::uuids::{canonical_uuid, short_uuid};

/// Error projected across the UniFFI boundary to Swift and Kotlin.
///
/// NOTE: Variant fields intentionally use `detail` (NOT `message`) so UniFFI 0.33
/// Kotlin codegen never clashes with `Throwable.message`.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum RigSimError {
    #[error("invalid argument: {detail}")]
    InvalidArgument { detail: String },

    #[error("invalid command: {detail}")]
    InvalidCommand { detail: String },

    #[error("internal session lock poisoned: {detail}")]
    LockPoisoned { detail: String },

    #[error("serialization failed: {detail}")]
    SerializationFailed { detail: String },
}

/// Thread-safe UniFFI session handle wrapping [`PeripheralEngine`].
#[derive(uniffi::Object)]
pub struct RigSimSession {
    engine: Mutex<PeripheralEngine>,
}

impl RigSimSession {
    fn lock_engine(&self) -> Result<std::sync::MutexGuard<'_, PeripheralEngine>, RigSimError> {
        self.engine.lock().map_err(|_| RigSimError::LockPoisoned {
            detail: "PeripheralEngine mutex poisoned".to_string(),
        })
    }
}

#[uniffi::export]
impl RigSimSession {
    #[uniffi::constructor]
    pub fn new(config: EngineConfig) -> Self {
        Self {
            engine: Mutex::new(PeripheralEngine::new(config)),
        }
    }

    #[uniffi::constructor]
    pub fn new_default() -> Self {
        Self::new(EngineConfig::default())
    }

    pub fn gatt_spec(&self) -> Result<GattServerSpec, RigSimError> {
        Ok(self.lock_engine()?.gatt_spec())
    }

    pub fn on_tick(&self, dt_ms: u32) -> Result<Vec<PeripheralEffect>, RigSimError> {
        Ok(self.lock_engine()?.on_tick(dt_ms))
    }

    pub fn on_read_request(&self, char_uuid: String) -> Result<ReadOutcome, RigSimError> {
        Ok(self.lock_engine()?.on_read_request(&char_uuid))
    }

    pub fn on_write_request(
        &self,
        central_id: String,
        char_uuid: String,
        payload: Vec<u8>,
    ) -> Result<Vec<PeripheralEffect>, RigSimError> {
        Ok(self
            .lock_engine()?
            .on_write_request(&central_id, &char_uuid, &payload))
    }

    pub fn on_subscription_changed(
        &self,
        central_id: String,
        char_uuid: String,
        subscribed: bool,
    ) -> Result<(), RigSimError> {
        self.lock_engine()?
            .on_subscription_changed(&central_id, &char_uuid, subscribed);
        Ok(())
    }

    pub fn on_central_disconnected(&self, central_id: String) -> Result<(), RigSimError> {
        self.lock_engine()?.on_central_disconnected(&central_id);
        Ok(())
    }

    pub fn apply_command(&self, command: SimCommand) -> Result<Vec<PeripheralEffect>, RigSimError> {
        Ok(self.lock_engine()?.apply_command(command))
    }

    pub fn apply_cli_line(&self, line: String) -> Result<Vec<PeripheralEffect>, RigSimError> {
        let action =
            parse_cli_command(&line).map_err(|detail| RigSimError::InvalidCommand { detail })?;
        match action {
            CliAction::Apply(cmd) => Ok(self.lock_engine()?.apply_command(cmd)),
            CliAction::ShowStatus | CliAction::ShowHelp | CliAction::Quit => Ok(Vec::new()),
        }
    }

    pub fn snapshot(&self) -> Result<SimUiSnapshot, RigSimError> {
        Ok(self.lock_engine()?.snapshot())
    }

    pub fn snapshot_json(&self) -> Result<String, RigSimError> {
        let snap = self.lock_engine()?.snapshot();
        serde_json::to_string(&snap).map_err(|e| RigSimError::SerializationFailed {
            detail: e.to_string(),
        })
    }

    pub fn logs_since(&self, since_seq: u64) -> Result<Vec<ProtocolLogEntry>, RigSimError> {
        Ok(self.lock_engine()?.logs_since(since_seq))
    }

    pub fn logs_since_json(&self, since_seq: u64) -> Result<String, RigSimError> {
        let entries = self.lock_engine()?.logs_since(since_seq);
        serde_json::to_string(&entries).map_err(|e| RigSimError::SerializationFailed {
            detail: e.to_string(),
        })
    }
}

/// UniFFI helper for UTF-8 boundary-safe BLE advertising name truncation.
#[uniffi::export]
pub fn rigsim_sanitize_advertising_name(raw: String, max_bytes: u32) -> AdvertisingNameResult {
    sanitize_advertising_name(&raw, max_bytes as usize)
}

/// UniFFI helper converting any SIG 16-bit or 128-bit UUID to uppercase short form.
#[uniffi::export]
pub fn rigsim_short_uuid(uuid: String) -> String {
    short_uuid(&uuid)
}

/// UniFFI helper converting any SIG 16-bit or 128-bit UUID to canonical lowercase 128-bit form.
#[uniffi::export]
pub fn rigsim_canonical_uuid(uuid: String) -> String {
    canonical_uuid(&uuid)
}
