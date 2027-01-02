use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use chrono::{DateTime, FixedOffset, SecondsFormat, Utc};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize, Serializer};
use uuid::Uuid;

use crate::error::CycleKitCoreError;

/// Default virtual route identifier for workout mode (`domain.py:8`).
pub const ALPINE_LAKESIDE: &str = "alpine-lakeside";

/// Activity lifecycle states matching `apps/desktop/src/shared/contracts.ts:247`.
///
/// Absence of an active session is represented as `Option<ActivitySnapshot>` (`null` on wire),
/// never a synthetic `Idle` variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ActivityState {
    Created,
    WaitingForMotion,
    Running,
    Paused,
    Ending,
    Ended,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum SessionKind {
    Workout,
    SegmentSim,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlMode {
    Erg,
    FreeRide,
    Sim,
    Manual,
}

impl ControlMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Erg => "erg",
            Self::FreeRide => "free_ride",
            Self::Sim => "sim",
            Self::Manual => "manual",
        }
    }

    pub fn parse_case_insensitive(raw: &str) -> Result<Self, CycleKitCoreError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "erg" => Ok(Self::Erg),
            "free_ride" => Ok(Self::FreeRide),
            "sim" => Ok(Self::Sim),
            "manual" => Ok(Self::Manual),
            _ => Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid control mode: {raw}"),
            }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum CommandStatus {
    Requested,
    Confirmed,
    Rejected,
    TimedOut,
    Unsupported,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum CommandSettlementOutcome {
    Confirmed,
    Noop,
    Rejected,
    Stale,
    Cancelled,
    Error,
}

/// Command settlement payload matching `WorkerCommandSettlement` in `runtimeBridge.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CommandSettlement {
    pub request_id: String,
    pub outcome: CommandSettlementOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DeviceKind {
    Trainer,
    HeartRate,
    PowerMeter,
    CadenceSpeed,
}

impl DeviceKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Trainer => "trainer",
            Self::HeartRate => "heart_rate",
            Self::PowerMeter => "power_meter",
            Self::CadenceSpeed => "cadence_speed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DeviceProtocol {
    Ftms,
    Fec,
    HeartRate,
    Cps,
    Csc,
    AntPlus,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ConnectionState {
    #[default]
    Disconnected,
    Connecting,
    Connected,
    Disconnecting,
    Error,
}

impl ConnectionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Disconnected => "disconnected",
            Self::Connecting => "connecting",
            Self::Connected => "connected",
            Self::Disconnecting => "disconnecting",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ScanStatus {
    #[default]
    Idle,
    Scanning,
    Completed,
    Error,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum TargetShape {
    #[default]
    Steady,
    Ramp,
    None,
}

impl TargetShape {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Steady => "steady",
            Self::Ramp => "ramp",
            Self::None => "none",
        }
    }

    pub fn parse_case_insensitive(raw: &str) -> Result<Self, CycleKitCoreError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "steady" => Ok(Self::Steady),
            "ramp" => Ok(Self::Ramp),
            "none" => Ok(Self::None),
            _ => Err(CycleKitCoreError::InvalidInput {
                message: format!("invalid target shape: {raw}"),
            }),
        }
    }
}

/// Canonical telemetry metric keys matching `telemetry.py` and Phase 2A `raw_trainer_speed` isolation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum TelemetryMetric {
    Power,
    Cadence,
    HeartRate,
    Speed,
    RawTrainerSpeed,
}

impl TelemetryMetric {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Power => "power",
            Self::Cadence => "cadence",
            Self::HeartRate => "heart_rate",
            Self::Speed => "speed",
            Self::RawTrainerSpeed => "raw_trainer_speed",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, CycleKitCoreError> {
        match raw {
            "power" => Ok(Self::Power),
            "cadence" => Ok(Self::Cadence),
            "heart_rate" => Ok(Self::HeartRate),
            "speed" => Ok(Self::Speed),
            "raw_trainer_speed" => Ok(Self::RawTrainerSpeed),
            _ => Err(CycleKitCoreError::InvalidInput {
                message: format!("unknown metric: {raw}"),
            }),
        }
    }
}

/// Trainer supported target power range (FTMS `0x2AD8` or FE-C 0.25W / fractional increments).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct PowerRange {
    pub minimum: f64,
    pub maximum: f64,
    pub increment: f64,
}

impl Default for PowerRange {
    fn default() -> Self {
        Self {
            minimum: 0.0,
            maximum: 2000.0,
            increment: 1.0,
        }
    }
}

impl PowerRange {
    pub fn new(minimum: f64, maximum: f64, increment: f64) -> Self {
        Self {
            minimum,
            maximum,
            increment,
        }
    }

    pub fn is_valid(&self) -> bool {
        self.minimum.is_finite()
            && self.maximum.is_finite()
            && self.increment.is_finite()
            && self.increment > 0.0
            && self.minimum <= self.maximum
    }

    /// Parses a JSON power range object matching Python `targets.py` validation:
    /// rejects booleans, non-numbers, non-finite values, `increment <= 0`, and `minimum > maximum`.
    pub fn from_json_value(value: &serde_json::Value) -> Result<Self, CycleKitCoreError> {
        let obj = value.as_object().ok_or_else(target_increment_unsupported)?;
        let minimum = extract_finite_json_number(obj.get("minimum"))
            .ok_or_else(target_increment_unsupported)?;
        let maximum = extract_finite_json_number(obj.get("maximum"))
            .ok_or_else(target_increment_unsupported)?;
        let increment = extract_finite_json_number(obj.get("increment"))
            .ok_or_else(target_increment_unsupported)?;
        let range = Self {
            minimum,
            maximum,
            increment,
        };
        if !range.is_valid() {
            return Err(target_increment_unsupported());
        }
        Ok(range)
    }
}

fn target_increment_unsupported() -> CycleKitCoreError {
    CycleKitCoreError::Unsupported {
        code: "target_increment_unsupported".to_string(),
        message: "target_increment_unsupported".to_string(),
    }
}

/// Trainer supported resistance level range (FTMS `0x2AD6`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ResistanceRange {
    pub minimum: f64,
    pub maximum: f64,
    pub increment: f64,
}

impl Default for ResistanceRange {
    fn default() -> Self {
        Self {
            minimum: 0.0,
            maximum: 100.0,
            increment: 1.0,
        }
    }
}

fn serialize_sorted_string_map<S>(
    map: &HashMap<String, String>,
    serializer: S,
) -> Result<S::Ok, S::Error>
where
    S: Serializer,
{
    let ordered: BTreeMap<&String, &String> = map.iter().collect();
    ordered.serialize(serializer)
}

/// Trainer capability summary aligned with `ble.py` and `fake.py`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CapabilitySummary {
    pub erg: bool,
    pub free_ride: bool,
    pub sim: bool,
    pub supports_simulation: bool,
    pub manual: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<DeviceProtocol>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_range: Option<PowerRange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resistance_range: Option<ResistanceRange>,
    #[serde(default, serialize_with = "serialize_sorted_string_map")]
    pub unsupported_reasons: HashMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct DiscoveredDevice {
    pub id: String,
    pub kind: DeviceKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<DeviceProtocol>,
}

/// Raw telemetry observation matching `domain.py:107-114`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct Observation {
    pub value: Option<f64>,
    pub source: Option<String>,
    pub received_at: Option<String>,
    pub received_monotonic: Option<f64>,
    pub current: bool,
}

