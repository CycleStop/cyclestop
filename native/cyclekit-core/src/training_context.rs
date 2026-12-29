//! Single-writer atomic training context snapshot (`training-state.json`) and
//! bounded Agent read helpers (`training_context.py` + `service.py:175-240`).
//!
//! Zero OS-crate dependencies; wall-clock ISO timestamps are supplied explicitly by callers.

use std::fs::OpenOptions;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::domain::{
    ActivitySetup, ControlMode, PowerRange, TargetShape, Workout, is_valid_owner_scope,
};
use crate::error::CycleKitCoreError;
use crate::targets::nominal_watts_for_ratio;
use crate::telemetry::TelemetrySnapshot;

pub const TRAINING_STATE_VERSION: u32 = 1;
pub const TRAINING_STATE_UNAVAILABLE_CODE: &str = "TRAINING_STATE_UNAVAILABLE";
pub const WORKOUT_UNAVAILABLE_CODE: &str = "WORKOUT_UNAVAILABLE";
/// Agent read limit for `GET /agent/training-state` (`8 KB`).
pub const AGENT_TRAINING_STATE_MAX_BYTES: usize = 8 * 1024;
/// Agent read limit for `GET /agent/workout-details` (`16 KB`).
pub const AGENT_WORKOUT_DETAILS_MAX_BYTES: usize = 16 * 1024;

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum TrainingContextStatus {
    NotStarted,
    Active,
    Ended,
    Unavailable,
}

/// Telemetry sample stored in `training-state.json`.
///
/// Phase 2A invariant: trainer `speed` / `raw_trainer_speed` is STRICTLY ABSENT from this schema.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TrainingTelemetrySample {
    pub sampled_at: String,
    pub power_watts: Option<f64>,
    pub power_watts_observed_at: Option<String>,
    pub heart_rate_bpm: Option<f64>,
    pub heart_rate_bpm_observed_at: Option<String>,
    pub cadence_rpm: Option<f64>,
    pub cadence_rpm_observed_at: Option<String>,
}

/// Validated `training-state.json` schema (`version: 1`, `training_context.py:24-28`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrainingStateDocument {
    pub version: u32,
    pub status: TrainingContextStatus,
    pub activity_id: Option<String>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub workout: Option<serde_json::Value>,
    pub snapshot: Option<TrainingTelemetrySample>,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_scope: Option<String>,
}

impl TrainingStateDocument {
    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        if self.version != TRAINING_STATE_VERSION {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "training-state version must be {TRAINING_STATE_VERSION}, got {}",
                    self.version
                ),
            });
        }
        if let Some(scope) = self.owner_scope.as_deref()
            && !is_valid_owner_scope(scope)
        {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid owner_scope in training state: {scope}"),
            });
        }
        if let Some(sample) = &self.snapshot {
            for val in [
                sample.power_watts,
                sample.heart_rate_bpm,
                sample.cadence_rpm,
            ]
            .into_iter()
            .flatten()
            {
                if !val.is_finite() {
                    return Err(CycleKitCoreError::InvalidInput {
                        message: "training-state telemetry sample contains non-finite value"
                            .to_string(),
                    });
                }
            }
        }
        Ok(())
    }
}

/// Single-writer atomic training state cache matching `runtime/src/cyclestop_cyclekit_runtime/training_context.py`.
#[derive(Debug, Clone)]
pub struct TrainingContextCache {
    path: Option<PathBuf>,
    error: Option<String>,
    state: TrainingStateDocument,
}

impl TrainingContextCache {
    /// Initializes the cache in `not_started` state and immediately persists atomically to `path`
    /// if configured (clearing any stale previous-run state on disk).
    pub fn new(path: Option<PathBuf>, now_iso: impl Into<String>) -> Self {
        let now = now_iso.into();
        let mut cache = Self {
            path,
            error: None,
            state: TrainingStateDocument {
                version: TRAINING_STATE_VERSION,
                status: TrainingContextStatus::NotStarted,
                activity_id: None,
                started_at: None,
                ended_at: None,
                workout: None,
                snapshot: None,
                updated_at: now.clone(),
                owner_scope: None,
            },
        };
        cache.persist(&now);
        cache
    }

