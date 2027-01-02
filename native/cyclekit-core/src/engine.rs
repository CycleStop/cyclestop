//! Pure-Rust Sans-I/O training engine facade (`WP-M1-06`).
//!
//! Coordinates `ActivityEngine`, `ControlArbiter`, `TelemetryStore`, `VirtualKinematicsEngine`,
//! `SegmentSession`, `SimGradeController`, `ActivityResultBuilder`, `FitActivityRecorder`,
//! `TrainingContextCache`, and (under `#[cfg(feature = "fake-adapter")]`) `FakeTransport`.
//!
//! Zero OS wall-clock calls and zero async-runtime dependencies: callers inject `EngineTime`
//! (`mono_s`, `wall_unix_s`, `utc_offset_s`) explicitly, ensuring 100% deterministic replay and
//! clean iPadOS Swift UniFFI export.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::activity::ActivityEngine;
use crate::config::{HealthSummary, RuntimeConfig};
use crate::control_arbiter::{ControlArbiter, EndOperationRecord, EndOperationStatus};
use crate::control_session::{ReleaseConfirmationLevel, ReleaseStepFact};
use crate::domain::{
    ActivityResult, ActivitySetup, ActivityState, CapabilitySummary, CommandResult,
    CommandSettlement, CommandSettlementOutcome, CommandStatus, ConnectionState, ControlMode,
    CurrentLapSnapshot, DeviceKind, DeviceState, DiscoveredDevice, LapPhase, PowerRange,
    ScanStatus, SegmentPhase, SegmentSetup, TargetShape, TelemetryDelta, TelemetryMetric, Workout,
    format_utc_rfc3339, is_valid_owner_scope, new_uuid_v4, parse_rfc3339_with_offset,
    workout_from_catalog_dict, workout_from_dict,
};
use crate::error::CycleKitCoreError;
#[cfg(feature = "fake-adapter")]
use crate::fake::{
    FakeCommandOutcome, FakeEvent, FakeReleaseConfirmation, FakeTransport, release_confirmation,
};
use crate::fit::encoder::{
    BLE_DEVICE_TYPE_BIKE_POWER, BLE_DEVICE_TYPE_BIKE_SPEED_CADENCE, BLE_DEVICE_TYPE_BIKE_TRAINER,
    BLE_DEVICE_TYPE_HEART_RATE, FitDeviceInfo, FitLapBoundary, FitLapTrigger,
    SOURCE_TYPE_BLUETOOTH_LOW_ENERGY,
};
use crate::fit::recorder::{
    FitActivityRecorder, FitRecorderConfig, FitTelemetryInput, FitVirtualRecord,
    recover_pending_recordings,
};
use crate::kinematics::{DT, VirtualKinematicsEngine, disabled_kinematics};
use crate::result::{ActivityResultBuilder, AdjustmentRecordParams, CloseoutFacts};
use crate::segment::{SegmentRoute, SegmentSession, SimGradeController};
use crate::targets::{load_builtin_workouts_from_dir, load_catalog_workout_from_file};
use crate::telemetry::TelemetryStore;
use crate::training_context::{TrainingContextCache, build_workout_details_json};

/// Explicit time snapshot passed into `CycleKitCoreEngine` (zero OS clock dependency).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EngineTime {
    pub mono_s: f64,
    pub wall_unix_s: f64,
    pub utc_offset_s: i32,
}

impl EngineTime {
    pub fn new(mono_s: f64, wall_unix_s: f64, utc_offset_s: i32) -> Self {
        Self {
            mono_s,
            wall_unix_s,
            utc_offset_s,
        }
    }

    pub fn wall_iso(&self) -> String {
        format_utc_iso_py_style(self.wall_unix_s)
    }

    pub fn monotonic_ms(&self) -> u64 {
        (self.mono_s.max(0.0) * 1000.0).round() as u64
    }
}

/// Formats a UTC Unix timestamp matching Python's `datetime.fromtimestamp(ts, timezone.utc).isoformat()`.
fn format_utc_iso_py_style(wall_unix_s: f64) -> String {
    let whole = wall_unix_s.floor() as i64;
    let frac_us = ((wall_unix_s - whole as f64) * 1_000_000.0).round() as i64;
    let (secs, nanos) = if frac_us >= 1_000_000 {
        (whole + 1, 0u32)
    } else if frac_us < 0 {
        (whole, 0u32)
    } else {
        (whole, (frac_us as u32) * 1000)
    };
    let rfc =
        format_utc_rfc3339(secs, nanos).unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string());
    // Convert trailing `Z` to `+00:00` and preserve microsecond precision when fractional.
    if let Some(stem) = rfc.strip_suffix('Z') {
        if nanos > 0
            && let Some((base, frac)) = stem.split_once('.')
        {
            let padded = format!("{frac:0<6}");
            return format!("{base}.{}+00:00", &padded[..6]);
        }
        format!("{stem}+00:00")
    } else {
        rfc
    }
}

/// Initialization options for `CycleKitCoreEngine`.
#[derive(Debug, Clone, Default)]
pub struct EngineOptions {
    pub user_data_dir: Option<PathBuf>,
    pub training_state_path: Option<PathBuf>,
    pub fixture_dir: Option<PathBuf>,
    pub initial_time: Option<EngineTime>,
}

/// Outbound push frames emitted by `CycleKitCoreEngine` for N-API / UniFFI hosts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum EnginePushEvent {
    StateSnapshot(Value),
    TelemetryDelta(Box<TelemetryDelta>),
    CommandSettled {
        settlement: CommandSettlement,
        snapshot: Option<Value>,
    },
    DeviceEvent(Value),
    Warning {
        code: String,
        message: String,
        details: Option<Value>,
    },
}

/// Live lap tracker matching `service.py:CurrentLapTracker` (`service.py:29-65`).
#[derive(Debug, Clone)]
struct CurrentLapTracker {
    lap_index: u32,
    timer_seconds: f64,
    distance_meters: f64,
    ascent_meters: f64,
    sums: [f64; 3],
    weights: [f64; 3],
}

impl CurrentLapTracker {
    fn new(lap_index: u32) -> Self {
        Self {
            lap_index,
            timer_seconds: 0.0,
            distance_meters: 0.0,
            ascent_meters: 0.0,
            sums: [0.0; 3],
            weights: [0.0; 3],
        }
    }

    fn add(
        &mut self,
        duration: f64,
        distance: f64,
        ascent: f64,
        samples: (Option<f64>, Option<f64>, Option<f64>),
    ) {
        if duration > 0.0 {
            self.timer_seconds += duration;
            for (idx, sample) in [samples.0, samples.1, samples.2].into_iter().enumerate() {
                if let Some(v) = sample.filter(|x| x.is_finite()) {
                    self.sums[idx] += v * duration;
                    self.weights[idx] += duration;
                }
            }
        }
        if distance > 0.0 {
            self.distance_meters += distance;
        }
        if ascent > 0.0 {
            self.ascent_meters += ascent;
        }
    }

    fn average(&self, idx: usize) -> Option<f64> {
        (self.weights[idx] > 0.0).then(|| self.sums[idx] / self.weights[idx])
    }

    fn snapshot(&self, label: String, phase: LapPhase) -> CurrentLapSnapshot {
        CurrentLapSnapshot {
            lap_index: self.lap_index,
            label,
            phase,
            timer_seconds: self.timer_seconds,
            distance_meters: self.distance_meters,
            ascent_meters: self.ascent_meters,
            avg_power_watts: self.average(0),
            avg_cadence_rpm: self.average(1),
            avg_heart_rate_bpm: self.average(2),
            avg_speed_kmh: (self.timer_seconds > 0.0 && self.distance_meters > 0.0)
                .then(|| self.distance_meters * 3.6 / self.timer_seconds),
        }
    }
}

/// Optional deterministic UUID generator (used by golden FSM tests to match Python `export-golden-fixtures.py`).
#[derive(Debug, Clone)]
struct DeterministicUuidGen {
    seed: String,
    counter: u64,
}

impl DeterministicUuidGen {
    fn new(seed: impl Into<String>) -> Self {
        Self {
            seed: seed.into(),
            counter: 0,
        }
    }

    fn next_uuid(&mut self) -> String {
        use sha2::{Digest, Sha256};
        self.counter += 1;
        let mut hasher = Sha256::new();
        hasher.update(format!("{}:{}", self.seed, self.counter).as_bytes());
        let digest = hasher.finalize();
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        bytes[6] = (bytes[6] & 0x0F) | 0x40;
        bytes[8] = (bytes[8] & 0x3F) | 0x80;
        uuid::Uuid::from_bytes(bytes).to_string()
    }
}

/// Control operation forwarded from `CycleKitCoreEngine` to an external hardware transport
/// (such as `cyclekit-napi`'s BLE host) without introducing OS or async dependencies into `cyclekit-core`.
#[derive(Debug, Clone, PartialEq)]
pub enum ExternalControlRequest {
    RequestControl,
    SetErg {
        watts: i32,
    },
    SetFreeRide,
    SetSim {
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    },
    SetManual {
        level: i32,
    },
    Release {
        reacquire: bool,
    },
}

/// Terminal outcome returned by an [`ExternalControlExecutor`] back to `CycleKitCoreEngine`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalControlOutcome {
    pub response_code: String,
    pub timed_out: bool,
    pub error_code: Option<String>,
    pub error: Option<String>,
    pub release_confirmation: Option<ReleaseConfirmationLevel>,
    pub release_steps: Vec<ReleaseStepFact>,
}

/// Pure-Rust synchronous callback interface allowing host runtimes (`cyclekit-napi` / iPadOS Swift)
/// to execute real BLE trainer control writes triggered by `CycleKitCoreEngine`.
pub trait ExternalControlExecutor: Send + Sync + std::fmt::Debug {
    fn execute(&self, request: ExternalControlRequest) -> ExternalControlOutcome;
}

/// Pure-Rust Sans-I/O training engine facade (`CycleKitCoreEngine`).
#[derive(Debug, Clone)]
pub struct CycleKitCoreEngine {
    config: RuntimeConfig,
    sequence: u64,
    last_state_seq: u64,
    activity_revision: u64,
    session_id: Option<String>,
    user_data_dir: Option<PathBuf>,
    fixture_dir: Option<PathBuf>,
    last_time: EngineTime,
    devices: DeviceState,
    telemetry: TelemetryStore,
    arbiter: ControlArbiter,
    activity: Option<ActivityEngine>,
    kinematics: Option<VirtualKinematicsEngine>,
    kinematics_at: f64,
    kinematics_remainder: f64,
    segment: Option<SegmentSession>,
    sim_controller: Option<SimGradeController>,
    current_lap: CurrentLapTracker,
    result_builder: Option<ActivityResultBuilder>,
    activity_result: Option<ActivityResult>,
    result_projection: Value,
    fit_recorder: Option<FitActivityRecorder>,
    legacy_fit_v1_compat: bool,
    peripheral_fit_devices: HashMap<DeviceKind, FitDeviceInfo>,
    vertical_speed_ema_mps: Option<f64>,
    training_context: TrainingContextCache,
    last_end: Option<Value>,
    last_error: Option<Value>,
    operation_log: Vec<Value>,
    diagnostic_events: Vec<Value>,
    reports: BTreeMap<String, Value>,
    had_trainer_connection: bool,
    wait_deadline: Option<f64>,
    pending_pushes: Vec<EnginePushEvent>,
    deterministic_uuids: Option<DeterministicUuidGen>,
    external_control: Option<Arc<dyn ExternalControlExecutor>>,
    #[cfg(feature = "fake-adapter")]
    fake_transport: Option<FakeTransport>,
    #[cfg(feature = "fake-adapter")]
    held_background_sim_grade: Option<f64>,
    #[cfg(feature = "fake-adapter")]
    last_fake_telemetry_at: Option<f64>,
}

impl CycleKitCoreEngine {
    /// Creates a new engine with default options (M0-compatible constructor).
    pub fn new(config: RuntimeConfig) -> Self {
        Self::with_options(config, EngineOptions::default())
    }

    /// Creates a new engine with explicit paths and initial deterministic time.
    pub fn with_options(config: RuntimeConfig, options: EngineOptions) -> Self {
        let initial_time = options
            .initial_time
            .unwrap_or_else(|| EngineTime::new(0.0, 0.0, 0));
        let telemetry = TelemetryStore::from_config(&config);
        let training_context =
            TrainingContextCache::new(options.training_state_path, initial_time.wall_iso());
        Self {
            config,
            sequence: 0,
            last_state_seq: 0,
            activity_revision: 0,
            session_id: None,
            user_data_dir: options.user_data_dir,
            fixture_dir: options.fixture_dir,
            last_time: initial_time,
            devices: DeviceState::default(),
            telemetry,
            arbiter: ControlArbiter::new(),
            activity: None,
            kinematics: None,
            kinematics_at: initial_time.mono_s,
            kinematics_remainder: 0.0,
            segment: None,
            sim_controller: None,
            current_lap: CurrentLapTracker::new(1),
            result_builder: None,
            activity_result: None,
            result_projection: json!({"state": "none"}),
            fit_recorder: None,
            legacy_fit_v1_compat: false,
            peripheral_fit_devices: HashMap::new(),
            vertical_speed_ema_mps: None,
            training_context,
            last_end: None,
            last_error: None,
            operation_log: Vec::new(),
            diagnostic_events: Vec::new(),
            reports: BTreeMap::new(),
            had_trainer_connection: false,
            wait_deadline: None,
            pending_pushes: Vec::new(),
            deterministic_uuids: None,
            external_control: None,
            #[cfg(feature = "fake-adapter")]
            fake_transport: None,
            #[cfg(feature = "fake-adapter")]
            held_background_sim_grade: None,
            #[cfg(feature = "fake-adapter")]
            last_fake_telemetry_at: None,
        }
    }

    /// Enables deterministic UUID generation (for reproducible tests / golden replays).
    pub fn set_deterministic_uuid_seed(&mut self, seed: impl Into<String>) {
        self.deterministic_uuids = Some(DeterministicUuidGen::new(seed));
    }

    /// Toggles legacy FIT v1 byte-exact output mode (used exclusively by historical
    /// Python-Oracle golden SHA-256 regression tests; defaults to `false` in production).
    pub fn set_legacy_fit_v1_compat(&mut self, enabled: bool) {
        self.legacy_fit_v1_compat = enabled;
    }

    fn ble_device_type_for_kind(kind: DeviceKind) -> u8 {
        match kind {
            DeviceKind::Trainer => BLE_DEVICE_TYPE_BIKE_TRAINER,
            DeviceKind::HeartRate => BLE_DEVICE_TYPE_HEART_RATE,
            DeviceKind::PowerMeter => BLE_DEVICE_TYPE_BIKE_POWER,
            DeviceKind::CadenceSpeed => BLE_DEVICE_TYPE_BIKE_SPEED_CADENCE,
        }
    }

    fn connected_fit_devices(&self) -> Vec<FitDeviceInfo> {
        let mut out = Vec::new();
        for kind in [
            DeviceKind::Trainer,
            DeviceKind::PowerMeter,
            DeviceKind::HeartRate,
            DeviceKind::CadenceSpeed,
        ] {
            let connected = match kind {
                DeviceKind::Trainer => self.devices.trainer_connection == ConnectionState::Connected,
                DeviceKind::HeartRate => self.devices.hr_connection == ConnectionState::Connected,
                DeviceKind::PowerMeter => {
                    self.devices.power_meter_connection == ConnectionState::Connected
                }
                DeviceKind::CadenceSpeed => {
                    self.devices.cadence_speed_connection == ConnectionState::Connected
                }
            };
            if connected {
                if let Some(info) = self.peripheral_fit_devices.get(&kind) {
                    out.push(info.clone());
                } else {
                    let label = match kind {
                        DeviceKind::Trainer => self.devices.trainer_label.clone(),
                        DeviceKind::HeartRate => self.devices.hr_label.clone(),
                        DeviceKind::PowerMeter => self.devices.power_meter_id.clone(),
                        DeviceKind::CadenceSpeed => self.devices.cadence_speed_id.clone(),
                    };
                    out.push(FitDeviceInfo::ble_peripheral(
                        Self::ble_device_type_for_kind(kind),
                        label,
                        None,
                        None,
                    ));
                }
            }
        }
        out
    }

