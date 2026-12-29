//! iPadOS Swift FFI boundary validation via UniFFI (`--features uniffi`).
//!
//! Every exported type here must remain flat POD / owned value / Send + Sync so
//! `cyclekit-core` can be packaged into an `.xcframework` without re-architecting.

use std::path::PathBuf;
use std::sync::Mutex;

use crate::RUNTIME_API_SCHEMA_VERSION;
use crate::config::{HealthSummary, RuntimeConfig};
use crate::control_session::{ControlIoEffect, ControlIoEvent, TrainerControlSession};
use crate::domain::{CommandSettlement, DeviceProtocol, TelemetryDelta, is_valid_owner_scope};
use crate::engine::{EngineOptions, EngineTime, CycleKitCoreEngine};
use crate::error::CycleKitCoreError;

#[uniffi::export]
pub fn cyclekit_core_api_schema_version() -> u32 {
    RUNTIME_API_SCHEMA_VERSION
}

/// Compile-time UniFFI boundary assertion ensuring key wire & safety records remain FFI-clean.
#[uniffi::export]
pub fn cyclekit_core_delta_seq(delta: TelemetryDelta) -> u64 {
    delta.seq
}

#[uniffi::export]
pub fn cyclekit_core_settlement_request_id(settlement: CommandSettlement) -> String {
    settlement.request_id
}

/// Thread-safe core handle exported to Swift (`Send + Sync`).
#[derive(uniffi::Object)]
pub struct CycleKitSessionHandle {
    engine: Mutex<CycleKitCoreEngine>,
}

#[uniffi::export]
impl CycleKitSessionHandle {
    #[uniffi::constructor]
    pub fn from_config_json(raw_json: Vec<u8>) -> Result<Self, CycleKitCoreError> {
        let config = RuntimeConfig::from_json_bytes(&raw_json)?;
        Ok(Self {
            engine: Mutex::new(CycleKitCoreEngine::new(config)),
        })
    }

    /// Constructs a `CycleKitSessionHandle` with explicit storage options and immediately
    /// triggers WAL crash-recovery (`recover_recordings()`).
    #[uniffi::constructor]
    pub fn from_options(
        raw_json: Vec<u8>,
        user_data_dir: Option<String>,
        owner_scope: Option<String>,
    ) -> Result<Self, CycleKitCoreError> {
        let config = RuntimeConfig::from_json_bytes(&raw_json)?;
        let normalized_scope = owner_scope
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(ref scope) = normalized_scope
            && !is_valid_owner_scope(scope)
        {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid owner_scope: {scope}"),
            });
        }
        let user_data_path = user_data_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let training_state_path = match (user_data_path.as_ref(), normalized_scope.as_deref()) {
            (Some(root), Some("guest")) => Some(root.join("guest").join("training-state.json")),
            (Some(root), Some(scope)) => {
                let hash = &scope[5..];
                Some(root.join("users").join(hash).join("training-state.json"))
            }
            (Some(root), None) => Some(root.join("training-state.json")),
            (None, _) => None,
        };
        let engine = CycleKitCoreEngine::with_options(
            config,
            EngineOptions {
                user_data_dir: user_data_path,
                training_state_path,
                fixture_dir: None,
                initial_time: None,
            },
        );
        let _ = engine.recover_recordings()?;
        Ok(Self {
            engine: Mutex::new(engine),
        })
    }

    pub fn health_summary(&self) -> Result<HealthSummary, CycleKitCoreError> {
        let guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        Ok(guard.health_summary())
    }

    pub fn sequence(&self) -> Result<u64, CycleKitCoreError> {
        let guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        Ok(guard.sequence())
    }

    /// Dispatches a runtime command (`devices.*`, `activity.*`, `workouts.*`, `agent.*`, `runtime.*`)
    /// using caller-provided timestamps (preserving the zero-OS dependency invariant on iPadOS).
    pub fn dispatch_command_json(
        &self,
        method: String,
        params_json: String,
        request_id: Option<String>,
        mono_s: f64,
        wall_unix_s: f64,
        utc_offset_s: i32,
    ) -> Result<String, CycleKitCoreError> {
        let params: serde_json::Value = if params_json.trim().is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str(&params_json).map_err(|err| CycleKitCoreError::InvalidInput {
                message: format!("invalid command params JSON: {err}"),
            })?
        };
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        let result = guard.dispatch_command(
            &method,
            &params,
            EngineTime::new(mono_s, wall_unix_s, utc_offset_s),
            request_id.as_deref(),
        )?;
        serde_json::to_string(&result).map_err(|err| CycleKitCoreError::InvalidState {
            message: format!("command result serialization failed: {err}"),
        })
    }

    /// Runs one deterministic 20Hz/10Hz tick and returns an optional `TelemetryDelta` JSON string.
    pub fn tick_delta_json(
        &self,
        mono_s: f64,
        wall_unix_s: f64,
        utc_offset_s: i32,
    ) -> Result<Option<String>, CycleKitCoreError> {
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        let delta = guard.tick(EngineTime::new(mono_s, wall_unix_s, utc_offset_s));
        delta
            .map(|d| {
                serde_json::to_string(&d).map_err(|err| CycleKitCoreError::InvalidState {
                    message: format!("telemetry delta serialization failed: {err}"),
                })
            })
            .transpose()
    }

    /// Returns a full `RuntimeSnapshot` JSON string at caller-provided timestamps.
    pub fn snapshot_json(
        &self,
        mono_s: f64,
        wall_unix_s: f64,
        utc_offset_s: i32,
    ) -> Result<String, CycleKitCoreError> {
        let guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        let snap = guard.snapshot(EngineTime::new(mono_s, wall_unix_s, utc_offset_s));
        serde_json::to_string(&snap).map_err(|err| CycleKitCoreError::InvalidState {
            message: format!("snapshot serialization failed: {err}"),
        })
    }

    /// Drains all pending push events (`state_snapshot`, `telemetry_delta`, `command_settled`,
    /// `device_event`, `warning`) as a JSON array of wire frames.
    pub fn drain_push_events_json(&self) -> Result<String, CycleKitCoreError> {
        let mut guard = self
            .engine
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "cyclekit core mutex poisoned".to_string(),
            })?;
        let events = guard.drain_push_events();
        serde_json::to_string(&events).map_err(|err| CycleKitCoreError::InvalidState {
            message: format!("push event serialization failed: {err}"),
        })
    }
}