    /// Initializes the cache scoped to a validated `owner_scope` (`"guest"` or `"user:<64-hex>"`).
    pub fn with_owner_scope(
        path: Option<PathBuf>,
        owner_scope: impl Into<String>,
        now_iso: impl Into<String>,
    ) -> Result<Self, CycleKitCoreError> {
        let scope = owner_scope.into();
        if !is_valid_owner_scope(&scope) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid owner_scope: {scope}"),
            });
        }
        let now = now_iso.into();
        let mut cache = Self {
            path,
            error: None,
            state: TrainingStateDocument {
                version: TRAINING_STATE_VERSION,
                status: TrainingContextStatus::NotStarted,
                activity_id: None,
                started_at: None,
                ended_at: None,
                workout: None,
                snapshot: None,
                updated_at: now.clone(),
                owner_scope: Some(scope),
            },
        };
        cache.persist(&now);
        Ok(cache)
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub fn error_code(&self) -> Option<&str> {
        self.error.as_deref()
    }

    pub fn set_owner_scope(&mut self, owner_scope: Option<String>) -> Result<(), CycleKitCoreError> {
        if let Some(scope) = owner_scope.as_deref()
            && !is_valid_owner_scope(scope)
        {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid owner_scope: {scope}"),
            });
        }
        self.state.owner_scope = owner_scope;
        Ok(())
    }

    /// Transitions the training state to `active` and captures an initial telemetry sample
    /// (`training_context.py:31-37`).
    pub fn start(
        &mut self,
        activity_id: impl Into<String>,
        workout: serde_json::Value,
        telemetry: &TelemetrySnapshot,
        clicked_at: Option<&str>,
        now_iso: &str,
    ) {
        let started_at = clicked_at
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| now_iso.to_string());
        self.state = TrainingStateDocument {
            version: TRAINING_STATE_VERSION,
            status: TrainingContextStatus::Active,
            activity_id: Some(activity_id.into()),
            started_at: Some(started_at),
            ended_at: None,
            workout: Some(workout),
            snapshot: None,
            updated_at: now_iso.to_string(),
            owner_scope: self.state.owner_scope.clone(),
        };
        self.sample(telemetry, now_iso);
    }

    /// Captures fresh finite `power`, `heart_rate`, and `cadence` values (strictly excluding
    /// `speed` / `raw_trainer_speed`) and persists atomically (`training_context.py:39-48`).
    pub fn sample(&mut self, telemetry: &TelemetrySnapshot, now_iso: &str) {
        let usable = |metric: &crate::domain::TelemetryMetricSnapshot| -> Option<f64> {
            if metric.current {
                metric.value.filter(|v| v.is_finite())
            } else {
                None
            }
        };
        self.state.snapshot = Some(TrainingTelemetrySample {
            sampled_at: now_iso.to_string(),
            power_watts: usable(&telemetry.power),
            power_watts_observed_at: telemetry.power.received_at.clone(),
            heart_rate_bpm: usable(&telemetry.heart_rate),
            heart_rate_bpm_observed_at: telemetry.heart_rate.received_at.clone(),
            cadence_rpm: usable(&telemetry.cadence),
            cadence_rpm_observed_at: telemetry.cadence.received_at.clone(),
        });
        self.persist(now_iso);
    }

    /// Transitions the training state to `ended` and persists atomically (`training_context.py:50-53`).
    pub fn end(&mut self, now_iso: &str) {
        self.state.status = TrainingContextStatus::Ended;
        self.state.ended_at = Some(now_iso.to_string());
        self.persist(now_iso);
    }

    /// Atomically writes `training-state.json` via temp file + `sync_all` + bounded-retry rename.
    ///
    /// Write failures NEVER panic or abort training; instead `self.error` becomes
    /// `Some("TRAINING_STATE_UNAVAILABLE")` and any temporary file is cleaned up.
    pub fn persist(&mut self, now_iso: &str) {
        self.state.updated_at = now_iso.to_string();
        self.error = None;
        let Some(target_path) = self.path.clone() else {
            return;
        };
        if let Err(_err) = self.persist_atomic(&target_path) {
            self.error = Some(TRAINING_STATE_UNAVAILABLE_CODE.to_string());
        }
    }

    fn persist_atomic(&self, target_path: &Path) -> Result<(), CycleKitCoreError> {
        self.state.validate()?;
        let payload =
            serde_json::to_vec(&self.state).map_err(|err| CycleKitCoreError::InvalidInput {
                message: format!("failed to serialize training state: {err}"),
            })?;
        let parent = target_path.parent().unwrap_or_else(|| Path::new("."));
        std::fs::create_dir_all(parent).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to create training-state parent dir: {err}"),
        })?;

        let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let temp_name = format!(".training-state-{}-{seq}.tmp", std::process::id());
        let temp_path = parent.join(temp_name);

        let write_result = (|| -> io::Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp_path)?;
            file.write_all(&payload)?;
            file.flush()?;
            file.sync_all()?;
            drop(file);
            atomic_rename_with_retry(&temp_path, target_path)?;
            Ok(())
        })();

        if let Err(err) = write_result {
            let _ = std::fs::remove_file(&temp_path);
            return Err(CycleKitCoreError::Io {
                message: format!("failed to persist training state: {err}"),
            });
        }
        Ok(())
    }

    /// Returns a cloned JSON projection of the training state (`training_context.py:77-83`).
    pub fn read(&self, segment: Option<&serde_json::Value>) -> serde_json::Value {
        if let Some(code) = &self.error {
            return unavailable_training_state(code);
        }
        let Ok(mut value) = serde_json::to_value(&self.state) else {
            return unavailable_training_state(TRAINING_STATE_UNAVAILABLE_CODE);
        };
        if let Some(seg) = segment
            && let Some(map) = value.as_object_mut()
        {
            map.insert(
                "session_kind".to_string(),
                serde_json::Value::String("segment_sim".to_string()),
            );
            map.insert("segment_session".to_string(), seg.clone());
        }
        // Guard the 8KB Agent read budget.
        if serde_json::to_vec(&value)
            .is_ok_and(|bytes| bytes.len() > AGENT_TRAINING_STATE_MAX_BYTES)
        {
            return unavailable_training_state(TRAINING_STATE_UNAVAILABLE_CODE);
        }
        value
    }
}