    fn record_connected_peripheral(&mut self, kind: DeviceKind, info: FitDeviceInfo) {
        if info.is_empty() {
            return;
        }
        let merged = match self.peripheral_fit_devices.get(&kind) {
            Some(prev) => FitDeviceInfo {
                source_type: info.source_type,
                device_type: info.device_type.or(prev.device_type),
                manufacturer: info.manufacturer.or(prev.manufacturer),
                product: info.product.or(prev.product),
                serial_number: info.serial_number.filter(|&s| s > 0).or(prev.serial_number),
                software_version: info.software_version.or(prev.software_version),
                hardware_version: info.hardware_version.or(prev.hardware_version),
                battery_level: info.battery_level.filter(|&b| b <= 100).or(prev.battery_level),
                battery_status: info.battery_status.or(prev.battery_status),
                product_name: info
                    .product_name
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| prev.product_name.clone()),
            },
            None => info,
        };
        self.peripheral_fit_devices.insert(kind, merged.clone());
        if !self.legacy_fit_v1_compat
            && let Some(ref mut rec) = self.fit_recorder
        {
            rec.on_device_info(merged);
        }
    }

    /// Updates rich peripheral `DeviceInfo(23)` metadata (manufacturer, product, firmware version,
    /// battery level, name) for a connected BLE device without touching control state.
    pub fn update_device_metadata(&mut self, kind: DeviceKind, mut info: FitDeviceInfo) {
        if info.device_type.is_none() {
            info.device_type = Some(Self::ble_device_type_for_kind(kind));
        }
        if info.source_type == 0 {
            info.source_type = SOURCE_TYPE_BLUETOOTH_LOW_ENERGY;
        }
        self.record_connected_peripheral(kind, info);
    }

    fn matches_source_generation(&self, source: &str, generation: Option<u64>) -> bool {
        let expected_gen = match source {
            "trainer" if self.devices.connection_generation > 0 => {
                Some(self.devices.connection_generation)
            }
            "heart_rate" if self.devices.hr_operation_generation > 0 => {
                Some(self.devices.hr_operation_generation)
            }
            _ => generation,
        };
        match (generation, expected_gen) {
            (Some(g), Some(exp)) => g == exp,
            _ => true,
        }
    }

    /// Ingests FTMS trainer resistance level (`0..=254`) for FIT Record Field 10.
    pub fn observe_resistance(
        &mut self,
        value: f64,
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) {
        self.last_time = time;
        if !self.matches_source_generation(source, generation) {
            return;
        }
        self.telemetry.observe_resistance(
            value,
            source,
            generation,
            time.mono_s,
            Some(time.wall_iso()),
        );
    }

    /// Ingests cumulative calories in kcal (FTMS `total_energy` or HRS `energy_expended_kj / 4.184`)
    /// for FIT Record Field 33 and Session/Lap `total_calories`.
    pub fn observe_calories_kcal(
        &mut self,
        kcal: f64,
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) {
        self.last_time = time;
        if !self.matches_source_generation(source, generation) {
            return;
        }
        self.telemetry.observe_calories_kcal(
            kcal,
            source,
            generation,
            time.mono_s,
            Some(time.wall_iso()),
        );
    }

    /// Ingests CPS pedal power balance (`0.0..=100.0`, left% when `known_ref == true`)
    /// for FIT Record Field 30 and Session/Lap `left_right_balance`.
    pub fn observe_left_right_balance(
        &mut self,
        left_pct: f64,
        known_ref: bool,
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) {
        self.last_time = time;
        if !self.matches_source_generation(source, generation) {
            return;
        }
        self.telemetry.observe_left_right_balance(
            left_pct,
            known_ref,
            source,
            generation,
            time.mono_s,
            Some(time.wall_iso()),
        );
    }

    /// Ingests BLE HRS R-R intervals in `1/1024 s` units for FIT `HRV(78)` messages.
    pub fn observe_hrv_rr_1024(
        &mut self,
        rr_intervals_1024: &[u16],
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) {
        self.last_time = time;
        if !self.matches_source_generation(source, generation) {
            return;
        }
        self.telemetry.push_hrv_rr_1024(rr_intervals_1024);
        self.flush_pending_hrv_to_recorder();
    }

    /// Ingests pre-converted HRV R-R intervals in milliseconds (`1..=65534`) for FIT `HRV(78)`.
    pub fn observe_hrv_rr_ms(
        &mut self,
        rr_intervals_ms: &[u16],
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) {
        self.last_time = time;
        if !self.matches_source_generation(source, generation) {
            return;
        }
        self.telemetry.push_hrv_rr_ms(rr_intervals_ms);
        self.flush_pending_hrv_to_recorder();
    }

    fn flush_pending_hrv_to_recorder(&mut self) {
        let pending = self.telemetry.drain_hrv_rr_ms();
        if pending.is_empty() || self.legacy_fit_v1_compat {
            return;
        }
        let is_running = self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::Running);
        if is_running && let Some(ref mut rec) = self.fit_recorder {
            rec.on_hrv_rr_ms(&pending);
        }
    }

    /// Attaches an external hardware control executor (e.g. `cyclekit-napi` BLE host) so all
    /// live riding control commands (`ERG`/`SIM`/`Manual`/`Free Ride`/`Release`) drive real BLE.
    pub fn attach_external_control(&mut self, executor: Arc<dyn ExternalControlExecutor>) {
        self.external_control = Some(executor);
    }

    /// Detaches any previously attached external control executor.
    pub fn detach_external_control(&mut self) {
        self.external_control = None;
    }

    pub fn has_external_control(&self) -> bool {
        self.external_control.is_some()
    }

    #[cfg(feature = "fake-adapter")]
    pub fn attach_fake_transport(&mut self, transport: FakeTransport) {
        self.fake_transport = Some(transport);
    }

    #[cfg(feature = "fake-adapter")]
    pub fn fake_transport(&self) -> Option<&FakeTransport> {
        self.fake_transport.as_ref()
    }

    #[cfg(feature = "fake-adapter")]
    pub fn fake_transport_mut(&mut self) -> Option<&mut FakeTransport> {
        self.fake_transport.as_mut()
    }

    pub fn config(&self) -> &RuntimeConfig {
        &self.config
    }

    pub fn sequence(&self) -> u64 {
        self.sequence
    }

    pub fn last_state_seq(&self) -> u64 {
        self.last_state_seq
    }

    pub fn activity_revision(&self) -> u64 {
        self.activity_revision
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    pub fn health_summary(&self) -> HealthSummary {
        self.config.health_summary()
    }

    pub fn bump_sequence(&mut self) -> u64 {
        self.sequence += 1;
        self.sequence
    }

    pub fn had_trainer_connection(&self) -> bool {
        self.had_trainer_connection
    }

    pub fn is_activity_active(&self) -> bool {
        self.activity.as_ref().is_some_and(|a| {
            matches!(
                a.state,
                ActivityState::Created
                    | ActivityState::WaitingForMotion
                    | ActivityState::Running
                    | ActivityState::Paused
                    | ActivityState::Ending
            )
        })
    }

    pub fn is_segment_mode(&self) -> bool {
        self.segment.is_some()
    }

    pub fn devices(&self) -> &DeviceState {
        &self.devices
    }

    pub fn arbiter(&self) -> &ControlArbiter {
        &self.arbiter
    }

    pub fn activity(&self) -> Option<&ActivityEngine> {
        self.activity.as_ref()
    }

    pub fn activity_result(&self) -> Option<&ActivityResult> {
        self.activity_result.as_ref()
    }

    pub fn last_end(&self) -> Option<&Value> {
        self.last_end.as_ref()
    }

    pub fn segment(&self) -> Option<&SegmentSession> {
        self.segment.as_ref()
    }

    pub fn kinematics_mut(&mut self) -> Option<&mut VirtualKinematicsEngine> {
        self.kinematics.as_mut()
    }

    /// Drains all outbound push events (`state_snapshot`, `telemetry_delta`, `command_settled`,
    /// `device_event`, `warning`) generated since the previous drain.
    pub fn drain_push_events(&mut self) -> Vec<EnginePushEvent> {
        std::mem::take(&mut self.pending_pushes)
    }

    fn next_id(&mut self) -> String {
        if let Some(ref mut det) = self.deterministic_uuids {
            det.next_uuid()
        } else {
            new_uuid_v4()
        }
    }

    pub fn activity_blocks_device_changes(&self) -> bool {
        self.activity.as_ref().is_some_and(|a| {
            matches!(
                a.state,
                ActivityState::WaitingForMotion
                    | ActivityState::Running
                    | ActivityState::Paused
                    | ActivityState::Ending
            )
        })
    }

    pub fn activity_is_ending(&self) -> bool {
        self.activity
            .as_ref()
            .is_some_and(|a| matches!(a.state, ActivityState::Ending))
    }

    /// Read-only BLE heart-rate sensors may be scanned, hot-connected, or hot-swapped
    /// during an active ride (WaitingForMotion / Running / Paused) without disturbing
    /// FTMS resistance control, 3D rendering, or squad room membership.
    pub fn activity_blocks_sensor_change(&self, kind: DeviceKind) -> bool {
        match kind {
            DeviceKind::HeartRate => self.activity_is_ending(),
            _ => self.activity_blocks_device_changes(),
        }
    }

    fn push_state_snapshot(&mut self, time: EngineTime) {
        self.last_time = time;
        self.sequence += 1;
        self.last_state_seq = self.sequence;
        let snap = self.snapshot(time);
        self.pending_pushes
            .push(EnginePushEvent::StateSnapshot(snap));
    }

    fn log_operation(&mut self, code: &str, kind: Option<&str>, message: &str, time: EngineTime) {
        let entry = json!({
            "event_id": self.next_id(),
            "occurred_at": time.wall_unix_s,
            "code": code,
            "kind": kind,
            "message": message,
        });
        self.operation_log.push(entry);
        if self.operation_log.len() > 100 {
            let drain_count = self.operation_log.len() - 50;
            self.operation_log.drain(..drain_count);
        }
    }

    fn emit_settlement(
        &mut self,
        request_id: &str,
        outcome: CommandSettlementOutcome,
        error_code: Option<String>,
        detail: Option<String>,
        time: EngineTime,
    ) {
        let settlement = CommandSettlement {
            request_id: request_id.to_string(),
            outcome,
            error_code,
            detail,
        };
        self.arbiter.record_settlement(settlement.clone());
        self.sequence += 1;
        self.last_state_seq = self.sequence;
        let snap = self.snapshot(time);
        self.pending_pushes.push(EnginePushEvent::CommandSettled {
            settlement,
            snapshot: Some(snap),
        });
    }

    // -----------------------------------------------------------------------
    // Telemetry ingestion & disconnect handling
    // -----------------------------------------------------------------------

    /// Ingests one telemetry observation and advances motion start / result metrics if active.
    pub fn observe_telemetry(
        &mut self,
        metric: TelemetryMetric,
        value: f64,
        source: &str,
        generation: Option<u64>,
        time: EngineTime,
    ) -> Result<(), CycleKitCoreError> {
        self.last_time = time;
        let expected_gen = match source {
            "trainer" if self.devices.connection_generation > 0 => {
                Some(self.devices.connection_generation)
            }
            "heart_rate" if self.devices.hr_operation_generation > 0 => {
                Some(self.devices.hr_operation_generation)
            }
            _ => generation,
        };
        let generation_matches = match (generation, expected_gen) {
            (Some(g), Some(exp)) => g == exp,
            _ => true,
        };
        if !generation_matches {
            return Ok(());
        }
        let stored =
            self.telemetry
                .observe(metric, value, source, time.mono_s, Some(time.wall_iso()))?;
        if !stored {
            return Ok(());
        }

        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_mut())
        {
            let running = activity.state == ActivityState::Running;
            let elapsed = activity.elapsed_seconds(time.mono_s);
            builder.observe(metric, value, elapsed, running, generation_matches);
        }

        // If waiting for motion and fresh pedaling arrived (power/cadence > 0, never speed!),
        // transition to running immediately.
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::WaitingForMotion)
            && self.telemetry.has_fresh_pedaling_motion(time.mono_s)
        {
            let _ = self.start_on_motion(time);
        }
        Ok(())
    }

    /// Ingests a batch of telemetry observations arriving in the same packet/tick
    /// (e.g., an FTMS Indoor Bike Data frame carrying both power and cadence) before
    /// evaluating `WAITING_FOR_MOTION -> RUNNING`.
    pub fn observe_telemetry_batch(
        &mut self,
        observations: &[(TelemetryMetric, f64, &str, Option<u64>)],
        time: EngineTime,
    ) -> Result<(), CycleKitCoreError> {
        self.last_time = time;
        for &(metric, value, source, generation) in observations {
            let expected_gen = match source {
                "trainer" if self.devices.connection_generation > 0 => {
                    Some(self.devices.connection_generation)
                }
                "heart_rate" if self.devices.hr_operation_generation > 0 => {
                    Some(self.devices.hr_operation_generation)
                }
                _ => generation,
            };
            let generation_matches = match (generation, expected_gen) {
                (Some(g), Some(exp)) => g == exp,
                _ => true,
            };
            if !generation_matches {
                continue;
            }
            let stored = self.telemetry.observe(
                metric,
                value,
                source,
                time.mono_s,
                Some(time.wall_iso()),
            )?;
            if !stored {
                continue;
            }
            if let (Some(activity), Some(builder)) =
                (self.activity.as_ref(), self.result_builder.as_mut())
            {
                let running = activity.state == ActivityState::Running;
                let elapsed = activity.elapsed_seconds(time.mono_s);
                builder.observe(metric, value, elapsed, running, generation_matches);
            }
        }
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::WaitingForMotion)
            && self.telemetry.has_fresh_pedaling_motion(time.mono_s)
        {
            let _ = self.start_on_motion(time);
        }
        Ok(())
    }

    /// Handles an unexpected device disconnect (`service.py:2457-2495`).
    pub fn handle_device_disconnect(&mut self, kind: DeviceKind, time: EngineTime) {
        self.last_time = time;
        let source = kind.as_str();
        self.telemetry.invalidate_source(source);
        match kind {
            DeviceKind::Trainer => {
                self.devices.trainer_connection = ConnectionState::Disconnected;
                let active = self.activity.as_ref().is_some_and(|a| {
                    matches!(a.state, ActivityState::Running | ActivityState::Paused)
                });
                self.arbiter
                    .on_trainer_disconnect(&mut self.devices, active, time.mono_s);
                if let Some(ref mut seg) = self.segment
                    && active
                {
                    seg.taint();
                }
            }
            DeviceKind::HeartRate => {
                self.devices.hr_connection = ConnectionState::Disconnected;
            }
            DeviceKind::PowerMeter => {
                self.devices.power_meter_connection = ConnectionState::Disconnected;
            }
            DeviceKind::CadenceSpeed => {
                self.devices.cadence_speed_connection = ConnectionState::Disconnected;
            }
        }
        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_mut())
            && matches!(
                activity.state,
                ActivityState::WaitingForMotion | ActivityState::Running | ActivityState::Paused
            )
        {
            let elapsed = activity.elapsed_seconds(time.mono_s);
            let metrics: &[TelemetryMetric] = match kind {
                DeviceKind::Trainer => &[TelemetryMetric::Power, TelemetryMetric::Cadence],
                DeviceKind::HeartRate => &[TelemetryMetric::HeartRate],
                DeviceKind::PowerMeter => &[TelemetryMetric::Power],
                DeviceKind::CadenceSpeed => &[TelemetryMetric::Cadence],
            };
            for &metric in metrics {
                builder.open_gap(
                    metric,
                    crate::domain::DataGapReason::DeviceDisconnected,
                    elapsed,
                );
            }
        }
        self.pending_pushes
            .push(EnginePushEvent::DeviceEvent(json!({
                "type": "disconnected",
                "kind": kind.as_str(),
            })));
        self.push_state_snapshot(time);
    }

    /// Simulates a disconnect on the attached `FakeTransport` (for tests & fake adapter flows).
    #[cfg(feature = "fake-adapter")]
    pub fn simulate_fake_disconnect(&mut self, kind: DeviceKind, time: EngineTime) {
        if let Some(ref mut fake) = self.fake_transport {
            fake.simulate_disconnect(kind);
            let _ = fake.drain_events();
        }
        self.handle_device_disconnect(kind, time);
    }

    /// Emits periodic simulated trainer/HR telemetry every 0.25s while connected
    /// (`fake.py:256-280`) when `auto_emit_telemetry` is enabled on `FakeTransport`.
    #[cfg(feature = "fake-adapter")]
    pub fn pump_fake_telemetry(&mut self, time: EngineTime) -> bool {
        let should_emit = self.fake_transport.as_ref().is_some_and(|fake| {
            fake.config().auto_emit_telemetry
                && (fake.is_trainer_connected() || fake.is_hr_connected())
                && self
                    .last_fake_telemetry_at
                    .is_none_or(|last| time.mono_s - last >= 0.25)
        });
        if !should_emit {
            return false;
        }
        if let Some(ref mut fake) = self.fake_transport {
            fake.emit_periodic_telemetry_tick();
        }
        self.last_fake_telemetry_at = Some(time.mono_s);
        self.drain_fake_events(time);
        true
    }

    #[cfg(feature = "fake-adapter")]
    fn drain_fake_events(&mut self, time: EngineTime) {
        let events = match self.fake_transport.as_mut() {
            Some(fake) => fake.drain_events(),
            None => return,
        };
        let mut tele_batch: Vec<(TelemetryMetric, f64, String, Option<u64>)> = Vec::new();
        let flush_batch =
            |engine: &mut Self, batch: &mut Vec<(TelemetryMetric, f64, String, Option<u64>)>| {
                if batch.is_empty() {
                    return;
                }
                let refs: Vec<(TelemetryMetric, f64, &str, Option<u64>)> = batch
                    .iter()
                    .map(|(m, v, s, g)| (*m, *v, s.as_str(), *g))
                    .collect();
                let _ = engine.observe_telemetry_batch(&refs, time);
                batch.clear();
            };

        for event in events {
            match event {
                FakeEvent::Telemetry {
                    metric,
                    value,
                    source,
                    generation,
                } => {
                    tele_batch.push((metric, value, source, generation));
                }
                FakeEvent::Disconnected { kind, .. } => {
                    flush_batch(self, &mut tele_batch);
                    self.handle_device_disconnect(kind, time);
                }
                FakeEvent::Discovered { device } => {
                    flush_batch(self, &mut tele_batch);
                    self.pending_pushes
                        .push(EnginePushEvent::DeviceEvent(json!({
                            "type": "discovered",
                            "device": device,
                        })));
                }
                FakeEvent::LateControlResponse { opcode, result } => {
                    flush_batch(self, &mut tele_batch);
                    self.pending_pushes
                        .push(EnginePushEvent::DeviceEvent(json!({
                            "type": "late_control_response",
                            "opcode": opcode,
                            "result": result,
                        })));
                }
            }
        }
        flush_batch(self, &mut tele_batch);
    }

    // -----------------------------------------------------------------------
    // Unified RPC command dispatcher (`runtimeBridge.ts` + `api.py`)
    // -----------------------------------------------------------------------

    /// Dispatches any `WorkerMethod` command with JSON parameters and explicit `EngineTime`.
    pub fn dispatch_command(
        &mut self,
        method: &str,
        params: &Value,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<Value, CycleKitCoreError> {
        self.last_time = time;
        match method {
            "runtime.ping" => Ok(json!({"pong": true, "reply": "pong"})),
            "runtime.health" => serde_json::to_value(self.health_summary()).map_err(ser_err),
            "runtime.snapshot" => Ok(self.snapshot(time)),
            "runtime.shutdown" => {
                let req_id = params
                    .get("request_id")
                    .or_else(|| params.get("requestId"))
                    .and_then(Value::as_str);
                let budget_ms = params
                    .get("budgetMs")
                    .or_else(|| params.get("budget_ms"))
                    .and_then(Value::as_u64)
                    .map(|v| v as u32);
                Ok(self.shutdown(time, req_id, budget_ms))
            }
            "devices.scan" => {
                let timeout = params
                    .get("timeout_seconds")
                    .or_else(|| params.get("timeoutSeconds"))
                    .and_then(Value::as_f64)
                    .unwrap_or(self.config.device_scan_window_seconds);
                let sensor_kind = params
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(parse_device_kind)
                    .transpose()?;
                self.start_scan_for_kind(timeout, sensor_kind, time)
            }
            "devices.discover" => self.discover_devices(time),
            "devices.connect" => {
                let kind_str = params
                    .get("kind")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("devices.connect requires kind"))?;
                let device_id = params
                    .get("device_id")
                    .or_else(|| params.get("deviceId"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| invalid_input("devices.connect requires device_id"))?;
                let kind = parse_device_kind(kind_str)?;
                self.connect_device(kind, device_id, time)
            }
            "devices.disconnect" => {
                let kind_str = params
                    .get("kind")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("devices.disconnect requires kind"))?;
                let kind = parse_device_kind(kind_str)?;
                self.disconnect_device(kind, time)
            }
            "devices.reconnect" => {
                let kind_str = params
                    .get("kind")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("devices.reconnect requires kind"))?;
                let kind = parse_device_kind(kind_str)?;
                let device_id = params
                    .get("device_id")
                    .or_else(|| params.get("deviceId"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| match kind {
                        DeviceKind::Trainer => self.devices.trainer_id.clone(),
                        DeviceKind::HeartRate => self.devices.hr_id.clone(),
                        _ => None,
                    })
                    .ok_or_else(|| invalid_input("devices.reconnect requires bound device_id"))?;
                self.reconnect_device(kind, &device_id, time)
            }
            "devices.recover_control" | "activity.recover_control" => {
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.recover_control(time, Some(&req))?;
                serde_json::to_value(cmd).map_err(ser_err)
            }
            "workouts.list" => self.list_workouts(),
            "workouts.get" | "workout.details" | "agent.read_workout_details" => {
                Ok(self.read_workout_details(time))
            }
            "segments.list" => Ok(json!({"segments": []})),
            "activity.create" => self.create_activity_from_params(params, time),
            "activity.create_segment" => self.create_segment_from_params(params, time),
            "activity.start" => {
                let clicked_at = params
                    .get("clicked_at")
                    .or_else(|| params.get("clickedAt"))
                    .and_then(Value::as_str);
                if let Some(ts) = clicked_at {
                    parse_rfc3339_with_offset(ts)?;
                }
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.start_activity(clicked_at, time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.intensity" => {
                let percent = params
                    .get("percent")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| invalid_input("activity.intensity requires integer percent"))?
                    as i32;
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.set_intensity(percent, time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.mode" => {
                let mode_str = params
                    .get("mode")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("activity.mode requires mode"))?;
                let mode = ControlMode::parse_case_insensitive(mode_str)?;
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.set_mode(mode, time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.segment_enter" | "activity.enter_segment" => {
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.enter_segment_lead_in(time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.trainer_difficulty" | "activity.difficulty" => {
                let percent = params
                    .get("percent")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| {
                        invalid_input("activity.trainer_difficulty requires integer percent")
                    })? as i32;
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.set_trainer_difficulty(percent, time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.pause" => {
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.pause_activity(time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.resume" => {
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.resume_activity(time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.skip" => {
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.skip_activity(time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.diagnostic_apply" => {
                let mode_str = params
                    .get("mode")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("activity.diagnostic_apply requires mode"))?;
                let mode = ControlMode::parse_case_insensitive(mode_str)?;
                let diag_params = params
                    .get("parameters")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let req = request_id
                    .map(str::to_string)
                    .unwrap_or_else(|| self.next_id());
                let cmd = self.diagnostic_apply(mode, &diag_params, time, Some(&req))?;
                Ok(json!({
                    "accepted": true,
                    "command": cmd,
                }))
            }
            "activity.end" => {
                let req_id = params
                    .get("request_id")
                    .or_else(|| params.get("requestId"))
                    .and_then(Value::as_str)
                    .or(request_id)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| invalid_input("activity.end requires request_id"))?;
                let reason = params
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("early_end");
                let op = self.admit_and_end_activity(reason, req_id, time)?;
                Ok(json!({
                    "accepted": true,
                    "end_operation_id": op.id,
                }))
            }
            "activity.result" => self.read_activity_result(),
            "activity.diagnostics" => {
                let sid = params
                    .get("session_id")
                    .or_else(|| params.get("sessionId"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid_input("activity.diagnostics requires session_id"))?;
                self.diagnostic_report(sid)
            }
            "activity.recover_recordings" => self.recover_recordings(),
            "agent.read_training_state" | "training_context.read" => Ok(self.read_training_state()),
            other => Err(CycleKitCoreError::Unsupported {
                code: "UNKNOWN_METHOD".to_string(),
                message: format!("unknown runtime command method: {other}"),
            }),
        }
    }

    // -----------------------------------------------------------------------
    // Device operations
    // -----------------------------------------------------------------------

    pub fn start_scan(
        &mut self,
        timeout_seconds: f64,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        self.start_scan_for_kind(timeout_seconds, None, time)
    }

    pub fn start_scan_for_kind(
        &mut self,
        timeout_seconds: f64,
        sensor_kind: Option<DeviceKind>,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        let blocked = match sensor_kind {
            Some(kind) => self.activity_blocks_sensor_change(kind),
            None => self.activity_blocks_device_changes(),
        };
        if blocked {
            return Err(CycleKitCoreError::InvalidState {
                message: "device changes are unavailable during an active workout".to_string(),
            });
        }
        let max_window = if sensor_kind == Some(DeviceKind::HeartRate) && self.activity_blocks_device_changes() {
            self.config.device_scan_window_seconds.min(12.0)
        } else {
            self.config.device_scan_window_seconds
        };
        let clamped = timeout_seconds.clamp(0.1, max_window);
        self.devices.scan_generation += 1;
        self.devices.scan_status = crate::domain::ScanStatus::Scanning;
        self.devices.scan_started_at = Some(time.mono_s);
        self.devices.scan_deadline = Some(time.mono_s + clamped);

        #[cfg(feature = "fake-adapter")]
        if let Some(ref mut fake) = self.fake_transport {
            let (mut discovered, _) = fake.discover(clamped)?;
            if let Some(kind) = sensor_kind {
                discovered.retain(|d| d.kind == kind);
            }
            self.devices.discovered = discovered;
            self.devices.scan_status = crate::domain::ScanStatus::Completed;
            self.drain_fake_events(time);
        }

        let response = json!({
            "accepted": true,
            "generation": self.devices.scan_generation,
            "status": self.devices.scan_status,
            "started_at": self.devices.scan_started_at,
            "deadline": self.devices.scan_deadline,
            "devices": self.devices.discovered,
        });
        self.push_state_snapshot(time);
        Ok(response)
    }

    pub fn discover_devices(&mut self, time: EngineTime) -> Result<Value, CycleKitCoreError> {
        let _ = self.start_scan(self.config.device_scan_window_seconds, time)?;
        Ok(json!({ "devices": self.devices.discovered }))
    }

    pub fn connect_device(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        if self.activity_blocks_sensor_change(kind) {
            return Err(CycleKitCoreError::InvalidState {
                message: "device changes are unavailable during an active workout".to_string(),
            });
        }
        self.connect_device_internal(kind, device_id, false, time)
    }

    /// Starts a non-blocking external BLE scan (matching `service.py:262-292`): marks
    /// `scan_status = Scanning`, bumps `scan_generation`, clears `discovered`, and pushes
    /// an immediate `state_snapshot` while background discovery streams results.
    pub fn begin_external_scan(
        &mut self,
        timeout_seconds: f64,
        time: EngineTime,
    ) -> Result<(u64, Value), CycleKitCoreError> {
        self.begin_external_scan_for_kind(timeout_seconds, None, time)
    }

    pub fn begin_external_scan_for_kind(
        &mut self,
        timeout_seconds: f64,
        sensor_kind: Option<DeviceKind>,
        time: EngineTime,
    ) -> Result<(u64, Value), CycleKitCoreError> {
        self.last_time = time;
        let blocked = match sensor_kind {
            Some(kind) => self.activity_blocks_sensor_change(kind),
            None => self.activity_blocks_device_changes(),
        };
        if blocked {
            return Err(CycleKitCoreError::InvalidState {
                message: "device changes are unavailable during an active workout".to_string(),
            });
        }
        let max_window = if sensor_kind == Some(DeviceKind::HeartRate) && self.activity_blocks_device_changes() {
            self.config.device_scan_window_seconds.min(12.0)
        } else {
            self.config.device_scan_window_seconds
        };
        let clamped = timeout_seconds.clamp(0.1, max_window);
        self.devices.scan_generation += 1;
        let generation = self.devices.scan_generation;
        self.devices.scan_status = ScanStatus::Scanning;
        self.devices.scan_started_at = Some(time.mono_s);
        self.devices.scan_deadline = Some(time.mono_s + clamped);
        self.devices.discovered.clear();
        let response = json!({
            "accepted": true,
            "generation": generation,
            "status": self.devices.scan_status,
            "started_at": self.devices.scan_started_at,
            "deadline": self.devices.scan_deadline,
            "devices": self.devices.discovered,
        });
        self.push_state_snapshot(time);
        Ok((generation, response))
    }

    /// Streams incremental BLE scan discoveries for `generation` into `engine.devices` and pushes
    /// an immediate `state_snapshot`. Ignores stale generations cleanly.
    pub fn update_external_scan_progress(
        &mut self,
        generation: u64,
        devices: Vec<DiscoveredDevice>,
        time: EngineTime,
    ) -> bool {
        if self.devices.scan_generation != generation {
            return false;
        }
        self.last_time = time;
        self.devices.discovered = devices;
        self.push_state_snapshot(time);
        true
    }

    /// Marks an external BLE scan for `generation` as finished (`Completed` or `Error`) and
    /// pushes the final `state_snapshot`. Ignores stale generations cleanly.
    pub fn finish_external_scan(
        &mut self,
        generation: u64,
        devices: Option<Vec<DiscoveredDevice>>,
        status: ScanStatus,
        time: EngineTime,
    ) -> bool {
        if self.devices.scan_generation != generation {
            return false;
        }
        self.last_time = time;
        if let Some(list) = devices {
            self.devices.discovered = list;
        }
        self.devices.scan_status = status;
        self.push_state_snapshot(time);
        true
    }

    /// Synchronizes external BLE scan discoveries into `engine.devices` (`P0-1`).
    pub fn sync_external_scan_results(&mut self, devices: Vec<DiscoveredDevice>, time: EngineTime) {
        self.last_time = time;
        self.devices.scan_generation += 1;
        self.devices.scan_status = ScanStatus::Completed;
        self.devices.scan_started_at = Some(time.mono_s);
        self.devices.scan_deadline = Some(time.mono_s);
        self.devices.discovered = devices;
        self.push_state_snapshot(time);
    }

    /// Synchronizes an external BLE connect or `#11` reconnect directly into `engine.devices`
    /// (`P0-1`, `P0-5`). Enforces original bound `device_id` on reconnect and preserves
    /// `control_uncertain = true` + `recovery_required = true` on trainer reconnect!
    pub fn sync_external_device_connected(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        label: &str,
        capabilities: Option<CapabilitySummary>,
        is_reconnect: bool,
        time: EngineTime,
    ) -> Result<u64, CycleKitCoreError> {
        self.last_time = time;
        if is_reconnect {
            let expected_bound = match kind {
                DeviceKind::Trainer => self.devices.trainer_id.as_deref(),
                DeviceKind::HeartRate => self.devices.hr_id.as_deref(),
                DeviceKind::PowerMeter => self.devices.power_meter_id.as_deref(),
                DeviceKind::CadenceSpeed => self.devices.cadence_speed_id.as_deref(),
            };
            if let Some(bound_id) = expected_bound
                && bound_id != device_id
            {
                return Err(CycleKitCoreError::ControlBlocked {
                    code: "RECONNECT_DEVICE_MISMATCH".to_string(),
                    message: format!(
                        "reconnect target '{device_id}' does not match bound {} '{bound_id}'",
                        kind.as_str()
                    ),
                });
            }
        }

        let generation = match kind {
            DeviceKind::Trainer => {
                self.devices.connection_generation += 1;
                self.devices.trainer_operation_generation += 1;
                let conn_gen = self.devices.connection_generation;
                self.arbiter
                    .clear_quarantine_for_new_connection(&mut self.devices);
                if let Some(c) = capabilities {
                    self.devices.capabilities = c;
                }
                if let Some(ref mut act) = self.activity
                    && matches!(
                        act.state,
                        ActivityState::Created | ActivityState::WaitingForMotion
                    )
                    && let Some(pr) = self.devices.capabilities.power_range
                {
                    act.power_range = Some(pr);
                }
                self.devices.trainer_connection = ConnectionState::Connected;
                self.devices.trainer_id = Some(device_id.to_string());
                self.devices.trainer_label = Some(label.to_string());
                self.devices.control_acquired = false;
                self.devices.control_uncertain = is_reconnect;
                self.devices.recovery_required = is_reconnect;
                self.arbiter.clear_alert("trainer_disconnected");
                self.had_trainer_connection = true;
                conn_gen
            }
            DeviceKind::HeartRate => {
                self.devices.hr_operation_generation += 1;
                self.devices.hr_connection = ConnectionState::Connected;
                self.devices.hr_id = Some(device_id.to_string());
                self.devices.hr_label = Some(label.to_string());
                self.devices.hr_operation_generation
            }
            DeviceKind::PowerMeter => {
                self.devices.power_meter_connection = ConnectionState::Connected;
                self.devices.power_meter_id = Some(device_id.to_string());
                self.devices.connection_generation
            }
            DeviceKind::CadenceSpeed => {
                self.devices.cadence_speed_connection = ConnectionState::Connected;
                self.devices.cadence_speed_id = Some(device_id.to_string());
                self.devices.connection_generation
            }
        };

        self.record_connected_peripheral(
            kind,
            FitDeviceInfo::ble_peripheral(
                Self::ble_device_type_for_kind(kind),
                Some(label.to_string()),
                None,
                None,
            ),
        );

        self.log_operation(
            if is_reconnect {
                "device_reconnected"
            } else {
                "device_connected"
            },
            Some(kind.as_str()),
            "connected",
            time,
        );
        self.pending_pushes
            .push(EnginePushEvent::DeviceEvent(json!({
                "type": if is_reconnect { "reconnected" } else { "connected" },
                "kind": kind.as_str(),
                "device_id": device_id,
                "connection_generation": generation,
            })));
        self.push_state_snapshot(time);
        Ok(generation)
    }

    /// Synchronizes an external BLE disconnect into `engine.devices` (`P0-1`).
    pub fn sync_external_device_disconnected(
        &mut self,
        kind: DeviceKind,
        unexpected: bool,
        time: EngineTime,
    ) {
        if unexpected {
            self.handle_device_disconnect(kind, time);
        } else {
            let _ = self.disconnect_device_force(kind, time);
        }
    }

    /// Finalizes any active activity, FIT WAL, `TrainingContextCache`, and `ActivityResult`
    /// during an external BLE shutdown WITHOUT running a duplicate release write that could
    /// overwrite `control_safe = false` (`P1-5`).
    pub fn finalize_for_external_shutdown(
        &mut self,
        time: EngineTime,
        release_attempted: bool,
        release_confirmed: bool,
        release_payload: Option<Value>,
    ) {
        self.last_time = time;
        let has_unfinished_activity = self
            .activity
            .as_ref()
            .is_some_and(|a| a.state != ActivityState::Ended);
        if !has_unfinished_activity {
            // Still ensure any pending WAL is finalized if a recorder exists.
            if let Some(ref mut rec) = self.fit_recorder {
                let _ = rec.finalize(&time.wall_iso());
            }
            return;
        }

        if self.segment.is_some() {
            self.transition_to_ending("desktop_close", time);
        } else if let Some(ref mut act) = self.activity
            && !matches!(act.state, ActivityState::Ending | ActivityState::Ended)
        {
            let _ = act.end("desktop_close", time.mono_s);
            self.seal_fit_end("desktop_close", time);
            self.activity_revision += 1;
        }

        let safe = release_confirmed && !self.devices.control_uncertain;
        if !safe && self.devices.applied_status == "confirmed" {
            self.devices.applied_status = "unknown".to_string();
        }

        self.seal_fit_end("desktop_close", time);
        if let Some(ref mut rec) = self.fit_recorder {
            let _ = rec.finalize(&time.wall_iso());
        }
        if let Some(ref mut act) = self.activity {
            act.mark_ended(time.mono_s);
        }
        self.training_context.end(&time.wall_iso());
        self.activity_revision += 1;

        let closeout = CloseoutFacts {
            release_required: release_attempted || !release_confirmed,
            release_confirmed,
            control_safe: safe,
            connections_retained: false,
            trainer_connection: self.devices.trainer_connection,
            heart_rate_connection: self.devices.hr_connection,
        };
        let sid = self.session_id.clone().unwrap_or_default();
        self.last_end = Some(json!({
            "reason": "desktop_close",
            "release": release_payload.unwrap_or_else(|| json!({
                "attempted": release_attempted,
                "status": if release_confirmed { "confirmed" } else { "unconfirmed" },
            })),
            "closeout": {
                "release_required": closeout.release_required,
                "release_confirmed": closeout.release_confirmed,
                "control_safe": closeout.control_safe,
                "connections_retained": closeout.connections_retained,
            },
            "connections": {
                "trainer": self.devices.trainer_connection.as_str(),
                "heart_rate": self.devices.hr_connection.as_str(),
            },
            "safe": safe,
        }));
        self.arbiter.active_alerts.clear();

        let seg_summary = self.build_segment_summary();
        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_ref())
        {
            match builder.freeze(
                activity,
                time.mono_s,
                self.activity_revision,
                time.wall_iso(),
                closeout,
                seg_summary,
            ) {
                Ok(frozen) => {
                    self.activity_result = Some(frozen);
                    self.result_projection = json!({
                        "state": "available",
                        "activityId": sid,
                    });
                }
                Err(_) => {
                    self.activity_result = None;
                    self.result_projection = json!({
                        "state": "unavailable",
                        "activityId": sid,
                        "code": "result_generation_failed",
                    });
                }
            }
        }
        self.push_state_snapshot(time);
    }

    /// Reconnects a disconnected device during an active session (`#11`) without destroying
    /// the running activity or FIT WAL; enforces original bound `device_id` and preserves
    /// `control_uncertain = true` + `recovery_required = true` for trainer reconnects (`P0-5`).
    pub fn reconnect_device(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        let (current_conn, expected_bound) = match kind {
            DeviceKind::Trainer => (
                self.devices.trainer_connection,
                self.devices.trainer_id.as_deref(),
            ),
            DeviceKind::HeartRate => (self.devices.hr_connection, self.devices.hr_id.as_deref()),
            DeviceKind::PowerMeter => (
                self.devices.power_meter_connection,
                self.devices.power_meter_id.as_deref(),
            ),
            DeviceKind::CadenceSpeed => (
                self.devices.cadence_speed_connection,
                self.devices.cadence_speed_id.as_deref(),
            ),
        };
        if current_conn != ConnectionState::Disconnected {
            return Err(CycleKitCoreError::InvalidState {
                message: "device is not disconnected".to_string(),
            });
        }
        if let Some(bound_id) = expected_bound
            && bound_id != device_id
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "RECONNECT_DEVICE_MISMATCH".to_string(),
                message: format!(
                    "reconnect target '{device_id}' does not match bound {} '{bound_id}'",
                    kind.as_str()
                ),
            });
        }
        self.connect_device_internal(kind, device_id, true, time)
    }

    fn connect_device_internal(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        is_reconnect: bool,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        #[cfg(not(feature = "fake-adapter"))]
        let _ = (device_id, is_reconnect, time);
        match kind {
            DeviceKind::Trainer => {
                self.devices.connection_generation += 1;
                self.devices.trainer_operation_generation += 1;
                let generation = self.devices.connection_generation;
                #[cfg(not(feature = "fake-adapter"))]
                let _ = generation;
                self.arbiter
                    .clear_quarantine_for_new_connection(&mut self.devices);

                #[cfg(feature = "fake-adapter")]
                if let Some(ref mut fake) = self.fake_transport {
                    let (caps, _) = fake.connect_device(kind, device_id, generation)?;
                    if let Some(c) = caps {
                        self.devices.capabilities = c;
                    }
                    self.devices.trainer_connection = ConnectionState::Connected;
                    self.devices.trainer_id = Some(device_id.to_string());
                    self.devices.trainer_label = Some("Fake FTMS Trainer".to_string());
                    self.devices.control_acquired = false;
                    self.devices.control_uncertain = is_reconnect;
                    self.devices.recovery_required = is_reconnect;
                    self.arbiter.clear_alert("trainer_disconnected");
                    self.had_trainer_connection = true;
                    self.record_connected_peripheral(
                        DeviceKind::Trainer,
                        FitDeviceInfo::ble_peripheral(
                            BLE_DEVICE_TYPE_BIKE_TRAINER,
                            Some("Fake FTMS Trainer".to_string()),
                            None,
                            None,
                        ),
                    );
                    self.last_fake_telemetry_at = Some(time.mono_s);
                    self.drain_fake_events(time);
                    self.log_operation("device_connected", Some("trainer"), "connected", time);
                    self.push_state_snapshot(time);
                    return Ok(json!({
                        "success": true,
                        "kind": "trainer",
                        "device_id": device_id,
                        "connection_generation": generation,
                        "capabilities": self.devices.capabilities,
                    }));
                }

                Err(CycleKitCoreError::Unsupported {
                    code: "NO_TRANSPORT_ATTACHED".to_string(),
                    message: "no BLE or fake transport attached to CycleKitCoreEngine".to_string(),
                })
            }
            DeviceKind::HeartRate => {
                self.devices.hr_operation_generation += 1;
                let generation = self.devices.hr_operation_generation;
                #[cfg(not(feature = "fake-adapter"))]
                let _ = generation;

                #[cfg(feature = "fake-adapter")]
                if let Some(ref mut fake) = self.fake_transport {
                    let (_, _) = fake.connect_device(kind, device_id, generation)?;
                    self.devices.hr_connection = ConnectionState::Connected;
                    self.devices.hr_id = Some(device_id.to_string());
                    self.devices.hr_label = Some("Fake Heart Rate".to_string());
                    self.record_connected_peripheral(
                        DeviceKind::HeartRate,
                        FitDeviceInfo::ble_peripheral(
                            BLE_DEVICE_TYPE_HEART_RATE,
                            Some("Fake Heart Rate".to_string()),
                            None,
                            None,
                        ),
                    );
                    self.last_fake_telemetry_at = Some(time.mono_s);
                    self.drain_fake_events(time);
                    self.log_operation("device_connected", Some("heart_rate"), "connected", time);
                    self.push_state_snapshot(time);
                    return Ok(json!({
                        "success": true,
                        "kind": "heart_rate",
                        "device_id": device_id,
                        "connection_generation": generation,
                    }));
                }

                Err(CycleKitCoreError::Unsupported {
                    code: "NO_TRANSPORT_ATTACHED".to_string(),
                    message: "no BLE or fake transport attached to CycleKitCoreEngine".to_string(),
                })
            }
            _ => Err(CycleKitCoreError::Unsupported {
                code: "UNSUPPORTED_DEVICE_KIND".to_string(),
                message: format!("unsupported device kind in M1: {}", kind.as_str()),
            }),
        }
    }

    pub fn disconnect_device(
        &mut self,
        kind: DeviceKind,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        if self.activity_blocks_sensor_change(kind) {
            return Err(CycleKitCoreError::InvalidState {
                message: "device changes are unavailable during an active workout".to_string(),
            });
        }
        self.disconnect_device_force(kind, time)
    }

    fn disconnect_device_force(
        &mut self,
        kind: DeviceKind,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        #[cfg(feature = "fake-adapter")]
        if let Some(ref mut fake) = self.fake_transport {
            let _ = fake.disconnect_device(kind)?;
        }
        self.telemetry.invalidate_source(kind.as_str());
        match kind {
            DeviceKind::Trainer => {
                self.devices.trainer_connection = ConnectionState::Disconnected;
                self.devices.trainer_id = None;
                self.devices.trainer_label = None;
                self.devices.control_acquired = false;
                self.devices.applied_mode = None;
                self.devices.applied_target_watts = None;
                self.devices.applied_status = "none".to_string();
                self.arbiter.applied_control_identity = None;
            }
            DeviceKind::HeartRate => {
                self.devices.hr_connection = ConnectionState::Disconnected;
                self.devices.hr_id = None;
                self.devices.hr_label = None;
            }
            DeviceKind::PowerMeter => {
                self.devices.power_meter_connection = ConnectionState::Disconnected;
                self.devices.power_meter_id = None;
            }
            DeviceKind::CadenceSpeed => {
                self.devices.cadence_speed_connection = ConnectionState::Disconnected;
                self.devices.cadence_speed_id = None;
            }
        }
        self.log_operation(
            "device_disconnected",
            Some(kind.as_str()),
            "disconnected",
            time,
        );
        self.push_state_snapshot(time);
        Ok(json!({
            "success": true,
            "kind": kind.as_str(),
        }))
    }

    // -----------------------------------------------------------------------
    // Workout & Segment Activity creation
    // -----------------------------------------------------------------------

    fn list_workouts(&self) -> Result<Value, CycleKitCoreError> {
        let Some(ref dir) = self.fixture_dir else {
            return Ok(json!({"workouts": []}));
        };
        let workouts = load_builtin_workouts_from_dir(dir)?;
        let items: Vec<Value> = workouts
            .into_iter()
            .map(|(w, s)| {
                json!({
                    "id": w.id,
                    "name": w.name,
                    "revision": w.revision,
                    "duration_seconds": w.duration_seconds(),
                    "step_count": w.steps.len(),
                    "default_setup": s,
                })
            })
            .collect();
        Ok(json!({"workouts": items}))
    }

    fn create_activity_from_params(
        &mut self,
        params: &Value,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        if params.get("session_kind").and_then(Value::as_str) == Some("segment_sim") {
            return self.create_segment_from_params(params, time);
        }
        let owner_scope = params
            .get("owner_scope")
            .or_else(|| params.get("ownerScope"))
            .and_then(Value::as_str)
            .unwrap_or("guest");

        let workout_value: Value = if let Some(w) = params.get("workout").filter(|v| !v.is_null()) {
            w.clone()
        } else if let Some(fixture_name) = params.get("fixture").and_then(Value::as_str) {
            let dir = self
                .fixture_dir
                .as_ref()
                .ok_or_else(|| invalid_input("fixture_dir not configured"))?;
            let path = dir.join(fixture_name);
            let raw = std::fs::read_to_string(&path).map_err(|err| CycleKitCoreError::Io {
                message: format!("fixture not found {}: {err}", path.display()),
            })?;
            serde_json::from_str(&raw)
                .map_err(|err| invalid_input(&format!("invalid fixture JSON: {err}")))?
        } else {
            return Err(invalid_input("workout is required"));
        };

        let is_fixture = params.get("fixture").and_then(Value::as_str).is_some();
        let (workout, setup) = if let Some(raw_setup) = params.get("setup").filter(|v| !v.is_null())
        {
            let setup = parse_activity_setup_json(raw_setup)?;
            let workout = workout_from_catalog_dict(&workout_value, &setup, is_fixture)?;
            (workout, Some(setup))
        } else {
            let profile = params
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("formal");
            let workout = workout_from_dict(&workout_value, profile)?;
            (workout, None)
        };

        self.create_activity(workout, setup, owner_scope, time)
    }

    fn create_segment_from_params(
        &mut self,
        params: &Value,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        let segment_val = params
            .get("segment")
            .filter(|v| !v.is_null())
            .ok_or_else(|| invalid_input("segment is required"))?;
        let setup_val = params
            .get("segment_setup")
            .or_else(|| params.get("segmentSetup"))
            .filter(|v| !v.is_null())
            .ok_or_else(|| invalid_input("segment_setup is required"))?;
        let paired_val = params
            .get("paired_segment")
            .or_else(|| params.get("pairedSegment"))
            .filter(|v| !v.is_null());
        let owner_scope = params
            .get("owner_scope")
            .or_else(|| params.get("ownerScope"))
            .and_then(Value::as_str)
            .unwrap_or("guest");

        let setup = parse_segment_setup_json(setup_val)?;
        if segment_val
            .get("schemaVersion")
            .and_then(Value::as_str)
            .is_some()
            && segment_val.get("segments").is_some()
        {
            return self.create_open_scene_segment_activity(segment_val, setup, owner_scope, time);
        }
        self.create_segment_activity(segment_val, setup, owner_scope, paired_val, time)
    }

    /// Creates a workout activity (`service.py:515-609`).
    pub fn create_activity(
        &mut self,
        workout: Workout,
        setup: Option<ActivitySetup>,
        owner_scope: &str,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        self.last_time = time;
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state != ActivityState::Ended)
        {
            return Err(CycleKitCoreError::InvalidState {
                message: "an Activity is already active".to_string(),
            });
        }
        if !is_valid_owner_scope(owner_scope) {
            return Err(invalid_input("invalid owner_scope"));
        }

        let power_range = match (&self.devices.capabilities.power_range, &setup) {
            (Some(range), None) => Some(*range),
            (Some(range), Some(_)) if self.devices.capabilities.erg => Some(*range),
            (_, None) => Some(PowerRange::default()),
            _ => None,
        };

        let engine = ActivityEngine::new_workout(workout.clone(), setup.clone(), power_range)?;
        let kinematics = match &setup {
            Some(s) if s.virtual_route_id.is_some() && !workout.diagnostic => {
                Some(VirtualKinematicsEngine::new_alpine(s.rider_weight_kg)?)
            }
            _ => None,
        };

        if let Some(ref prev_sid) = self.session_id
            && let Ok(report) = self.diagnostic_report(prev_sid)
        {
            self.reports.insert(prev_sid.clone(), report);
        }

        let session_id = self.next_id();
        self.activity = Some(engine);
        self.segment = None;
        self.sim_controller = None;
        self.kinematics = kinematics;
        self.kinematics_at = time.mono_s;
        self.kinematics_remainder = 0.0;
        self.current_lap = CurrentLapTracker::new(1);
        self.activity_revision += 1;
        self.session_id = Some(session_id.clone());
        self.activity_result = None;
        self.result_projection = json!({"state": "none"});
        self.result_builder = Some(ActivityResultBuilder::new(
            session_id.clone(),
            time.wall_iso(),
        ));

        let mut workout_meta = Map::new();
        workout_meta.insert("id".to_string(), json!(workout.id));
        workout_meta.insert("name".to_string(), json!(workout.name));
        workout_meta.insert("revision".to_string(), json!(workout.revision));

        let mut recorder_cfg = FitRecorderConfig::new(
            session_id,
            owner_scope,
            self.user_data_dir.clone(),
            workout_meta,
            time.wall_iso(),
        );
        if let Some(ref s) = setup {
            let mut setup_map = Map::new();
            setup_map.insert("baselineFtpWatts".to_string(), json!(s.baseline_ftp_watts));
            setup_map.insert("intensityPercent".to_string(), json!(s.intensity_percent));
            setup_map.insert(
                "globalControlMode".to_string(),
                json!(s.global_control_mode.as_str()),
            );
            recorder_cfg.setup = Some(setup_map);
            if !self.legacy_fit_v1_compat {
                recorder_cfg.threshold_power_watts = u16::try_from(s.baseline_ftp_watts).ok();
            }
        }
        if !self.legacy_fit_v1_compat {
            recorder_cfg.extended_cycling_summary = true;
            recorder_cfg.connected_devices = self.connected_fit_devices();
        }
        self.vertical_speed_ema_mps = None;
        self.fit_recorder = Some(FitActivityRecorder::new(recorder_cfg)?);

        self.arbiter.reset_for_new_activity();
        self.arbiter
            .clear_prior_release_uncertainty_for_new_activity(&mut self.devices);
        self.arbiter.active_alerts.clear();
        self.diagnostic_events.clear();
        self.last_end = None;
        self.last_error = None;
        self.wait_deadline = None;

        self.push_state_snapshot(time);
        Ok(self.snapshot(time))
    }

    /// Creates a `segment_sim` activity (`service.py:485-609`).
    pub fn create_segment_activity(
        &mut self,
        segment_payload: &Value,
        segment_setup: SegmentSetup,
        owner_scope: &str,
        paired_payload: Option<&Value>,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        self.last_time = time;
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state != ActivityState::Ended)
        {
            return Err(CycleKitCoreError::InvalidState {
                message: "an Activity is already active".to_string(),
            });
        }
        if !is_valid_owner_scope(owner_scope) {
            return Err(invalid_input("invalid owner_scope"));
        }
        segment_setup.validate()?;

        let route = SegmentRoute::from_json_value(segment_payload)?;
        if route.route_id != segment_setup.segment_id {
            return Err(invalid_input(
                "SegmentSetup segment_id does not match segment",
            ));
        }
        let reverse_route = match paired_payload {
            Some(p) => Some(SegmentRoute::from_json_value(p)?),
            None => None,
        };
        let content_hash = segment_payload
            .get("contentHash")
            .and_then(Value::as_str)
            .unwrap_or("untracked")
            .to_string();
        let revision = segment_payload
            .get("revision")
            .and_then(Value::as_i64)
            .unwrap_or(1) as i32;
        self.create_segment_activity_from_routes(
            route,
            reverse_route,
            revision,
            content_hash,
            segment_setup,
            owner_scope,
            time,
        )
    }

    /// Creates a positionless `segment_sim` activity directly from an Open Asset Pack v0.1
    /// `scene.json` payload (enforcing zero horizontal geo anchor and `hasRealGeoPath = false`).
    pub fn create_open_scene_segment_activity(
        &mut self,
        scene_payload: &Value,
        segment_setup: SegmentSetup,
        owner_scope: &str,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        self.last_time = time;
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state != ActivityState::Ended)
        {
            return Err(CycleKitCoreError::InvalidState {
                message: "an Activity is already active".to_string(),
            });
        }
        if !is_valid_owner_scope(owner_scope) {
            return Err(invalid_input("invalid owner_scope"));
        }
        segment_setup.validate()?;

        let route = SegmentRoute::from_open_scene_pack_value_for_segment(
            scene_payload,
            Some(&segment_setup.segment_id),
        )?;
        if !route.is_positionless_synthetic() {
            return Err(invalid_input(
                "open scene segment must be strictly positionless with zero geo anchor",
            ));
        }
        if route.route_id != segment_setup.segment_id {
            return Err(invalid_input(
                "SegmentSetup segment_id does not match open scene segment",
            ));
        }
        let content_hash = route
            .content_hash
            .clone()
            .ok_or_else(|| invalid_input("open scene segment missing canonical content hash"))?;
        self.create_segment_activity_from_routes(
            route,
            None,
            1,
            content_hash,
            segment_setup,
            owner_scope,
            time,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn create_segment_activity_from_routes(
        &mut self,
        route: SegmentRoute,
        reverse_route: Option<SegmentRoute>,
        revision: i32,
        content_hash: String,
        segment_setup: SegmentSetup,
        owner_scope: &str,
        time: EngineTime,
    ) -> Result<Value, CycleKitCoreError> {
        let seg_session = SegmentSession::new(
            route.clone(),
            segment_setup.trainer_difficulty_percent,
            segment_setup.warmup_enabled,
            reverse_route,
        )?;
        let initial_alt = seg_session.sample_at(0.0).0;
        let kinematics = VirtualKinematicsEngine::new(
            segment_setup.rider_weight_kg,
            initial_alt,
            route.route_id.clone(),
        )?;

        let synthetic_workout = Workout {
            id: route.route_id.clone(),
            name: route.name.clone(),
            global_mode_preset: segment_setup.global_control_mode,
            steps: Vec::new(),
            diagnostic: false,
            revision,
            content_hash,
        };
        let engine = ActivityEngine::new_segment(
            synthetic_workout.clone(),
            segment_setup.clone(),
            self.devices.capabilities.power_range,
        )?;

        let session_id = self.next_id();
        self.activity = Some(engine);
        self.segment = Some(seg_session);
        self.sim_controller = Some(SimGradeController::new());
        self.kinematics = Some(kinematics);
        self.kinematics_at = time.mono_s;
        self.kinematics_remainder = 0.0;
        self.current_lap = CurrentLapTracker::new(1);
        self.activity_revision += 1;
        self.session_id = Some(session_id.clone());
        self.activity_result = None;
        self.result_projection = json!({"state": "none"});
        self.result_builder = Some(ActivityResultBuilder::new(
            session_id.clone(),
            time.wall_iso(),
        ));

        let mut workout_meta = Map::new();
        workout_meta.insert("id".to_string(), json!(synthetic_workout.id));
        workout_meta.insert("name".to_string(), json!(synthetic_workout.name));
        workout_meta.insert("revision".to_string(), json!(synthetic_workout.revision));

        let mut setup_map = Map::new();
        setup_map.insert(
            "baselineFtpWatts".to_string(),
            json!(segment_setup.baseline_ftp_watts),
        );
        setup_map.insert(
            "globalControlMode".to_string(),
            json!(segment_setup.global_control_mode.as_str()),
        );
        setup_map.insert(
            "trainerDifficultyPercent".to_string(),
            json!(segment_setup.trainer_difficulty_percent),
        );
        setup_map.insert(
            "riderWeightKg".to_string(),
            json!(segment_setup.rider_weight_kg),
        );
        setup_map.insert(
            "warmupEnabled".to_string(),
            json!(segment_setup.warmup_enabled),
        );

        let mut seg_meta = Map::new();
        seg_meta.insert("route_id".to_string(), json!(route.route_id));
        seg_meta.insert("segment_start_m".to_string(), json!(route.start));
        seg_meta.insert("segment_end_m".to_string(), json!(route.end));

        let mut recorder_cfg = FitRecorderConfig::new(
            session_id,
            owner_scope,
            self.user_data_dir.clone(),
            workout_meta,
            time.wall_iso(),
        );
        recorder_cfg.setup = Some(setup_map);
        recorder_cfg.segment_metadata = Some(seg_meta);
        if !self.legacy_fit_v1_compat {
            recorder_cfg.extended_cycling_summary = true;
            recorder_cfg.threshold_power_watts =
                u16::try_from(segment_setup.baseline_ftp_watts).ok();
            recorder_cfg.connected_devices = self.connected_fit_devices();
        }
        self.vertical_speed_ema_mps = None;
        self.fit_recorder = Some(FitActivityRecorder::new(recorder_cfg)?);

        self.arbiter.reset_for_new_activity();
        self.arbiter
            .clear_prior_release_uncertainty_for_new_activity(&mut self.devices);
        self.arbiter.active_alerts.clear();
        self.diagnostic_events.clear();
        self.last_end = None;
        self.last_error = None;
        self.wait_deadline = None;

        self.push_state_snapshot(time);
        Ok(self.snapshot(time))
    }

    // -----------------------------------------------------------------------
    // Activity lifecycle & control commands
    // -----------------------------------------------------------------------

    pub fn start_activity(
        &mut self,
        clicked_at: Option<&str>,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        self.last_time = time;
        if self.activity.is_none() {
            return Err(CycleKitCoreError::InvalidState {
                message: "create an Activity first".to_string(),
            });
        }
        if self.devices.trainer_connection != ConnectionState::Connected {
            return Err(CycleKitCoreError::InvalidState {
                message: "trainer is not connected".to_string(),
            });
        }
        if self.segment.is_some()
            && self
                .activity
                .as_ref()
                .is_some_and(|a| a.resolved_intent_mode == ControlMode::Sim)
            && !self.devices.capabilities.supports_simulation
        {
            return Err(CycleKitCoreError::Unsupported {
                code: "trainer_simulation_unavailable".to_string(),
                message: "trainer_simulation_unavailable".to_string(),
            });
        }

        self.activity
            .as_mut()
            .expect("checked above")
            .start(time.mono_s)?;

        let workout_summary = self.context_workout_summary();
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        let sid = self.session_id.clone().unwrap_or_default();
        self.training_context.start(
            sid,
            workout_summary,
            &tele_snap,
            clicked_at,
            &time.wall_iso(),
        );
        self.wait_deadline = Some(time.mono_s + self.config.start_timeout_seconds);
        self.activity_revision += 1;

        let cmd = if self.telemetry.has_fresh_pedaling_motion(time.mono_s) {
            self.start_on_motion(time)?
        } else {
            self.push_state_snapshot(time);
            None
        };

        if let Some(req_id) = request_id {
            let outcome = match &cmd {
                Some(c) if c.status == CommandStatus::Confirmed => {
                    CommandSettlementOutcome::Confirmed
                }
                Some(_) => CommandSettlementOutcome::Rejected,
                None => CommandSettlementOutcome::Confirmed,
            };
            self.emit_settlement(req_id, outcome, None, None, time);
        }
        Ok(cmd)
    }

    /// Confirms pedaling start (`waiting_for_motion -> running`), anchors FIT recorder,
    /// begins result gap tracking, and applies initial effective trainer control.
    pub fn start_on_motion(
        &mut self,
        time: EngineTime,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        self.last_time = time;
        let Some(ref mut activity) = self.activity else {
            return Ok(None);
        };
        if !activity.start_on_motion(time.mono_s) {
            return Ok(None);
        }
        self.wait_deadline = None;
        self.kinematics_at = time.mono_s;
        self.kinematics_remainder = 0.0;
        self.activity_revision += 1;

        let tele_snap = self.telemetry.snapshot(time.mono_s);
        if let Some(ref mut builder) = self.result_builder {
            builder.begin(0.0, &tele_snap, time.wall_iso());
        }
        let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
        if let Some(ref mut rec) = self.fit_recorder {
            rec.on_motion_started(time.mono_s, time.wall_unix_s, time.utc_offset_s, &fit_input);
        }
        self.flush_pending_hrv_to_recorder();

        let cmd = self.apply_effective_control("start", false, false, time)?;
        self.push_state_snapshot(time);
        Ok(cmd)
    }

    pub fn set_intensity(
        &mut self,
        percent: i32,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        self.last_time = time;
        if self.segment.is_some() {
            return Err(CycleKitCoreError::Unsupported {
                code: "intensity_unsupported_in_segment_sim".to_string(),
                message: "intensity_unsupported_in_segment_sim".to_string(),
            });
        }
        let state = self.activity.as_ref().map(|a| a.state);
        if state.is_none() {
            return Err(CycleKitCoreError::InvalidState {
                message: "no Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        let (needs_control, previous, elapsed, target_opt, step_id) = {
            let act = self.activity.as_ref().expect("checked");
            let needs = act.prepare_intensity(percent)?;
            let prev = act.intensity_percent;
            let el = act.elapsed_seconds(time.mono_s);
            let target = if needs {
                act.target_watts_for_intensity(percent, time.mono_s, false)?
            } else {
                None
            };
            let sid = act.current_step().map(|s| s.id.clone()).unwrap_or_default();
            (needs, prev, el, target, sid)
        };

        if !needs_control {
            self.activity
                .as_mut()
                .expect("checked")
                .commit_intensity(percent);
            self.activity_revision += 1;
            let adj_id = self.next_id();
            if let Some(ref mut builder) = self.result_builder {
                builder.record_adjustment(AdjustmentRecordParams {
                    id: Some(adj_id),
                    kind: "intensity".to_string(),
                    elapsed_seconds: elapsed,
                    requested_from: json!(previous),
                    requested_to: json!(percent),
                    committed: true,
                    command_id: None,
                    control_outcome: "not_required".to_string(),
                    applied_from: None,
                    applied_to: None,
                });
            }
            if let Some(req_id) = request_id {
                self.emit_settlement(req_id, CommandSettlementOutcome::Noop, None, None, time);
            } else {
                self.push_state_snapshot(time);
            }
            return Ok(None);
        }

        let target = target_opt.ok_or_else(|| CycleKitCoreError::Unsupported {
            code: "step_has_no_power_target".to_string(),
            message: "step_has_no_power_target".to_string(),
        })?;
        let req_payload = self.erg_request_payload(target, "intensity", &step_id, time);
        let cmd = self.execute_control("erg", req_payload, time)?;

        let committed = cmd.status == CommandStatus::Confirmed
            && cmd.error_code.as_deref() != Some("stale_command");
        if committed {
            self.activity
                .as_mut()
                .expect("checked")
                .commit_intensity(percent);
            self.activity_revision += 1;
        }
        let adj_id = self.next_id();
        if let Some(ref mut builder) = self.result_builder {
            builder.record_adjustment(AdjustmentRecordParams {
                id: Some(adj_id),
                kind: "intensity".to_string(),
                elapsed_seconds: elapsed,
                requested_from: json!(previous),
                requested_to: json!(percent),
                committed,
                command_id: Some(cmd.id.clone()),
                control_outcome: result_control_outcome(&cmd).to_string(),
                applied_from: committed
                    .then(|| json!(self.devices.previous_confirmed_target_watts)),
                applied_to: committed.then(|| json!(self.devices.applied_target_watts)),
            });
        }

        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(Some(cmd))
    }

    pub fn set_mode(
        &mut self,
        mode: ControlMode,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        self.drain_priority_segment_control(time);
        let state = self.activity.as_ref().map(|a| a.state);
        if state.is_none() {
            return Err(CycleKitCoreError::InvalidState {
                message: "no Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        let (previous, elapsed, step_id, target_erg) = {
            let act = self.activity.as_ref().expect("checked");
            act.prepare_user_mode(mode)?;
            let prev = act.global_mode;
            let el = act.elapsed_seconds(time.mono_s);
            let sid = act.current_step().map(|s| s.id.clone()).unwrap_or_default();
            let target = if mode == ControlMode::Erg {
                act.target_watts_for_intensity(act.intensity_percent, time.mono_s, true)?
            } else {
                None
            };
            (prev, el, sid, target)
        };
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                message:
                    "explicit control recovery is required; mode changes cannot recover control"
                        .to_string(),
            });
        }

        let cmd = match mode {
            ControlMode::Erg => {
                let target = target_erg.ok_or_else(|| CycleKitCoreError::Unsupported {
                    code: "step_has_no_power_target".to_string(),
                    message: "step_has_no_power_target".to_string(),
                })?;
                let payload = self.erg_request_payload(target, "user_mode", &step_id, time);
                self.execute_control("erg", payload, time)?
            }
            ControlMode::Sim => {
                self.send_sim("user_mode", true, false, time)?
                    .ok_or_else(|| CycleKitCoreError::Unsupported {
                        code: "trainer_simulation_unavailable".to_string(),
                        message: "trainer_simulation_unavailable".to_string(),
                    })?
            }
            ControlMode::FreeRide => {
                let payload = if self.segment.is_some() {
                    json!({"reason": "user_mode"})
                } else {
                    let corr = self.arbiter.next_correlation(
                        &self.devices,
                        self.activity_revision,
                        state,
                        "stop_pause",
                        Some(&step_id),
                        time.mono_s,
                    );
                    json!({"reason": "user_mode", "correlation": corr})
                };
                self.execute_control("free_ride", payload, time)?
            }
            ControlMode::Manual => {
                return Err(CycleKitCoreError::Unsupported {
                    code: "mode_unsupported_in_workout".to_string(),
                    message: "mode_unsupported_in_workout".to_string(),
                });
            }
        };

        let committed = cmd.status == CommandStatus::Confirmed
            && cmd.error_code.as_deref() != Some("stale_command")
            && (self.segment.is_none()
                || self
                    .activity
                    .as_ref()
                    .is_some_and(|a| a.state == ActivityState::Running));

        if committed {
            if self.segment.is_some() {
                self.advance_kinematics(time, true);
                if mode == ControlMode::FreeRide
                    && let Some(ref mut seg) = self.segment
                {
                    seg.taint();
                }
            }
            self.activity
                .as_mut()
                .expect("checked")
                .commit_user_mode(mode);
            self.activity_revision += 1;
        }

        let adj_id = self.next_id();
        if let Some(ref mut builder) = self.result_builder {
            builder.record_adjustment(AdjustmentRecordParams {
                id: Some(adj_id),
                kind: "control_mode".to_string(),
                elapsed_seconds: elapsed,
                requested_from: json!(previous.as_str()),
                requested_to: json!(mode.as_str()),
                committed,
                command_id: Some(cmd.id.clone()),
                control_outcome: result_control_outcome(&cmd).to_string(),
                applied_from: committed.then(|| {
                    self.devices
                        .previous_confirmed_mode
                        .map(|m| json!(m.as_str()))
                        .unwrap_or(Value::Null)
                }),
                applied_to: committed.then(|| {
                    self.devices
                        .applied_mode
                        .map(|m| json!(m.as_str()))
                        .unwrap_or(Value::Null)
                }),
            });
        }

        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn pause_activity(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        self.drain_priority_segment_control(time);
        let state = self.activity.as_ref().map(|a| a.state);
        if state != Some(ActivityState::Running) {
            return Err(CycleKitCoreError::InvalidState {
                message: "pause requires a running Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                message: "explicit control recovery is required before pause".to_string(),
            });
        }
        let cmd = self.execute_control("free_ride", json!({"reason": "pause"}), time)?;
        if cmd.status == CommandStatus::Confirmed {
            self.devices.recovery_required = false;
            self.devices.control_uncertain = false;
            self.advance_kinematics(time, true);
            if let Some(ref mut seg) = self.segment {
                seg.taint();
            }
            self.activity
                .as_mut()
                .expect("checked")
                .pause(time.mono_s)?;
            if let Some(ref mut kin) = self.kinematics {
                if let Some(ref seg) = self.segment {
                    kin.step_with(ActivityState::Paused, 0.0, false, None, None, |d| {
                        seg.sample_at(d)
                    });
                } else {
                    kin.step_alpine(ActivityState::Paused, 0.0, false, None);
                }
            }
            self.vertical_speed_ema_mps = None;
            let tele_snap = self.telemetry.snapshot(time.mono_s);
            let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
            if let Some(ref mut rec) = self.fit_recorder {
                rec.on_pause_confirmed(time.mono_s, &fit_input);
            }
        }
        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn resume_activity(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        let state = self.activity.as_ref().map(|a| a.state);
        if state != Some(ActivityState::Paused) {
            return Err(CycleKitCoreError::InvalidState {
                message: "resume requires a paused Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                message: "explicit control recovery is required before resume".to_string(),
            });
        }
        let cmd = self
            .apply_effective_control("resume", false, false, time)?
            .ok_or_else(|| CycleKitCoreError::ControlBlocked {
                code: "resume_control_unavailable".to_string(),
                message: "resume_control_unavailable".to_string(),
            })?;
        if cmd.status == CommandStatus::Confirmed
            && cmd.error_code.as_deref() != Some("stale_command")
        {
            self.activity
                .as_mut()
                .expect("checked")
                .resume(time.mono_s)?;
            self.kinematics_at = time.mono_s;
            self.kinematics_remainder = 0.0;
            self.vertical_speed_ema_mps = None;
            let tele_snap = self.telemetry.snapshot(time.mono_s);
            let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
            if let Some(ref mut rec) = self.fit_recorder {
                rec.on_resume_confirmed(time.mono_s, &fit_input);
            }
        }
        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn skip_activity(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        if self.segment.is_some() {
            return Err(CycleKitCoreError::Unsupported {
                code: "skip_unsupported_in_segment_sim".to_string(),
                message: "skip_unsupported_in_segment_sim".to_string(),
            });
        }
        let state = self.activity.as_ref().map(|a| a.state);
        if state != Some(ActivityState::Running) {
            return Err(CycleKitCoreError::InvalidState {
                message: "skip requires a running Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                message: "explicit control recovery is required before skip".to_string(),
            });
        }
        let (skipped_idx, skipped_elapsed) =
            self.activity.as_mut().expect("checked").skip(time.mono_s)?;
        self.advance_kinematics(time, false);
        let next_step_num = self.activity.as_ref().expect("checked").step_index as u32 + 1;
        self.current_lap = CurrentLapTracker::new(next_step_num);
        self.kinematics_remainder = 0.0;
        self.arbiter.last_ramp_update_at = None;
        self.arbiter.ramp_blocked_step = None;

        if let Some(ref mut builder) = self.result_builder {
            builder.record_skip(skipped_idx, skipped_elapsed);
        }

        let cmd = self
            .apply_effective_control("skip", false, false, time)?
            .ok_or_else(|| CycleKitCoreError::InvalidState {
                message: "skip control unavailable".to_string(),
            })?;
        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn enter_segment_lead_in(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        self.last_time = time;
        self.drain_priority_segment_control(time);
        let valid_state = self.activity.as_ref().is_some_and(|a| {
            matches!(
                a.state,
                ActivityState::WaitingForMotion | ActivityState::Running | ActivityState::Paused
            )
        });
        let is_warmup = self
            .segment
            .as_ref()
            .is_some_and(|s| s.phase == SegmentPhase::Warmup);
        if !valid_state || !is_warmup {
            return Err(CycleKitCoreError::InvalidState {
                message: "segment_enter_requires_warmup".to_string(),
            });
        }
        self.arbiter
            .require_control_admission(self.activity.as_ref().map(|a| a.state))?;
        self.advance_kinematics(time, true);
        let dist = self
            .kinematics
            .as_ref()
            .map(|k| k.distance_meters)
            .unwrap_or(0.0);
        if let Some(ref mut seg) = self.segment {
            seg.enter(dist);
        }
        self.activity_revision += 1;
        let cmd = self.resync_segment_sim("segment_enter", time)?;
        if let Some(req_id) = request_id {
            let outcome = cmd
                .as_ref()
                .map(settlement_outcome_for_command)
                .unwrap_or(CommandSettlementOutcome::Confirmed);
            self.emit_settlement(req_id, outcome, None, None, time);
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn set_trainer_difficulty(
        &mut self,
        percent: i32,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        self.last_time = time;
        if !(30..=100).contains(&percent) {
            return Err(invalid_input("trainer difficulty must be in 30..100"));
        }
        self.drain_priority_segment_control(time);
        let active = self
            .activity
            .as_ref()
            .is_some_and(|a| matches!(a.state, ActivityState::Running | ActivityState::Paused));
        if self.segment.is_none() || !active {
            return Err(CycleKitCoreError::InvalidState {
                message: "trainer_difficulty_requires_active_segment".to_string(),
            });
        }
        self.arbiter
            .require_control_admission(self.activity.as_ref().map(|a| a.state))?;
        self.advance_kinematics(time, false);
        let previous = self.segment.as_ref().expect("checked").difficulty;
        self.segment
            .as_mut()
            .expect("checked")
            .change_difficulty(percent);
        self.activity_revision += 1;

        let cmd = self.resync_segment_sim("trainer_difficulty", time)?;
        let elapsed = self
            .activity
            .as_ref()
            .map(|a| a.elapsed_seconds(time.mono_s))
            .unwrap_or(0.0);
        let adj_id = self.next_id();
        if let Some(ref mut builder) = self.result_builder {
            builder.record_adjustment(AdjustmentRecordParams {
                id: Some(adj_id),
                kind: "trainer_difficulty".to_string(),
                elapsed_seconds: elapsed,
                requested_from: json!(previous),
                requested_to: json!(percent),
                committed: true,
                command_id: cmd.as_ref().map(|c| c.id.clone()),
                control_outcome: cmd
                    .as_ref()
                    .map(|c| result_control_outcome(c).to_string())
                    .unwrap_or_else(|| "not_required".to_string()),
                applied_from: None,
                applied_to: None,
            });
        }
        if let Some(req_id) = request_id {
            let outcome = cmd
                .as_ref()
                .map(settlement_outcome_for_command)
                .unwrap_or(CommandSettlementOutcome::Confirmed);
            self.emit_settlement(req_id, outcome, None, None, time);
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn recover_control(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        let state = self.activity.as_ref().map(|a| a.state);
        if state != Some(ActivityState::Running) {
            return Err(CycleKitCoreError::InvalidState {
                message: "control recovery requires a running Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        if !(self.devices.recovery_required || self.devices.control_uncertain) {
            return Err(CycleKitCoreError::InvalidState {
                message: "control recovery is not required".to_string(),
            });
        }
        let sync_rev = self.arbiter.control_sync_revision;
        let cmd = self
            .apply_effective_control("explicit_recovery", true, false, time)?
            .ok_or_else(|| CycleKitCoreError::ControlBlocked {
                code: "RECOVERY_FAILED".to_string(),
                message: "control recovery command unavailable".to_string(),
            })?;
        if cmd.status == CommandStatus::Confirmed && sync_rev == self.arbiter.control_sync_revision
        {
            self.devices.recovery_required = false;
            self.devices.control_uncertain = false;
            self.arbiter.clear_alert("control_state_uncertain");
            self.arbiter.unknown_operation = None;
            self.arbiter.unknown_requires_reacquire = false;
        }
        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    pub fn diagnostic_apply(
        &mut self,
        mode: ControlMode,
        parameters: &Value,
        time: EngineTime,
        request_id: Option<&str>,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        let state = self.activity.as_ref().map(|a| a.state);
        if state.is_none() {
            return Err(CycleKitCoreError::InvalidState {
                message: "no Activity".to_string(),
            });
        }
        self.arbiter.require_control_admission(state)?;
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
        {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_RECOVERY_REQUIRED".to_string(),
                message: "explicit control recovery is required before Diagnostic Apply"
                    .to_string(),
            });
        }
        self.activity
            .as_mut()
            .expect("checked")
            .diagnostic_mode(mode)?;
        let (op, req) = match mode {
            ControlMode::Erg => {
                let watts = parameters
                    .get("watts")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| invalid_input("diagnostic ERG requires watts"))?;
                ("erg", json!({"watts": watts}))
            }
            ControlMode::FreeRide => ("free_ride", json!({})),
            ControlMode::Sim => (
                "sim",
                json!({
                    "wind_mps": parameters.get("wind_mps").and_then(Value::as_f64).unwrap_or(0.0),
                    "grade_percent": parameters.get("grade_percent").and_then(Value::as_f64).unwrap_or(0.0),
                    "crr": parameters.get("crr").and_then(Value::as_f64).unwrap_or(0.004),
                    "cw": parameters.get("cw").and_then(Value::as_f64).unwrap_or(0.51),
                }),
            ),
            ControlMode::Manual => {
                let level = parameters
                    .get("level")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| invalid_input("diagnostic manual requires level"))?;
                ("manual", json!({"level": level}))
            }
        };
        let cmd = self.execute_control(op, req, time)?;
        if let Some(req_id) = request_id {
            let outcome = settlement_outcome_for_command(&cmd);
            self.emit_settlement(
                req_id,
                outcome,
                cmd.error_code.clone(),
                cmd.error.clone(),
                time,
            );
        } else {
            self.push_state_snapshot(time);
        }
        Ok(cmd)
    }

    /// Idempotent `admit_end` + closeout (`service.py:1045-1222`).
    pub fn admit_and_end_activity(
        &mut self,
        reason: &str,
        request_id: &str,
        time: EngineTime,
    ) -> Result<EndOperationRecord, CycleKitCoreError> {
        self.last_time = time;
        let Some(ref sid) = self.session_id else {
            return Err(CycleKitCoreError::InvalidState {
                message: "end_admission_failed".to_string(),
            });
        };
        let key = format!("{sid}:{request_id}");
        if let Some(existing) = self.arbiter.end_operations.get(&key) {
            return Ok(existing.clone());
        }
        if self
            .activity
            .as_ref()
            .is_none_or(|a| a.state == ActivityState::Ended)
        {
            return Err(CycleKitCoreError::InvalidState {
                message: "end_admission_failed".to_string(),
            });
        }
        let _ = self.end_activity(reason, Some(request_id), time)?;
        Ok(self
            .arbiter
            .end_operations
            .get(&key)
            .cloned()
            .unwrap_or(EndOperationRecord {
                id: self.next_id(),
                request_id: Some(request_id.to_string()),
                session_id: self.session_id.clone().unwrap_or_default(),
                status: EndOperationStatus::Completed,
                error_code: None,
                result: None,
            }))
    }

    /// Ends the active activity, executes 3-step resistance release if required,
    /// finalizes FIT `.fit` + `.fit.ready`, updates `TrainingContextCache`, and freezes `ActivityResult`.
    pub fn end_activity(
        &mut self,
        reason: &str,
        request_id: Option<&str>,
        time: EngineTime,
    ) -> Result<CommandResult, CycleKitCoreError> {
        self.last_time = time;
        if self.activity.is_none() {
            return Err(CycleKitCoreError::InvalidState {
                message: "no Activity".to_string(),
            });
        }
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::Ended)
            && let Some(ref last_rel) = self.arbiter.last_release
        {
            return Ok(last_rel.clone());
        }

        let sid = self.session_id.clone().unwrap_or_default();
        let op_key = request_id.map(|r| format!("{sid}:{r}"));
        if let Some(ref k) = op_key
            && let Some(existing) = self.arbiter.end_operations.get(k)
            && let Some(ref res) = existing.result
        {
            return Ok(res.clone());
        }

        let op_id = self.next_id();
        if let Some(ref k) = op_key {
            self.arbiter.end_operations.insert(
                k.clone(),
                EndOperationRecord {
                    id: op_id,
                    request_id: request_id.map(str::to_string),
                    session_id: sid.clone(),
                    status: EndOperationStatus::Pending,
                    error_code: None,
                    result: None,
                },
            );
        }

        self.drain_priority_segment_control(time);
        self.transition_to_ending(reason, time);

        let had_active_control = self.devices.control_acquired || self.devices.control_uncertain;
        let release_required = had_active_control || self.arbiter.needs_physical_release;
        let result = if release_required {
            self.execute_control("release", json!({"reason": reason}), time)?
        } else if let Some(ref lr) = self.arbiter.last_release
            && lr.status == CommandStatus::Confirmed
        {
            lr.clone()
        } else if let Some(ref lc) = self.arbiter.last_command
            && lc.operation == "free_ride"
            && lc.status == CommandStatus::Confirmed
        {
            lc.clone()
        } else {
            self.not_attempted_release("no active control", time)
        };

        let release_confirmed = !release_required
            || (result.status == CommandStatus::Confirmed && !self.arbiter.needs_physical_release);
        let safe = release_confirmed;

        self.arbiter.last_release = Some(result.clone());
        if self.segment.is_some() && safe && release_required {
            self.devices.recovery_required = false;
            self.devices.control_uncertain = false;
            self.arbiter.unknown_operation = None;
            self.arbiter.unknown_requires_reacquire = false;
        }
        if !safe && self.devices.applied_status == "confirmed" {
            self.devices.applied_status = "unknown".to_string();
        }

        // Finalize FIT recording safely.
        self.seal_fit_end(reason, time);
        if let Some(ref mut rec) = self.fit_recorder {
            let _ = rec.finalize(&time.wall_iso());
        }

        if let Some(ref mut act) = self.activity {
            act.mark_ended(time.mono_s);
        }
        self.training_context.end(&time.wall_iso());
        self.activity_revision += 1;

        let closeout = CloseoutFacts {
            release_required,
            release_confirmed,
            control_safe: safe,
            connections_retained: true,
            trainer_connection: self.devices.trainer_connection,
            heart_rate_connection: self.devices.hr_connection,
        };
        let last_end = json!({
            "reason": reason,
            "release": result,
            "closeout": {
                "release_required": closeout.release_required,
                "release_confirmed": closeout.release_confirmed,
                "control_safe": closeout.control_safe,
                "connections_retained": closeout.connections_retained,
            },
            "connections": {
                "trainer": self.devices.trainer_connection.as_str(),
                "heart_rate": self.devices.hr_connection.as_str(),
            },
            "safe": safe,
        });
        self.last_end = Some(last_end);
        self.arbiter.active_alerts.clear();

        // Freeze ActivityResult.
        let seg_summary = self.build_segment_summary();
        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_ref())
        {
            match builder.freeze(
                activity,
                time.mono_s,
                self.activity_revision,
                time.wall_iso(),
                closeout,
                seg_summary,
            ) {
                Ok(frozen) => {
                    self.activity_result = Some(frozen);
                    self.result_projection = json!({
                        "state": "available",
                        "activityId": sid,
                    });
                }
                Err(_) => {
                    self.activity_result = None;
                    self.result_projection = json!({
                        "state": "unavailable",
                        "activityId": sid,
                        "code": "result_generation_failed",
                    });
                }
            }
        }

        if let Ok(report) = self.diagnostic_report(&sid) {
            self.reports.insert(sid.clone(), report);
        }
        if let Some(ref k) = op_key
            && let Some(op) = self.arbiter.end_operations.get_mut(k)
        {
            op.status = if safe {
                EndOperationStatus::Completed
            } else {
                EndOperationStatus::Failed
            };
            op.error_code = if safe {
                None
            } else {
                Some("release_unconfirmed".to_string())
            };
            op.result = Some(result.clone());
        }

        self.push_state_snapshot(time);
        Ok(result)
    }

    /// Runs safe shutdown (`service.py:1245-1350`) while strictly preserving the M0/M1 honesty
    /// invariant: never claim `safe: true` or `trainer_disconnect_confirmed: true` if no trainer
    /// was ever connected or if release/disconnect was unconfirmed.
    pub fn shutdown(
        &mut self,
        time: EngineTime,
        request_id: Option<&str>,
        budget_ms: Option<u32>,
    ) -> Value {
        self.last_time = time;
        let started = time.mono_s;
        if self.segment.is_some() {
            self.transition_to_ending("desktop_close", time);
        }
        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state != ActivityState::Ended)
        {
            let _ = self.end_activity("desktop_close", request_id, time);
        }

        // Honesty gate: if no trainer was ever connected on this engine instance, never fabricate
        // hardware release/disconnect confirmations (preserves M0 smoke & `utilityRuntime.test.ts`).
        if !self.had_trainer_connection {
            return json!({
                "reason": "desktop_close",
                "elapsed_seconds": (time.mono_s - started).max(0.0),
                "budget_ms": budget_ms.unwrap_or(3_800),
                "safe": false,
                "release": { "status": "unconfirmed" },
                "disconnect": {
                    "success": false,
                    "trainer": { "success": false },
                    "heart_rate": { "success": false }
                },
                "shutdown": {
                    "release_confirmed": false,
                    "trainer_disconnect_confirmed": false,
                    "heart_rate_disconnect_confirmed": false,
                    "process_exited": false
                }
            });
        }

        let trainer_was_connected = self.devices.trainer_connection == ConnectionState::Connected;
        let hr_was_connected = self.devices.hr_connection == ConnectionState::Connected;
        let trainer_disc_ok = if trainer_was_connected {
            self.disconnect_device_force(DeviceKind::Trainer, time)
                .is_ok()
        } else {
            true
        };
        let hr_disc_ok = if hr_was_connected {
            self.disconnect_device_force(DeviceKind::HeartRate, time)
                .is_ok()
        } else {
            true
        };
        let disconnect_ok = trainer_disc_ok && hr_disc_ok;

        let closeout = self
            .last_end
            .as_ref()
            .and_then(|le| le.get("closeout"))
            .cloned()
            .unwrap_or_else(|| {
                json!({
                    "release_required": false,
                    "release_confirmed": true,
                    "control_safe": !self.devices.control_uncertain,
                    "connections_retained": false,
                })
            });
        let control_safe = closeout
            .get("control_safe")
            .and_then(Value::as_bool)
            .unwrap_or(!self.devices.control_uncertain);
        let release_confirmed = closeout
            .get("release_confirmed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let safe = control_safe && disconnect_ok;

        let release_payload = self
            .last_end
            .as_ref()
            .and_then(|le| le.get("release").cloned())
            .unwrap_or_else(
                || json!({"status": if release_confirmed { "confirmed" } else { "unconfirmed" }}),
            );

        json!({
            "reason": "desktop_close",
            "elapsed_seconds": (time.mono_s - started).max(0.0),
            "budget_ms": budget_ms.unwrap_or(3_800),
            "release": release_payload,
            "disconnect": {
                "success": disconnect_ok,
                "trainer": { "success": trainer_disc_ok },
                "heart_rate": { "success": hr_disc_ok },
            },
            "activity_closeout": self.last_end,
            "shutdown": {
                "release_confirmed": release_confirmed,
                "trainer_disconnect_confirmed": trainer_disc_ok,
                "heart_rate_disconnect_confirmed": hr_disc_ok,
                "process_exited": false,
            },
            "safe": safe,
        })
    }

    // -----------------------------------------------------------------------
    // High-frequency tick (20Hz segment / 10Hz workout + 1Hz RAMP/SIM/FIT)
    // -----------------------------------------------------------------------

    /// Advances timeline, 20Hz kinematics, segment progression, 1Hz RAMP/SIM control,
    /// FIT WAL recording, and gap sync, returning a compact flat `TelemetryDelta` when active.
    pub fn tick(&mut self, time: EngineTime) -> Option<TelemetryDelta> {
        self.last_time = time;
        #[cfg(feature = "fake-adapter")]
        {
            self.pump_fake_telemetry(time);
            self.drain_fake_events(time);
        }

        let activity_state = self.activity.as_ref().map(|a| a.state)?;

        // Check waiting_for_motion start timeout.
        if activity_state == ActivityState::WaitingForMotion {
            if let Some(deadline) = self.wait_deadline
                && time.mono_s >= deadline
            {
                self.wait_deadline = None;
                let _ = self.end_activity("start_timeout", None, time);
                return None;
            }
            return Some(self.build_telemetry_delta(time));
        }

        if activity_state != ActivityState::Running {
            return None;
        }

        // 1. Advance workout timeline (step transitions & natural completion).
        let changed = self.activity.as_mut().expect("checked").tick(time.mono_s);

        if self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::Ending)
        {
            let _ = self.end_activity("completed", None, time);
            return None;
        }

        // 2. Advance 20Hz virtual kinematics & segment gates.
        self.advance_kinematics(time, false);

        // 3. Step enter or 1Hz RAMP update (workout mode) or 1Hz background SIM (segment mode).
        if self.segment.is_some() {
            if self.background_sim_allowed() && !self.arbiter.control_lock_held {
                let _ = self.send_sim("sim_tick", false, false, time);
            }
        } else if changed {
            let next_step_num = self.activity.as_ref().expect("checked").step_index as u32 + 1;
            self.current_lap = CurrentLapTracker::new(next_step_num);
            self.arbiter.last_ramp_update_at = None;
            self.arbiter.ramp_blocked_step = None;
            let _ = self.apply_effective_control("step_enter", false, false, time);
            self.push_state_snapshot(time);
        } else {
            self.maybe_send_ramp_tick(time);
        }

        // 4. Sync telemetry gaps & 1Hz FIT WAL tick + 5s batched WAL flush.
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_mut())
        {
            builder.sync_gaps(
                activity.elapsed_seconds(time.mono_s),
                &tele_snap,
                self.devices.trainer_connection == ConnectionState::Connected,
                self.devices.hr_connection == ConnectionState::Connected,
            );
        }
        let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
        self.flush_pending_hrv_to_recorder();
        if let Some(ref mut rec) = self.fit_recorder {
            rec.on_running_tick(time.mono_s, &fit_input);
            if rec.should_flush_wal(time.mono_s) {
                rec.flush_wal_at(time.mono_s, &time.wall_iso());
            }
        }

        let delta = self.build_telemetry_delta(time);
        self.pending_pushes
            .push(EnginePushEvent::TelemetryDelta(Box::new(delta.clone())));
        Some(delta)
    }

    /// Explicitly triggers a single 1Hz FIT + kinematics step (used by deterministic tests
    /// mirroring `service._advance_kinematics` + `service._fit_recorder.on_running_tick`).
    pub fn step_kinematics_and_fit(&mut self, time: EngineTime) {
        self.last_time = time;
        self.advance_kinematics(time, false);
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
        self.flush_pending_hrv_to_recorder();
        if let Some(ref mut rec) = self.fit_recorder {
            rec.on_running_tick(time.mono_s, &fit_input);
        }
    }

    /// Explicitly invokes the workout RAMP 1Hz check at `time` (`service.py:1629-1654`).
    pub fn tick_ramp_check(&mut self, time: EngineTime) {
        self.last_time = time;
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        if let (Some(activity), Some(builder)) =
            (self.activity.as_ref(), self.result_builder.as_mut())
            && activity.state == ActivityState::Running
        {
            builder.sync_gaps(
                activity.elapsed_seconds(time.mono_s),
                &tele_snap,
                self.devices.trainer_connection == ConnectionState::Connected,
                self.devices.hr_connection == ConnectionState::Connected,
            );
        }
        self.maybe_send_ramp_tick(time);
    }

    /// Simulates starting a slow background SIM write held in flight (used to verify
    /// `_priority_segment_control` draining in `segment_priority_drain.json`).
    #[cfg(feature = "fake-adapter")]
    pub fn begin_held_background_sim(
        &mut self,
        forced_grade: Option<f64>,
        time: EngineTime,
    ) -> bool {
        self.last_time = time;
        if self.arbiter.control_lock_held || !self.background_sim_allowed() {
            return false;
        }
        let grade = if let Some(g) = forced_grade {
            g
        } else {
            let (Some(seg), Some(kin), Some(sim)) = (
                self.segment.as_ref(),
                self.kinematics.as_ref(),
                self.sim_controller.as_ref(),
            ) else {
                return false;
            };
            let raw = seg.grade_percent_at(kin.distance_meters);
            let target = SimGradeController::target(raw, seg.difficulty);
            let settling = matches!(seg.phase, SegmentPhase::Cooldown | SegmentPhase::Turnaround)
                && target == 0.0;
            let Some(g) = sim.plan(time.mono_s, target, false, settling) else {
                return false;
            };
            g
        };
        if let Some(ref mut sim) = self.sim_controller {
            sim.record_attempt(time.mono_s);
        }
        self.arbiter.control_lock_held = true;
        self.arbiter.background_sim_in_flight = true;
        self.held_background_sim_grade = Some(grade);
        true
    }

    fn drain_priority_segment_control(&mut self, time: EngineTime) {
        #[cfg(not(feature = "fake-adapter"))]
        let _ = time;
        self.arbiter.sim_priority_waiters += 1;
        #[cfg(feature = "fake-adapter")]
        if let Some(grade) = self.held_background_sim_grade.take() {
            // Settle the in-flight background SIM write cleanly without cancelling it!
            self.arbiter.control_lock_held = false;
            self.arbiter.background_sim_in_flight = false;
            let req = json!({
                "wind_mps": 0.0,
                "grade_percent": grade,
                "crr": 0.004,
                "cw": 0.39,
                "reason": "sim_tick",
            });
            if let Ok(cmd) = self.execute_control("sim", req, time)
                && cmd.status == CommandStatus::Confirmed
                && let Some(ref mut sim) = self.sim_controller
            {
                sim.record_confirmed(time.mono_s, grade);
            }
        }
        self.arbiter.sim_priority_waiters = self.arbiter.sim_priority_waiters.saturating_sub(1);
    }

    fn maybe_send_ramp_tick(&mut self, time: EngineTime) {
        let should_check = match self.activity.as_ref() {
            Some(act)
                if act.state == ActivityState::Running
                    && act.resolved_intent_mode == ControlMode::Erg =>
            {
                act.current_step().and_then(|step| {
                    if step.target_shape == TargetShape::Ramp
                        && self.arbiter.ramp_blocked_step.as_deref() != Some(step.id.as_str())
                        && self.arbiter.last_ramp_update_at.is_none_or(|last| {
                            time.mono_s - last >= self.config.ramp_update_interval_seconds
                        })
                    {
                        Some(step.id.clone())
                    } else {
                        None
                    }
                })
            }
            _ => None,
        };
        let Some(step_id) = should_check else {
            return;
        };
        self.arbiter.last_ramp_update_at = Some(time.mono_s);
        match self.apply_effective_control("ramp_tick", false, true, time) {
            Ok(Some(cmd))
                if matches!(
                    cmd.status,
                    CommandStatus::Rejected | CommandStatus::TimedOut | CommandStatus::Failed
                ) =>
            {
                self.arbiter.ramp_blocked_step = Some(step_id);
            }
            Err(_) => {
                self.arbiter.ramp_blocked_step = Some(step_id);
            }
            _ => {}
        }
    }

    // -----------------------------------------------------------------------
    // Read-only query endpoints (`snapshot`, `result`, `diagnostics`, `agent.*`)
    // -----------------------------------------------------------------------

    pub fn read_training_state(&self) -> Value {
        let seg = self.segment_snapshot_json();
        self.training_context.read(seg.as_ref())
    }

    pub fn read_workout_details(&self, _time: EngineTime) -> Value {
        let Some(ref activity) = self.activity else {
            return json!({
                "version": 1,
                "available": false,
                "error_code": "WORKOUT_UNAVAILABLE",
            });
        };
        if self.segment.is_some() {
            return json!({
                "version": 1,
                "available": true,
                "activity_id": self.session_id,
                "session_kind": "segment_sim",
                "segment": self.segment_snapshot_json(),
            });
        }
        build_workout_details_json(
            self.session_id.as_deref().unwrap_or(""),
            &activity.workout,
            activity.setup.as_ref(),
            activity.power_range.as_ref(),
            None,
        )
    }

    pub fn read_activity_result(&self) -> Result<Value, CycleKitCoreError> {
        let state = self
            .result_projection
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("none");
        match state {
            "available" => {
                let res =
                    self.activity_result
                        .as_ref()
                        .ok_or_else(|| CycleKitCoreError::InvalidState {
                            message: "RESULT_NOT_AVAILABLE".to_string(),
                        })?;
                serde_json::to_value(res).map_err(ser_err)
            }
            "unavailable" => Err(CycleKitCoreError::InvalidState {
                message: "RESULT_UNAVAILABLE".to_string(),
            }),
            _ => Err(CycleKitCoreError::InvalidState {
                message: "RESULT_NOT_AVAILABLE".to_string(),
            }),
        }
    }

    pub fn diagnostic_report(&self, session_id: &str) -> Result<Value, CycleKitCoreError> {
        if let Some(archived) = self.reports.get(session_id) {
            return Ok(archived.clone());
        }
        if self.session_id.as_deref() != Some(session_id) {
            return Err(CycleKitCoreError::InvalidInput {
                message: "diagnostic report not found".to_string(),
            });
        }
        Ok(json!({
            "session_id": session_id,
            "commands_attempted": self.arbiter.commands_attempted,
            "commands_confirmed": self.arbiter.commands_confirmed,
            "command_outcomes": self.arbiter.command_outcomes,
            "anomaly_count": self.diagnostic_events.len(),
            "events": self.diagnostic_events,
            "last_end": self.last_end,
        }))
    }

    pub fn recover_recordings(&self) -> Result<Value, CycleKitCoreError> {
        if self.activity_blocks_device_changes() {
            return Err(CycleKitCoreError::InvalidState {
                message: "recording recovery is unavailable during an active workout".to_string(),
            });
        }
        let recovered = recover_pending_recordings(self.user_data_dir.as_deref());
        Ok(json!({ "recovered": recovered }))
    }

    /// Full `RuntimeSnapshot` JSON matching `service.py:1360-1436` & `api.ts:10-100`.
    pub fn snapshot(&self, time: EngineTime) -> Value {
        let mut activity_snap = self.activity.as_ref().map(|a| a.snapshot(time.mono_s));
        if let Some(Value::Object(ref mut map)) = activity_snap {
            map.insert(
                "activity_revision".to_string(),
                json!(self.activity_revision),
            );
            let end_op = self
                .session_id
                .as_deref()
                .and_then(|sid| {
                    self.arbiter
                        .end_operations
                        .values()
                        .find(|op| op.session_id == sid)
                })
                .map(EndOperationRecord::to_snapshot_json);
            map.insert("end_operation".to_string(), end_op.unwrap_or(Value::Null));
        }

        let tele_snap = self.telemetry.snapshot(time.mono_s);
        let power = tele_snap.power.value.unwrap_or(0.0);
        let power_current = tele_snap.power.current;

        let vk = match (self.kinematics.as_ref(), self.activity.as_ref()) {
            (Some(kin), Some(act)) => {
                if let Some(ref seg) = self.segment {
                    kin.snapshot_with(
                        act.state,
                        power,
                        power_current,
                        |d| seg.sample_at(d),
                        |d| seg.s(d),
                    )
                } else {
                    kin.snapshot_alpine(act.state, power, power_current)
                }
            }
            _ => disabled_kinematics(),
        };

        let alerts: Vec<&crate::control_arbiter::ActiveAlert> =
            self.arbiter.active_alerts.values().collect();
        let op_log_tail: Vec<Value> = self
            .operation_log
            .iter()
            .rev()
            .take(50)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();

        json!({
            "segment_session": self.segment_snapshot_json(),
            "current_lap": self.current_lap_snapshot(),
            "virtual_kinematics": vk,
            "runtime": {
                "ready": true,
                "sequence": self.sequence,
                "active_alerts": alerts,
            },
            "activity": activity_snap,
            "devices": {
                "trainer_connection": self.devices.trainer_connection.as_str(),
                "hr_connection": self.devices.hr_connection.as_str(),
                "trainer": {
                    "id": self.devices.trainer_id,
                    "label": self.devices.trainer_label,
                    "connection": self.devices.trainer_connection.as_str(),
                    "operation": Value::Null,
                    "connection_generation": self.devices.connection_generation,
                },
                "heart_rate": {
                    "id": self.devices.hr_id,
                    "label": self.devices.hr_label,
                    "connection": self.devices.hr_connection.as_str(),
                    "operation": Value::Null,
                    "connection_generation": self.devices.hr_operation_generation,
                },
                "scan": {
                    "generation": self.devices.scan_generation,
                    "status": self.devices.scan_status,
                    "started_at": self.devices.scan_started_at,
                    "deadline": self.devices.scan_deadline,
                    "devices": self.devices.discovered,
                },
                "control_acquired": self.devices.control_acquired,
                "control_uncertain": self.devices.control_uncertain,
                "recovery_required": self.devices.recovery_required,
                "control_blocked": self.arbiter.is_control_blocked(&self.devices, &self.config),
                "capabilities": self.devices.capabilities,
                "applied_control": {
                    "mode": self.devices.applied_mode.map(|m| m.as_str()),
                    "target_watts": self.devices.applied_target_watts,
                    "parameters": self.arbiter.applied_parameters,
                    "status": self.devices.applied_status,
                    "applied_at": self.devices.applied_at,
                    "previous_confirmed": {
                        "mode": self.devices.previous_confirmed_mode.map(|m| m.as_str()),
                        "target_watts": self.devices.previous_confirmed_target_watts,
                        "parameters": self.arbiter.previous_confirmed_parameters,
                        "confirmed_at": self.devices.previous_confirmed_at,
                    },
                },
            },
            "telemetry": tele_snap.to_json_value(),
            "in_flight_command": self.arbiter.in_flight,
            "last_command": self.arbiter.last_command,
            "last_release": self.arbiter.last_release,
            "last_error": self.last_error,
            "command_settlements": self.arbiter.command_settlements,
            "last_end": self.last_end,
            "last_cleanup": Value::Null,
            "result": self.result_projection,
            "fit_recording": self.fit_recorder.as_ref().map(FitActivityRecorder::snapshot),
            "operation_log": op_log_tail,
            "diagnostics": {
                "session_id": self.session_id,
                "anomaly_count": self.diagnostic_events.len(),
                "commands_attempted": self.arbiter.commands_attempted,
                "commands_confirmed": self.arbiter.commands_confirmed,
                "report_ready": self.activity.as_ref().is_some_and(|a| a.state == ActivityState::Ended),
            },
        })
    }

    // -----------------------------------------------------------------------
    // Internal control execution & kinematics helpers
    // -----------------------------------------------------------------------

    fn build_telemetry_delta(&mut self, time: EngineTime) -> TelemetryDelta {
        self.sequence += 1;
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        let power = tele_snap.power.value.unwrap_or(0.0);
        let power_current = tele_snap.power.current;

        let vk = match (self.kinematics.as_ref(), self.activity.as_ref()) {
            (Some(kin), Some(act)) => Some(if let Some(ref seg) = self.segment {
                kin.snapshot_with(
                    act.state,
                    power,
                    power_current,
                    |d| seg.sample_at(d),
                    |d| seg.s(d),
                )
            } else {
                kin.snapshot_alpine(act.state, power, power_current)
            }),
            _ => None,
        };
        let activity_clock = self
            .activity
            .as_ref()
            .map(|a| a.activity_clock_delta(time.mono_s));
        let segment_clock = match (self.segment.as_ref(), self.kinematics.as_ref()) {
            (Some(seg), Some(kin)) => Some(seg.delta_clock(kin.distance_meters)),
            _ => None,
        };

        TelemetryDelta {
            seq: self.sequence,
            base_state_seq: self.last_state_seq,
            monotonic_ms: time.monotonic_ms(),
            telemetry: tele_snap.to_delta_metrics(),
            virtual_kinematics: vk,
            current_lap: self.current_lap_snapshot(),
            activity_clock,
            segment_clock,
        }
    }

    fn current_lap_snapshot(&self) -> Option<CurrentLapSnapshot> {
        let act = self.activity.as_ref()?;
        if !matches!(
            act.state,
            ActivityState::Created
                | ActivityState::WaitingForMotion
                | ActivityState::Running
                | ActivityState::Paused
        ) {
            return None;
        }
        if let Some(ref seg) = self.segment {
            let (label, phase) = match seg.phase {
                SegmentPhase::Warmup => ("赛前热身".to_string(), LapPhase::Warmup),
                SegmentPhase::LeadIn => ("赛段引道".to_string(), LapPhase::LeadIn),
                SegmentPhase::InSegment => (seg.route.name.clone(), LapPhase::InSegment),
                SegmentPhase::Descent => ("下坡放坡".to_string(), LapPhase::Descent),
                SegmentPhase::Turnaround => ("坡底掉头".to_string(), LapPhase::Turnaround),
                SegmentPhase::Cooldown => ("赛后冷身".to_string(), LapPhase::Cooldown),
            };
            Some(self.current_lap.snapshot(label, phase))
        } else {
            let label = format!("步骤 {}/{}", act.step_index + 1, act.workout.steps.len());
            Some(self.current_lap.snapshot(label, LapPhase::WorkoutStep))
        }
    }

    fn segment_snapshot_json(&self) -> Option<Value> {
        let seg = self.segment.as_ref()?;
        let dist = self
            .kinematics
            .as_ref()
            .map(|k| k.distance_meters)
            .unwrap_or(0.0);
        serde_json::to_value(seg.snapshot(dist)).ok()
    }

    fn build_segment_summary(&self) -> Option<crate::domain::SegmentSummary> {
        let seg = self.segment.as_ref()?;
        let act = self.activity.as_ref()?;
        let dist = self
            .kinematics
            .as_ref()
            .map(|k| k.distance_meters)
            .unwrap_or(0.0);
        Some(
            seg.snapshot(dist)
                .to_segment_summary(&act.workout.id, &act.workout.name),
        )
    }

    fn context_workout_summary(&self) -> Value {
        match self.activity.as_ref() {
            Some(act) => json!({
                "id": act.workout.id,
                "name": act.workout.name,
                "duration_seconds": act.workout.duration_seconds(),
                "type": Value::Null,
            }),
            None => Value::Null,
        }
    }

    fn build_fit_telemetry_input(
        &self,
        tele_snap: &crate::telemetry::TelemetrySnapshot,
        now_mono_s: f64,
    ) -> FitTelemetryInput {
        let virtual_record = match (self.segment.as_ref(), self.kinematics.as_ref()) {
            (Some(seg), Some(kin)) => {
                let (altitude_m, grade_ratio) = seg.sample_at(kin.distance_meters);
                let (lat, lon) = seg.coordinates_at(kin.distance_meters);
                let vertical_speed_mps = if self.legacy_fit_v1_compat {
                    None
                } else {
                    self.vertical_speed_ema_mps.or_else(|| {
                        tele_snap
                            .power
                            .current
                            .then(|| kin.speed_mps * (grade_ratio / 1.0_f64.hypot(grade_ratio)))
                    })
                };
                Some(FitVirtualRecord {
                    speed_kmh: tele_snap.power.current.then_some(kin.speed_mps * 3.6),
                    distance_m: Some(kin.distance_meters),
                    altitude_m: Some(altitude_m),
                    grade_pct: Some(grade_ratio * 100.0),
                    position_lat_deg: lat,
                    position_long_deg: lon,
                    vertical_speed_mps,
                })
            }
            _ => None,
        };
        if self.legacy_fit_v1_compat {
            return FitTelemetryInput::from_telemetry_snapshot(tele_snap, virtual_record);
        }
        let extras = self.telemetry.fit_extras_snapshot(now_mono_s);
        let target_power_watts = self.activity.as_ref().and_then(|act| {
            if act.resolved_intent_mode != ControlMode::Erg
                || self.devices.applied_mode == Some(ControlMode::FreeRide)
            {
                return None;
            }
            self.devices
                .applied_target_watts
                .or_else(|| act.resolved_intent_target_watts(now_mono_s).ok().flatten())
                .filter(|&w| w >= 0)
                .map(f64::from)
        });
        FitTelemetryInput::from_telemetry_with_extras(
            tele_snap,
            &extras,
            target_power_watts,
            virtual_record,
        )
    }

    fn advance_kinematics(&mut self, time: EngineTime, _seal: bool) {
        if !self
            .activity
            .as_ref()
            .is_some_and(|a| a.state == ActivityState::Running)
        {
            return;
        }
        let now = time.mono_s;
        let active_elapsed = (now - self.kinematics_at).max(0.0);
        let mut elapsed = if self.segment.is_none() {
            active_elapsed.min(1.0)
        } else {
            active_elapsed
        };
        elapsed += self.kinematics_remainder;
        self.kinematics_at = now;

        let skipped = if self.segment.is_some() {
            (elapsed - 1.0).max(0.0)
        } else {
            0.0
        };
        elapsed -= skipped;
        let steps = ((elapsed + 1e-9) / DT).floor().max(0.0) as usize;
        self.kinematics_remainder = (elapsed - steps as f64 * DT).max(0.0);

        let tele_snap = self.telemetry.snapshot(now);
        let power = tele_snap.power.value.unwrap_or(0.0);
        let power_current = tele_snap.power.current;
        let cadence = tele_snap
            .cadence
            .current
            .then_some(tele_snap.cadence.value)
            .flatten();
        let hr = tele_snap
            .heart_rate
            .current
            .then_some(tele_snap.heart_rate.value)
            .flatten();
        let samples = (power_current.then_some(power), cadence, hr);
        let connected = self.devices.trainer_connection == ConnectionState::Connected;

        if self.segment.is_none() {
            let (mut distance, mut ascent) = (0.0, 0.0);
            if let Some(ref mut kin) = self.kinematics {
                let prev_d = kin.distance_meters;
                let prev_a = kin.total_ascent_meters;
                for _ in 0..steps {
                    kin.step_alpine(ActivityState::Running, power, power_current, cadence);
                }
                distance = kin.distance_meters - prev_d;
                ascent = kin.total_ascent_meters - prev_a;
            }
            self.current_lap
                .add(active_elapsed, distance, ascent, samples);
            return;
        }

        let mode = self
            .activity
            .as_ref()
            .map(|a| a.resolved_intent_mode)
            .unwrap_or(ControlMode::Sim);
        let mut t = now - elapsed;

        if let (Some(kin), Some(seg)) = (self.kinematics.as_mut(), self.segment.as_mut()) {
            if !power_current || !connected {
                seg.taint();
            }
            if skipped > 0.0 {
                let _ = seg.step(
                    kin.distance_meters,
                    kin.distance_meters,
                    t - skipped,
                    (None, None, None),
                    mode,
                    connected,
                    skipped,
                );
                self.current_lap.add(skipped, 0.0, 0.0, (None, None, None));
            }
            for _ in 0..steps {
                let prev_d = kin.distance_meters;
                let prev_a = kin.total_ascent_meters;
                let boundaries = if seg.phase == SegmentPhase::Turnaround {
                    let _ = seg.advance_turnaround(kin, power, power_current, cadence);
                    Vec::new()
                } else {
                    let limit = seg.descent_limit();
                    kin.step_with(
                        ActivityState::Running,
                        power,
                        power_current,
                        cadence,
                        limit,
                        |d| seg.sample_at(d),
                    );
                    let b = seg.step_dt(prev_d, kin.distance_meters, t, samples, mode, connected);
                    if let Some(lim) = limit
                        && kin.distance_meters >= lim
                    {
                        seg.begin_turnaround(kin);
                    }
                    b
                };

                let (_, step_grade_ratio) = seg.sample_at(kin.distance_meters);
                let instant_vz =
                    kin.speed_mps * (step_grade_ratio / 1.0_f64.hypot(step_grade_ratio));
                let vz_alpha = 1.0 - (-DT / 2.0).exp();
                self.vertical_speed_ema_mps = Some(match self.vertical_speed_ema_mps {
                    Some(prev) => prev + vz_alpha * (instant_vz - prev),
                    None => instant_vz,
                });

                let ascent = (kin.total_ascent_meters - prev_a).max(0.0);
                let mut lap_t = 0.0;
                let mut lap_s = prev_d;
                let mut lap_ascent = 0.0;
                for boundary in boundaries {
                    let offset = (boundary.crossed_at - t).clamp(lap_t, DT);
                    let ascent_at_gate = ascent * (offset / DT);
                    self.current_lap.add(
                        offset - lap_t,
                        boundary.distance_m - lap_s,
                        ascent_at_gate - lap_ascent,
                        samples,
                    );
                    if let Some(ref mut rec) = self.fit_recorder {
                        let ts_ms = rec.timestamp_ms_at(boundary.crossed_at).unwrap_or(0);
                        let _ = rec.on_lap_boundary(FitLapBoundary {
                            timestamp_ms: ts_ms,
                            trigger: FitLapTrigger::PositionMarked,
                            distance_m: Some(boundary.distance_m),
                            altitude_m: Some(boundary.altitude_m),
                            avg_power_watts: boundary.avg_power_watts,
                            max_power_watts: boundary.max_power_watts,
                        });
                    }
                    self.current_lap = CurrentLapTracker::new(self.current_lap.lap_index + 1);
                    lap_t = offset;
                    lap_s = boundary.distance_m;
                    lap_ascent = ascent_at_gate;
                }
                self.current_lap.add(
                    DT - lap_t,
                    kin.distance_meters - lap_s,
                    ascent - lap_ascent,
                    samples,
                );
                t += DT;
            }
        }
    }

    fn background_sim_allowed(&self) -> bool {
        self.segment.is_some()
            && self.arbiter.sim_priority_waiters == 0
            && self.activity.as_ref().is_some_and(|a| {
                a.state == ActivityState::Running && a.resolved_intent_mode == ControlMode::Sim
            })
            && self.devices.trainer_connection == ConnectionState::Connected
            && self.devices.capabilities.supports_simulation
            && !self
                .arbiter
                .policy_blocks_control(&self.devices, &self.config)
    }

    fn resync_segment_sim(
        &mut self,
        reason: &str,
        time: EngineTime,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        if self.activity.as_ref().is_some_and(|a| {
            a.state == ActivityState::Running && a.resolved_intent_mode == ControlMode::Sim
        }) {
            return self.send_sim(reason, true, false, time);
        }
        Ok(None)
    }

    fn send_sim(
        &mut self,
        reason: &str,
        force: bool,
        allow_explicit_recovery: bool,
        time: EngineTime,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        if self.devices.trainer_connection != ConnectionState::Connected
            || (self
                .arbiter
                .policy_blocks_control(&self.devices, &self.config)
                && !allow_explicit_recovery)
            || self.arbiter.control_lock_held
        {
            return Ok(None);
        }
        if !self.devices.capabilities.supports_simulation {
            return Err(CycleKitCoreError::Unsupported {
                code: "trainer_simulation_unavailable".to_string(),
                message: "trainer_simulation_unavailable".to_string(),
            });
        }
        let (grade, turnaround_count) = {
            let (Some(seg), Some(kin), Some(sim)) = (
                self.segment.as_ref(),
                self.kinematics.as_ref(),
                self.sim_controller.as_ref(),
            ) else {
                return Ok(None);
            };
            let raw = seg.grade_percent_at(kin.distance_meters);
            let target = SimGradeController::target(raw, seg.difficulty);
            let settling = matches!(seg.phase, SegmentPhase::Cooldown | SegmentPhase::Turnaround)
                && target == 0.0;
            let Some(g) = sim.plan(time.mono_s, target, force, settling) else {
                return Ok(None);
            };
            (g, seg.turnaround_count)
        };
        if let Some(ref mut sim) = self.sim_controller {
            sim.record_attempt(time.mono_s);
        }
        let mut corr = self.arbiter.next_correlation(
            &self.devices,
            self.activity_revision,
            self.activity.as_ref().map(|a| a.state),
            "set_simulation",
            None,
            time.mono_s,
        );
        if let Some(obj) = corr.as_object_mut() {
            obj.insert("turnaround_count".to_string(), json!(turnaround_count));
        }
        let payload = json!({
            "wind_mps": 0.0,
            "grade_percent": grade,
            "crr": 0.004,
            "cw": 0.39,
            "reason": reason,
            "correlation": corr,
        });
        let cmd = self.execute_control("sim", payload, time)?;
        if cmd.status == CommandStatus::Confirmed
            && cmd.error_code.as_deref() != Some("stale_command")
            && let Some(ref mut sim) = self.sim_controller
        {
            sim.record_confirmed(time.mono_s, grade);
        }
        Ok(Some(cmd))
    }

    fn apply_effective_control(
        &mut self,
        reason: &str,
        allow_explicit_recovery: bool,
        dedupe: bool,
        time: EngineTime,
    ) -> Result<Option<CommandResult>, CycleKitCoreError> {
        if self.arbiter.control_lock_held {
            if reason == "step_enter" {
                self.arbiter.control_sync_revision += 1;
                self.devices.recovery_required = true;
                return Ok(None);
            }
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is in flight; command queue is disabled"
                    .to_string(),
            });
        }
        let allow_prior_release_override =
            matches!(reason, "start" | "user_mode" | "explicit_recovery")
                && self.arbiter.unknown_operation.as_deref() == Some("release")
                && !self.devices.recovery_required;
        if self
            .arbiter
            .policy_blocks_control(&self.devices, &self.config)
            && !allow_explicit_recovery
            && !allow_prior_release_override
        {
            return Ok(None);
        }
        let (mode, target_opt, step_id) = {
            let act = self
                .activity
                .as_ref()
                .ok_or_else(|| CycleKitCoreError::InvalidState {
                    message: "no Activity".to_string(),
                })?;
            let target = if act.resolved_intent_mode == ControlMode::Erg {
                act.resolved_intent_target_watts(time.mono_s)?
            } else {
                None
            };
            let sid = act.current_step().map(|s| s.id.clone()).unwrap_or_default();
            (act.resolved_intent_mode, target, sid)
        };
        match mode {
            ControlMode::Erg => {
                let target = target_opt.ok_or_else(|| CycleKitCoreError::InvalidState {
                    message: "ERG step requires a target".to_string(),
                })?;
                let identity = (
                    self.devices.connection_generation,
                    self.arbiter.control_epoch,
                    "erg".to_string(),
                    target,
                );
                if dedupe
                    && self.arbiter.applied_control_identity.as_ref() == Some(&identity)
                    && self.devices.applied_mode == Some(ControlMode::Erg)
                    && self.devices.applied_target_watts == Some(target)
                    && self.devices.control_acquired
                {
                    return Ok(None);
                }
                let payload = self.erg_request_payload(target, reason, &step_id, time);
                self.execute_control("erg", payload, time).map(Some)
            }
            ControlMode::Sim if self.segment.is_some() => {
                self.send_sim(reason, true, allow_explicit_recovery, time)
            }
            ControlMode::FreeRide => self
                .execute_control("free_ride", json!({"reason": reason}), time)
                .map(Some),
            _ => Err(CycleKitCoreError::Unsupported {
                code: "UNSUPPORTED_MODE".to_string(),
                message: "formal Activity effective mode is unsupported".to_string(),
            }),
        }
    }

    fn erg_request_payload(
        &mut self,
        target: i32,
        reason: &str,
        step_id: &str,
        time: EngineTime,
    ) -> Value {
        let ramp_progress = self.activity.as_ref().and_then(|act| {
            let step = act.current_step()?;
            if step.target_shape == TargetShape::Ramp {
                Some(
                    (act.current_step_elapsed_seconds(time.mono_s) / step.duration_seconds)
                        .min(1.0),
                )
            } else {
                None
            }
        });
        let mut corr = self.arbiter.next_correlation(
            &self.devices,
            self.activity_revision,
            self.activity.as_ref().map(|a| a.state),
            "set_target_power",
            Some(step_id),
            time.mono_s,
        );
        if let Some(obj) = corr.as_object_mut() {
            obj.insert("ramp_progress".to_string(), json!(ramp_progress));
        }
        json!({
            "watts": target,
            "reason": reason,
            "correlation": corr,
        })
    }

    fn execute_control(
        &mut self,
        operation: &str,
        mut requested: Value,
        time: EngineTime,
    ) -> Result<CommandResult, CycleKitCoreError> {
        let activity_state = self.activity.as_ref().map(|a| a.state);
        if matches!(
            activity_state,
            Some(ActivityState::Ending | ActivityState::Ended)
        ) && operation != "release"
        {
            return Ok(CommandResult {
                id: self.next_id(),
                operation: operation.to_string(),
                requested,
                status: CommandStatus::Unsupported,
                requested_at: time.mono_s,
                completed_at: Some(time.mono_s),
                protocol_result: None,
                error: Some("activity_ending".to_string()),
                error_code: Some("activity_ending".to_string()),
                attempted: false,
                release_metadata: None,
            });
        }

        if operation != "release"
            && !self.devices.control_acquired
            && self
                .arbiter
                .is_opcode_quarantined(self.devices.connection_generation, "request_control")
        {
            return Ok(CommandResult {
                id: self.next_id(),
                operation: "request_control".to_string(),
                requested: json!({}),
                status: CommandStatus::Unsupported,
                requested_at: time.mono_s,
                completed_at: Some(time.mono_s),
                protocol_result: None,
                error: Some("request_control quarantined".to_string()),
                error_code: Some("request_control_quarantined".to_string()),
                attempted: false,
                release_metadata: None,
            });
        }

        let opcode = ControlArbiter::opcode_for_operation(operation).to_string();
        if operation != "release"
            && self
                .arbiter
                .is_opcode_quarantined(self.devices.connection_generation, &opcode)
        {
            return Ok(CommandResult {
                id: self.next_id(),
                operation: operation.to_string(),
                requested,
                status: CommandStatus::Unsupported,
                requested_at: time.mono_s,
                completed_at: Some(time.mono_s),
                protocol_result: None,
                error: Some("opcode quarantined after ambiguous response".to_string()),
                error_code: Some("opcode_quarantined".to_string()),
                attempted: false,
                release_metadata: None,
            });
        }

        if self.arbiter.control_lock_held {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is in flight; command queue is disabled"
                    .to_string(),
            });
        }
        self.arbiter.control_lock_held = true;

        // Auto-acquire control before non-release writes if not acquired.
        if operation != "release" && !self.devices.control_acquired {
            let acq = self.execute_request_control(time);
            if acq.status != CommandStatus::Confirmed {
                self.arbiter.control_lock_held = false;
                return Ok(acq);
            }
            if let Some(corr) = requested
                .get_mut("correlation")
                .and_then(Value::as_object_mut)
            {
                corr.insert(
                    "control_epoch".to_string(),
                    json!(self.arbiter.control_epoch),
                );
            }
        }

        let cmd_id = self.next_id();
        if let Some(corr) = requested
            .get_mut("correlation")
            .and_then(Value::as_object_mut)
        {
            corr.insert("command_id".to_string(), json!(cmd_id));
        }

        let mut command = CommandResult {
            id: cmd_id,
            operation: operation.to_string(),
            requested: requested.clone(),
            status: CommandStatus::Requested,
            requested_at: time.mono_s,
            completed_at: None,
            protocol_result: None,
            error: None,
            error_code: None,
            attempted: true,
            release_metadata: None,
        };
        self.arbiter.in_flight = Some(command.clone());
        self.arbiter.commands_attempted += 1;

        if let Some(ext) = self.external_control.clone() {
            let req = match operation {
                "erg" => ExternalControlRequest::SetErg {
                    watts: requested.get("watts").and_then(Value::as_i64).unwrap_or(0) as i32,
                },
                "free_ride" => ExternalControlRequest::SetFreeRide,
                "sim" => ExternalControlRequest::SetSim {
                    wind_mps: requested
                        .get("wind_mps")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0),
                    grade_percent: requested
                        .get("grade_percent")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0),
                    crr: requested
                        .get("crr")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.004),
                    cw: requested.get("cw").and_then(Value::as_f64).unwrap_or(0.39),
                },
                "manual" => ExternalControlRequest::SetManual {
                    level: requested.get("level").and_then(Value::as_i64).unwrap_or(0) as i32,
                },
                "release" => ExternalControlRequest::Release { reacquire: true },
                _ => {
                    command.status = CommandStatus::Failed;
                    command.error = Some(format!("unknown control op: {operation}"));
                    command.error_code = Some("UNKNOWN_CONTROL_OP".to_string());
                    let current_step_id = if self.segment.is_some() {
                        None
                    } else {
                        self.activity
                            .as_ref()
                            .and_then(|a| a.current_step().map(|s| s.id.clone()))
                    };
                    let seg_turns = self.segment.as_ref().map(|s| s.turnaround_count);
                    self.arbiter.finalize_command(
                        &mut self.devices,
                        &mut command,
                        self.activity_revision,
                        activity_state,
                        current_step_id.as_deref(),
                        seg_turns,
                        &self.config,
                        time.mono_s,
                    );
                    return Ok(command);
                }
            };
            let outcome = ext.execute(req);
            if outcome.timed_out {
                command.status = CommandStatus::TimedOut;
                command.error = outcome.error.or_else(|| Some("timeout".to_string()));
                command.error_code = outcome.error_code.or_else(|| Some("timeout".to_string()));
            } else if let Some(err_code) = outcome.error_code {
                command.status = CommandStatus::Failed;
                command.error = outcome.error.or_else(|| Some(err_code.clone()));
                command.error_code = Some(err_code);
            } else {
                command.protocol_result = Some(outcome.response_code.clone());
                command.status = if outcome.response_code == "SUCCESS" {
                    CommandStatus::Confirmed
                } else {
                    CommandStatus::Rejected
                };
            }
            if matches!(operation, "free_ride" | "release") {
                let conf = outcome
                    .release_confirmation
                    .unwrap_or(ReleaseConfirmationLevel::Unconfirmed);
                command.release_metadata = Some(json!({
                    "confirmation": conf.as_str(),
                    "steps": outcome.release_steps,
                }));
                if operation == "release"
                    && command.status == CommandStatus::Confirmed
                    && conf != ReleaseConfirmationLevel::Confirmed
                {
                    command.status = CommandStatus::Rejected;
                    command.error_code = Some("release_unconfirmed".to_string());
                    command.error =
                        Some("neutral, stop and reset were not all confirmed".to_string());
                    self.arbiter.mark_control_ambiguous(
                        &mut self.devices,
                        &command,
                        activity_state,
                        &self.config,
                        time.mono_s,
                    );
                }
                if conf == ReleaseConfirmationLevel::Confirmed
                    && let Some(ref mut sim) = self.sim_controller
                {
                    sim.record_confirmed(time.mono_s, 0.0);
                }
            }
        } else {
            #[cfg(feature = "fake-adapter")]
            {
                let outcome_res: Result<FakeCommandOutcome, CycleKitCoreError> =
                    if let Some(ref mut fake) = self.fake_transport {
                        match operation {
                            "erg" => {
                                let watts =
                                    requested.get("watts").and_then(Value::as_i64).unwrap_or(0)
                                        as i32;
                                fake.set_erg(watts)
                            }
                            "free_ride" => fake.set_free_ride(),
                            "sim" => fake.set_sim(
                                requested
                                    .get("wind_mps")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.0),
                                requested
                                    .get("grade_percent")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.0),
                                requested
                                    .get("crr")
                                    .and_then(Value::as_f64)
                                    .unwrap_or(0.004),
                                requested.get("cw").and_then(Value::as_f64).unwrap_or(0.39),
                            ),
                            "manual" => {
                                let level =
                                    requested.get("level").and_then(Value::as_i64).unwrap_or(0)
                                        as i32;
                                fake.set_manual(level)
                            }
                            "release" => fake.release(),
                            _ => Err(CycleKitCoreError::Unsupported {
                                code: "UNKNOWN_CONTROL_OP".to_string(),
                                message: format!("unknown control op: {operation}"),
                            }),
                        }
                    } else {
                        Err(CycleKitCoreError::Unsupported {
                            code: "NO_TRANSPORT_ATTACHED".to_string(),
                            message: "no transport attached".to_string(),
                        })
                    };

                match outcome_res {
                    Ok(outcome) => {
                        command.protocol_result = Some(outcome.response_code.clone());
                        command.status = if outcome.response_code == "SUCCESS" {
                            CommandStatus::Confirmed
                        } else {
                            CommandStatus::Rejected
                        };
                        if matches!(operation, "free_ride" | "release") {
                            let conf = release_confirmation(&outcome.release_steps);
                            command.release_metadata = Some(json!({
                                "confirmation": conf.as_str(),
                                "steps": outcome.release_steps,
                            }));
                            if operation == "release"
                                && command.status == CommandStatus::Confirmed
                                && conf != FakeReleaseConfirmation::Confirmed
                            {
                                command.status = CommandStatus::Rejected;
                                command.error_code = Some("release_unconfirmed".to_string());
                                command.error = Some(
                                    "neutral, stop and reset were not all confirmed".to_string(),
                                );
                                self.arbiter.mark_control_ambiguous(
                                    &mut self.devices,
                                    &command,
                                    activity_state,
                                    &self.config,
                                    time.mono_s,
                                );
                            }
                        }
                        if matches!(operation, "free_ride" | "release")
                            && command
                                .release_metadata
                                .as_ref()
                                .and_then(|m| m.get("confirmation"))
                                .and_then(Value::as_str)
                                == Some("confirmed")
                            && let Some(ref mut sim) = self.sim_controller
                        {
                            sim.record_confirmed(time.mono_s, 0.0);
                        }
                    }
                    Err(err) => {
                        if err.code() == "COMMAND_TIMEOUT" {
                            command.status = CommandStatus::TimedOut;
                            command.error = Some("timeout".to_string());
                            command.error_code = Some("timeout".to_string());
                        } else {
                            command.status = CommandStatus::Failed;
                            command.error = Some(err.to_string());
                            command.error_code = Some(err.code().to_string());
                        }
                    }
                }
                self.drain_fake_events(time);
            }

            #[cfg(not(feature = "fake-adapter"))]
            {
                command.status = CommandStatus::Failed;
                command.error = Some("no external BLE control executor attached".to_string());
                command.error_code = Some("NO_TRANSPORT_ATTACHED".to_string());
            }
        }

        let current_step_id = if self.segment.is_some() {
            None
        } else {
            self.activity
                .as_ref()
                .and_then(|a| a.current_step().map(|s| s.id.clone()))
        };
        let seg_turns = self.segment.as_ref().map(|s| s.turnaround_count);
        self.arbiter.finalize_command(
            &mut self.devices,
            &mut command,
            self.activity_revision,
            activity_state,
            current_step_id.as_deref(),
            seg_turns,
            &self.config,
            time.mono_s,
        );
        Ok(command)
    }

    fn execute_request_control(&mut self, time: EngineTime) -> CommandResult {
        let mut command = CommandResult {
            id: self.next_id(),
            operation: "request_control".to_string(),
            requested: json!({}),
            status: CommandStatus::Requested,
            requested_at: time.mono_s,
            completed_at: None,
            protocol_result: None,
            error: None,
            error_code: None,
            attempted: true,
            release_metadata: None,
        };
        if let Some(ext) = self.external_control.clone() {
            let outcome = ext.execute(ExternalControlRequest::RequestControl);
            if outcome.timed_out {
                command.status = CommandStatus::TimedOut;
                self.arbiter
                    .quarantine_opcode(&mut self.devices, "request_control");
                command.error = outcome.error.or_else(|| Some("timeout".to_string()));
                command.error_code = outcome.error_code.or_else(|| Some("timeout".to_string()));
            } else if let Some(err_code) = outcome.error_code {
                command.status = CommandStatus::Failed;
                command.error = outcome.error.or_else(|| Some(err_code.clone()));
                command.error_code = Some(err_code);
            } else {
                command.protocol_result = Some(outcome.response_code.clone());
                if outcome.response_code == "SUCCESS" {
                    command.status = CommandStatus::Confirmed;
                    self.devices.control_acquired = true;
                    self.arbiter.control_epoch += 1;
                } else {
                    command.status = CommandStatus::Rejected;
                }
            }
        } else {
            #[cfg(feature = "fake-adapter")]
            {
                if let Some(ref mut fake) = self.fake_transport {
                    match fake.acquire_control() {
                        Ok(out) => {
                            command.protocol_result = Some(out.response_code.clone());
                            if out.response_code == "SUCCESS" {
                                command.status = CommandStatus::Confirmed;
                                self.devices.control_acquired = true;
                                self.arbiter.control_epoch += 1;
                            } else {
                                command.status = CommandStatus::Rejected;
                            }
                        }
                        Err(err) => {
                            if err.code() == "COMMAND_TIMEOUT" {
                                command.status = CommandStatus::TimedOut;
                                self.arbiter
                                    .quarantine_opcode(&mut self.devices, "request_control");
                            } else {
                                command.status = CommandStatus::Failed;
                            }
                            command.error = Some(err.to_string());
                            command.error_code = Some(err.code().to_string());
                        }
                    }
                }
            }
            #[cfg(not(feature = "fake-adapter"))]
            {
                command.status = CommandStatus::Failed;
                command.error = Some("no external BLE control executor attached".to_string());
                command.error_code = Some("NO_TRANSPORT_ATTACHED".to_string());
            }
        }
        command.completed_at = Some(time.mono_s);
        command
    }

    fn transition_to_ending(&mut self, reason: &str, time: EngineTime) -> bool {
        if self
            .activity
            .as_ref()
            .is_none_or(|a| matches!(a.state, ActivityState::Ending | ActivityState::Ended))
        {
            return false;
        }
        if self.segment.is_some() {
            self.advance_kinematics(time, true);
        }
        if let Some(ref mut act) = self.activity {
            let _ = act.end(reason, time.mono_s);
        }
        self.seal_fit_end(reason, time);
        self.activity_revision += 1;
        true
    }

    fn seal_fit_end(&mut self, reason: &str, time: EngineTime) {
        let Some(ref mut act) = self.activity else {
            return;
        };
        if act.ended_at.is_none() {
            act.ended_at = Some(time.mono_s);
        }
        let ended_at = act.ended_at.unwrap_or(time.mono_s);
        let end_reason = act.end_reason.clone().unwrap_or_else(|| reason.to_string());
        let tele_snap = self.telemetry.snapshot(time.mono_s);
        let fit_input = self.build_fit_telemetry_input(&tele_snap, time.mono_s);
        self.flush_pending_hrv_to_recorder();
        if let Some(ref mut rec) = self.fit_recorder {
            rec.on_end(ended_at, &end_reason, &fit_input);
        }
    }

    fn not_attempted_release(&mut self, reason: &str, time: EngineTime) -> CommandResult {
        CommandResult {
            id: self.next_id(),
            operation: "release".to_string(),
            requested: json!({"reason": reason}),
            status: CommandStatus::Confirmed,
            requested_at: time.mono_s,
            completed_at: Some(time.mono_s),
            protocol_result: Some("NOT_REQUIRED".to_string()),
            error: None,
            error_code: None,
            attempted: false,
            release_metadata: None,
        }
    }

    /// Loads a catalog workout from `path` (convenience for golden tests / callers).
    pub fn load_workout_file(path: &Path) -> Result<(Workout, ActivitySetup), CycleKitCoreError> {
        load_catalog_workout_from_file(path)
    }
}