/// Workout step matching `domain.py:38-48`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct Step {
    pub id: String,
    pub duration_seconds: f64,
    pub target_watts: Option<i32>,
    pub mode_preset: Option<ControlMode>,
    pub raw_target_ratio: Option<f64>,
    pub target_shape: TargetShape,
    pub raw_target_start_ratio: Option<f64>,
    pub raw_target_end_ratio: Option<f64>,
}

impl Step {
    pub fn steady_watts(id: impl Into<String>, duration_seconds: f64, target_watts: i32) -> Self {
        Self {
            id: id.into(),
            duration_seconds,
            target_watts: Some(target_watts),
            mode_preset: None,
            raw_target_ratio: None,
            target_shape: TargetShape::Steady,
            raw_target_start_ratio: None,
            raw_target_end_ratio: None,
        }
    }
}

/// Workout definition matching `domain.py:50-63`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct Workout {
    pub id: String,
    pub name: String,
    pub global_mode_preset: ControlMode,
    pub steps: Vec<Step>,
    pub diagnostic: bool,
    pub revision: i32,
    pub content_hash: String,
}

impl Workout {
    pub fn duration_seconds(&self) -> f64 {
        self.steps.iter().map(|s| s.duration_seconds).sum()
    }
}

/// Formal workout setup matching `domain.py:85-105`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivitySetup {
    pub workout_id: String,
    pub baseline_ftp_watts: i32,
    pub intensity_percent: i32,
    pub global_control_mode: ControlMode,
    pub rider_weight_kg: f64,
    pub virtual_route_id: Option<String>,
}

/// Ergonomic alias for `ActivitySetup`.
pub type WorkoutSetup = ActivitySetup;

impl ActivitySetup {
    pub fn new(
        workout_id: impl Into<String>,
        baseline_ftp_watts: i32,
        intensity_percent: i32,
        global_control_mode: ControlMode,
    ) -> Result<Self, CycleKitCoreError> {
        let setup = Self {
            workout_id: workout_id.into(),
            baseline_ftp_watts,
            intensity_percent,
            global_control_mode,
            rider_weight_kg: 70.0,
            virtual_route_id: Some(ALPINE_LAKESIDE.to_string()),
        };
        setup.validate()?;
        Ok(setup)
    }

    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        if !self.rider_weight_kg.is_finite() || !(30.0..=200.0).contains(&self.rider_weight_kg) {
            return Err(invalid_input("rider weight must be in 30..200 kg"));
        }
        if let Some(route_id) = self.virtual_route_id.as_deref()
            && route_id != ALPINE_LAKESIDE
        {
            return Err(invalid_input("unsupported virtual route"));
        }
        if !(100..=500).contains(&self.baseline_ftp_watts) {
            return Err(invalid_input("baseline FTP must be in 100..500 watts"));
        }
        if !(50..=125).contains(&self.intensity_percent) {
            return Err(invalid_input("intensity must be in 50..125"));
        }
        if !matches!(
            self.global_control_mode,
            ControlMode::Erg | ControlMode::FreeRide
        ) {
            return Err(invalid_input(
                "global control mode must be ERG or Free Ride",
            ));
        }
        Ok(())
    }
}

/// Segment SIM activity setup matching `domain.py:65-83`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSetup {
    pub segment_id: String,
    pub rider_weight_kg: f64,
    pub trainer_difficulty_percent: i32,
    pub warmup_enabled: bool,
    pub baseline_ftp_watts: i32,
    pub global_control_mode: ControlMode,
}

impl SegmentSetup {
    pub fn new(segment_id: impl Into<String>) -> Self {
        Self {
            segment_id: segment_id.into(),
            rider_weight_kg: 70.0,
            trainer_difficulty_percent: 100,
            warmup_enabled: true,
            baseline_ftp_watts: 200,
            global_control_mode: ControlMode::Sim,
        }
    }

    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        if !self.rider_weight_kg.is_finite() || !(30.0..=200.0).contains(&self.rider_weight_kg) {
            return Err(invalid_input("rider weight must be in 30..200 kg"));
        }
        if !(30..=100).contains(&self.trainer_difficulty_percent) {
            return Err(invalid_input("trainer difficulty must be in 30..100"));
        }
        if !(100..=500).contains(&self.baseline_ftp_watts) {
            return Err(invalid_input("baseline FTP must be in 100..500 watts"));
        }
        if !matches!(
            self.global_control_mode,
            ControlMode::Sim | ControlMode::FreeRide
        ) {
            return Err(invalid_input("segment mode must be SIM or Free Ride"));
        }
        Ok(())
    }
}

/// Connected devices, scan state, capabilities, and applied control projection (`domain.py:116-148`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct DeviceState {
    pub trainer_connection: ConnectionState,
    pub hr_connection: ConnectionState,
    pub power_meter_connection: ConnectionState,
    pub cadence_speed_connection: ConnectionState,
    pub trainer_id: Option<String>,
    pub trainer_label: Option<String>,
    pub hr_id: Option<String>,
    pub hr_label: Option<String>,
    pub power_meter_id: Option<String>,
    pub cadence_speed_id: Option<String>,
    pub scan_generation: u64,
    pub scan_status: ScanStatus,
    pub scan_started_at: Option<f64>,
    pub scan_deadline: Option<f64>,
    pub discovered: Vec<DiscoveredDevice>,
    pub trainer_operation_generation: u64,
    pub hr_operation_generation: u64,
    pub control_acquired: bool,
    pub control_uncertain: bool,
    pub recovery_required: bool,
    pub connection_generation: u64,
    pub quarantined_opcodes: Vec<String>,
    pub capabilities: CapabilitySummary,
    pub applied_mode: Option<ControlMode>,
    pub applied_target_watts: Option<i32>,
    pub applied_status: String,
    pub applied_at: Option<f64>,
    pub previous_confirmed_mode: Option<ControlMode>,
    pub previous_confirmed_target_watts: Option<i32>,
    pub previous_confirmed_at: Option<f64>,
}

impl Default for DeviceState {
    fn default() -> Self {
        Self {
            trainer_connection: ConnectionState::Disconnected,
            hr_connection: ConnectionState::Disconnected,
            power_meter_connection: ConnectionState::Disconnected,
            cadence_speed_connection: ConnectionState::Disconnected,
            trainer_id: None,
            trainer_label: None,
            hr_id: None,
            hr_label: None,
            power_meter_id: None,
            cadence_speed_id: None,
            scan_generation: 0,
            scan_status: ScanStatus::Idle,
            scan_started_at: None,
            scan_deadline: None,
            discovered: Vec::new(),
            trainer_operation_generation: 0,
            hr_operation_generation: 0,
            control_acquired: false,
            control_uncertain: false,
            recovery_required: false,
            connection_generation: 0,
            quarantined_opcodes: Vec::new(),
            capabilities: CapabilitySummary::default(),
            applied_mode: None,
            applied_target_watts: None,
            applied_status: "none".to_string(),
            applied_at: None,
            previous_confirmed_mode: None,
            previous_confirmed_target_watts: None,
            previous_confirmed_at: None,
        }
    }
}

/// Control command execution record matching `domain.py:150-168`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandResult {
    pub id: String,
    pub operation: String,
    pub requested: serde_json::Value,
    pub status: CommandStatus,
    pub requested_at: f64,
    pub completed_at: Option<f64>,
    pub protocol_result: Option<String>,
    pub error: Option<String>,
    pub error_code: Option<String>,
    pub attempted: bool,
    pub release_metadata: Option<serde_json::Value>,
}

