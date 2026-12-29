//! OwnerScope-scoped 1 Hz FIT activity recorder, atomic `.fit` / `.fit.ready`
//! persistence, and crash-safe startup WAL recovery (`fit_recording.py`).
//!
//! Pure Rust std only — zero OS crates, zero Tokio, zero OS wall-clock reads
//! (all wall timestamps / ISO strings / UTC offsets are explicitly supplied by callers).

use std::collections::HashSet;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::domain::{
    TelemetryMetricSnapshot, is_valid_activity_id, is_valid_owner_scope, new_uuid_v4,
    owner_activity_results_dir,
};
use crate::error::CycleKitCoreError;
use crate::fit::encoder::{
    FitActivityInput, FitDeviceInfo, FitLapBoundary, FitLapTrigger, FitRecordSample, FitTimerEvent,
    FitTimerEventKind, FitVerifyInfo, INVALID_UINT16, INVALID_UINT8, SUB_SPORT_INDOOR_CYCLING,
    SUB_SPORT_VIRTUAL_ACTIVITY, derive_serial_number, encode_activity_fit, fit_timestamp_to_iso,
    normalize_timer_intervals, sub_sport_from_str, unix_to_fit_timestamp, verify_fit_binary,
};
use crate::fit::wal::{
    DEFAULT_WAL_FLUSH_INTERVAL_SECONDS, WAL_SUFFIX, WalQueue, fsync_dir, open_create_new_private,
    parse_wal_lines, quarantine_unrecoverable_wal,
};
use crate::telemetry::{FitTelemetryExtras, TelemetrySnapshot};
use crate::training_context::atomic_rename_with_retry;

pub const FIT_READY_SUFFIX: &str = ".fit.ready";
pub const INSTANCE_ID_FILENAME: &str = "cyclekit-instance-id.txt";

const BENIGN_INCOMPLETE_ERRORS: &[&str] = &[
    "activity has no confirmed start event",
    "activity has zero positive running duration",
    "activity must have positive elapsed and timer duration",
    "activity must contain at least one running record",
];

fn is_benign_incomplete_error(message: &str) -> bool {
    BENIGN_INCOMPLETE_ERRORS.contains(&message)
}

fn is_lowercase_hex_64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn uuid_hex() -> String {
    new_uuid_v4().chars().filter(|&c| c != '-').collect()
}

fn atomic_write_bytes(target_path: &Path, data: &[u8]) -> io::Result<()> {
    let parent = target_path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let target_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(".{target_name}.{}.tmp", uuid_hex()));
    let write_res = (|| -> io::Result<()> {
        let mut file = open_create_new_private(&tmp_path)?;
        file.write_all(data)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        atomic_rename_with_retry(&tmp_path, target_path)?;
        fsync_dir(parent)?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    write_res
}

/// Return a stable non-zero `uint32z` `serial_number` for this installation.
pub fn load_or_create_instance_serial_number(user_data_root: Option<&Path>) -> u32 {
    let ephemeral = derive_serial_number("cyclestop-cyclekit-ephemeral").unwrap_or(1);
    let Some(root) = user_data_root else {
        return ephemeral;
    };
    let id_path = root.join(INSTANCE_ID_FILENAME);
    if id_path.exists()
        && let Ok(raw) = std::fs::read_to_string(&id_path)
    {
        let existing = raw.trim();
        if !existing.is_empty()
            && let Ok(serial) = derive_serial_number(existing)
        {
            return serial;
        }
    }
    let instance_id = new_uuid_v4();
    let payload = format!("{instance_id}\n");
    if atomic_write_bytes(&id_path, payload.as_bytes()).is_ok()
        && let Ok(serial) = derive_serial_number(&instance_id)
    {
        return serial;
    }
    ephemeral
}

/// Path to the positive FIT durability marker (`<activity_id>.fit.ready`).
pub fn fit_ready_marker_path(target_dir: &Path, activity_id: &str) -> PathBuf {
    target_dir.join(format!("{activity_id}{FIT_READY_SUFFIX}"))
}

/// Atomically write the `.fit.ready` marker only AFTER `.fit` directory `fsync` succeeds.
/// Rolls back the marker if the post-rename directory `fsync` fails.
pub fn write_fit_ready_marker(
    target_dir: &Path,
    owner_scope: &str,
    activity_id: &str,
    sha256: &str,
    size_bytes: u64,
) -> io::Result<PathBuf> {
    write_fit_ready_marker_with_dir_sync(
        target_dir,
        owner_scope,
        activity_id,
        sha256,
        size_bytes,
        fsync_dir,
    )
}

fn write_fit_ready_marker_with_dir_sync<F>(
    target_dir: &Path,
    owner_scope: &str,
    activity_id: &str,
    sha256: &str,
    size_bytes: u64,
    mut dir_sync_fn: F,
) -> io::Result<PathBuf>
where
    F: FnMut(&Path) -> io::Result<()>,
{
    let marker_path = fit_ready_marker_path(target_dir, activity_id);
    let tmp_path = target_dir.join(format!(".{activity_id}.{}.fit.ready.tmp", uuid_hex()));
    let payload_json = serde_json::json!({
        "version": 1,
        "activityId": activity_id,
        "ownerScope": owner_scope,
        "sha256": sha256,
        "sizeBytes": size_bytes,
    });
    let mut payload =
        serde_json::to_vec(&payload_json).map_err(|err| io::Error::other(err.to_string()))?;
    payload.push(b'\n');

    let mut replaced = false;
    let res = (|| -> io::Result<PathBuf> {
        let mut file = open_create_new_private(&tmp_path)?;
        file.write_all(&payload)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        atomic_rename_with_retry(&tmp_path, &marker_path)?;
        replaced = true;
        dir_sync_fn(target_dir)?;
        Ok(marker_path.clone())
    })();

    if res.is_err() {
        if replaced {
            let _ = std::fs::remove_file(&marker_path);
        }
        let _ = std::fs::remove_file(&tmp_path);
    }
    res
}

/// Validates whether a positive `.fit.ready` marker exists and matches expected metadata.
pub fn has_valid_fit_ready_marker(
    target_dir: &Path,
    owner_scope: &str,
    activity_id: &str,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> bool {
    let marker_path = fit_ready_marker_path(target_dir, activity_id);
    let Ok(raw) = std::fs::read_to_string(&marker_path) else {
        return false;
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let version_ok = map
        .get("version")
        .and_then(Value::as_i64)
        .is_some_and(|v| v == 1);
    if !version_ok {
        return false;
    }
    if map.get("activityId").and_then(Value::as_str) != Some(activity_id)
        || map.get("ownerScope").and_then(Value::as_str) != Some(owner_scope)
    {
        return false;
    }
    let Some(sha) = map.get("sha256").and_then(Value::as_str) else {
        return false;
    };
    if !is_lowercase_hex_64(sha) {
        return false;
    }
    let Some(size) = map.get("sizeBytes").and_then(Value::as_u64) else {
        return false;
    };
    if size == 0 {
        return false;
    }
    if let Some(exp_size) = expected_size
        && size != exp_size
    {
        return false;
    }
    if let Some(exp_sha) = expected_sha256
        && sha != exp_sha
    {
        return false;
    }
    true
}

/// Write `.fit.tmp` -> `sync_all` -> read-back verify + SHA-256 -> `atomic_rename_with_retry` ->
/// parent dir `fsync` -> atomic `.fit.ready` marker.
pub fn write_verified_fit_atomic(
    target_dir: &Path,
    owner_scope: &str,
    activity_id: &str,
    fit_bytes: &[u8],
    expected_sha256: &str,
) -> Result<(PathBuf, FitVerifyInfo), CycleKitCoreError> {
    write_verified_fit_atomic_with_dir_sync(
        target_dir,
        owner_scope,
        activity_id,
        fit_bytes,
        expected_sha256,
        fsync_dir,
    )
}

fn write_verified_fit_atomic_with_dir_sync<F>(
    target_dir: &Path,
    owner_scope: &str,
    activity_id: &str,
    fit_bytes: &[u8],
    expected_sha256: &str,
    mut dir_sync_fn: F,
) -> Result<(PathBuf, FitVerifyInfo), CycleKitCoreError>
where
    F: FnMut(&Path) -> io::Result<()>,
{
    std::fs::create_dir_all(target_dir).map_err(|err| CycleKitCoreError::Io {
        message: format!("failed to create FIT target dir: {err}"),
    })?;
    let tmp_path = target_dir.join(format!(".{activity_id}.{}.fit.tmp", uuid_hex()));
    let final_path = target_dir.join(format!("{activity_id}.fit"));

    let res = (|| -> Result<(PathBuf, FitVerifyInfo), CycleKitCoreError> {
        let mut file = open_create_new_private(&tmp_path).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to create temp FIT file: {err}"),
        })?;
        file.write_all(fit_bytes)
            .and_then(|()| file.flush())
            .and_then(|()| file.sync_all())
            .map_err(|err| CycleKitCoreError::Io {
                message: format!("failed to sync temp FIT file: {err}"),
            })?;
        drop(file);

        let read_back = std::fs::read(&tmp_path).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to read back temp FIT file: {err}"),
        })?;
        let verified = verify_fit_binary(&read_back)?;
        if verified.sha256 != expected_sha256 {
            return Err(CycleKitCoreError::FitEncoding {
                message: "FIT read-back SHA-256 mismatch".to_string(),
            });
        }

        atomic_rename_with_retry(&tmp_path, &final_path).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to rename FIT file: {err}"),
        })?;
        dir_sync_fn(target_dir).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to fsync FIT target dir: {err}"),
        })?;
        write_fit_ready_marker_with_dir_sync(
            target_dir,
            owner_scope,
            activity_id,
            &verified.sha256,
            verified.size_bytes,
            &mut dir_sync_fn,
        )
        .map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to write FIT ready marker: {err}"),
        })?;
        Ok((final_path, verified))
    })();

    if tmp_path.exists() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    res
}