fn result_control_outcome(cmd: &CommandResult) -> &'static str {
    if cmd.error_code.as_deref() == Some("stale_command") {
        return "stale";
    }
    match cmd.status {
        CommandStatus::Confirmed => "confirmed",
        CommandStatus::Rejected => "rejected",
        CommandStatus::TimedOut => "timed_out",
        CommandStatus::Unsupported => "unsupported",
        CommandStatus::Failed => "failed",
        CommandStatus::Requested => "requested",
    }
}

fn settlement_outcome_for_command(cmd: &CommandResult) -> CommandSettlementOutcome {
    if cmd.error_code.as_deref() == Some("stale_command") {
        return CommandSettlementOutcome::Stale;
    }
    match cmd.status {
        CommandStatus::Confirmed => CommandSettlementOutcome::Confirmed,
        CommandStatus::Rejected | CommandStatus::Unsupported => CommandSettlementOutcome::Rejected,
        CommandStatus::TimedOut | CommandStatus::Failed | CommandStatus::Requested => {
            CommandSettlementOutcome::Error
        }
    }
}

fn parse_device_kind(raw: &str) -> Result<DeviceKind, CycleKitCoreError> {
    match raw {
        "trainer" => Ok(DeviceKind::Trainer),
        "heart_rate" => Ok(DeviceKind::HeartRate),
        "power_meter" => Ok(DeviceKind::PowerMeter),
        "cadence_speed" => Ok(DeviceKind::CadenceSpeed),
        other => Err(invalid_input(&format!("unsupported device kind: {other}"))),
    }
}