/// Priority-ordered telemetry gap reasons matching `result.py:13`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum DataGapReason {
    MissingAtStart,
    Stale,
    DeviceDisconnected,
}

impl DataGapReason {
    pub fn priority(&self) -> u8 {
        match self {
            Self::MissingAtStart => 0,
            Self::Stale => 1,
            Self::DeviceDisconnected => 2,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::MissingAtStart => "missing_at_start",
            Self::Stale => "stale",
            Self::DeviceDisconnected => "device_disconnected",
        }
    }
}

/// Activity telemetry data gap matching `result.py:108-113`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct DataGap {
    pub metric: TelemetryMetric,
    pub reason: DataGapReason,
    #[serde(rename = "startedAtActivitySeconds")]
    pub started_at_activity_seconds: f64,
    #[serde(rename = "endedAtActivitySeconds")]
    pub ended_at_activity_seconds: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum AlertSeverity {
    Info,
    Warning,
    Critical,
}

/// Runtime safety or diagnostic alert surfaced in `active_alerts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct Alert {
    pub code: String,
    pub message: String,
    pub severity: AlertSeverity,
    pub occurred_at: Option<String>,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum SegmentPhase {
    Warmup,
    LeadIn,
    InSegment,
    Descent,
    Turnaround,
    Cooldown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum SegmentSectorStatus {
    Completed,
    Active,
    Upcoming,
}

/// Segment sector projection matching `segmentContracts.ts:106-121`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSectorSnapshot {
    pub id: String,
    pub index: u32,
    pub name: String,
    pub start_meters: f64,
    pub end_meters: f64,
    pub distance_meters: f64,
    pub avg_grade_percent: f64,
    pub status: SegmentSectorStatus,
    pub timer_seconds: Option<f64>,
    pub elapsed_seconds: Option<f64>,
    pub avg_power_watts: Option<f64>,
    pub avg_heart_rate_bpm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_cadence_rpm: Option<f64>,
    pub avg_speed_kmh: Option<f64>,
    pub vam_m_per_h: Option<f64>,
}

/// Locked segment finish summary matching `segmentContracts.ts:122-135`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentLockedFinish {
    pub timer_seconds: f64,
    pub elapsed_seconds: f64,
    pub avg_power_watts: Option<f64>,
    pub max_power_watts: Option<f64>,
    pub avg_speed_kmh: f64,
    pub avg_cadence_rpm: Option<f64>,
    pub avg_heart_rate_bpm: Option<f64>,
    pub vam_m_per_h: f64,
    pub total_ascent_meters: f64,
    pub clean_effort: bool,
    pub trainer_difficulty_percent: i32,
    pub min_trainer_difficulty_percent: i32,
}

/// Completed segment effort in `ActivityResult.segmentSummary` (`segmentContracts.ts:184-190`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentCompletedEffort {
    #[serde(rename = "effortIndex")]
    pub effort_index: u32,
    #[serde(rename = "segmentId")]
    pub segment_id: String,
    #[serde(rename = "segmentName")]
    pub segment_name: String,
    #[serde(rename = "lockedFinish")]
    pub locked_finish: SegmentLockedFinish,
    pub sectors: Vec<SegmentSectorSnapshot>,
}