/// Optional virtual kinematics record fields supplied during `segment_sim` activities.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitVirtualRecord {
    pub speed_kmh: Option<f64>,
    pub distance_m: Option<f64>,
    pub altitude_m: Option<f64>,
    pub grade_pct: Option<f64>,
    pub position_lat_deg: Option<f64>,
    pub position_long_deg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical_speed_mps: Option<f64>,
}

/// Fresh telemetry values sampled into a 1 Hz FIT record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitTelemetryInput {
    pub power_watts: Option<f64>,
    pub cadence_rpm: Option<f64>,
    pub heart_rate_bpm: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub virtual_record: Option<FitVirtualRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resistance: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calories_kcal: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_right_balance_left_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_right_balance_known_ref: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power2_watts: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_power_watts: Option<f64>,
}

impl FitTelemetryInput {
    /// Extracts fresh (`current == true`), finite, non-negative readings from a `TelemetrySnapshot`.
    pub fn from_telemetry_snapshot(
        snapshot: &TelemetrySnapshot,
        virtual_record: Option<FitVirtualRecord>,
    ) -> Self {
        Self {
            power_watts: fresh_non_negative(&snapshot.power),
            cadence_rpm: fresh_non_negative(&snapshot.cadence),
            heart_rate_bpm: fresh_non_negative(&snapshot.heart_rate),
            speed_kmh: fresh_non_negative(&snapshot.speed),
            virtual_record,
            resistance: None,
            calories_kcal: None,
            left_right_balance_left_pct: None,
            left_right_balance_known_ref: None,
            power2_watts: None,
            target_power_watts: None,
        }
    }

    /// Extracts fresh core metrics plus Stage 2B cycling bonus fields (`power2`, `resistance`,
    /// `calories`, `left_right_balance`, ERG `target_power`, and virtual route `vertical_speed`).
    pub fn from_telemetry_with_extras(
        snapshot: &TelemetrySnapshot,
        extras: &FitTelemetryExtras,
        target_power_watts: Option<f64>,
        virtual_record: Option<FitVirtualRecord>,
    ) -> Self {
        Self {
            power_watts: fresh_non_negative(&snapshot.power),
            cadence_rpm: fresh_non_negative(&snapshot.cadence),
            heart_rate_bpm: fresh_non_negative(&snapshot.heart_rate),
            speed_kmh: fresh_non_negative(&snapshot.speed),
            virtual_record,
            resistance: extras.resistance.filter(|&r| r < INVALID_UINT8),
            calories_kcal: extras.calories_kcal.filter(|&c| c < INVALID_UINT16),
            left_right_balance_left_pct: extras
                .left_right_balance_left_pct
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v)),
            left_right_balance_known_ref: extras.left_right_balance_known_ref,
            power2_watts: sanitize_non_negative(extras.secondary_power_watts),
            target_power_watts: sanitize_non_negative(target_power_watts),
        }
    }
}

fn fresh_non_negative(metric: &TelemetryMetricSnapshot) -> Option<f64> {
    if !metric.current {
        return None;
    }
    metric.value.filter(|v| v.is_finite() && *v >= 0.0)
}