fn parse_activity_setup_json(val: &Value) -> Result<ActivitySetup, CycleKitCoreError> {
    let obj = val
        .as_object()
        .ok_or_else(|| invalid_input("setup must be an object"))?;
    let workout_id = obj
        .get("workout_id")
        .or_else(|| obj.get("workoutId"))
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_input("setup requires workout_id"))?
        .to_string();
    let baseline_ftp_watts =
        obj.get("baseline_ftp_watts")
            .or_else(|| obj.get("baselineFtpWatts"))
            .and_then(Value::as_i64)
            .ok_or_else(|| invalid_input("setup requires baseline_ftp_watts"))? as i32;
    let intensity_percent =
        obj.get("intensity_percent")
            .or_else(|| obj.get("intensityPercent"))
            .and_then(Value::as_i64)
            .ok_or_else(|| invalid_input("setup requires intensity_percent"))? as i32;
    let mode_str = obj
        .get("global_control_mode")
        .or_else(|| obj.get("globalControlMode"))
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_input("setup requires global_control_mode"))?;
    let global_control_mode = ControlMode::parse_case_insensitive(mode_str)?;
    let rider_weight_kg = obj
        .get("rider_weight_kg")
        .or_else(|| obj.get("riderWeightKg"))
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let virtual_route_id = match obj
        .get("virtual_route_id")
        .or_else(|| obj.get("virtualRouteId"))
    {
        Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        None => Some(crate::domain::ALPINE_LAKESIDE.to_string()),
        _ => return Err(invalid_input("invalid virtual_route_id")),
    };
    let setup = ActivitySetup {
        workout_id,
        baseline_ftp_watts,
        intensity_percent,
        global_control_mode,
        rider_weight_kg,
        virtual_route_id,
    };
    setup.validate()?;
    Ok(setup)
}