/// Segment summary in `ActivityResult` (`segmentContracts.ts:191-203`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SegmentSummary {
    #[serde(rename = "segmentId")]
    pub segment_id: String,
    #[serde(rename = "segmentName")]
    pub segment_name: String,
    #[serde(rename = "phaseReached")]
    pub phase_reached: SegmentPhase,
    pub completed: bool,
    #[serde(rename = "lockedFinish")]
    pub locked_finish: Option<SegmentLockedFinish>,
    pub sectors: Vec<SegmentSectorSnapshot>,
    #[serde(rename = "turnaroundCount")]
    pub turnaround_count: u32,
    #[serde(rename = "completedEfforts")]
    pub completed_efforts: Vec<SegmentCompletedEffort>,
    #[serde(rename = "trainerDifficultyPercent")]
    pub trainer_difficulty_percent: i32,
    #[serde(rename = "warmupEnabled")]
    pub warmup_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ActivityResultStepStatus {
    Completed,
    Partial,
    Skipped,
    NotStarted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultWorkout {
    pub id: String,
    pub revision: i32,
    #[serde(rename = "contentHash")]
    pub content_hash: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultRuntime {
    pub version: String,
    #[serde(rename = "apiSchemaVersion")]
    pub api_schema_version: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultTiming {
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "startedAt")]
    pub started_at: Option<String>,
    #[serde(rename = "endedAt")]
    pub ended_at: String,
    #[serde(rename = "endReason")]
    pub end_reason: String,
    #[serde(rename = "effectiveDurationSeconds")]
    pub effective_duration_seconds: f64,
    #[serde(rename = "plannedDurationSeconds")]
    pub planned_duration_seconds: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultInitialSetup {
    #[serde(rename = "baselineFtpWatts")]
    pub baseline_ftp_watts: i32,
    #[serde(rename = "intensityPercent")]
    pub intensity_percent: i32,
    #[serde(rename = "globalControlMode")]
    pub global_control_mode: ControlMode,
    #[serde(
        rename = "riderWeightKg",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub rider_weight_kg: Option<f64>,
    #[serde(
        rename = "trainerDifficultyPercent",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub trainer_difficulty_percent: Option<i32>,
    #[serde(
        rename = "warmupEnabled",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub warmup_enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultStep {
    pub id: String,
    pub index: u32,
    #[serde(rename = "plannedDurationSeconds")]
    pub planned_duration_seconds: f64,
    #[serde(rename = "effectiveDurationSeconds")]
    pub effective_duration_seconds: f64,
    pub status: ActivityResultStepStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultTelemetryMetric {
    #[serde(rename = "sampleCount")]
    pub sample_count: u64,
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub average: Option<f64>,
    pub unit: String,
    #[serde(rename = "dataStatus")]
    pub data_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ActivityResultCloseout {
    #[serde(rename = "releaseRequired")]
    pub release_required: bool,
    #[serde(rename = "releaseConfirmed")]
    pub release_confirmed: bool,
    #[serde(rename = "controlSafe")]
    pub control_safe: bool,
    #[serde(rename = "connectionsRetained")]
    pub connections_retained: bool,
    #[serde(rename = "trainerConnection")]
    pub trainer_connection: ConnectionState,
    #[serde(rename = "heartRateConnection")]
    pub heart_rate_connection: ConnectionState,
}

/// Frozen `ActivityResult` (`schemaVersion: 1`) matching `result.py:196-267` and `contracts.ts:240-245`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityResult {
    #[serde(rename = "schemaVersion")]
    pub schema_version: u32,
    #[serde(rename = "activityId")]
    pub activity_id: String,
    #[serde(rename = "finalActivityRevision")]
    pub final_activity_revision: u64,
    pub workout: ActivityResultWorkout,
    pub runtime: ActivityResultRuntime,
    pub timing: ActivityResultTiming,
    #[serde(rename = "initialSetup")]
    pub initial_setup: ActivityResultInitialSetup,
    pub steps: Vec<ActivityResultStep>,
    pub adjustments: Vec<serde_json::Value>,
    pub telemetry: BTreeMap<String, ActivityResultTelemetryMetric>,
    #[serde(rename = "dataGaps")]
    pub data_gaps: Vec<DataGap>,
    pub closeout: ActivityResultCloseout,
    #[serde(
        rename = "sessionKind",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub session_kind: Option<SessionKind>,
    #[serde(
        rename = "segmentSummary",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub segment_summary: Option<SegmentSummary>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryMetricSnapshot {
    pub value: Option<f64>,
    pub source: Option<String>,
    pub received_at: Option<String>,
    pub received_age_seconds: Option<f64>,
    pub current: bool,
}

impl TelemetryMetricSnapshot {
    pub fn empty() -> Self {
        Self {
            value: None,
            source: None,
            received_at: None,
            received_age_seconds: None,
            current: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDeltaMetrics {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<TelemetryMetricSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cadence: Option<TelemetryMetricSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heart_rate: Option<TelemetryMetricSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<TelemetryMetricSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_trainer_speed: Option<TelemetryMetricSnapshot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum MotionState {
    Stopped,
    Pedaling,
    Coasting,
    SensorDropoutBraking,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct VirtualKinematicsSnapshot {
    pub enabled: bool,
    pub route_id: Option<String>,
    pub motion_state: MotionState,
    pub speed_mps: f64,
    pub speed_kmh: f64,
    pub distance_meters: f64,
    pub route_s_meters: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_offset_meters: Option<f64>,
    pub altitude_meters: Option<f64>,
    pub grade_ratio: Option<f64>,
    pub grade_percent: Option<f64>,
    pub total_ascent_meters: f64,
    pub total_descent_meters: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum LapPhase {
    Warmup,
    LeadIn,
    InSegment,
    Descent,
    Turnaround,
    Cooldown,
    WorkoutStep,
}

/// Active lap summary matching `CurrentLapSnapshot` in `apps/desktop/src/shared/contracts.ts:217-228`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CurrentLapSnapshot {
    pub lap_index: u32,
    pub label: String,
    pub phase: LapPhase,
    pub timer_seconds: f64,
    pub distance_meters: f64,
    pub ascent_meters: f64,
    pub avg_power_watts: Option<f64>,
    pub avg_heart_rate_bpm: Option<f64>,
    pub avg_cadence_rpm: Option<f64>,
    pub avg_speed_kmh: Option<f64>,
}

/// Dynamic workout clock fields matching `TelemetryDeltaActivityClock` in `runtimeBridge.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDeltaActivityClock {
    pub elapsed_seconds: f64,
    pub timeline_seconds: f64,
    pub remaining_seconds: Option<f64>,
    pub step_elapsed_seconds: Option<f64>,
    pub step_remaining_seconds: Option<f64>,
    pub ramp_progress: Option<f64>,
    pub resolved_intent_target_watts: Option<i32>,
}

/// Dynamic metrics for the currently active segment sector (`TelemetryDeltaActiveSector`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDeltaActiveSector {
    pub index: u32,
    pub timer_seconds: f64,
    pub elapsed_seconds: f64,
    pub avg_power_watts: Option<f64>,
    pub avg_heart_rate_bpm: Option<f64>,
    pub avg_speed_kmh: Option<f64>,
    pub vam_m_per_h: f64,
}

/// Dynamic segment clock fields matching `TelemetryDeltaSegmentClock` in `runtimeBridge.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDeltaSegmentClock {
    pub route_s_meters: f64,
    pub distance_to_start_meters: Option<f64>,
    pub segment_distance_covered_meters: f64,
    pub segment_distance_remaining_meters: f64,
    pub segment_timer_seconds: f64,
    pub segment_elapsed_seconds: f64,
    pub segment_avg_power_watts: Option<f64>,
    pub segment_avg_heart_rate_bpm: Option<f64>,
    pub vam_rolling_10s_m_per_h: f64,
    pub distance_to_turnaround_meters: Option<f64>,
    pub turnaround_progress: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_sector: Option<TelemetryDeltaActiveSector>,
}

/// Compact 20Hz / 10Hz telemetry delta pushed over Electron `MessagePort`
/// (and directly consumable by iPadOS Swift via UniFFI).
///
/// Clearing `current_lap` or `segment_session` to `null` happens exclusively via
/// semantic `state_snapshot` transitions; omitted optional fields mean unchanged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDelta {
    pub seq: u64,
    #[serde(rename = "baseStateSeq")]
    pub base_state_seq: u64,
    #[serde(rename = "monotonicMs")]
    pub monotonic_ms: u64,
    pub telemetry: TelemetryDeltaMetrics,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub virtual_kinematics: Option<VirtualKinematicsSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_lap: Option<CurrentLapSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_clock: Option<TelemetryDeltaActivityClock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub segment_clock: Option<TelemetryDeltaSegmentClock>,
}

// ---------------------------------------------------------------------------
// Workout parsing helpers (`domain.py:170-265`)
// ---------------------------------------------------------------------------

/// Parses a legacy fixture workout JSON dict (`domain.py:170-191`).
pub fn workout_from_dict(
    value: &serde_json::Value,
    profile: &str,
) -> Result<Workout, CycleKitCoreError> {
    let root = value
        .as_object()
        .ok_or_else(|| invalid_input("workout must be a JSON object"))?;
    let raw_steps = root
        .get("steps")
        .and_then(|v| v.as_array())
        .ok_or_else(|| invalid_input("workout requires positive-duration steps"))?;

    let durations: Option<&Vec<serde_json::Value>> = root
        .get("duration_profiles")
        .and_then(|v| v.as_object())
        .and_then(|profiles| profiles.get(profile))
        .and_then(|v| v.as_array());

    if let Some(durs) = durations
        && durs.len() != raw_steps.len()
    {
        return Err(invalid_input("duration profile must cover every step"));
    }

    let mut steps = Vec::with_capacity(raw_steps.len());
    for (index, raw_step) in raw_steps.iter().enumerate() {
        let step_obj = raw_step
            .as_object()
            .ok_or_else(|| invalid_input("workout step must be an object"))?;
        let id = step_obj
            .get("id")
            .and_then(json_value_to_string)
            .ok_or_else(|| invalid_input("workout step requires id"))?;
        let duration_val = match durations {
            Some(durs) => durs.get(index),
            None => step_obj.get("duration_seconds"),
        };
        let duration_seconds = extract_finite_json_number(duration_val)
            .ok_or_else(|| invalid_input("workout requires positive-duration steps"))?;
        if duration_seconds <= 0.0 {
            return Err(invalid_input("workout requires positive-duration steps"));
        }
        let target_watts = match step_obj.get("target_watts") {
            None | Some(serde_json::Value::Null) => None,
            Some(v) => {
                let n = extract_finite_json_number(Some(v))
                    .ok_or_else(|| invalid_input("step target_watts must be numeric"))?;
                Some(n as i32)
            }
        };
        let mode_preset = match step_obj.get("mode_preset") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(s)) if s.is_empty() => None,
            Some(serde_json::Value::String(s)) => Some(ControlMode::parse_case_insensitive(s)?),
            _ => return Err(invalid_input("invalid step mode_preset")),
        };
        steps.push(Step {
            id,
            duration_seconds,
            target_watts,
            mode_preset,
            raw_target_ratio: None,
            target_shape: TargetShape::Steady,
            raw_target_start_ratio: None,
            raw_target_end_ratio: None,
        });
    }

    if steps.is_empty() {
        return Err(invalid_input("workout requires positive-duration steps"));
    }

    let id = root
        .get("id")
        .and_then(json_value_to_string)
        .ok_or_else(|| invalid_input("workout requires id"))?;
    let name = root
        .get("name")
        .and_then(json_value_to_string)
        .ok_or_else(|| invalid_input("workout requires name"))?;
    let global_mode_preset = match root.get("global_mode_preset") {
        None | Some(serde_json::Value::Null) => ControlMode::Erg,
        Some(serde_json::Value::String(s)) => ControlMode::parse_case_insensitive(s)?,
        _ => return Err(invalid_input("invalid global_mode_preset")),
    };
    let diagnostic = root
        .get("diagnostic")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Ok(Workout {
        id,
        name,
        global_mode_preset,
        steps,
        diagnostic,
        revision: 1,
        content_hash: "legacy".to_string(),
    })
}

/// Parses a catalog workout JSON dict (`domain.py:194-265`).
pub fn workout_from_catalog_dict(
    value: &serde_json::Value,
    setup: &ActivitySetup,
    allow_legacy: bool,
) -> Result<Workout, CycleKitCoreError> {
    setup.validate()?;
    let root = value
        .as_object()
        .ok_or_else(|| invalid_input("workout must be a JSON object"))?;
    let workout_id = root
        .get("id")
        .and_then(json_value_to_string)
        .ok_or_else(|| invalid_input("workout requires id"))?;
    if workout_id != setup.workout_id {
        return Err(invalid_input(
            "ActivitySetup workout_id does not match workout",
        ));
    }

    let expected_metric_keys: BTreeSet<&str> =
        ["durationSeconds", "stepCount", "trainingLoad", "intensityFactor"]
            .into_iter()
            .collect();

    let metrics_obj = root.get("metrics").and_then(|v| v.as_object());
    let has_complete_metric_keys = metrics_obj.is_some_and(|m| {
        let actual: BTreeSet<&str> = m.keys().map(String::as_str).collect();
        actual == expected_metric_keys
    });
    let legacy = !root.contains_key("schemaVersion")
        || !root.contains_key("metrics")
        || !has_complete_metric_keys;

    if legacy && !allow_legacy {
        return Err(invalid_input(
            "workout schemaVersion and complete metrics are required",
        ));
    }
    if !legacy && !is_schema_version_one(root.get("schemaVersion")) {
        return Err(invalid_input("workout schemaVersion must be 1"));
    }

    let mut parsed_metrics: Option<(f64, f64)> = None;
    if !legacy {
        let metrics = metrics_obj.ok_or_else(|| invalid_input("workout metrics are invalid"))?;
        for key in ["durationSeconds", "stepCount", "trainingLoad", "intensityFactor"] {
            let num = extract_finite_json_number(metrics.get(key))
                .ok_or_else(|| invalid_input("workout metrics are invalid"))?;
            if num < 0.0 {
                return Err(invalid_input("workout metrics are invalid"));
            }
        }
        let duration_seconds = extract_finite_json_number(metrics.get("durationSeconds"))
            .ok_or_else(|| invalid_input("workout metrics are invalid"))?;
        let step_count = extract_finite_json_number(metrics.get("stepCount"))
            .ok_or_else(|| invalid_input("workout metrics are invalid"))?;
        parsed_metrics = Some((duration_seconds, step_count));
    }

    let raw_steps = root
        .get("steps")
        .and_then(|v| v.as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut steps = Vec::with_capacity(raw_steps.len());
    for raw_step in raw_steps {
        let step_obj = raw_step
            .as_object()
            .ok_or_else(|| invalid_input("workout step must be an object"))?;

        let mode = match step_obj.get("controlModePreset") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(s)) if s.is_empty() => None,
            Some(serde_json::Value::String(s)) => Some(ControlMode::parse_case_insensitive(s)?),
            _ => {
                return Err(invalid_input(
                    "formal activity supports ERG and Free Ride only",
                ));
            }
        };
        if !matches!(
            mode,
            None | Some(ControlMode::Erg) | Some(ControlMode::FreeRide)
        ) {
            return Err(invalid_input(
                "formal activity supports ERG and Free Ride only",
            ));
        }

        let power_target_obj = step_obj
            .get("powerTarget")
            .and_then(|v| v.as_object())
            .filter(|m| !m.is_empty());

        let (target_shape, raw_target_ratio, raw_target_start_ratio, raw_target_end_ratio) =
            if let Some(pt) = power_target_obj {
                if pt.get("basis").and_then(|v| v.as_str()) != Some("FTP_RATIO") {
                    return Err(invalid_input("formal workout requires FTP_RATIO targets"));
                }
                let shape_str = pt
                    .get("shape")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                match shape_str.as_str() {
                    "steady" => {
                        let ratio = extract_finite_json_number(pt.get("value"))
                            .filter(|v| *v > 0.0)
                            .ok_or_else(|| invalid_input("FTP ratio must be positive"))?;
                        (TargetShape::Steady, Some(ratio), None, None)
                    }
                    "ramp" => {
                        let start = extract_finite_json_number(pt.get("start"))
                            .filter(|v| *v > 0.0)
                            .ok_or_else(|| invalid_input("RAMP ratios must be positive"))?;
                        let end = extract_finite_json_number(pt.get("end"))
                            .filter(|v| *v > 0.0)
                            .ok_or_else(|| invalid_input("RAMP ratios must be positive"))?;
                        (TargetShape::Ramp, None, Some(start), Some(end))
                    }
                    _ => {
                        return Err(invalid_input(
                            "formal runtime supports STEADY and RAMP targets",
                        ));
                    }
                }
            } else {
                if mode != Some(ControlMode::FreeRide) {
                    return Err(invalid_input(
                        "a step without power target must preset Free Ride",
                    ));
                }
                (TargetShape::None, None, None, None)
            };

        let duration_seconds = extract_finite_json_number(step_obj.get("durationSeconds"))
            .filter(|v| *v > 0.0)
            .ok_or_else(|| invalid_input("workout requires positive-duration steps"))?;

        let id = step_obj
            .get("id")
            .and_then(json_value_to_string)
            .ok_or_else(|| invalid_input("workout step requires id"))?;

        steps.push(Step {
            id,
            duration_seconds,
            target_watts: None,
            mode_preset: mode,
            raw_target_ratio,
            target_shape,
            raw_target_start_ratio,
            raw_target_end_ratio,
        });
    }

    if steps.is_empty() {
        return Err(invalid_input("workout requires positive-duration steps"));
    }

    if let Some((expected_duration, expected_count)) = parsed_metrics {
        let total_duration: f64 = steps.iter().map(|s| s.duration_seconds).sum();
        if expected_duration != total_duration || expected_count != steps.len() as f64 {
            return Err(invalid_input("workout metrics do not match steps"));
        }
    }

    let name = root
        .get("name")
        .and_then(json_value_to_string)
        .ok_or_else(|| invalid_input("workout requires name"))?;
    let revision = root
        .get("revision")
        .and_then(|v| v.as_i64())
        .and_then(|v| i32::try_from(v).ok())
        .unwrap_or(1);
    let content_hash = root
        .get("contentHash")
        .or_else(|| root.get("content_hash"))
        .and_then(json_value_to_string)
        .unwrap_or_else(|| "untracked".to_string());

    Ok(Workout {
        id: workout_id,
        name,
        global_mode_preset: setup.global_control_mode,
        steps,
        diagnostic: false,
        revision,
        content_hash,
    })
}

// ---------------------------------------------------------------------------
// OwnerScope & ActivityId validation (`fit_recording.py:33-72`)
// ---------------------------------------------------------------------------

/// Validates `"guest"` or `"user:<64 lowercase hex>"` (`fit_recording.py:33`).
pub fn is_valid_owner_scope(scope: &str) -> bool {
    if scope == "guest" {
        return true;
    }
    let Some(hash) = scope.strip_prefix("user:") else {
        return false;
    };
    is_lowercase_hex_64(hash)
}

/// Validates canonical lowercase UUID (`8-4-4-4-12` lowercase hex, `fit_recording.py:35-37`).
pub fn is_valid_activity_id(activity_id: &str) -> bool {
    let bytes = activity_id.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

/// Resolves `<user_data_root>/{guest,users/<hash>}/activity-results` (`fit_recording.py:67-72`).
pub fn owner_activity_results_dir(
    user_data_root: &Path,
    owner_scope: &str,
) -> Result<PathBuf, CycleKitCoreError> {
    if !is_valid_owner_scope(owner_scope) {
        return Err(invalid_input(&format!(
            "invalid owner_scope: {owner_scope}"
        )));
    }
    if owner_scope == "guest" {
        return Ok(user_data_root.join("guest").join("activity-results"));
    }
    let user_hash = &owner_scope[5..];
    Ok(user_data_root
        .join("users")
        .join(user_hash)
        .join("activity-results"))
}

/// Generates a lowercase RFC 4122 UUIDv4 string (matching `str(uuid.uuid4())`).
pub fn new_uuid_v4() -> String {
    Uuid::new_v4().to_string()
}

/// Formats an explicit UTC Unix timestamp `(seconds, nanos)` into an ISO-8601/RFC 3339 string
/// without consulting OS wall clocks (keeping `cyclekit-core` free of `chrono/clock`).
pub fn format_utc_rfc3339(unix_seconds: i64, subsec_nanos: u32) -> Result<String, CycleKitCoreError> {
    let dt: DateTime<Utc> =
        DateTime::from_timestamp(unix_seconds, subsec_nanos).ok_or_else(|| {
            invalid_input(&format!(
                "invalid UTC timestamp: seconds={unix_seconds}, nanos={subsec_nanos}"
            ))
        })?;
    Ok(dt.to_rfc3339_opts(SecondsFormat::AutoSi, true))
}

/// Validates and parses an RFC 3339 timestamp with an explicit timezone offset (`Z` or `±HH:MM`),
/// rejecting naive timestamps without offset (matching `test_training_context.py:215`).
pub fn parse_rfc3339_with_offset(raw: &str) -> Result<DateTime<FixedOffset>, CycleKitCoreError> {
    DateTime::parse_from_rfc3339(raw)
        .map_err(|err| invalid_input(&format!("invalid RFC 3339 timestamp '{raw}': {err}")))
}

fn is_lowercase_hex_64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

// ---------------------------------------------------------------------------
// Python-exact rounding helpers (Plan §2.3)
// ---------------------------------------------------------------------------

/// Converts a finite `f64` via `ryu` shortest decimal representation into `rust_decimal::Decimal`,
/// matching Python `Decimal(str(value))`.
pub fn decimal_from_f64(value: f64) -> Result<Decimal, CycleKitCoreError> {
    if !value.is_finite() {
        return Err(invalid_input(
            "non-finite float cannot be converted to Decimal",
        ));
    }
    // Guard extreme underflow below 1e-12 so 17-digit scientific strings like
    // `1.2345678901234567e-13` (scale 29 > rust_decimal max 28) never fail with
    // `ScaleExceedsMaximumPrecision`.
    if value.abs() < 1e-12 {
        return Ok(Decimal::ZERO);
    }
    let mut buf = ryu::Buffer::new();
    let s = buf.format_finite(value);
    if s.contains('e') || s.contains('E') {
        Decimal::from_scientific(s)
    } else {
        Decimal::from_str(s)
    }
    .map_err(|err| invalid_input(&format!("failed to parse decimal from '{s}': {err}")))
}

/// Rounds a `Decimal` to an integer using Python `ROUND_HALF_UP` (midpoint away from zero).
pub fn py_round_half_up_decimal(value: Decimal) -> Decimal {
    value.round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero)
}

/// Converts a finite `f64` via `ryu` shortest string -> `Decimal` -> `ROUND_HALF_UP` -> `i64`,
/// matching Python `int(Decimal(str(value)).to_integral_value(rounding=ROUND_HALF_UP))`.
pub fn py_round_half_up(value: f64) -> Result<i64, CycleKitCoreError> {
    let dec = decimal_from_f64(value)?;
    let rounded = py_round_half_up_decimal(dec);
    i64::try_from(rounded)
        .map_err(|err| invalid_input(&format!("rounded value out of i64 range: {err}")))
}

/// Exact equivalent of Python's built-in `round(x, ndigits)` on IEEE-754 binary64 floats.
///
/// Python computes decimal ties-to-even rounding on the **exact binary float value**
/// `m * 2^e` (NOT on its shortest decimal string `str(x)` and NOT via `(x * 10^n).round() / 10^n`),
/// so e.g. `py_round_ndigits(2.675, 2) == 2.67`, `py_round_ndigits(1.005, 2) == 1.0`,
/// `py_round_ndigits(-2.675, 2) == -2.67`, and `py_round_ndigits(-0.0, 2)` preserves `-0.0`.
pub fn py_round_ndigits(x: f64, ndigits: u32) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }

    let neg = x.is_sign_negative();
    let abs_x = x.abs();
    let bits = abs_x.to_bits();
    let raw_exp = ((bits >> 52) & 0x7ff) as i32;
    let raw_mant = bits & ((1u64 << 52) - 1);

    let (mantissa, exp): (u64, i32) = if raw_exp == 0 {
        (raw_mant, 1 - 1023 - 52)
    } else {
        ((1u64 << 52) | raw_mant, raw_exp - 1023 - 52)
    };

    // Exact value is `mantissa * 2^exp`.
    // Scaling by `10^ndigits = 5^ndigits * 2^ndigits` yields `mantissa * 5^ndigits * 2^(exp + ndigits)`.
    let p: i64 = (exp as i64) + (ndigits as i64);
    if p >= 0 {
        // Already an exact integer after scaling by 10^ndigits.
        return x;
    }

    let shift = (-p) as usize;
    let mut num = BigUint::from_u64(mantissa);
    num.mul_pow5(ndigits);

    let mut q = num.shr(shift);
    let half = num.bit(shift - 1);
    let sticky = num.has_any_bit_below(shift - 1);
    if half && (sticky || q.is_odd()) {
        q.add_u32(1);
    }

    if q.is_zero() {
        return if neg { -0.0 } else { 0.0 };
    }

    let dec = q.to_decimal_string();
    let formatted = if ndigits == 0 {
        dec
    } else {
        format!("{dec}e-{ndigits}")
    };
    let rounded = formatted.parse::<f64>().unwrap_or(0.0);
    if neg { -rounded } else { rounded }
}

/// Minimal exact unsigned arbitrary-precision integer (base 2^32) for `py_round_ndigits`.
#[derive(Debug, Clone)]
struct BigUint {
    limbs: Vec<u32>,
}

impl BigUint {
    fn from_u64(v: u64) -> Self {
        let lo = v as u32;
        let hi = (v >> 32) as u32;
        if hi != 0 {
            Self {
                limbs: vec![lo, hi],
            }
        } else if lo != 0 {
            Self { limbs: vec![lo] }
        } else {
            Self { limbs: Vec::new() }
        }
    }

    fn is_zero(&self) -> bool {
        self.limbs.is_empty()
    }

    fn is_odd(&self) -> bool {
        self.limbs.first().is_some_and(|w| (w & 1) != 0)
    }

    fn trim(&mut self) {
        while self.limbs.last() == Some(&0) {
            self.limbs.pop();
        }
    }

    fn mul_small(&mut self, factor: u32) {
        if self.is_zero() || factor == 1 {
            return;
        }
        if factor == 0 {
            self.limbs.clear();
            return;
        }
        let f = factor as u64;
        let mut carry = 0u64;
        for limb in &mut self.limbs {
            let prod = (*limb as u64) * f + carry;
            *limb = prod as u32;
            carry = prod >> 32;
        }
        if carry != 0 {
            self.limbs.push(carry as u32);
        }
    }

    fn mul_pow5(&mut self, mut exp: u32) {
        // 5^13 = 1_220_703_125 fits cleanly in u32.
        const POW5_13: u32 = 1_220_703_125;
        while exp >= 13 {
            self.mul_small(POW5_13);
            exp -= 13;
        }
        if exp > 0 {
            self.mul_small(5u32.pow(exp));
        }
    }

    fn add_u32(&mut self, addend: u32) {
        if addend == 0 {
            return;
        }
        let mut carry = addend as u64;
        for limb in &mut self.limbs {
            let sum = (*limb as u64) + carry;
            *limb = sum as u32;
            carry = sum >> 32;
            if carry == 0 {
                return;
            }
        }
        if carry != 0 {
            self.limbs.push(carry as u32);
        }
    }

    fn bit(&self, bit_index: usize) -> bool {
        let word = bit_index / 32;
        let offset = bit_index % 32;
        self.limbs
            .get(word)
            .is_some_and(|w| ((*w >> offset) & 1) != 0)
    }

    fn has_any_bit_below(&self, bit_index: usize) -> bool {
        let word = bit_index / 32;
        let offset = bit_index % 32;
        let full_words = word.min(self.limbs.len());
        if self.limbs[..full_words].iter().any(|&w| w != 0) {
            return true;
        }
        if offset > 0 && word < self.limbs.len() {
            let mask = (1u32 << offset) - 1;
            return (self.limbs[word] & mask) != 0;
        }
        false
    }

    fn shr(&self, shift: usize) -> Self {
        let word_shift = shift / 32;
        let bit_shift = shift % 32;
        if word_shift >= self.limbs.len() {
            return Self { limbs: Vec::new() };
        }
        let mut out = Vec::with_capacity(self.limbs.len() - word_shift);
        if bit_shift == 0 {
            out.extend_from_slice(&self.limbs[word_shift..]);
        } else {
            for idx in word_shift..self.limbs.len() {
                let lo = self.limbs[idx] >> bit_shift;
                let hi = self
                    .limbs
                    .get(idx + 1)
                    .map_or(0, |&next| next << (32 - bit_shift));
                out.push(lo | hi);
            }
        }
        let mut res = Self { limbs: out };
        res.trim();
        res
    }

    fn div_rem_small(&mut self, divisor: u32) -> u32 {
        let d = divisor as u64;
        let mut rem = 0u64;
        for limb in self.limbs.iter_mut().rev() {
            let cur = (rem << 32) | (*limb as u64);
            *limb = (cur / d) as u32;
            rem = cur % d;
        }
        self.trim();
        rem as u32
    }

    fn to_decimal_string(&self) -> String {
        if self.is_zero() {
            return "0".to_string();
        }
        let mut tmp = self.clone();
        let mut chunks = Vec::new();
        while !tmp.is_zero() {
            chunks.push(tmp.div_rem_small(1_000_000_000));
        }
        let mut out = String::with_capacity(chunks.len() * 9);
        if let Some((&last, rest)) = chunks.split_last() {
            use std::fmt::Write;
            let _ = write!(&mut out, "{last}");
            for &chunk in rest.iter().rev() {
                let _ = write!(&mut out, "{chunk:09}");
            }
        }
        out
    }
}

fn invalid_input(message: &str) -> CycleKitCoreError {
    CycleKitCoreError::InvalidInput {
        message: message.to_string(),
    }
}

fn is_schema_version_one(value: Option<&serde_json::Value>) -> bool {
    match value {
        Some(serde_json::Value::Number(num)) => {
            num.as_u64() == Some(1) || num.as_f64() == Some(1.0)
        }
        _ => false,
    }
}

fn extract_finite_json_number(value: Option<&serde_json::Value>) -> Option<f64> {
    match value {
        Some(serde_json::Value::Number(num)) => num.as_f64().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn json_value_to_string(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }

    #[test]
    fn telemetry_delta_wire_format_matches_ts_contract() {
        let delta = TelemetryDelta {
            seq: 42,
            base_state_seq: 40,
            monotonic_ms: 123_456,
            telemetry: TelemetryDeltaMetrics {
                power: Some(TelemetryMetricSnapshot {
                    value: Some(215.0),
                    source: Some("trainer".to_string()),
                    received_at: Some("2026-12-11T00:00:00Z".to_string()),
                    received_age_seconds: Some(0.1),
                    current: true,
                }),
                raw_trainer_speed: Some(TelemetryMetricSnapshot {
                    value: Some(32.4),
                    source: Some("trainer".to_string()),
                    received_at: None,
                    received_age_seconds: Some(0.2),
                    current: true,
                }),
                ..Default::default()
            },
            virtual_kinematics: None,
            current_lap: Some(CurrentLapSnapshot {
                lap_index: 1,
                label: "Sector 1".to_string(),
                phase: LapPhase::InSegment,
                timer_seconds: 12.5,
                distance_meters: 110.0,
                ascent_meters: 6.2,
                avg_power_watts: Some(215.0),
                avg_heart_rate_bpm: None,
                avg_cadence_rpm: Some(88.0),
                avg_speed_kmh: Some(24.5),
            }),
            activity_clock: None,
            segment_clock: Some(TelemetryDeltaSegmentClock {
                route_s_meters: 310.0,
                distance_to_start_meters: None,
                segment_distance_covered_meters: 110.0,
                segment_distance_remaining_meters: 890.0,
                segment_timer_seconds: 12.5,
                segment_elapsed_seconds: 12.5,
                segment_avg_power_watts: Some(215.0),
                segment_avg_heart_rate_bpm: None,
                vam_rolling_10s_m_per_h: 920.0,
                distance_to_turnaround_meters: None,
                turnaround_progress: None,
                active_sector: Some(TelemetryDeltaActiveSector {
                    index: 0,
                    timer_seconds: 12.5,
                    elapsed_seconds: 12.5,
                    avg_power_watts: Some(215.0),
                    avg_heart_rate_bpm: None,
                    avg_speed_kmh: Some(24.5),
                    vam_m_per_h: 920.0,
                }),
            }),
        };

        let value = serde_json::to_value(&delta).expect("serialize delta");
        let obj = value.as_object().expect("json object");
        assert_eq!(obj.get("seq").and_then(|v| v.as_u64()), Some(42));
        assert_eq!(obj.get("baseStateSeq").and_then(|v| v.as_u64()), Some(40));
        assert_eq!(
            obj.get("monotonicMs").and_then(|v| v.as_u64()),
            Some(123_456)
        );
        // Optional top-level fields must be omitted when None, never serialized as null.
        assert!(!obj.contains_key("virtual_kinematics"));
        assert!(!obj.contains_key("activity_clock"));

        let telemetry = obj
            .get("telemetry")
            .and_then(|v| v.as_object())
            .expect("telemetry map");
        assert!(telemetry.contains_key("power"));
        assert!(telemetry.contains_key("raw_trainer_speed"));
        assert!(!telemetry.contains_key("cadence"));
        assert!(!telemetry.contains_key("heart_rate"));
        assert!(!telemetry.contains_key("speed"));

        let lap = obj
            .get("current_lap")
            .and_then(|v| v.as_object())
            .expect("current_lap");
        assert_eq!(
            lap.get("phase").and_then(|v| v.as_str()),
            Some("in_segment")
        );
    }

    #[test]
    fn command_settlement_omits_optional_fields() {
        let settlement = CommandSettlement {
            request_id: "req-1".to_string(),
            outcome: CommandSettlementOutcome::Confirmed,
            error_code: None,
            detail: None,
        };
        let obj = serde_json::to_value(&settlement)
            .expect("serialize settlement")
            .as_object()
            .expect("object")
            .clone();
        assert_eq!(
            obj.get("request_id").and_then(|v| v.as_str()),
            Some("req-1")
        );
        assert_eq!(
            obj.get("outcome").and_then(|v| v.as_str()),
            Some("confirmed")
        );
        assert!(!obj.contains_key("error_code"));
        assert!(!obj.contains_key("detail"));
    }

    #[test]
    fn py_round_half_up_matches_python_decimal_round_half_up() {
        assert_eq!(py_round_half_up(0.5).unwrap(), 1);
        assert_eq!(py_round_half_up(1.5).unwrap(), 2);
        assert_eq!(py_round_half_up(2.5).unwrap(), 3);
        assert_eq!(py_round_half_up(20.5).unwrap(), 21);
        assert_eq!(py_round_half_up(21.5).unwrap(), 22);
        assert_eq!(py_round_half_up(-0.5).unwrap(), -1);
        assert_eq!(py_round_half_up(-2.5).unwrap(), -3);
        assert_eq!(py_round_half_up(1e-5).unwrap(), 0);
        assert!(py_round_half_up(f64::NAN).is_err());
        assert!(py_round_half_up(f64::INFINITY).is_err());
    }



    #[test]
    fn workout_from_catalog_dict_validates_steady_ramp_free_ride_and_metrics() {
        let steady_legacy = serde_json::json!({
            "id": "first-loop",
            "name": "First Loop",
            "steps": [{
                "id": "steady",
                "durationSeconds": 10,
                "powerTarget": {"basis": "FTP_RATIO", "shape": "STEADY", "value": 0.6},
                "controlModePreset": "ERG"
            }]
        });
        let setup = ActivitySetup::new("first-loop", 251, 100, ControlMode::Erg).unwrap();
        assert!(workout_from_catalog_dict(&steady_legacy, &setup, false).is_err());
        let workout = workout_from_catalog_dict(&steady_legacy, &setup, true).unwrap();
        assert_eq!(workout.steps[0].target_watts, None);
        assert_eq!(workout.steps[0].raw_target_ratio, Some(0.6));
        assert_eq!(workout.steps[0].target_shape, TargetShape::Steady);

        let ramp_legacy = serde_json::json!({
            "id": "first-loop",
            "name": "First Loop",
            "steps": [{
                "id": "ramp",
                "durationSeconds": 10,
                "powerTarget": {"basis": "FTP_RATIO", "shape": "RAMP", "start": 0.5, "end": 0.6}
            }]
        });
        let setup2 = ActivitySetup::new("first-loop", 250, 100, ControlMode::Erg).unwrap();
        let ramp = workout_from_catalog_dict(&ramp_legacy, &setup2, true).unwrap();
        assert_eq!(ramp.steps[0].target_shape, TargetShape::Ramp);
        assert_eq!(ramp.steps[0].raw_target_start_ratio, Some(0.5));
        assert_eq!(ramp.steps[0].raw_target_end_ratio, Some(0.6));

        // Step without power target MUST preset FREE_RIDE.
        let missing_preset = serde_json::json!({
            "id": "first-loop",
            "name": "First Loop",
            "steps": [{
                "id": "free",
                "durationSeconds": 10,
                "powerTarget": null
            }]
        });
        assert!(workout_from_catalog_dict(&missing_preset, &setup2, true).is_err());
    }

    #[test]
    fn activity_and_segment_setup_validation_matches_python() {
        assert!(ActivitySetup::new("w1", 250, 100, ControlMode::Erg).is_ok());
        assert!(ActivitySetup::new("w1", 99, 100, ControlMode::Erg).is_err());
        assert!(ActivitySetup::new("w1", 501, 100, ControlMode::Erg).is_err());
        assert!(ActivitySetup::new("w1", 250, 49, ControlMode::Erg).is_err());
        assert!(ActivitySetup::new("w1", 250, 126, ControlMode::Erg).is_err());
        assert!(ActivitySetup::new("w1", 250, 100, ControlMode::Sim).is_err());

        let mut seg = SegmentSetup::new("seg-1");
        assert!(seg.validate().is_ok());
        seg.trainer_difficulty_percent = 29;
        assert!(seg.validate().is_err());
        seg.trainer_difficulty_percent = 100;
        seg.global_control_mode = ControlMode::Erg;
        assert!(seg.validate().is_err());
    }

    #[test]
    fn owner_scope_and_activity_id_validators_match_fit_recording() {
        assert!(is_valid_owner_scope("guest"));
        let valid_user = format!("user:{}", "a".repeat(64));
        assert!(is_valid_owner_scope(&valid_user));
        assert!(!is_valid_owner_scope("user:short"));
        assert!(!is_valid_owner_scope(&format!("user:{}", "A".repeat(64))));
        assert!(!is_valid_owner_scope("../guest"));

        assert!(is_valid_activity_id("12345678-1234-4123-8123-123456789abc"));
        assert!(!is_valid_activity_id(
            "12345678-1234-4123-8123-123456789ABC"
        ));
        assert!(!is_valid_activity_id("not-a-uuid"));
        assert!(is_valid_activity_id(&new_uuid_v4()));

        assert_eq!(
            format_utc_rfc3339(1_764_748_800, 0).unwrap(),
            "2025-12-03T08:00:00Z"
        );
        assert!(parse_rfc3339_with_offset("2026-11-12T07:59:59+08:00").is_ok());
        assert!(parse_rfc3339_with_offset("2026-11-12T07:59:59").is_err());
    }

    #[test]
    fn decimal_from_f64_guards_sub_1e12_high_precision_floats() {
        // 17-digit scientific float at ~1e-13 has 29 decimal places (> rust_decimal max 28).
        assert_eq!(
            decimal_from_f64(1.2345678901234567e-13).unwrap(),
            Decimal::ZERO
        );
        assert_eq!(
            decimal_from_f64(-9.876543210987654e-13).unwrap(),
            Decimal::ZERO
        );
        assert_eq!(py_round_half_up(1.2345678901234567e-13).unwrap(), 0);
    }
}