fn sanitize_non_negative(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v >= 0.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FitFinalizeStatus {
    Ready,
    Incomplete,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitFinalizeOutcome {
    pub status: FitFinalizeStatus,
    pub activity_id: String,
    pub owner_scope: String,
    pub sha256: Option<String>,
    pub size_bytes: Option<u64>,
    pub record_count: u32,
    pub total_elapsed_seconds: i64,
    pub total_timer_seconds: i64,
    pub incomplete_reason: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FitRecorderState {
    Idle,
    Recording,
    Paused,
    Finalized,
    Incomplete,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FitWalStatus {
    Idle,
    Healthy,
    WriteFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitWalError {
    pub code: String,
    pub message: String,
}

/// Public FIT recording status projection (strictly excludes any `speed` key).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitRecorderSnapshot {
    pub activity_id: String,
    pub owner_scope: String,
    pub state: FitRecorderState,
    pub wal_status: FitWalStatus,
    pub last_persisted_at: Option<String>,
    pub last_persisted_record_ts: Option<i64>,
    pub pending_wal_lines: u32,
    pub wal_error: Option<FitWalError>,
    pub record_count: u32,
    pub fit_available: bool,
    pub sha256: Option<String>,
    pub size_bytes: Option<u64>,
    pub incomplete_reason: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

/// Configuration for constructing a `FitActivityRecorder`.
#[derive(Debug, Clone)]
pub struct FitRecorderConfig {
    pub activity_id: String,
    pub owner_scope: String,
    pub user_data_root: Option<PathBuf>,
    pub workout: Map<String, Value>,
    pub setup: Option<Map<String, Value>>,
    pub serial_number: Option<u32>,
    pub segment_metadata: Option<Map<String, Value>>,
    pub created_at: String,
    pub flush_interval_seconds: f64,
    pub connected_devices: Vec<FitDeviceInfo>,
    pub threshold_power_watts: Option<u16>,
    pub extended_cycling_summary: bool,
}

impl FitRecorderConfig {
    pub fn new(
        activity_id: impl Into<String>,
        owner_scope: impl Into<String>,
        user_data_root: Option<PathBuf>,
        workout: Map<String, Value>,
        created_at: impl Into<String>,
    ) -> Self {
        Self {
            activity_id: activity_id.into(),
            owner_scope: owner_scope.into(),
            user_data_root,
            workout,
            setup: None,
            serial_number: None,
            segment_metadata: None,
            created_at: created_at.into(),
            flush_interval_seconds: DEFAULT_WAL_FLUSH_INTERVAL_SECONDS,
            connected_devices: Vec::new(),
            threshold_power_watts: None,
            extended_cycling_summary: false,
        }
    }
}

/// In-session 1 Hz FIT recorder with monotonic clock anchor and ~5s batched WAL `fsync`.
///
/// Exact semantic parity with `fit_recording.py:FitActivityRecorder`, without embedding an async
/// runtime or calling OS wall clocks directly.
#[derive(Debug, Clone)]
pub struct FitActivityRecorder {
    activity_id: String,
    owner_scope: String,
    user_data_root: Option<PathBuf>,
    workout: Map<String, Value>,
    setup: Option<Map<String, Value>>,
    segment_metadata: Option<Map<String, Value>>,
    sub_sport: u8,
    serial_number: u32,
    created_at: String,
    flush_interval_seconds: f64,
    threshold_power_watts: Option<u16>,
    extended_cycling_summary: bool,

    anchor_mono: Option<f64>,
    anchor_utc: Option<i64>,
    anchor_utc_ms: Option<i64>,
    utc_offset_seconds: i32,
    started: bool,
    running: bool,
    closed: bool,
    end_unix: Option<i64>,
    end_ms: Option<i64>,
    end_reason: Option<String>,
    last_record_unix: Option<i64>,
    last_event_unix: Option<i64>,
    last_flush_mono: Option<f64>,

    timer_events: Vec<FitTimerEvent>,
    records: Vec<FitRecordSample>,
    lap_boundaries: Vec<FitLapBoundary>,
    connected_devices: Vec<FitDeviceInfo>,
    hrv_rr_ms: Vec<u16>,
    wal_queue: WalQueue,

    state: FitRecorderState,
    wal_status: FitWalStatus,
    last_persisted_at: Option<String>,
    last_persisted_record_ts: Option<i64>,
    wal_error: Option<FitWalError>,
    outcome: Option<FitFinalizeOutcome>,
}

impl FitActivityRecorder {
    pub fn new(config: FitRecorderConfig) -> Result<Self, CycleKitCoreError> {
        if !is_valid_activity_id(&config.activity_id) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid activity_id: {}", config.activity_id),
            });
        }
        if !is_valid_owner_scope(&config.owner_scope) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid owner_scope: {}", config.owner_scope),
            });
        }
        let sub_sport = if config.segment_metadata.is_some() {
            SUB_SPORT_VIRTUAL_ACTIVITY
        } else {
            SUB_SPORT_INDOOR_CYCLING
        };
        let serial_number = config.serial_number.unwrap_or_else(|| {
            load_or_create_instance_serial_number(config.user_data_root.as_deref())
        });
        let flush_interval_seconds = if config.flush_interval_seconds.is_finite() {
            config.flush_interval_seconds.max(0.01)
        } else {
            DEFAULT_WAL_FLUSH_INTERVAL_SECONDS
        };

        Ok(Self {
            activity_id: config.activity_id,
            owner_scope: config.owner_scope,
            user_data_root: config.user_data_root,
            workout: config.workout,
            setup: config.setup,
            segment_metadata: config.segment_metadata,
            sub_sport,
            serial_number,
            created_at: config.created_at,
            flush_interval_seconds,
            threshold_power_watts: config.threshold_power_watts.filter(|&w| w < INVALID_UINT16),
            extended_cycling_summary: config.extended_cycling_summary,
            anchor_mono: None,
            anchor_utc: None,
            anchor_utc_ms: None,
            utc_offset_seconds: 0,
            started: false,
            running: false,
            closed: false,
            end_unix: None,
            end_ms: None,
            end_reason: None,
            last_record_unix: None,
            last_event_unix: None,
            last_flush_mono: None,
            timer_events: Vec::new(),
            records: Vec::new(),
            lap_boundaries: Vec::new(),
            connected_devices: config.connected_devices,
            hrv_rr_ms: Vec::new(),
            wal_queue: WalQueue::new(),
            state: FitRecorderState::Idle,
            wal_status: FitWalStatus::Idle,
            last_persisted_at: None,
            last_persisted_record_ts: None,
            wal_error: None,
            outcome: None,
        })
    }

    pub fn activity_id(&self) -> &str {
        &self.activity_id
    }

    pub fn owner_scope(&self) -> &str {
        &self.owner_scope
    }

    pub fn serial_number(&self) -> u32 {
        self.serial_number
    }

    pub fn state(&self) -> FitRecorderState {
        self.state
    }

    pub fn wal_status(&self) -> FitWalStatus {
        self.wal_status
    }

    pub fn flush_interval_seconds(&self) -> f64 {
        self.flush_interval_seconds
    }

    pub fn target_dir(&self) -> Option<PathBuf> {
        let root = self.user_data_root.as_deref()?;
        owner_activity_results_dir(root, &self.owner_scope).ok()
    }

    pub fn wal_path(&self) -> Option<PathBuf> {
        self.target_dir()
            .map(|dir| dir.join(format!("{}{WAL_SUFFIX}", self.activity_id)))
    }

    pub fn fit_path(&self) -> Option<PathBuf> {
        self.target_dir()
            .map(|dir| dir.join(format!("{}.fit", self.activity_id)))
    }

    pub fn ready_marker_path(&self) -> Option<PathBuf> {
        self.target_dir()
            .map(|dir| fit_ready_marker_path(&dir, &self.activity_id))
    }

    /// Monotonic-derived UTC millisecond timestamp anchored at first confirmed start.
    pub fn timestamp_ms_at(&self, mono: f64) -> Option<i64> {
        let anchor_mono = self.anchor_mono?;
        let anchor_utc = self.anchor_utc?;
        let anchor = self.anchor_utc_ms.unwrap_or(anchor_utc * 1000);
        let delta_ms = ((mono - anchor_mono).max(0.0) * 1000.0).round_ties_even() as i64;
        Some(anchor + delta_ms)
    }

    fn unix_at(&self, mono: f64) -> Option<i64> {
        let anchor_mono = self.anchor_mono?;
        let anchor_utc = self.anchor_utc?;
        if self.anchor_utc_ms.is_some() {
            return self.timestamp_ms_at(mono).map(|ms| ms.div_euclid(1000));
        }
        let delta = (mono - anchor_mono).max(0.0).floor() as i64;
        let candidate = anchor_utc + delta;
        if let Some(last_ev) = self.last_event_unix
            && candidate < last_ev
        {
            return Some(last_ev);
        }
        Some(candidate)
    }

    fn sample_ms(&self, mono: f64) -> Option<i64> {
        if self.segment_metadata.is_some() {
            self.timestamp_ms_at(mono)
        } else {
            None
        }
    }

    /// Lock monotonic / UTC / timezone anchor at first confirmed pedaling start.
    ///
    /// Subsequent wall-clock jumps (e.g. NTP jumping backwards) never alter timestamps because
    /// all future ticks derive solely from `(anchor_mono, anchor_utc)`.
    pub fn on_motion_started(
        &mut self,
        mono: f64,
        wall_timestamp_secs: f64,
        utc_offset_seconds: i32,
        telemetry: &FitTelemetryInput,
    ) {
        if self.started || self.closed {
            return;
        }
        self.anchor_mono = Some(mono);
        if self.segment_metadata.is_some() {
            let ms = (wall_timestamp_secs * 1000.0).round_ties_even() as i64;
            self.anchor_utc_ms = Some(ms);
            self.anchor_utc = Some(ms.div_euclid(1000));
        } else {
            self.anchor_utc_ms = None;
            self.anchor_utc = Some(wall_timestamp_secs.round_ties_even() as i64);
        }
        self.utc_offset_seconds = utc_offset_seconds;
        self.started = true;
        self.running = true;
        self.state = FitRecorderState::Recording;
        self.last_flush_mono = Some(mono);

        let anchor_utc = self.anchor_utc.unwrap_or(0);
        let mut header = Map::new();
        header.insert("v".to_string(), Value::from(1));
        header.insert("t".to_string(), Value::from("header"));
        header.insert(
            "activity_id".to_string(),
            Value::from(self.activity_id.clone()),
        );
        header.insert(
            "owner_scope".to_string(),
            Value::from(self.owner_scope.clone()),
        );
        header.insert("serial_number".to_string(), Value::from(self.serial_number));
        header.insert("anchor_utc".to_string(), Value::from(anchor_utc));
        header.insert(
            "utc_offset_seconds".to_string(),
            Value::from(self.utc_offset_seconds),
        );
        header.insert("workout".to_string(), Value::Object(self.workout.clone()));
        header.insert(
            "setup".to_string(),
            self.setup.clone().map(Value::Object).unwrap_or(Value::Null),
        );
        header.insert(
            "sub_sport".to_string(),
            Value::from(if self.sub_sport == SUB_SPORT_VIRTUAL_ACTIVITY {
                "virtual_activity"
            } else {
                "indoor_cycling"
            }),
        );
        header.insert(
            "session_kind".to_string(),
            Value::from(if self.segment_metadata.is_some() {
                "segment_sim"
            } else {
                "workout"
            }),
        );
        if let Some(meta) = &self.segment_metadata {
            for (k, v) in meta {
                header.insert(k.clone(), v.clone());
            }
        }
        header.insert(
            "created_at".to_string(),
            Value::from(self.created_at.clone()),
        );
        if self.extended_cycling_summary {
            header.insert("fit_extensions".to_string(), Value::from(true));
        }
        if let Some(ftp) = self.threshold_power_watts {
            header.insert("threshold_power_watts".to_string(), Value::from(ftp));
        }
        self.wal_queue.enqueue(header);

        let initial_devices = self.connected_devices.clone();
        for dev in initial_devices {
            if !dev.is_empty() {
                self.enqueue_device_info_wal(&dev);
            }
        }

        let ms = self.sample_ms(mono);
        self.record_event(anchor_utc, FitTimerEventKind::Start, ms);
        self.sample_record(anchor_utc, telemetry, ms);
    }

    /// Appends valid HRV R-R intervals (ms, `1..=65534`) while running and writes them to WAL.
    pub fn on_hrv_rr_ms(&mut self, rr_intervals_ms: &[u16]) {
        if !self.started || !self.running || self.closed || rr_intervals_ms.is_empty() {
            return;
        }
        let valid: Vec<u16> = rr_intervals_ms
            .iter()
            .copied()
            .filter(|&ms| (1..=65_534).contains(&ms))
            .collect();
        if valid.is_empty() {
            return;
        }
        self.hrv_rr_ms.extend_from_slice(&valid);
        let mut payload = Map::new();
        payload.insert("v".to_string(), Value::from(1));
        payload.insert("t".to_string(), Value::from("hrv"));
        payload.insert(
            "rr".to_string(),
            Value::Array(valid.into_iter().map(Value::from).collect()),
        );
        self.wal_queue.enqueue(payload);
    }

    /// Registers or updates a connected BLE peripheral `DeviceInfo(23)` entry (persisted to WAL
    /// once per change/session start/end, never per-second).
    pub fn on_device_info(&mut self, device: FitDeviceInfo) {
        if self.closed || device.is_empty() {
            return;
        }
        if self.connected_devices.last() == Some(&device) {
            return;
        }
        self.connected_devices.push(device.clone());
        if self.started {
            self.enqueue_device_info_wal(&device);
        }
    }

    fn enqueue_device_info_wal(&mut self, device: &FitDeviceInfo) {
        if let Ok(dev_val) = serde_json::to_value(device) {
            let mut payload = Map::new();
            payload.insert("v".to_string(), Value::from(1));
            payload.insert("t".to_string(), Value::from("device_info"));
            payload.insert("device".to_string(), dev_val);
            self.wal_queue.enqueue(payload);
        }
    }

    /// Capture at most one 1 Hz sample per integer second while running.
    pub fn on_running_tick(&mut self, mono: f64, telemetry: &FitTelemetryInput) {
        if !self.started || !self.running || self.closed {
            return;
        }
        let Some(sec) = self.unix_at(mono) else {
            return;
        };
        if self.last_record_unix.is_some_and(|last| sec <= last) {
            return;
        }
        let ms = self.sample_ms(mono);
        self.sample_record(sec, telemetry, ms);
    }

    /// Record a segment / distance lap boundary gate while running.
    pub fn on_lap_boundary(&mut self, boundary: FitLapBoundary) -> Result<(), CycleKitCoreError> {
        if !self.running || self.closed {
            return Ok(());
        }
        boundary.validate()?;
        self.lap_boundaries.push(boundary);

        let mut payload = Map::new();
        payload.insert("v".to_string(), Value::from(1));
        payload.insert("type".to_string(), Value::from("lap_boundary"));
        payload.insert("ts_ms".to_string(), Value::from(boundary.timestamp_ms));
        payload.insert(
            "trigger".to_string(),
            Value::from(boundary.trigger.as_str()),
        );
        if let Some(v) = boundary.distance_m {
            payload.insert("distance_m".to_string(), Value::from(v));
        }
        if let Some(v) = boundary.altitude_m {
            payload.insert("altitude_m".to_string(), Value::from(v));
        }
        if let Some(v) = boundary.avg_power_watts {
            payload.insert("avg_power_watts".to_string(), Value::from(v));
        }
        if let Some(v) = boundary.max_power_watts {
            payload.insert("max_power_watts".to_string(), Value::from(v));
        }
        self.wal_queue.enqueue(payload);
        Ok(())
    }

    /// Record confirmed timer `stop` and halt 1 Hz sampling.
    pub fn on_pause_confirmed(&mut self, mono: f64, telemetry: &FitTelemetryInput) {
        if !self.started || !self.running || self.closed {
            return;
        }
        let Some(sec) = self.unix_at(mono) else {
            return;
        };
        let ms = self.sample_ms(mono);
        if self.last_record_unix.is_none_or(|last| sec > last) {
            self.sample_record(sec, telemetry, ms);
        }
        self.record_event(sec, FitTimerEventKind::Stop, ms);
        self.running = false;
        self.state = FitRecorderState::Paused;
    }

    /// Record confirmed timer `start` and resume 1 Hz sampling.
    pub fn on_resume_confirmed(&mut self, mono: f64, telemetry: &FitTelemetryInput) {
        if !self.started || self.running || self.closed {
            return;
        }
        let Some(sec) = self.unix_at(mono) else {
            return;
        };
        let ms = self.sample_ms(mono);
        self.record_event(sec, FitTimerEventKind::Start, ms);
        self.running = true;
        self.state = FitRecorderState::Recording;
        if self.last_record_unix.is_none_or(|last| sec > last) {
            self.sample_record(sec, telemetry, ms);
        }
    }

    /// Seal the in-memory timeline without performing blocking I/O.
    pub fn on_end(&mut self, mono: f64, end_reason: &str, telemetry: &FitTelemetryInput) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.end_reason = Some(end_reason.to_string());
        if !self.started {
            self.state = FitRecorderState::Incomplete;
            self.outcome = Some(FitFinalizeOutcome {
                status: FitFinalizeStatus::Incomplete,
                activity_id: self.activity_id.clone(),
                owner_scope: self.owner_scope.clone(),
                sha256: None,
                size_bytes: None,
                record_count: 0,
                total_elapsed_seconds: 0,
                total_timer_seconds: 0,
                incomplete_reason: Some("not_started".to_string()),
                error_code: None,
                error_message: None,
            });
            return;
        }

        let Some(mut end_unix) = self.unix_at(mono) else {
            return;
        };
        let mut ms = self.sample_ms(mono);
        if let Some(last_rec) = self.last_record_unix
            && end_unix < last_rec
        {
            end_unix = last_rec;
            if let Some(ms_val) = ms
                && ms_val.div_euclid(1000) != end_unix
            {
                ms = Some(end_unix.saturating_mul(1000));
            }
        } else if let Some(ms_val) = ms
            && ms_val.div_euclid(1000) != end_unix
        {
            ms = Some(end_unix.saturating_mul(1000));
        }
        if self.running {
            if self.last_record_unix.is_none_or(|last| end_unix > last) {
                self.sample_record(end_unix, telemetry, ms);
            }
            self.record_event(end_unix, FitTimerEventKind::Stop, ms);
            self.running = false;
        }
        self.end_unix = Some(end_unix);
        self.end_ms = ms;

        let mut end_payload = Map::new();
        end_payload.insert("v".to_string(), Value::from(1));
        end_payload.insert("t".to_string(), Value::from("end"));
        end_payload.insert("ts".to_string(), Value::from(end_unix));
        end_payload.insert("reason".to_string(), Value::from(end_reason));
        if let Some(end_ms_val) = self.end_ms {
            end_payload.insert("ts_ms".to_string(), Value::from(end_ms_val));
            if let Some(vr) = telemetry.virtual_record {
                let dist = sanitize_non_negative(vr.distance_m);
                let alt = vr.altitude_m.filter(|v| v.is_finite());
                if dist.is_some() || alt.is_some() {
                    if let Some(d) = dist {
                        end_payload.insert("distance_m".to_string(), Value::from(d));
                    }
                    if let Some(a) = alt {
                        end_payload.insert("altitude_m".to_string(), Value::from(a));
                    }
                    if let Ok(boundary) = FitLapBoundary::new(
                        end_ms_val,
                        FitLapTrigger::Distance,
                        dist,
                        alt,
                        None,
                        None,
                    ) {
                        self.lap_boundaries.push(boundary);
                    }
                }
            }
        }
        self.wal_queue.enqueue(end_payload);
    }

    /// Returns `true` when pending WAL lines are due for a batched `fsync` (every 5s by default).
    pub fn should_flush_wal(&self, mono: f64) -> bool {
        if self.closed || self.wal_path().is_none() || self.wal_queue.is_empty() {
            return false;
        }
        match self.last_flush_mono {
            None => true,
            Some(prev) => (mono - prev) >= self.flush_interval_seconds,
        }
    }

    /// Batch-write pending WAL lines and `fsync`, updating `last_flush_mono` when successful.
    pub fn flush_wal_at(&mut self, mono: f64, now_iso: &str) -> bool {
        let ok = self.flush_wal(now_iso);
        if ok {
            self.last_flush_mono = Some(mono);
        }
        ok
    }

    /// Batch-write pending WAL lines from committed offset and `fsync` synchronously.
    pub fn flush_wal(&mut self, now_iso: &str) -> bool {
        self.flush_wal_with_sync(now_iso, |file| file.sync_all())
    }

    pub(crate) fn flush_wal_with_sync<F>(&mut self, now_iso: &str, sync_fn: F) -> bool
    where
        F: FnMut(&std::fs::File) -> io::Result<()>,
    {
        let Some(wal_path) = self.wal_path() else {
            return true;
        };
        if self.wal_queue.is_empty() {
            return true;
        }
        match self.wal_queue.flush_to_file_with_sync(&wal_path, sync_fn) {
            Ok(res) => {
                if res.written_count > 0 {
                    self.wal_status = FitWalStatus::Healthy;
                    self.wal_error = None;
                    self.last_persisted_at = Some(now_iso.to_string());
                    if let Some(ts) = res.last_record_ts {
                        self.last_persisted_record_ts = Some(ts);
                    }
                }
                true
            }
            Err(err) => {
                self.wal_status = FitWalStatus::WriteFailed;
                self.wal_error = Some(FitWalError {
                    code: "FIT_WAL_WRITE_FAILED".to_string(),
                    message: err.to_string(),
                });
                false
            }
        }
    }

    /// Encode FIT, verify read-back + SHA-256, atomically write `.fit` + `.fit.ready`, then clean WAL.
    pub fn finalize(&mut self, now_iso: &str) -> FitFinalizeOutcome {
        self.finalize_with_dir_sync(now_iso, fsync_dir)
    }

    pub(crate) fn finalize_with_dir_sync<F>(
        &mut self,
        now_iso: &str,
        mut dir_sync_fn: F,
    ) -> FitFinalizeOutcome
    where
        F: FnMut(&Path) -> io::Result<()>,
    {
        if !self.started {
            if self.outcome.is_none() {
                self.state = FitRecorderState::Incomplete;
                self.outcome = Some(FitFinalizeOutcome {
                    status: FitFinalizeStatus::Incomplete,
                    activity_id: self.activity_id.clone(),
                    owner_scope: self.owner_scope.clone(),
                    sha256: None,
                    size_bytes: None,
                    record_count: 0,
                    total_elapsed_seconds: 0,
                    total_timer_seconds: 0,
                    incomplete_reason: Some("not_started".to_string()),
                    error_code: None,
                    error_message: None,
                });
            }
            return self.outcome.clone().unwrap_or_else(|| FitFinalizeOutcome {
                status: FitFinalizeStatus::Incomplete,
                activity_id: self.activity_id.clone(),
                owner_scope: self.owner_scope.clone(),
                sha256: None,
                size_bytes: None,
                record_count: 0,
                total_elapsed_seconds: 0,
                total_timer_seconds: 0,
                incomplete_reason: Some("not_started".to_string()),
                error_code: None,
                error_message: None,
            });
        }

        // Best-effort WAL flush before finalization; if WAL disk fails we still attempt final .fit.
        let _ = self.flush_wal(now_iso);

        let end_unix = self
            .end_unix
            .or(self.last_record_unix)
            .or(self.last_event_unix)
            .or(self.anchor_utc)
            .unwrap_or(0);

        let mut input = FitActivityInput::with_defaults(
            self.timer_events.clone(),
            self.records.clone(),
            end_unix,
            self.serial_number,
        );
        input.utc_offset_seconds = self.utc_offset_seconds;
        input.sub_sport = self.sub_sport;
        input.lap_boundaries = self.lap_boundaries.clone();
        input.ended_at_ms = self.end_ms;
        input.connected_devices = self.connected_devices.clone();
        input.hrv_rr_ms = self.hrv_rr_ms.clone();
        input.threshold_power_watts = self.threshold_power_watts;
        input.extended_cycling_summary = self.extended_cycling_summary;

        let encoded = match encode_activity_fit(&input) {
            Ok(enc) => enc,
            Err(err) => {
                let reason = match &err {
                    CycleKitCoreError::FitEncoding { message } => message.clone(),
                    other => other.to_string(),
                };
                let outcome = if is_benign_incomplete_error(&reason) {
                    self.wal_queue.mark_disposed();
                    if let Some(wal_path) = self.wal_path()
                        && wal_path.exists()
                    {
                        let _ = std::fs::remove_file(&wal_path);
                        if let Some(parent) = wal_path.parent() {
                            let _ = dir_sync_fn(parent);
                        }
                    }
                    FitFinalizeOutcome {
                        status: FitFinalizeStatus::Incomplete,
                        activity_id: self.activity_id.clone(),
                        owner_scope: self.owner_scope.clone(),
                        sha256: None,
                        size_bytes: None,
                        record_count: 0,
                        total_elapsed_seconds: 0,
                        total_timer_seconds: 0,
                        incomplete_reason: Some(reason),
                        error_code: None,
                        error_message: None,
                    }
                } else {
                    FitFinalizeOutcome {
                        status: FitFinalizeStatus::Failed,
                        activity_id: self.activity_id.clone(),
                        owner_scope: self.owner_scope.clone(),
                        sha256: None,
                        size_bytes: None,
                        record_count: 0,
                        total_elapsed_seconds: 0,
                        total_timer_seconds: 0,
                        incomplete_reason: None,
                        error_code: Some("FIT_FINALIZE_FAILED".to_string()),
                        error_message: Some(reason),
                    }
                };
                self.apply_outcome(outcome.clone());
                return outcome;
            }
        };

        let Some(target_dir) = self.target_dir() else {
            let outcome = match verify_fit_binary(&encoded.data) {
                Ok(verified) => FitFinalizeOutcome {
                    status: FitFinalizeStatus::Ready,
                    activity_id: self.activity_id.clone(),
                    owner_scope: self.owner_scope.clone(),
                    sha256: Some(verified.sha256),
                    size_bytes: Some(verified.size_bytes),
                    record_count: encoded.record_count,
                    total_elapsed_seconds: encoded.total_elapsed_seconds,
                    total_timer_seconds: encoded.total_timer_seconds,
                    incomplete_reason: None,
                    error_code: None,
                    error_message: None,
                },
                Err(err) => FitFinalizeOutcome {
                    status: FitFinalizeStatus::Failed,
                    activity_id: self.activity_id.clone(),
                    owner_scope: self.owner_scope.clone(),
                    sha256: None,
                    size_bytes: None,
                    record_count: 0,
                    total_elapsed_seconds: 0,
                    total_timer_seconds: 0,
                    incomplete_reason: None,
                    error_code: Some("FIT_FINALIZE_FAILED".to_string()),
                    error_message: Some(err.to_string()),
                },
            };
            self.apply_outcome(outcome.clone());
            return outcome;
        };

        let verified = match write_verified_fit_atomic_with_dir_sync(
            &target_dir,
            &self.owner_scope,
            &self.activity_id,
            &encoded.data,
            &encoded.sha256,
            &mut dir_sync_fn,
        ) {
            Ok((_final_path, info)) => info,
            Err(err) => {
                let outcome = FitFinalizeOutcome {
                    status: FitFinalizeStatus::Failed,
                    activity_id: self.activity_id.clone(),
                    owner_scope: self.owner_scope.clone(),
                    sha256: None,
                    size_bytes: None,
                    record_count: 0,
                    total_elapsed_seconds: 0,
                    total_timer_seconds: 0,
                    incomplete_reason: None,
                    error_code: Some("FIT_FINALIZE_FAILED".to_string()),
                    error_message: Some(err.to_string()),
                };
                self.apply_outcome(outcome.clone());
                return outcome;
            }
        };

        if let Some(wal_path) = self.wal_path()
            && wal_path.exists()
        {
            match std::fs::remove_file(&wal_path) {
                Ok(()) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => {
                    if let Some(marker) = self.ready_marker_path() {
                        let _ = std::fs::remove_file(marker);
                    }
                    let outcome = FitFinalizeOutcome {
                        status: FitFinalizeStatus::Failed,
                        activity_id: self.activity_id.clone(),
                        owner_scope: self.owner_scope.clone(),
                        sha256: None,
                        size_bytes: None,
                        record_count: 0,
                        total_elapsed_seconds: 0,
                        total_timer_seconds: 0,
                        incomplete_reason: None,
                        error_code: Some("FIT_FINALIZE_FAILED".to_string()),
                        error_message: Some(err.to_string()),
                    };
                    self.apply_outcome(outcome.clone());
                    return outcome;
                }
            }
            let _ = dir_sync_fn(&target_dir);
        }
        self.wal_queue.mark_disposed();

        let outcome = FitFinalizeOutcome {
            status: FitFinalizeStatus::Ready,
            activity_id: self.activity_id.clone(),
            owner_scope: self.owner_scope.clone(),
            sha256: Some(verified.sha256),
            size_bytes: Some(verified.size_bytes),
            record_count: encoded.record_count,
            total_elapsed_seconds: encoded.total_elapsed_seconds,
            total_timer_seconds: encoded.total_timer_seconds,
            incomplete_reason: None,
            error_code: None,
            error_message: None,
        };
        self.apply_outcome(outcome.clone());
        outcome
    }

    pub fn snapshot(&self) -> FitRecorderSnapshot {
        FitRecorderSnapshot {
            activity_id: self.activity_id.clone(),
            owner_scope: self.owner_scope.clone(),
            state: self.state,
            wal_status: self.wal_status,
            last_persisted_at: self.last_persisted_at.clone(),
            last_persisted_record_ts: self.last_persisted_record_ts,
            pending_wal_lines: self.wal_queue.pending_count() as u32,
            wal_error: self.wal_error.clone(),
            record_count: self.records.len() as u32,
            fit_available: self
                .outcome
                .as_ref()
                .is_some_and(|o| o.status == FitFinalizeStatus::Ready),
            sha256: self.outcome.as_ref().and_then(|o| o.sha256.clone()),
            size_bytes: self.outcome.as_ref().and_then(|o| o.size_bytes),
            incomplete_reason: self
                .outcome
                .as_ref()
                .and_then(|o| o.incomplete_reason.clone()),
            error_code: self.outcome.as_ref().and_then(|o| o.error_code.clone()),
            error_message: self.outcome.as_ref().and_then(|o| o.error_message.clone()),
        }
    }

    fn apply_outcome(&mut self, outcome: FitFinalizeOutcome) {
        self.state = match outcome.status {
            FitFinalizeStatus::Ready => FitRecorderState::Finalized,
            FitFinalizeStatus::Incomplete => FitRecorderState::Incomplete,
            FitFinalizeStatus::Failed => FitRecorderState::Failed,
        };
        self.outcome = Some(outcome);
    }

    fn record_event(&mut self, unix_sec: i64, kind: FitTimerEventKind, ms: Option<i64>) {
        let ev = FitTimerEvent {
            timestamp: unix_sec,
            kind,
            timestamp_ms: ms,
        };
        self.timer_events.push(ev);
        self.last_event_unix = Some(unix_sec);

        let mut payload = Map::new();
        payload.insert("v".to_string(), Value::from(1));
        payload.insert("t".to_string(), Value::from("event"));
        payload.insert("ts".to_string(), Value::from(unix_sec));
        payload.insert("kind".to_string(), Value::from(kind.as_str()));
        if let Some(ms_val) = ms {
            payload.insert("ts_ms".to_string(), Value::from(ms_val));
        }
        self.wal_queue.enqueue(payload);
    }

    fn sample_record(&mut self, unix_sec: i64, telemetry: &FitTelemetryInput, ms: Option<i64>) {
        let is_segment = self.segment_metadata.is_some();
        let vr = if is_segment {
            telemetry.virtual_record.unwrap_or_default()
        } else {
            FitVirtualRecord::default()
        };

        let sample = FitRecordSample {
            timestamp: unix_sec,
            power_watts: sanitize_non_negative(telemetry.power_watts),
            cadence_rpm: sanitize_non_negative(telemetry.cadence_rpm),
            heart_rate_bpm: sanitize_non_negative(telemetry.heart_rate_bpm),
            speed_kmh: if is_segment {
                sanitize_non_negative(vr.speed_kmh)
            } else {
                sanitize_non_negative(telemetry.speed_kmh)
            },
            distance_m: if is_segment {
                sanitize_non_negative(vr.distance_m)
            } else {
                None
            },
            altitude_m: if is_segment {
                vr.altitude_m.filter(|v| v.is_finite())
            } else {
                None
            },
            grade_pct: if is_segment {
                vr.grade_pct.filter(|v| v.is_finite())
            } else {
                None
            },
            position_lat_deg: if is_segment {
                vr.position_lat_deg.filter(|v| v.is_finite())
            } else {
                None
            },
            position_long_deg: if is_segment {
                vr.position_long_deg.filter(|v| v.is_finite())
            } else {
                None
            },
            timestamp_ms: ms,
            resistance: telemetry.resistance.filter(|&r| r < INVALID_UINT8),
            calories_kcal: telemetry.calories_kcal.filter(|&c| c < INVALID_UINT16),
            left_right_balance_left_pct: telemetry
                .left_right_balance_left_pct
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v)),
            left_right_balance_known_ref: telemetry
                .left_right_balance_left_pct
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
                .and(telemetry.left_right_balance_known_ref),
            power2_watts: sanitize_non_negative(telemetry.power2_watts),
            target_power_watts: sanitize_non_negative(telemetry.target_power_watts),
            vertical_speed_mps: if is_segment {
                vr.vertical_speed_mps.filter(|v| v.is_finite())
            } else {
                telemetry
                    .virtual_record
                    .and_then(|v| v.vertical_speed_mps)
                    .filter(|v| v.is_finite())
            },
        };
        self.records.push(sample);
        self.last_record_unix = Some(unix_sec);

        let mut payload = Map::new();
        payload.insert("v".to_string(), Value::from(1));
        payload.insert("t".to_string(), Value::from("record"));
        payload.insert("ts".to_string(), Value::from(unix_sec));
        payload.insert("p".to_string(), opt_f64_json(sample.power_watts));
        payload.insert("c".to_string(), opt_f64_json(sample.cadence_rpm));
        payload.insert("hr".to_string(), opt_f64_json(sample.heart_rate_bpm));
        payload.insert("s".to_string(), opt_f64_json(sample.speed_kmh));
        if let Some(ms_val) = ms {
            payload.insert("ts_ms".to_string(), Value::from(ms_val));
            if let Some(v) = sample.distance_m {
                payload.insert("distance_m".to_string(), Value::from(v));
            }
            if let Some(v) = sample.altitude_m {
                payload.insert("altitude_m".to_string(), Value::from(v));
            }
            if let Some(v) = sample.grade_pct {
                payload.insert("grade_pct".to_string(), Value::from(v));
            }
            if let Some(v) = sample.position_lat_deg {
                payload.insert("position_lat_deg".to_string(), Value::from(v));
            }
            if let Some(v) = sample.position_long_deg {
                payload.insert("position_long_deg".to_string(), Value::from(v));
            }
        }
        if let Some(v) = sample.resistance {
            payload.insert("res".to_string(), Value::from(v));
        }
        if let Some(v) = sample.calories_kcal {
            payload.insert("cal".to_string(), Value::from(v));
        }
        if let Some(v) = sample.left_right_balance_left_pct {
            payload.insert("lrb".to_string(), Value::from(v));
            if let Some(known) = sample.left_right_balance_known_ref {
                payload.insert("lrb_ref".to_string(), Value::from(known));
            }
        }
        if let Some(v) = sample.power2_watts {
            payload.insert("p2".to_string(), Value::from(v));
        }
        if let Some(v) = sample.target_power_watts {
            payload.insert("tp".to_string(), Value::from(v));
        }
        if let Some(v) = sample.vertical_speed_mps {
            payload.insert("vs".to_string(), Value::from(v));
        }
        self.wal_queue.enqueue(payload);
    }
}