/// Validates and parses raw `training-state.json` bytes, rejecting corrupt JSON or invalid schema.
pub fn parse_training_state_json(raw: &[u8]) -> Result<TrainingStateDocument, CycleKitCoreError> {
    let doc: TrainingStateDocument =
        serde_json::from_slice(raw).map_err(|err| CycleKitCoreError::InvalidInput {
            message: format!("corrupt training-state JSON: {err}"),
        })?;
    doc.validate()?;
    Ok(doc)
}

/// Reads and strictly validates `training-state.json` from disk.
pub fn read_validated_from_disk(path: &Path) -> Result<TrainingStateDocument, CycleKitCoreError> {
    let raw = std::fs::read(path).map_err(|err| CycleKitCoreError::Io {
        message: format!("failed to read training-state {}: {err}", path.display()),
    })?;
    parse_training_state_json(&raw)
}

/// Reads `training-state.json` from disk, safely degrading corrupt/missing files to
/// `{"version": 1, "status": "unavailable", "error_code": "TRAINING_STATE_UNAVAILABLE"}`.
pub fn read_from_disk_or_unavailable(path: &Path) -> serde_json::Value {
    match read_validated_from_disk(path) {
        Ok(doc) => serde_json::to_value(&doc)
            .unwrap_or_else(|_| unavailable_training_state(TRAINING_STATE_UNAVAILABLE_CODE)),
        Err(_) => unavailable_training_state(TRAINING_STATE_UNAVAILABLE_CODE),
    }
}