/// Thread-safe Sans-I/O trainer control safety handle exported to iPadOS Swift (`P1-2`).
#[derive(uniffi::Object)]
pub struct TrainerControlHandle {
    session: Mutex<TrainerControlSession>,
}

#[uniffi::export]
impl TrainerControlHandle {
    #[uniffi::constructor]
    pub fn new(
        device_id: String,
        protocol: DeviceProtocol,
        generation: u64,
        response_timeout_ms: u64,
    ) -> Self {
        Self {
            session: Mutex::new(TrainerControlSession::new(
                device_id,
                protocol,
                generation,
                response_timeout_ms,
            )),
        }
    }

    pub fn submit_control_write(
        &self,
        char_uuid: String,
        opcode_or_page: u8,
        payload: Vec<u8>,
        with_response: bool,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        let mut guard = self
            .session
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "trainer control mutex poisoned".to_string(),
            })?;
        guard.submit_control_write(char_uuid, opcode_or_page, payload, with_response)
    }

    pub fn handle_event(
        &self,
        event: ControlIoEvent,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        let mut guard = self
            .session
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "trainer control mutex poisoned".to_string(),
            })?;
        Ok(guard.handle_event(event))
    }

    pub fn is_control_uncertain(&self) -> Result<bool, CycleKitCoreError> {
        let guard = self
            .session
            .lock()
            .map_err(|_| CycleKitCoreError::InvalidState {
                message: "trainer control mutex poisoned".to_string(),
            })?;
        Ok(guard.is_control_uncertain())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_config_json() -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "schemaVersion": 2,
            "session": { "startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5 },
            "telemetry": {
                "powerFreshnessSeconds": 2.5,
                "cadenceFreshnessSeconds": 2.5,
                "heartRateFreshnessSeconds": 5.0
            },
            "commands": { "responseTimeoutSeconds": 1.0, "rampUpdateIntervalSeconds": 1.0 },
            "devices": { "scanWindowSeconds": 15.0 },
            "diagnostics": { "dashboardEnabled": false },
            "safetyPolicies": {
                "enabled": [
                    "disable_automatic_control_retry",
                    "block_new_control_when_uncertain"
                ]
            }
        }))
        .unwrap()
    }

    #[test]
    fn from_options_validates_owner_scope_and_recovers_pending_wal() {
        let bad = CycleKitSessionHandle::from_options(
            sample_config_json(),
            None,
            Some("../escape".to_string()),
        );
        assert!(bad.is_err());

        let tmp = std::env::temp_dir().join(format!(
            "cyclekit-core-uniffi-from-options-{}",
            crate::domain::new_uuid_v4()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let activity_id = crate::domain::new_uuid_v4();
        let mut workout_meta = serde_json::Map::new();
        workout_meta.insert("id".to_string(), serde_json::json!("erg-test"));
        workout_meta.insert("title".to_string(), serde_json::json!("Crash Recovery Ride"));
        let mut recorder = crate::fit::recorder::FitActivityRecorder::new(
            crate::fit::recorder::FitRecorderConfig::new(
                activity_id.clone(),
                "guest",
                Some(tmp.clone()),
                workout_meta,
                "2026-12-19T10:00:00+00:00",
            ),
        )
        .unwrap();
        let tele = crate::fit::recorder::FitTelemetryInput {
            power_watts: Some(180.0),
            cadence_rpm: Some(85.0),
            heart_rate_bpm: Some(140.0),
            speed_kmh: Some(30.0),
            ..Default::default()
        };
        recorder.on_motion_started(1.0, 1_797_674_400.0, 0, &tele);
        recorder.on_running_tick(2.0, &tele);
        assert!(recorder.flush_wal("2026-12-19T10:00:02+00:00"));
        let wal_path = recorder.wal_path().unwrap();
        let fit_path = recorder.fit_path().unwrap();
        let ready_path = recorder.ready_marker_path().unwrap();
        assert!(wal_path.is_file(), "unfinalized WAL should exist on disk");
        drop(recorder);

        let handle = CycleKitSessionHandle::from_options(
            sample_config_json(),
            Some(tmp.to_string_lossy().into_owned()),
            Some("guest".to_string()),
        )
        .expect("from_options should succeed and recover WAL");
        assert!(handle.health_summary().unwrap().ready);

        assert!(fit_path.is_file(), "recovered .fit file should exist");
        assert!(
            ready_path.is_file(),
            "recovered .fit.ready marker should exist"
        );
        assert!(!wal_path.exists(), "recovered .recording.ndjson should be removed");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