fn opt_f64_json(v: Option<f64>) -> Value {
    v.map(Value::from).unwrap_or(Value::Null)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FitRecoveryStatus {
    Recovered,
    AlreadyFinalized,
    Incomplete,
    Failed,
}

/// Startup recovery outcome record matching `fit_recording.py:recover_pending_recordings`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FitRecoveryRecord {
    pub status: FitRecoveryStatus,
    pub owner_scope: String,
    pub activity_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_elapsed_seconds: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_timer_seconds: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preserved_wal_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preserved_fit_path: Option<String>,
    pub workout: Option<Value>,
    pub setup: Option<Value>,
    pub created_at: Option<String>,
    pub truncated_tail_discarded: bool,
}

fn iter_owner_result_dirs(user_data_root: &Path) -> Vec<(String, PathBuf)> {
    let mut dirs = Vec::new();
    let guest_dir = user_data_root.join("guest").join("activity-results");
    if guest_dir.is_dir() {
        dirs.push(("guest".to_string(), guest_dir));
    }
    let users_root = user_data_root.join("users");
    if users_root.is_dir()
        && let Ok(read_dir) = std::fs::read_dir(&users_root)
    {
        let mut children: Vec<PathBuf> = read_dir
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .collect();
        children.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
        for child in children {
            if child.is_dir()
                && let Some(name) = child.file_name().and_then(|n| n.to_str())
                && is_lowercase_hex_64(name)
            {
                let results_dir = child.join("activity-results");
                if results_dir.is_dir() {
                    dirs.push((format!("user:{name}"), results_dir));
                }
            }
        }
    }
    dirs
}