/// Atomically renames `src` -> `dst` with bounded backoff retries on transient
/// `PermissionDenied` / Windows sharing violation / `EBUSY` / `EACCES` / `EPERM` errors.
pub fn atomic_rename_with_retry(src: &Path, dst: &Path) -> io::Result<()> {
    const BACKOFF_MS: [u64; 4] = [10, 20, 40, 80];
    let mut attempt = 0usize;
    loop {
        match std::fs::rename(src, dst) {
            Ok(()) => return Ok(()),
            Err(err) if attempt < BACKOFF_MS.len() && is_retryable_rename_error(&err) => {
                std::thread::sleep(Duration::from_millis(BACKOFF_MS[attempt]));
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

fn is_retryable_rename_error(err: &io::Error) -> bool {
    if err.kind() == ErrorKind::PermissionDenied {
        return true;
    }
    // Windows ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33),
    // and POSIX EPERM (1) / EACCES (13) / EBUSY (16).
    matches!(err.raw_os_error(), Some(1 | 5 | 13 | 16 | 32 | 33))
}

fn unavailable_training_state(code: &str) -> serde_json::Value {
    serde_json::json!({
        "version": TRAINING_STATE_VERSION,
        "status": "unavailable",
        "error_code": code,
    })
}

/// Builds the bounded `agent.read_workout_details` JSON payload (`service.py:178-240`, `api.py:218-219`),
/// returning `{"version": 1, "available": false, "error_code": "WORKOUT_UNAVAILABLE"}`
/// when no workout is active or the UTF-8 JSON exceeds `16 KB`.
pub fn build_workout_details_json(
    activity_id: &str,
    workout: &Workout,
    setup: Option<&ActivitySetup>,
    power_range: Option<&PowerRange>,
    workout_type: Option<&str>,
) -> serde_json::Value {
    let mut steps = Vec::with_capacity(workout.steps.len());
    for step in &workout.steps {
        let mut detail = serde_json::Map::new();
        detail.insert("id".to_string(), serde_json::Value::String(step.id.clone()));
        detail.insert(
            "duration_seconds".to_string(),
            serde_json::json!(step.duration_seconds),
        );
        detail.insert("target_watts".to_string(), serde_json::Value::Null);
        detail.insert("ftp_ratio".to_string(), serde_json::Value::Null);
        detail.insert(
            "control_mode".to_string(),
            step.mode_preset
                .map(|m| serde_json::Value::String(m.as_str().to_string()))
                .unwrap_or(serde_json::Value::Null),
        );

        match step.target_shape {
            TargetShape::Steady => {
                let target_watts = if let (Some(s), Some(ratio)) = (setup, step.raw_target_ratio) {
                    nominal_watts_for_ratio(s.baseline_ftp_watts, ratio, power_range).ok()
                } else {
                    step.target_watts
                };
                detail.insert("target_watts".to_string(), serde_json::json!(target_watts));
                detail.insert(
                    "ftp_ratio".to_string(),
                    serde_json::json!(step.raw_target_ratio),
                );
            }
            TargetShape::Ramp => {
                let start_watts = match (setup, step.raw_target_start_ratio) {
                    (Some(s), Some(r)) => {
                        nominal_watts_for_ratio(s.baseline_ftp_watts, r, power_range).ok()
                    }
                    _ => None,
                };
                let end_watts = match (setup, step.raw_target_end_ratio) {
                    (Some(s), Some(r)) => {
                        nominal_watts_for_ratio(s.baseline_ftp_watts, r, power_range).ok()
                    }
                    _ => None,
                };
                detail.insert(
                    "target_shape".to_string(),
                    serde_json::Value::String("ramp".to_string()),
                );
                detail.insert(
                    "start_target_watts".to_string(),
                    serde_json::json!(start_watts),
                );
                detail.insert("end_target_watts".to_string(), serde_json::json!(end_watts));
                detail.insert(
                    "start_ftp_ratio".to_string(),
                    serde_json::json!(step.raw_target_start_ratio),
                );
                detail.insert(
                    "end_ftp_ratio".to_string(),
                    serde_json::json!(step.raw_target_end_ratio),
                );
            }
            TargetShape::None => {
                detail.insert(
                    "control_mode".to_string(),
                    serde_json::Value::String(ControlMode::FreeRide.as_str().to_string()),
                );
            }
        }
        steps.push(serde_json::Value::Object(detail));
    }

    let payload = serde_json::json!({
        "version": 1,
        "available": true,
        "activity_id": activity_id,
        "workout": {
            "id": workout.id,
            "name": workout.name,
            "type": workout_type,
            "duration_seconds": workout.duration_seconds(),
            "step_count": workout.steps.len(),
            "control_mode": workout.global_mode_preset.as_str(),
            "steps": steps,
        }
    });

    if serde_json::to_vec(&payload).is_ok_and(|bytes| bytes.len() > AGENT_WORKOUT_DETAILS_MAX_BYTES)
    {
        return serde_json::json!({
            "version": 1,
            "available": false,
            "error_code": WORKOUT_UNAVAILABLE_CODE,
        });
    }
    payload
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicU64;

    use crate::domain::{Step, TelemetryMetric};
    use crate::telemetry::TelemetryStore;

    use super::*;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "cyclekit-core-tc-{label}-{}-{seq}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).expect("create temp test dir");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn reset_atomic_snapshot_missing_values_and_no_speed_leak() {
        let tmp = TempDir::new("reset");
        let state_path = tmp.path.join("state.json");
        std::fs::write(&state_path, r#"{"status":"ended"}"#).unwrap();

        let mut cache = TrainingContextCache::new(Some(state_path.clone()), "2026-11-12T00:00:00Z");
        let on_disk: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
        assert_eq!(on_disk["status"], "not_started");

        let mut store = TelemetryStore::default();
        store
            .observe(
                TelemetryMetric::Power,
                0.0,
                "trainer",
                10.0,
                Some("2026-11-12T00:00:00Z".to_string()),
            )
            .unwrap();
        store
            .observe(TelemetryMetric::HeartRate, 170.0, "heart_rate", 10.0, None)
            .unwrap();
        store.invalidate_source("heart_rate");
        store
            .observe(TelemetryMetric::Speed, 38.5, "trainer", 10.0, None)
            .unwrap();

        cache.start(
            "activity",
            serde_json::json!({"id": "course"}),
            &store.snapshot(10.0),
            None,
            "2026-11-12T00:00:00Z",
        );

        let mut state = cache.read(None);
        assert_eq!(state["snapshot"]["power_watts"], 0.0);
        assert!(state["snapshot"]["heart_rate_bpm"].is_null());
        assert!(state["snapshot"]["cadence_rpm"].is_null());
        // Phase 2A invariant: speed MUST NOT appear in training-state.json.
        let serialized = serde_json::to_string(&state).unwrap();
        assert!(!serialized.contains("\"speed"));

        // Mutating caller's copy does not affect cache internals.
        state["workout"]["id"] = serde_json::json!("changed");
        assert_eq!(cache.read(None)["workout"]["id"], "course");

        cache.end("2026-11-12T00:05:00Z");
        let ended_disk: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
        assert_eq!(ended_disk["status"], "ended");
        assert_eq!(ended_disk["ended_at"], "2026-11-12T00:05:00Z");
        assert_eq!(ended_disk["snapshot"]["power_watts"], 0.0);

        // No leftover temporary files in directory.
        let entries: Vec<PathBuf> = std::fs::read_dir(&tmp.path)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(entries, vec![state_path.clone()]);

        // Starting next activity clears ended_at and refreshes snapshot.
        let empty_store = TelemetryStore::default();
        cache.start(
            "next",
            serde_json::json!({"id": "next"}),
            &empty_store.snapshot(20.0),
            Some("2026-11-12T00:06:00Z"),
            "2026-11-12T00:06:01Z",
        );
        let next_state = cache.read(None);
        assert!(next_state["ended_at"].is_null());
        assert_eq!(next_state["started_at"], "2026-11-12T00:06:00Z");
        assert!(next_state["snapshot"]["power_watts"].is_null());
    }

    #[test]
    fn write_failure_is_explicit_and_non_fatal() {
        let tmp = TempDir::new("write-fail");
        let parent_file = tmp.path.join("not-directory");
        std::fs::write(&parent_file, "retain").unwrap();

        let cache =
            TrainingContextCache::new(Some(parent_file.join("state.json")), "2026-11-12T00:00:00Z");
        assert_eq!(cache.error_code(), Some(TRAINING_STATE_UNAVAILABLE_CODE));
        let read = cache.read(None);
        assert_eq!(read["version"], 1);
        assert_eq!(read["status"], "unavailable");
        assert_eq!(read["error_code"], TRAINING_STATE_UNAVAILABLE_CODE);
        assert_eq!(std::fs::read_to_string(&parent_file).unwrap(), "retain");
    }

    #[test]
    fn corrupt_file_and_owner_scope_validation() {
        let tmp = TempDir::new("corrupt");
        let corrupt_path = tmp.path.join("corrupt.json");
        std::fs::write(&corrupt_path, b"{truncated").unwrap();

        assert!(read_validated_from_disk(&corrupt_path).is_err());
        let degraded = read_from_disk_or_unavailable(&corrupt_path);
        assert_eq!(degraded["status"], "unavailable");
        assert_eq!(degraded["error_code"], TRAINING_STATE_UNAVAILABLE_CODE);

        // Wrong schema version rejected.
        let wrong_ver = tmp.path.join("v2.json");
        std::fs::write(
            &wrong_ver,
            br#"{"version":2,"status":"not_started","activity_id":null,"started_at":null,"ended_at":null,"workout":null,"snapshot":null,"updated_at":"2026-12-11T00:00:00Z"}"#,
        )
        .unwrap();
        assert!(read_validated_from_disk(&wrong_ver).is_err());

        // Owner scoping validation.
        assert!(
            TrainingContextCache::with_owner_scope(None, "../bad", "2026-12-11T00:00:00Z").is_err()
        );
        let scoped = TrainingContextCache::with_owner_scope(
            Some(tmp.path.join("scoped.json")),
            "guest",
            "2026-12-11T00:00:00Z",
        )
        .expect("valid guest scope");
        assert_eq!(scoped.read(None)["owner_scope"], "guest");
        let parsed = read_validated_from_disk(&tmp.path.join("scoped.json")).unwrap();
        assert_eq!(parsed.owner_scope.as_deref(), Some("guest"));
    }

    #[test]
    fn workout_details_respects_utf8_16kb_cap() {
        let huge_name = "课".repeat(6000); // 18,000 UTF-8 bytes > 16 KB
        let workout = Workout {
            id: "course".to_string(),
            name: huge_name,
            global_mode_preset: ControlMode::Erg,
            steps: vec![Step::steady_watts("one", 30.0, 100)],
            diagnostic: false,
            revision: 1,
            content_hash: "legacy".to_string(),
        };
        let details = build_workout_details_json("act-1", &workout, None, None, None);
        assert_eq!(
            details,
            serde_json::json!({
                "version": 1,
                "available": false,
                "error_code": WORKOUT_UNAVAILABLE_CODE,
            })
        );
        assert!(serde_json::to_vec(&details).unwrap().len() < AGENT_WORKOUT_DETAILS_MAX_BYTES);
    }
}