fn parse_segment_setup_json(val: &Value) -> Result<SegmentSetup, CycleKitCoreError> {
    let obj = val
        .as_object()
        .ok_or_else(|| invalid_input("segment_setup must be an object"))?;
    let segment_id = obj
        .get("segment_id")
        .or_else(|| obj.get("segmentId"))
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_input("segment_setup requires segment_id"))?
        .to_string();
    let rider_weight_kg = obj
        .get("rider_weight_kg")
        .or_else(|| obj.get("riderWeightKg"))
        .and_then(Value::as_f64)
        .unwrap_or(70.0);
    let trainer_difficulty_percent = obj
        .get("trainer_difficulty_percent")
        .or_else(|| obj.get("trainerDifficultyPercent"))
        .and_then(Value::as_i64)
        .unwrap_or(100) as i32;
    let warmup_enabled = obj
        .get("warmup_enabled")
        .or_else(|| obj.get("warmupEnabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let baseline_ftp_watts = obj
        .get("baseline_ftp_watts")
        .or_else(|| obj.get("baselineFtpWatts"))
        .and_then(Value::as_i64)
        .unwrap_or(200) as i32;
    let mode_str = obj
        .get("global_control_mode")
        .or_else(|| obj.get("globalControlMode"))
        .and_then(Value::as_str)
        .unwrap_or("sim");
    let global_control_mode = ControlMode::parse_case_insensitive(mode_str)?;
    let setup = SegmentSetup {
        segment_id,
        rider_weight_kg,
        trainer_difficulty_percent,
        warmup_enabled,
        baseline_ftp_watts,
        global_control_mode,
    };
    setup.validate()?;
    Ok(setup)
}

fn invalid_input(message: &str) -> CycleKitCoreError {
    CycleKitCoreError::InvalidInput {
        message: message.to_string(),
    }
}

fn ser_err(err: serde_json::Error) -> CycleKitCoreError {
    CycleKitCoreError::InvalidState {
        message: format!("serialization failed: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_sequence_is_strictly_monotonic() {
        let mut engine = CycleKitCoreEngine::new(RuntimeConfig::default());
        assert_eq!(engine.sequence(), 0);
        assert_eq!(engine.bump_sequence(), 1);
        assert_eq!(engine.bump_sequence(), 2);
        assert!(engine.health_summary().ready);
    }

    #[cfg(feature = "fake-adapter")]
    mod golden_fsm_tests {
        use std::sync::atomic::{AtomicU64, Ordering};
    fn synthetic_workout_fixture_dir(base: &std::path::Path) -> std::path::PathBuf {
        let dir = base.join("synth-workouts");
        std::fs::create_dir_all(&dir).expect("create synth workout fixture dir");
        let workout = serde_json::json!({
            "schemaVersion": 1,
            "id": "csp-test-ride-5",
            "revision": 1,
            "name": "Synthetic 5-Minute Ride",
            "executionDefaults": {
                "baselineFtpWatts": 250,
                "intensityPercent": 100,
                "controlMode": "ERG"
            },
            "metrics": {
                "durationSeconds": 300,
                "stepCount": 3,
                "trainingLoad": 5,
                "intensityFactor": 0.7
            },
            "steps": [
                {
                    "id": "w1",
                    "name": "Warmup",
                    "phase": "WARMUP",
                    "durationSeconds": 60,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.6 },
                    "cadenceTarget": null,
                    "cues": []
                },
                {
                    "id": "m1",
                    "name": "Main",
                    "phase": "WORK",
                    "durationSeconds": 180,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.8 },
                    "cadenceTarget": null,
                    "cues": []
                },
                {
                    "id": "c1",
                    "name": "Cooldown",
                    "phase": "COOLDOWN",
                    "durationSeconds": 60,
                    "controlModePreset": "ERG",
                    "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.55 },
                    "cadenceTarget": null,
                    "cues": []
                }
            ]
        });
        std::fs::write(
            dir.join("csp-test-ride-5.json"),
            serde_json::to_string_pretty(&workout).unwrap(),
        )
        .expect("write synthetic csp-test-ride-5.json");
        dir
    }


        use sha2::{Digest, Sha256};

        use super::*;
        use crate::domain::owner_activity_results_dir;
        use crate::fake::{FakeAdapterConfig, FakeReleaseMode, FakeTransport};
        use crate::fit::recorder::INSTANCE_ID_FILENAME;

        const GOLDEN_INSTANCE_ID: &str = "cyclestop-cyclekit-golden-instance";
        static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

        struct TempDir {
            path: PathBuf,
        }

        impl TempDir {
            fn new(label: &str) -> Self {
                let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
                let path = std::env::temp_dir().join(format!(
                    "cyclekit-core-fsm-{label}-{}-{seq}",
                    std::process::id()
                ));
                let _ = std::fs::remove_dir_all(&path);
                std::fs::create_dir_all(&path).expect("create temp dir");
                Self { path }
            }
        }

        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.path);
            }
        }

        fn repo_root() -> PathBuf {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
        }

        fn sha256_hex(bytes: &[u8]) -> String {
            let digest = Sha256::digest(bytes);
            let mut out = String::with_capacity(64);
            for b in digest {
                use std::fmt::Write;
                let _ = write!(&mut out, "{b:02x}");
            }
            out
        }

        /// Semantic JSON equality (`<= 1e-9` float tolerance), ignoring volatile UUID fields
        /// when `ignore_uuids` is true.
        fn assert_result_semantically_eq(
            actual: &Value,
            expected: &Value,
            path: &str,
            ignore_uuids: bool,
        ) {
            if ignore_uuids && matches!(path, "$.activityId" | "$.activity_id") {
                assert!(actual.is_string(), "expected string UUID at {path}");
                return;
            }
            if ignore_uuids
                && (path.ends_with(".id") || path.ends_with(".commandId"))
                && path.starts_with("$.adjustments[")
            {
                assert_eq!(
                    actual.is_string(),
                    expected.is_string(),
                    "UUID presence mismatch at {path}"
                );
                return;
            }
            match (actual, expected) {
                (Value::Number(a), Value::Number(b)) => {
                    let af = a.as_f64().unwrap();
                    let bf = b.as_f64().unwrap();
                    assert!(
                        (af - bf).abs() <= 1e-9,
                        "numeric mismatch at {path}: actual={af} expected={bf}"
                    );
                }
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(
                        a.len(),
                        b.len(),
                        "array len mismatch at {path}: actual={a:?} expected={b:?}"
                    );
                    for (i, (ai, bi)) in a.iter().zip(b.iter()).enumerate() {
                        assert_result_semantically_eq(
                            ai,
                            bi,
                            &format!("{path}[{i}]"),
                            ignore_uuids,
                        );
                    }
                }
                (Value::Object(a), Value::Object(b)) => {
                    assert_eq!(
                        a.len(),
                        b.len(),
                        "object key count mismatch at {path}: actual={a:?} expected={b:?}"
                    );
                    for (k, bv) in b {
                        let av = a
                            .get(k)
                            .unwrap_or_else(|| panic!("missing key {k} at {path}"));
                        assert_result_semantically_eq(av, bv, &format!("{path}.{k}"), ignore_uuids);
                    }
                }
                _ => assert_eq!(actual, expected, "value mismatch at {path}"),
            }
        }

        fn time_at(clock_start: f64, wall_start: f64, utc_offset: i32, mono: f64) -> EngineTime {
            EngineTime::new(mono, wall_start + (mono - clock_start), utc_offset)
        }






        #[test]
        fn cross_activity_recovery_after_unconfirmed_release_allows_next_ride_erg_and_clears_uncertain()
        {
            use std::sync::Mutex;
            use std::sync::atomic::{AtomicBool, Ordering};

            #[derive(Debug)]
            struct ScriptedBleControl {
                fail_release_shallow: AtomicBool,
                recorded_ops: Mutex<Vec<String>>,
            }

            impl ExternalControlExecutor for ScriptedBleControl {
                fn execute(&self, request: ExternalControlRequest) -> ExternalControlOutcome {
                    match request {
                        ExternalControlRequest::RequestControl => {
                            self.recorded_ops
                                .lock()
                                .unwrap()
                                .push("request_control".to_string());
                            ExternalControlOutcome {
                                response_code: "SUCCESS".to_string(),
                                timed_out: false,
                                error_code: None,
                                error: None,
                                release_confirmation: None,
                                release_steps: Vec::new(),
                            }
                        }
                        ExternalControlRequest::SetErg { watts } => {
                            self.recorded_ops
                                .lock()
                                .unwrap()
                                .push(format!("erg:{watts}"));
                            ExternalControlOutcome {
                                response_code: "SUCCESS".to_string(),
                                timed_out: false,
                                error_code: None,
                                error: None,
                                release_confirmation: None,
                                release_steps: Vec::new(),
                            }
                        }
                        ExternalControlRequest::Release { .. }
                        | ExternalControlRequest::SetFreeRide => {
                            self.recorded_ops.lock().unwrap().push("release".to_string());
                            let conf = if self.fail_release_shallow.load(Ordering::SeqCst) {
                                ReleaseConfirmationLevel::ShallowStop
                            } else {
                                ReleaseConfirmationLevel::Confirmed
                            };
                            ExternalControlOutcome {
                                response_code: "SUCCESS".to_string(),
                                timed_out: false,
                                error_code: None,
                                error: None,
                                release_confirmation: Some(conf),
                                release_steps: Vec::new(),
                            }
                        }
                        _ => ExternalControlOutcome {
                            response_code: "SUCCESS".to_string(),
                            timed_out: false,
                            error_code: None,
                            error: None,
                            release_confirmation: None,
                            release_steps: Vec::new(),
                        },
                    }
                }
            }

            let root = repo_root();
            let tmp = TempDir::new("cross-activity-release-recovery");
            let t0 = time_at(100.0, 1_764_748_800.0, 28800, 100.0);
            let mut engine = CycleKitCoreEngine::with_options(
                RuntimeConfig::default(),
                EngineOptions {
                    user_data_dir: Some(tmp.path.clone()),
                    training_state_path: None,
                    fixture_dir: Some(synthetic_workout_fixture_dir(&tmp.path)),
                    initial_time: Some(t0),
                },
            );
            let ext = Arc::new(ScriptedBleControl {
                fail_release_shallow: AtomicBool::new(true),
                recorded_ops: Mutex::new(Vec::new()),
            });
            engine.attach_external_control(ext.clone());

            let caps = CapabilitySummary {
                protocol: Some(crate::domain::DeviceProtocol::Ftms),
                erg: true,
                sim: true,
                supports_simulation: true,
                free_ride: true,
                manual: false,
                power_range: Some(PowerRange::default()),
                ..CapabilitySummary::default()
            };
            engine
                .sync_external_device_connected(
                    DeviceKind::Trainer,
                    "magene-1",
                    "Magene T300",
                    Some(caps),
                    false,
                    t0,
                )
                .unwrap();

            // Ride #1: start -> ERG confirmed -> end with genuinely unconfirmed (ShallowStop) release!
            let (workout, setup) = CycleKitCoreEngine::load_workout_file(
                &synthetic_workout_fixture_dir(&tmp.path).join("csp-test-ride-5.json"),
            )
            .unwrap();
            engine
                .create_activity(workout.clone(), Some(setup.clone()), "guest", t0)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::Power, 150.0, "trainer", Some(1), t0)
                .unwrap();
            engine.start_activity(None, t0, None).unwrap();

            let t1 = time_at(100.0, 1_764_748_800.0, 28800, 105.0);
            engine
                .end_activity("early_end", Some("req-ride1-end"), t1)
                .unwrap();
            assert_eq!(engine.last_end().unwrap()["closeout"]["control_safe"], false);
            assert!(engine.devices().control_uncertain);
            assert_eq!(engine.arbiter().unknown_operation.as_deref(), Some("release"));

            // Ride #2: create -> MUST NOT stay permanently locked out by Ride #1's stale release!
            ext.fail_release_shallow.store(false, Ordering::SeqCst);
            ext.recorded_ops.lock().unwrap().clear();

            let t2 = time_at(100.0, 1_764_748_800.0, 28800, 110.0);
            let snap2 = engine
                .create_activity(workout, Some(setup), "guest", t2)
                .unwrap();
            assert_eq!(snap2["devices"]["control_uncertain"], false);
            assert_eq!(snap2["devices"]["control_blocked"], false);

            engine
                .observe_telemetry(TelemetryMetric::Power, 160.0, "trainer", Some(1), t2)
                .unwrap();
            let start_cmd = engine.start_activity(None, t2, None).unwrap();
            assert!(
                start_cmd.is_some(),
                "Ride #2 start MUST send ERG command instead of silently dropping it"
            );
            assert_eq!(start_cmd.unwrap().status, CommandStatus::Confirmed);
            assert!(
                ext.recorded_ops
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|op| op.starts_with("erg:")),
                "ERG command must have reached trainer"
            );
            assert!(!engine.devices().control_uncertain);
            assert_eq!(engine.devices().applied_mode, Some(ControlMode::Erg));

            let t3 = time_at(100.0, 1_764_748_800.0, 28800, 115.0);
            engine
                .end_activity("early_end", Some("req-ride2-end"), t3)
                .unwrap();
            assert_eq!(engine.last_end().unwrap()["closeout"]["control_safe"], true);
        }

        #[test]
        fn stage2b_engine_default_erg_and_dual_power_writes_full_fit_extensions() {
            #[derive(Debug)]
            struct NoopExternalControl;
            impl ExternalControlExecutor for NoopExternalControl {
                fn execute(&self, request: ExternalControlRequest) -> ExternalControlOutcome {
                    let release_confirmation = matches!(
                        request,
                        ExternalControlRequest::Release { .. }
                            | ExternalControlRequest::SetFreeRide
                    )
                    .then_some(ReleaseConfirmationLevel::Confirmed);
                    ExternalControlOutcome {
                        response_code: "SUCCESS".to_string(),
                        timed_out: false,
                        error_code: None,
                        error: None,
                        release_confirmation,
                        release_steps: Vec::new(),
                    }
                }
            }

            let root = repo_root();
            let tmp = TempDir::new("stage2b-engine-erg");
            let t0 = time_at(100.0, 1_798_178_400.0, 28800, 100.0);
            let mut engine = CycleKitCoreEngine::with_options(
                RuntimeConfig::default(),
                EngineOptions {
                    user_data_dir: Some(tmp.path.clone()),
                    training_state_path: None,
                    fixture_dir: Some(synthetic_workout_fixture_dir(&tmp.path)),
                    initial_time: Some(t0),
                },
            );
            engine.attach_external_control(Arc::new(NoopExternalControl));

            let trainer_caps = CapabilitySummary {
                erg: true,
                free_ride: true,
                sim: true,
                supports_simulation: true,
                manual: true,
                protocol: Some(crate::domain::DeviceProtocol::Ftms),
                power_range: Some(PowerRange::new(0.0, 2000.0, 1.0)),
                ..CapabilitySummary::default()
            };
            let trainer_gen = engine
                .sync_external_device_connected(
                    DeviceKind::Trainer,
                    "kickr-1",
                    "Wahoo KICKR",
                    Some(trainer_caps),
                    false,
                    t0,
                )
                .unwrap();
            engine.update_device_metadata(
                DeviceKind::Trainer,
                FitDeviceInfo::ble_peripheral(
                    BLE_DEVICE_TYPE_BIKE_TRAINER,
                    Some("Wahoo KICKR".to_string()),
                    Some(32),
                    Some(95),
                ),
            );
            let hr_gen = engine
                .sync_external_device_connected(
                    DeviceKind::HeartRate,
                    "polar-h10",
                    "Polar H10",
                    None,
                    false,
                    t0,
                )
                .unwrap();
            let _ = engine
                .sync_external_device_connected(
                    DeviceKind::PowerMeter,
                    "assioma-duo",
                    "Assioma DUO",
                    None,
                    false,
                    t0,
                )
                .unwrap();

            let (workout, setup) = CycleKitCoreEngine::load_workout_file(
                &synthetic_workout_fixture_dir(&tmp.path).join("csp-test-ride-5.json"),
            )
            .unwrap();
            engine
                .create_activity(workout, Some(setup), "guest", t0)
                .unwrap();

            engine
                .observe_telemetry_batch(
                    &[
                        (TelemetryMetric::Power, 150.0, "trainer", Some(trainer_gen)),
                        (TelemetryMetric::Power, 155.0, "power_meter", None),
                        (TelemetryMetric::Cadence, 88.5, "trainer", Some(trainer_gen)),
                        (TelemetryMetric::Speed, 30.0, "trainer", Some(trainer_gen)),
                        (TelemetryMetric::HeartRate, 140.0, "heart_rate", Some(hr_gen)),
                    ],
                    t0,
                )
                .unwrap();
            engine.observe_resistance(25.0, "trainer", Some(trainer_gen), t0);
            engine.observe_calories_kcal(1.0, "trainer", Some(trainer_gen), t0);
            engine.observe_left_right_balance(51.5, true, "power_meter", None, t0);
            engine.start_activity(None, t0, None).unwrap();

            for sec in 1..=35 {
                let t = time_at(100.0, 1_798_178_400.0, 28800, 100.0 + sec as f64);
                engine
                    .observe_telemetry_batch(
                        &[
                            (TelemetryMetric::Power, 152.0, "trainer", Some(trainer_gen)),
                            (TelemetryMetric::Power, 158.0, "power_meter", None),
                            (
                                TelemetryMetric::Cadence,
                                if sec % 2 == 0 { 88.5 } else { 90.0 },
                                "trainer",
                                Some(trainer_gen),
                            ),
                            (TelemetryMetric::Speed, 31.0, "trainer", Some(trainer_gen)),
                            (TelemetryMetric::HeartRate, 142.0, "heart_rate", Some(hr_gen)),
                        ],
                        t,
                    )
                    .unwrap();
                engine.observe_resistance(26.0, "trainer", Some(trainer_gen), t);
                engine.observe_calories_kcal((sec + 1) as f64, "trainer", Some(trainer_gen), t);
                engine.observe_left_right_balance(51.5, true, "power_meter", None, t);
                engine.observe_hrv_rr_1024(&[820, 0xFFFF, 810], "heart_rate", Some(hr_gen), t);
                engine.step_kinematics_and_fit(t);
            }

            let t_end = time_at(100.0, 1_798_178_400.0, 28800, 136.0);
            engine
                .end_activity("early_end", Some("req-stage2b-end"), t_end)
                .unwrap();
            let fit_path = owner_activity_results_dir(&tmp.path, "guest")
                .unwrap()
                .join(format!("{}.fit", engine.session_id().unwrap()));
            let fit_bytes = std::fs::read(&fit_path).expect("read stage2b engine .fit");
            let verified = crate::fit::verify_fit_binary(&fit_bytes).expect("verify stage2b FIT");
            assert_eq!(verified.record_count, 37);
            assert!(
                fit_bytes
                    .windows(crate::fit::CYCLESTOP_FIT_DEVELOPER_APP_ID.len())
                    .any(|w| w == crate::fit::CYCLESTOP_FIT_DEVELOPER_APP_ID),
                "engine default ERG + dual-power FIT must include developer fields"
            );

            if let Ok(out_path) = std::env::var("CYCLEKIT_FIT_STAGE2B_ENGINE_INTEROP_OUT") {
                std::fs::write(out_path, &fit_bytes).expect("export engine interop FIT");
            }
        }

        #[test]
        fn in_ride_hr_scan_and_hot_connect_keep_running_activity_intact() {
            let tmp = TempDir::new("in_ride_hr_hot_connect");
            let t0 = time_at(100.0, 1_798_178_400.0, 28800, 100.0);
            let mut engine = CycleKitCoreEngine::with_options(
                RuntimeConfig::default(),
                EngineOptions {
                    user_data_dir: Some(tmp.path.clone()),
                    training_state_path: None,
                    fixture_dir: Some(synthetic_workout_fixture_dir(&tmp.path)),
                    initial_time: Some(t0),
                },
            );
            engine.attach_fake_transport(FakeTransport::new(FakeAdapterConfig::default()));

            // Start ride with ONLY trainer connected (no HR monitor yet).
            engine
                .connect_device(DeviceKind::Trainer, "fake-trainer-1", t0)
                .expect("connect trainer before ride");
            let (workout, setup) = CycleKitCoreEngine::load_workout_file(
                &synthetic_workout_fixture_dir(&tmp.path).join("csp-test-ride-5.json"),
            )
            .unwrap();
            engine
                .create_activity(workout, Some(setup), "guest", t0)
                .expect("create workout");
            engine.start_activity(None, t0, None).expect("start workout");
            assert_eq!(engine.devices().hr_connection, ConnectionState::Disconnected);
            assert!(engine.activity_blocks_device_changes());

            // Trainer changes & unfiltered scan remain strictly blocked during active ride.
            assert!(engine.start_scan(10.0, t0).is_err());
            assert!(engine.connect_device(DeviceKind::Trainer, "fake-trainer-2", t0).is_err());
            assert!(engine.disconnect_device(DeviceKind::Trainer, t0).is_err());

            // Read-only HR scan + hot-connect MUST succeed without interrupting activity or trainer control!
            let t1 = time_at(100.0, 1_798_178_400.0, 28800, 105.0);
            let scan_res = engine
                .start_scan_for_kind(15.0, Some(DeviceKind::HeartRate), t1)
                .expect("in-ride HR scan must succeed");
            assert_eq!(scan_res["accepted"], true);
            assert!(
                scan_res["deadline"].as_f64().unwrap() - scan_res["started_at"].as_f64().unwrap() <= 12.01,
                "in-ride HR scan window must be capped at 12s"
            );
            assert!(
                engine
                    .devices()
                    .discovered
                    .iter()
                    .all(|d| d.kind == DeviceKind::HeartRate),
                "in-ride HR scan must only surface heart_rate devices"
            );

            let hr_res = engine
                .connect_device(DeviceKind::HeartRate, "fake-hr-1", t1)
                .expect("in-ride HR hot-connect must succeed");
            assert_eq!(hr_res["success"], true);
            assert_eq!(engine.devices().hr_connection, ConnectionState::Connected);
            assert_eq!(engine.devices().trainer_connection, ConnectionState::Connected);
            assert!(
                matches!(
                    engine.activity().map(|a| a.state),
                    Some(ActivityState::WaitingForMotion | ActivityState::Running)
                ),
                "active ride must remain intact after HR hot-connect"
            );

            // HR hot-disconnect/swap during ride is also allowed without touching trainer.
            engine
                .disconnect_device(DeviceKind::HeartRate, t1)
                .expect("in-ride HR disconnect for hot-swap must succeed");
            assert_eq!(engine.devices().hr_connection, ConnectionState::Disconnected);
            assert_eq!(engine.devices().trainer_connection, ConnectionState::Connected);
        }
    }
}