/// Scan all `OwnerScope` directories for pending WALs and unconfirmed `.fit` files strictly in-scope.
///
/// Exact 1:1 parity with `fit_recording.py:recover_pending_recordings`.
pub fn recover_pending_recordings(user_data_root: Option<&Path>) -> Vec<FitRecoveryRecord> {
    recover_pending_recordings_with_dir_sync(user_data_root, fsync_dir)
}

pub(crate) fn recover_pending_recordings_with_dir_sync<F>(
    user_data_root: Option<&Path>,
    mut dir_sync_fn: F,
) -> Vec<FitRecoveryRecord>
where
    F: FnMut(&Path) -> io::Result<()>,
{
    let Some(root) = user_data_root else {
        return Vec::new();
    };
    if !root.is_dir() {
        return Vec::new();
    }
    let fallback_serial = load_or_create_instance_serial_number(Some(root));
    let mut results = Vec::new();

    for (owner_scope, results_dir) in iter_owner_result_dirs(root) {
        let Ok(read_dir) = std::fs::read_dir(&results_dir) else {
            continue;
        };
        let mut entries: Vec<PathBuf> = read_dir
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .collect();
        entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));

        // Clean orphan .fit.tmp / .fit.ready.tmp files (never touch finalized .fit or .fit.ready).
        for entry in &entries {
            if entry.is_file()
                && let Some(name) = entry.file_name().and_then(|n| n.to_str())
                && name.starts_with('.')
                && (name.ends_with(".fit.tmp") || name.ends_with(".fit.ready.tmp"))
            {
                let _ = std::fs::remove_file(entry);
            }
        }

        let mut handled_ids: HashSet<String> = HashSet::new();
        for entry in &entries {
            if !entry.is_file() {
                continue;
            }
            let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(activity_id) = name.strip_suffix(WAL_SUFFIX) else {
                continue;
            };
            if !is_valid_activity_id(activity_id) {
                continue;
            }
            handled_ids.insert(activity_id.to_string());
            results.push(recover_single_wal(
                &owner_scope,
                &results_dir,
                entry,
                activity_id,
                fallback_serial,
                &mut dir_sync_fn,
            ));
        }

        // Also confirm any .fit lacking a valid positive .fit.ready marker.
        for entry in &entries {
            if !entry.is_file() {
                continue;
            }
            let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(activity_id) = name.strip_suffix(".fit") else {
                continue;
            };
            if !is_valid_activity_id(activity_id) || handled_ids.contains(activity_id) {
                continue;
            }
            if let Some(confirmed) = confirm_unmarked_fit(
                &owner_scope,
                &results_dir,
                entry,
                activity_id,
                &mut dir_sync_fn,
            ) {
                results.push(confirmed);
            }
        }
    }

    results
}

fn recover_single_wal<F>(
    owner_scope: &str,
    results_dir: &Path,
    wal_path: &Path,
    activity_id: &str,
    fallback_serial: u32,
    dir_sync_fn: &mut F,
) -> FitRecoveryRecord
where
    F: FnMut(&Path) -> io::Result<()>,
{
    let fit_path = results_dir.join(format!("{activity_id}.fit"));
    let (raw_text, wal_read_error) = match std::fs::read(wal_path) {
        Ok(bytes) => (String::from_utf8_lossy(&bytes).into_owned(), None),
        Err(err) => (String::new(), Some(err)),
    };
    let parsed = parse_wal_lines(&raw_text);
    let header = parsed.header.as_ref();
    let workout = header
        .and_then(|h| h.get("workout"))
        .filter(|v| v.is_object())
        .cloned();
    let setup = header
        .and_then(|h| h.get("setup"))
        .filter(|v| v.is_object())
        .cloned();
    let created_at = header
        .and_then(|h| h.get("created_at"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let truncated_tail = parsed.truncated_tail;

    let make_failed_unrecoverable = |message: String| -> FitRecoveryRecord {
        let preserved = quarantine_unrecoverable_wal(wal_path, results_dir);
        FitRecoveryRecord {
            status: FitRecoveryStatus::Failed,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: None,
            error_code: Some("WAL_UNRECOVERABLE".to_string()),
            error_message: Some(message),
            preserved_wal_path: Some(preserved.to_string_lossy().into_owned()),
            preserved_fit_path: None,
            workout: workout.clone(),
            setup: setup.clone(),
            created_at: created_at.clone(),
            truncated_tail_discarded: truncated_tail,
        }
    };

    // 1. If a valid finalized .fit already exists, verify dir sync & .fit.ready BEFORE cleaning stale WAL.
    if fit_path.is_file()
        && let Ok(bytes) = std::fs::read(&fit_path)
        && let Ok(verified) = verify_fit_binary(&bytes)
    {
        let sync_res = (|| -> io::Result<()> {
            dir_sync_fn(results_dir)?;
            if !has_valid_fit_ready_marker(
                results_dir,
                owner_scope,
                activity_id,
                Some(verified.size_bytes),
                Some(&verified.sha256),
            ) {
                write_fit_ready_marker_with_dir_sync(
                    results_dir,
                    owner_scope,
                    activity_id,
                    &verified.sha256,
                    verified.size_bytes,
                    &mut *dir_sync_fn,
                )?;
            }
            Ok(())
        })();
        if let Err(err) = sync_res {
            return FitRecoveryRecord {
                status: FitRecoveryStatus::Failed,
                owner_scope: owner_scope.to_string(),
                activity_id: activity_id.to_string(),
                sha256: None,
                size_bytes: None,
                record_count: None,
                started_at: None,
                ended_at: None,
                total_elapsed_seconds: None,
                total_timer_seconds: None,
                end_reason: None,
                reason: None,
                error_code: Some("FIT_RECOVERY_SYNC_FAILED".to_string()),
                error_message: Some(err.to_string()),
                preserved_wal_path: None,
                preserved_fit_path: None,
                workout,
                setup,
                created_at,
                truncated_tail_discarded: truncated_tail,
            };
        }
        match std::fs::remove_file(wal_path) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => {
                return FitRecoveryRecord {
                    status: FitRecoveryStatus::Failed,
                    owner_scope: owner_scope.to_string(),
                    activity_id: activity_id.to_string(),
                    sha256: None,
                    size_bytes: None,
                    record_count: None,
                    started_at: None,
                    ended_at: None,
                    total_elapsed_seconds: None,
                    total_timer_seconds: None,
                    end_reason: None,
                    reason: None,
                    error_code: Some("FIT_RECOVERY_SYNC_FAILED".to_string()),
                    error_message: Some(err.to_string()),
                    preserved_wal_path: None,
                    preserved_fit_path: None,
                    workout,
                    setup,
                    created_at,
                    truncated_tail_discarded: truncated_tail,
                };
            }
        }
        let _ = dir_sync_fn(results_dir);
        return FitRecoveryRecord {
            status: FitRecoveryStatus::AlreadyFinalized,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: Some(verified.sha256),
            size_bytes: Some(verified.size_bytes),
            record_count: Some(verified.record_count),
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: None,
            error_code: None,
            error_message: None,
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout,
            setup,
            created_at,
            truncated_tail_discarded: truncated_tail,
        };
    }

    if let Some(err) = wal_read_error {
        return FitRecoveryRecord {
            status: FitRecoveryStatus::Failed,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: None,
            error_code: Some("WAL_UNRECOVERABLE".to_string()),
            error_message: Some(err.to_string()),
            preserved_wal_path: Some(wal_path.to_string_lossy().into_owned()),
            preserved_fit_path: None,
            workout: None,
            setup: None,
            created_at: None,
            truncated_tail_discarded: false,
        };
    }

    // 2. Enforce strict OwnerScope isolation: header must exist and match directory scope & UUID.
    let Some(header_map) = header else {
        if parsed.has_non_empty_content {
            return make_failed_unrecoverable(
                "WAL contains non-empty data with missing or corrupt header".to_string(),
            );
        }
        let _ = std::fs::remove_file(wal_path);
        let _ = dir_sync_fn(results_dir);
        return FitRecoveryRecord {
            status: FitRecoveryStatus::Incomplete,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: Some("missing_wal_header".to_string()),
            error_code: None,
            error_message: None,
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout: None,
            setup: None,
            created_at: None,
            truncated_tail_discarded: truncated_tail,
        };
    };

    let header_scope = header_map.get("owner_scope").and_then(Value::as_str);
    let header_activity_id = header_map.get("activity_id").and_then(Value::as_str);
    if header_scope != Some(owner_scope) || header_activity_id != Some(activity_id) {
        return FitRecoveryRecord {
            status: FitRecoveryStatus::Failed,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: None,
            error_code: Some("WAL_SCOPE_MISMATCH".to_string()),
            error_message: Some(
                "WAL header owner_scope/activity_id does not match directory".to_string(),
            ),
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout,
            setup,
            created_at,
            truncated_tail_discarded: truncated_tail,
        };
    }

    if parsed.events.is_empty() {
        if parsed.corrupt_interior || !parsed.records.is_empty() {
            return make_failed_unrecoverable(
                "WAL contains corrupt interior lines or telemetry records with no timer events"
                    .to_string(),
            );
        }
        let _ = std::fs::remove_file(wal_path);
        let _ = dir_sync_fn(results_dir);
        return FitRecoveryRecord {
            status: FitRecoveryStatus::Incomplete,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: Some("no_confirmed_start".to_string()),
            error_code: None,
            error_message: None,
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout,
            setup,
            created_at,
            truncated_tail_discarded: truncated_tail,
        };
    }

    // 3. Restore exact timing from persisted events.
    let last_event = parsed.events[parsed.events.len() - 1];
    let last_event_ms = last_event.exact_timestamp_ms();
    let persisted_end_ms = parsed.end_ms.or_else(|| parsed.end_ts.map(|ts| ts * 1000));
    let closure_ms = if let Some(p_end) = persisted_end_ms
        && p_end >= last_event_ms
    {
        p_end
    } else if last_event.kind == FitTimerEventKind::Stop {
        last_event_ms
    } else {
        let last_rec_ms = parsed
            .records
            .last()
            .map_or(0, FitRecordSample::exact_timestamp_ms);
        let last_gate_ms = parsed
            .boundaries
            .iter()
            .map(|b| b.timestamp_ms)
            .max()
            .unwrap_or(0);
        last_event_ms.max(last_rec_ms).max(last_gate_ms)
    };
    let closure_ts = closure_ms.div_euclid(1000);

    let ms_events: Vec<FitTimerEvent> = parsed
        .events
        .iter()
        .map(|ev| FitTimerEvent {
            timestamp: ev.exact_timestamp_ms(),
            kind: ev.kind,
            timestamp_ms: None,
        })
        .collect();
    let merged_intervals = match normalize_timer_intervals(&ms_events, closure_ms) {
        Ok((intervals, _collapsed)) => intervals,
        Err(err) => {
            let msg = match err {
                CycleKitCoreError::FitEncoding { message } => message,
                other => other.to_string(),
            };
            return make_failed_unrecoverable(msg);
        }
    };

    let valid_records: Vec<FitRecordSample> = parsed
        .records
        .iter()
        .copied()
        .filter(|sample| {
            let s_ms = sample.exact_timestamp_ms();
            merged_intervals
                .iter()
                .any(|iv| s_ms >= iv.start && s_ms <= iv.stop)
        })
        .collect();

    if merged_intervals.is_empty() || valid_records.is_empty() {
        if parsed.corrupt_interior {
            return make_failed_unrecoverable(
                "WAL contains corrupt interior lines and could not recover running intervals"
                    .to_string(),
            );
        }
        let reason = if merged_intervals.is_empty() {
            "activity has zero positive running duration"
        } else {
            "activity must contain at least one running record"
        };
        let _ = std::fs::remove_file(wal_path);
        let _ = dir_sync_fn(results_dir);
        return FitRecoveryRecord {
            status: FitRecoveryStatus::Incomplete,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: Some(reason.to_string()),
            error_code: None,
            error_message: None,
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout,
            setup,
            created_at,
            truncated_tail_discarded: truncated_tail,
        };
    }

    let serial_number = header_map
        .get("serial_number")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .filter(|&v| v >= 1)
        .unwrap_or(fallback_serial);
    let utc_offset_seconds = header_map
        .get("utc_offset_seconds")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok())
        .filter(|v| (-43_200..=50_400).contains(v))
        .unwrap_or(0);
    let sub_sport = header_map
        .get("sub_sport")
        .and_then(Value::as_str)
        .and_then(|s| sub_sport_from_str(s).ok())
        .unwrap_or(SUB_SPORT_INDOOR_CYCLING);

    let fit_extensions = header_map
        .get("fit_extensions")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let threshold_power_watts = header_map
        .get("threshold_power_watts")
        .and_then(Value::as_u64)
        .and_then(|v| u16::try_from(v).ok())
        .filter(|&v| v < INVALID_UINT16)
        .or_else(|| {
            fit_extensions
                .then(|| {
                    setup
                        .as_ref()
                        .and_then(|s| s.get("baselineFtpWatts"))
                        .and_then(Value::as_u64)
                        .and_then(|v| u16::try_from(v).ok())
                        .filter(|&v| v < INVALID_UINT16)
                })
                .flatten()
        });

    let mut input =
        FitActivityInput::with_defaults(parsed.events, valid_records, closure_ts, serial_number);
    input.ended_at_ms = Some(closure_ms);
    input.lap_boundaries = parsed.boundaries;
    input.sub_sport = sub_sport;
    input.utc_offset_seconds = utc_offset_seconds;
    input.connected_devices = parsed.connected_devices;
    input.hrv_rr_ms = parsed.hrv_rr_ms;
    input.threshold_power_watts = threshold_power_watts;
    input.extended_cycling_summary = fit_extensions;

    let encoded = match encode_activity_fit(&input) {
        Ok(enc) => enc,
        Err(err) => {
            let reason = match err {
                CycleKitCoreError::FitEncoding { message } => message,
                other => other.to_string(),
            };
            if is_benign_incomplete_error(&reason) && !parsed.corrupt_interior {
                let _ = std::fs::remove_file(wal_path);
                let _ = dir_sync_fn(results_dir);
                return FitRecoveryRecord {
                    status: FitRecoveryStatus::Incomplete,
                    owner_scope: owner_scope.to_string(),
                    activity_id: activity_id.to_string(),
                    sha256: None,
                    size_bytes: None,
                    record_count: None,
                    started_at: None,
                    ended_at: None,
                    total_elapsed_seconds: None,
                    total_timer_seconds: None,
                    end_reason: None,
                    reason: Some(reason),
                    error_code: None,
                    error_message: None,
                    preserved_wal_path: None,
                    preserved_fit_path: None,
                    workout,
                    setup,
                    created_at,
                    truncated_tail_discarded: truncated_tail,
                };
            }
            return make_failed_unrecoverable(reason);
        }
    };

    let verified = match write_verified_fit_atomic_with_dir_sync(
        results_dir,
        owner_scope,
        activity_id,
        &encoded.data,
        &encoded.sha256,
        &mut *dir_sync_fn,
    ) {
        Ok((_path, info)) => info,
        Err(err) => {
            return FitRecoveryRecord {
                status: FitRecoveryStatus::Failed,
                owner_scope: owner_scope.to_string(),
                activity_id: activity_id.to_string(),
                sha256: None,
                size_bytes: None,
                record_count: None,
                started_at: None,
                ended_at: None,
                total_elapsed_seconds: None,
                total_timer_seconds: None,
                end_reason: None,
                reason: None,
                error_code: Some("FIT_RECOVERY_WRITE_FAILED".to_string()),
                error_message: Some(err.to_string()),
                preserved_wal_path: None,
                preserved_fit_path: None,
                workout,
                setup,
                created_at,
                truncated_tail_discarded: truncated_tail,
            };
        }
    };

    match std::fs::remove_file(wal_path) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => {
            return FitRecoveryRecord {
                status: FitRecoveryStatus::Failed,
                owner_scope: owner_scope.to_string(),
                activity_id: activity_id.to_string(),
                sha256: None,
                size_bytes: None,
                record_count: None,
                started_at: None,
                ended_at: None,
                total_elapsed_seconds: None,
                total_timer_seconds: None,
                end_reason: None,
                reason: None,
                error_code: Some("FIT_RECOVERY_SYNC_FAILED".to_string()),
                error_message: Some(err.to_string()),
                preserved_wal_path: None,
                preserved_fit_path: None,
                workout,
                setup,
                created_at,
                truncated_tail_discarded: truncated_tail,
            };
        }
    }
    let _ = dir_sync_fn(results_dir);

    let started_at = unix_to_fit_timestamp(encoded.start_unix)
        .and_then(fit_timestamp_to_iso)
        .ok();
    let ended_at = unix_to_fit_timestamp(encoded.end_unix)
        .and_then(fit_timestamp_to_iso)
        .ok();

    FitRecoveryRecord {
        status: FitRecoveryStatus::Recovered,
        owner_scope: owner_scope.to_string(),
        activity_id: activity_id.to_string(),
        sha256: Some(verified.sha256),
        size_bytes: Some(verified.size_bytes),
        record_count: Some(encoded.record_count),
        started_at,
        ended_at,
        total_elapsed_seconds: Some(encoded.total_elapsed_seconds),
        total_timer_seconds: Some(encoded.total_timer_seconds),
        end_reason: Some(
            parsed
                .end_reason
                .unwrap_or_else(|| "recovered_from_wal".to_string()),
        ),
        reason: None,
        error_code: None,
        error_message: None,
        preserved_wal_path: None,
        preserved_fit_path: None,
        workout,
        setup,
        created_at,
        truncated_tail_discarded: truncated_tail,
    }
}

fn confirm_unmarked_fit<F>(
    owner_scope: &str,
    results_dir: &Path,
    fit_path: &Path,
    activity_id: &str,
    dir_sync_fn: &mut F,
) -> Option<FitRecoveryRecord>
where
    F: FnMut(&Path) -> io::Result<()>,
{
    let fit_size = std::fs::metadata(fit_path).ok()?.len();
    if fit_size > 0
        && has_valid_fit_ready_marker(results_dir, owner_scope, activity_id, Some(fit_size), None)
    {
        return None;
    }

    let verified = match std::fs::read(fit_path)
        .map_err(|err| CycleKitCoreError::Io {
            message: err.to_string(),
        })
        .and_then(|bytes| verify_fit_binary(&bytes))
    {
        Ok(v) => v,
        Err(err) => {
            return Some(FitRecoveryRecord {
                status: FitRecoveryStatus::Failed,
                owner_scope: owner_scope.to_string(),
                activity_id: activity_id.to_string(),
                sha256: None,
                size_bytes: None,
                record_count: None,
                started_at: None,
                ended_at: None,
                total_elapsed_seconds: None,
                total_timer_seconds: None,
                end_reason: None,
                reason: None,
                error_code: Some("FIT_UNRECOVERABLE".to_string()),
                error_message: Some(err.to_string()),
                preserved_wal_path: None,
                preserved_fit_path: Some(fit_path.to_string_lossy().into_owned()),
                workout: None,
                setup: None,
                created_at: None,
                truncated_tail_discarded: false,
            });
        }
    };

    let sync_res = (|| -> io::Result<()> {
        dir_sync_fn(results_dir)?;
        write_fit_ready_marker_with_dir_sync(
            results_dir,
            owner_scope,
            activity_id,
            &verified.sha256,
            verified.size_bytes,
            &mut *dir_sync_fn,
        )?;
        Ok(())
    })();
    if let Err(err) = sync_res {
        return Some(FitRecoveryRecord {
            status: FitRecoveryStatus::Failed,
            owner_scope: owner_scope.to_string(),
            activity_id: activity_id.to_string(),
            sha256: None,
            size_bytes: None,
            record_count: None,
            started_at: None,
            ended_at: None,
            total_elapsed_seconds: None,
            total_timer_seconds: None,
            end_reason: None,
            reason: None,
            error_code: Some("FIT_RECOVERY_SYNC_FAILED".to_string()),
            error_message: Some(err.to_string()),
            preserved_wal_path: None,
            preserved_fit_path: None,
            workout: None,
            setup: None,
            created_at: None,
            truncated_tail_discarded: false,
        });
    }

    Some(FitRecoveryRecord {
        status: FitRecoveryStatus::AlreadyFinalized,
        owner_scope: owner_scope.to_string(),
        activity_id: activity_id.to_string(),
        sha256: Some(verified.sha256),
        size_bytes: Some(verified.size_bytes),
        record_count: Some(verified.record_count),
        started_at: None,
        ended_at: None,
        total_elapsed_seconds: None,
        total_timer_seconds: None,
        end_reason: None,
        reason: None,
        error_code: None,
        error_message: None,
        preserved_wal_path: None,
        preserved_fit_path: None,
        workout: None,
        setup: None,
        created_at: None,
        truncated_tail_discarded: false,
    })
}
