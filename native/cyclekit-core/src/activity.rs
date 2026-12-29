//! Workout and segment activity lifecycle state machine (`WP-M1-05`).
//!
//! 1:1 pure-Rust Sans-I/O port of `runtime/src/cyclestop_cyclekit_runtime/activity.py`.
//! All timestamps (`now_monotonic_seconds`) are injected explicitly by callers
//! (zero OS clock dependencies).

use serde::{Deserialize, Serialize};

use crate::domain::{
    ActivitySetup, ActivityState, ControlMode, CurrentLapSnapshot, LapPhase, PowerRange,
    SegmentSetup, SessionKind, Step, TargetShape, TelemetryDeltaActivityClock, Workout,
};
use crate::error::CycleKitCoreError;
use crate::targets::{interpolate_ratio, quantize_erg_watts, quantize_legacy_watts};

/// Provenance of the currently resolved control mode intent (`activity.py:43,113,119,297`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum IntentSource {
    StepPreset,
    GlobalPreset,
    UserEvent,
    DiagnosticApply,
}

impl IntentSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::StepPreset => "step_preset",
            Self::GlobalPreset => "global_preset",
            Self::UserEvent => "user_event",
            Self::DiagnosticApply => "diagnostic_apply",
        }
    }
}

/// Running accumulator for the currently active workout-step or segment lap.
#[derive(Debug, Clone, PartialEq)]
pub struct LapAccumulator {
    pub lap_index: u32,
    pub label: String,
    pub phase: LapPhase,
    pub timer_seconds: f64,
    pub distance_meters: f64,
    pub ascent_meters: f64,
    power_sum: f64,
    power_count: u64,
    hr_sum: f64,
    hr_count: u64,
    cadence_sum: f64,
    cadence_count: u64,
    speed_sum_kmh: f64,
    speed_count: u64,
}

impl LapAccumulator {
    pub fn new(lap_index: u32, label: impl Into<String>, phase: LapPhase) -> Self {
        Self {
            lap_index,
            label: label.into(),
            phase,
            timer_seconds: 0.0,
            distance_meters: 0.0,
            ascent_meters: 0.0,
            power_sum: 0.0,
            power_count: 0,
            hr_sum: 0.0,
            hr_count: 0,
            cadence_sum: 0.0,
            cadence_count: 0,
            speed_sum_kmh: 0.0,
            speed_count: 0,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn accumulate(
        &mut self,
        dt_seconds: f64,
        delta_distance_meters: f64,
        delta_ascent_meters: f64,
        power_watts: Option<f64>,
        heart_rate_bpm: Option<f64>,
        cadence_rpm: Option<f64>,
        speed_kmh: Option<f64>,
    ) {
        if dt_seconds.is_finite() && dt_seconds > 0.0 {
            self.timer_seconds += dt_seconds;
        }
        if delta_distance_meters.is_finite() && delta_distance_meters > 0.0 {
            self.distance_meters += delta_distance_meters;
        }
        if delta_ascent_meters.is_finite() && delta_ascent_meters > 0.0 {
            self.ascent_meters += delta_ascent_meters;
        }
        if let Some(p) = power_watts.filter(|v| v.is_finite()) {
            self.power_sum += p;
            self.power_count += 1;
        }
        if let Some(hr) = heart_rate_bpm.filter(|v| v.is_finite()) {
            self.hr_sum += hr;
            self.hr_count += 1;
        }
        if let Some(cad) = cadence_rpm.filter(|v| v.is_finite()) {
            self.cadence_sum += cad;
            self.cadence_count += 1;
        }
        if let Some(spd) = speed_kmh.filter(|v| v.is_finite()) {
            self.speed_sum_kmh += spd;
            self.speed_count += 1;
        }
    }

    pub fn snapshot(&self) -> CurrentLapSnapshot {
        CurrentLapSnapshot {
            lap_index: self.lap_index,
            label: self.label.clone(),
            phase: self.phase,
            timer_seconds: self.timer_seconds,
            distance_meters: self.distance_meters,
            ascent_meters: self.ascent_meters,
            avg_power_watts: (self.power_count > 0)
                .then(|| self.power_sum / self.power_count as f64),
            avg_heart_rate_bpm: (self.hr_count > 0).then(|| self.hr_sum / self.hr_count as f64),
            avg_cadence_rpm: (self.cadence_count > 0)
                .then(|| self.cadence_sum / self.cadence_count as f64),
            avg_speed_kmh: (self.speed_count > 0)
                .then(|| self.speed_sum_kmh / self.speed_count as f64),
        }
    }
}

/// Deterministic Sans-I/O activity lifecycle state machine (`activity.py:12-297`).
#[derive(Debug, Clone)]
pub struct ActivityEngine {
    pub workout: Workout,
    pub setup: Option<ActivitySetup>,
    pub power_range: Option<PowerRange>,
    pub state: ActivityState,
    pub global_mode: ControlMode,
    pub resolved_intent_mode: ControlMode,
    pub intent_source: IntentSource,
    pub intensity_percent: i32,
    pub started_at: Option<f64>,
    pub waiting_started_at: Option<f64>,
    pub ended_at: Option<f64>,
    pub paused_at: Option<f64>,
    pub paused_duration_seconds: f64,
    pub end_reason: Option<String>,
    pub step_index: usize,
    pub skipped_duration_seconds: f64,
    last_entered_step: Option<usize>,
    pub session_kind: SessionKind,
    pub segment_setup: Option<SegmentSetup>,
    current_lap: Option<LapAccumulator>,
}

impl ActivityEngine {
    /// Creates a workout-mode `ActivityEngine` (`activity.py:12-45`).
    pub fn new_workout(
        workout: Workout,
        setup: Option<ActivitySetup>,
        power_range: Option<PowerRange>,
    ) -> Result<Self, CycleKitCoreError> {
        if let Some(ref s) = setup {
            s.validate()?;
            if s.workout_id != workout.id {
                return Err(CycleKitCoreError::InvalidInput {
                    message: "ActivitySetup workout_id does not match workout".to_string(),
                });
            }
        }
        if workout.steps.is_empty() {
            return Err(CycleKitCoreError::InvalidInput {
                message: "workout requires positive-duration steps".to_string(),
            });
        }
        let global_mode = setup
            .as_ref()
            .map(|s| s.global_control_mode)
            .unwrap_or(workout.global_mode_preset);
        let intensity_percent = setup.as_ref().map(|s| s.intensity_percent).unwrap_or(100);

        let mut engine = Self {
            workout,
            setup,
            power_range,
            state: ActivityState::Created,
            global_mode,
            resolved_intent_mode: global_mode,
            intent_source: IntentSource::GlobalPreset,
            intensity_percent,
            started_at: None,
            waiting_started_at: None,
            ended_at: None,
            paused_at: None,
            paused_duration_seconds: 0.0,
            end_reason: None,
            step_index: 0,
            skipped_duration_seconds: 0.0,
            last_entered_step: None,
            session_kind: SessionKind::Workout,
            segment_setup: None,
            current_lap: None,
        };
        engine.enter_step(0);
        Ok(engine)
    }

    /// Creates a `segment_sim`-mode `ActivityEngine` (`activity.py:31-43`).
    pub fn new_segment(
        workout: Workout,
        segment_setup: SegmentSetup,
        power_range: Option<PowerRange>,
    ) -> Result<Self, CycleKitCoreError> {
        segment_setup.validate()?;
        let global_mode = segment_setup.global_control_mode;
        let initial_phase = if segment_setup.warmup_enabled {
            LapPhase::Warmup
        } else {
            LapPhase::LeadIn
        };
        let initial_label = if segment_setup.warmup_enabled {
            "Warmup"
        } else {
            "Lead-In"
        };
        Ok(Self {
            workout,
            setup: None,
            power_range,
            state: ActivityState::Created,
            global_mode,
            resolved_intent_mode: global_mode,
            intent_source: IntentSource::GlobalPreset,
            intensity_percent: 100,
            started_at: None,
            waiting_started_at: None,
            ended_at: None,
            paused_at: None,
            paused_duration_seconds: 0.0,
            end_reason: None,
            step_index: 0,
            skipped_duration_seconds: 0.0,
            last_entered_step: None,
            session_kind: SessionKind::SegmentSim,
            segment_setup: Some(segment_setup),
            current_lap: Some(LapAccumulator::new(0, initial_label, initial_phase)),
        })
    }

    /// Transitions `created -> waiting_for_motion` (`activity.py:47-53`).
    pub fn start(&mut self, now_monotonic_seconds: f64) -> Result<(), CycleKitCoreError> {
        if self.state != ActivityState::Created {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity can only start from created".to_string(),
            });
        }
        self.waiting_started_at = Some(now_monotonic_seconds);
        self.state = ActivityState::WaitingForMotion;
        if self.session_kind == SessionKind::Workout {
            self.enter_step(0);
        }
        Ok(())
    }

    /// Transitions `waiting_for_motion -> running` once fresh pedaling motion is confirmed
    /// (`activity.py:55-59`). Returns `true` if the transition occurred.
    pub fn start_on_motion(&mut self, now_monotonic_seconds: f64) -> bool {
        if self.state != ActivityState::WaitingForMotion {
            return false;
        }
        self.started_at = Some(now_monotonic_seconds);
        self.state = ActivityState::Running;
        true
    }

    /// Advances step progression for workout sessions (`activity.py:61-75`).
    ///
    /// Returns `true` if a step change or natural completion (`Ending` with `"completed"`) occurred.
    pub fn tick(&mut self, now_monotonic_seconds: f64) -> bool {
        if self.session_kind == SessionKind::SegmentSim || self.state != ActivityState::Running {
            return false;
        }
        let elapsed = self.elapsed_seconds(now_monotonic_seconds) + self.skipped_duration_seconds;
        let mut cursor = 0.0;
        for (index, step) in self.workout.steps.iter().enumerate() {
            cursor += step.duration_seconds;
            if elapsed < cursor {
                if index != self.step_index {
                    self.enter_step(index);
                    return true;
                }
                return false;
            }
        }
        let _ = self.end("completed", now_monotonic_seconds);
        true
    }

    /// Validates an intensity change (`50..=125`) without mutating state (`activity.py:82-89`).
    ///
    /// Returns `Ok(true)` if a new ERG control command needs to be sent to the trainer.
    pub fn prepare_intensity(&self, percent: i32) -> Result<bool, CycleKitCoreError> {
        if self.session_kind == SessionKind::SegmentSim {
            return Err(CycleKitCoreError::Unsupported {
                code: "intensity_unsupported_in_segment_sim".to_string(),
                message: "intensity_unsupported_in_segment_sim".to_string(),
            });
        }
        if self.state != ActivityState::Running {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity is not running".to_string(),
            });
        }
        if !(50..=125).contains(&percent) {
            return Err(CycleKitCoreError::InvalidInput {
                message: "intensity must be in 50..125".to_string(),
            });
        }
        Ok(percent != self.intensity_percent && self.resolved_intent_mode == ControlMode::Erg)
    }

    pub fn commit_intensity(&mut self, percent: i32) {
        self.intensity_percent = percent;
    }

    pub fn set_intensity(&mut self, percent: i32) -> Result<bool, CycleKitCoreError> {
        let needs_control = self.prepare_intensity(percent)?;
        self.commit_intensity(percent);
        Ok(needs_control)
    }

    /// Validates a user mode switch without mutating state (`activity.py:98-108`).
    pub fn prepare_user_mode(&self, mode: ControlMode) -> Result<(), CycleKitCoreError> {
        if self.state != ActivityState::Running {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity is not running".to_string(),
            });
        }
        if self.session_kind == SessionKind::SegmentSim {
            if !matches!(mode, ControlMode::Sim | ControlMode::FreeRide) {
                return Err(CycleKitCoreError::Unsupported {
                    code: "mode_unsupported_in_segment_sim".to_string(),
                    message: "mode_unsupported_in_segment_sim".to_string(),
                });
            }
            return Ok(());
        }
        if !matches!(mode, ControlMode::Erg | ControlMode::FreeRide) {
            return Err(CycleKitCoreError::Unsupported {
                code: "mode_unsupported_in_workout".to_string(),
                message: "mode_unsupported_in_workout".to_string(),
            });
        }
        if mode == ControlMode::Erg
            && self
                .current_step()
                .is_some_and(|step| step.target_shape == TargetShape::None)
        {
            return Err(CycleKitCoreError::Unsupported {
                code: "step_has_no_power_target".to_string(),
                message: "step_has_no_power_target".to_string(),
            });
        }
        Ok(())
    }

    pub fn commit_user_mode(&mut self, mode: ControlMode) {
        self.global_mode = mode;
        self.resolved_intent_mode = mode;
        self.intent_source = IntentSource::UserEvent;
    }

    pub fn user_mode(&mut self, mode: ControlMode) -> Result<(), CycleKitCoreError> {
        self.prepare_user_mode(mode)?;
        self.commit_user_mode(mode);
        Ok(())
    }

    pub fn diagnostic_mode(&mut self, mode: ControlMode) -> Result<(), CycleKitCoreError> {
        if self.state != ActivityState::Running || !self.workout.diagnostic {
            return Err(CycleKitCoreError::InvalidState {
                message: "diagnostic Activity is not running".to_string(),
            });
        }
        self.resolved_intent_mode = mode;
        self.intent_source = IntentSource::DiagnosticApply;
        Ok(())
    }

    /// Pauses a running activity, freezing elapsed time (`activity.py:121-125`).
    pub fn pause(&mut self, now_monotonic_seconds: f64) -> Result<(), CycleKitCoreError> {
        if self.state != ActivityState::Running {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity can only pause while running".to_string(),
            });
        }
        self.paused_at = Some(now_monotonic_seconds);
        self.state = ActivityState::Paused;
        Ok(())
    }

    /// Resumes a paused activity, adding the paused interval to `paused_duration_seconds`
    /// (`activity.py:127-132`).
    pub fn resume(&mut self, now_monotonic_seconds: f64) -> Result<(), CycleKitCoreError> {
        let Some(paused_at) = self.paused_at else {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity can only resume while paused".to_string(),
            });
        };
        if self.state != ActivityState::Paused {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity can only resume while paused".to_string(),
            });
        }
        self.paused_duration_seconds += (now_monotonic_seconds - paused_at).max(0.0);
        self.paused_at = None;
        self.state = ActivityState::Running;
        Ok(())
    }

    /// Skips the current workout step (`activity.py:134-146`).
    ///
    /// Returns `(skipped_step_index, effective_seconds_spent_in_skipped_step)` so the caller
    /// can record the skip in `ActivityResultBuilder::record_skip`.
    pub fn skip(&mut self, now_monotonic_seconds: f64) -> Result<(usize, f64), CycleKitCoreError> {
        if self.session_kind == SessionKind::SegmentSim {
            return Err(CycleKitCoreError::Unsupported {
                code: "skip_unsupported_in_segment_sim".to_string(),
                message: "skip_unsupported_in_segment_sim".to_string(),
            });
        }
        if self.state != ActivityState::Running {
            return Err(CycleKitCoreError::InvalidState {
                message: "activity can only skip while running".to_string(),
            });
        }
        if self.step_index + 1 >= self.workout.steps.len() {
            return Err(CycleKitCoreError::InvalidState {
                message: "current step is the final step".to_string(),
            });
        }
        let skipped_index = self.step_index;
        let step_started = self.step_start_timeline_seconds(skipped_index);
        let step_elapsed = (self.timeline_seconds(now_monotonic_seconds) - step_started).max(0.0);
        let step_duration = self.workout.steps[skipped_index].duration_seconds;
        self.skipped_duration_seconds += (step_duration - step_elapsed).max(0.0);
        self.enter_step(skipped_index + 1);
        Ok((skipped_index, step_elapsed))
    }

    /// Transitions to `ending` with `reason` (idempotent if already `ending` or `ended`,
    /// `activity.py:148-162`).
    pub fn end(
        &mut self,
        reason: impl Into<String>,
        now_monotonic_seconds: f64,
    ) -> Result<(), CycleKitCoreError> {
        if matches!(self.state, ActivityState::Ending | ActivityState::Ended) {
            return Ok(());
        }
        if self.ended_at.is_none() {
            self.ended_at = Some(now_monotonic_seconds);
        }
        self.state = ActivityState::Ending;
        self.end_reason = Some(reason.into());
        Ok(())
    }

    /// Marks the activity terminally `ended` (`activity.py:164-167`).
    pub fn mark_ended(&mut self, now_monotonic_seconds: f64) {
        self.state = ActivityState::Ended;
        if self.ended_at.is_none() {
            self.ended_at = Some(now_monotonic_seconds);
        }
    }

    /// Marks the activity in terminal `error` state.
    pub fn mark_error(&mut self, reason: impl Into<String>, now_monotonic_seconds: f64) {
        self.state = ActivityState::Error;
        if self.end_reason.is_none() {
            self.end_reason = Some(reason.into());
        }
        if self.ended_at.is_none() {
            self.ended_at = Some(now_monotonic_seconds);
        }
    }

    /// Active (non-paused) elapsed seconds (`activity.py:169-180`).
    pub fn elapsed_seconds(&self, now_monotonic_seconds: f64) -> f64 {
        let Some(started_at) = self.started_at else {
            return 0.0;
        };
        let stop = if let Some(paused_at) = self.paused_at {
            paused_at
        } else {
            self.ended_at.unwrap_or(now_monotonic_seconds)
        };
        (stop - started_at - self.paused_duration_seconds).max(0.0)
    }

    /// Workout timeline position (`elapsed_seconds + skipped_duration_seconds`, `activity.py:183-184`).
    pub fn timeline_seconds(&self, now_monotonic_seconds: f64) -> f64 {
        self.elapsed_seconds(now_monotonic_seconds) + self.skipped_duration_seconds
    }

    pub fn current_step(&self) -> Option<&Step> {
        if self.workout.steps.is_empty() {
            return None;
        }
        let idx = self.step_index.min(self.workout.steps.len() - 1);
        Some(&self.workout.steps[idx])
    }

    pub fn current_step_elapsed_seconds(&self, now_monotonic_seconds: f64) -> f64 {
        let Some(step) = self.current_step() else {
            return 0.0;
        };
        let step_started = self.step_start_timeline_seconds(self.step_index);
        (self.timeline_seconds(now_monotonic_seconds) - step_started)
            .clamp(0.0, step.duration_seconds)
    }

    pub fn resolved_intent_raw_ratio(
        &self,
        now_monotonic_seconds: f64,
    ) -> Result<Option<f64>, CycleKitCoreError> {
        let Some(step) = self.current_step() else {
            return Ok(None);
        };
        interpolate_ratio(
            step.target_shape,
            step.raw_target_ratio,
            step.raw_target_start_ratio,
            step.raw_target_end_ratio,
            self.current_step_elapsed_seconds(now_monotonic_seconds),
            step.duration_seconds,
        )
    }

    /// Computes quantized ERG target watts for an arbitrary `intensity_percent`
    /// (`activity.py:207-227`).
    pub fn target_watts_for_intensity(
        &self,
        intensity_percent: i32,
        now_monotonic_seconds: f64,
        force_erg: bool,
    ) -> Result<Option<i32>, CycleKitCoreError> {
        if !force_erg && self.resolved_intent_mode != ControlMode::Erg {
            return Ok(None);
        }
        let Some(step) = self.current_step() else {
            return Ok(None);
        };
        let ratio = self.resolved_intent_raw_ratio(now_monotonic_seconds)?;
        if let (Some(r), Some(setup)) = (ratio, self.setup.as_ref()) {
            let range = self
                .power_range
                .as_ref()
                .ok_or_else(target_increment_unsupported)?;
            return quantize_erg_watts(setup.baseline_ftp_watts, r, intensity_percent, range)
                .map(Some);
        }
        if let Some(target_watts) = step.target_watts {
            let range = self
                .power_range
                .as_ref()
                .ok_or_else(target_increment_unsupported)?;
            return quantize_legacy_watts(target_watts, intensity_percent, range).map(Some);
        }
        Ok(None)
    }

    pub fn resolved_intent_target_watts(
        &self,
        now_monotonic_seconds: f64,
    ) -> Result<Option<i32>, CycleKitCoreError> {
        self.target_watts_for_intensity(self.intensity_percent, now_monotonic_seconds, false)
    }

    /// Updates the active lap accumulator with one tick of telemetry/kinematics.
    #[allow(clippy::too_many_arguments)]
    pub fn record_lap_sample(
        &mut self,
        dt_seconds: f64,
        delta_distance_meters: f64,
        delta_ascent_meters: f64,
        power_watts: Option<f64>,
        heart_rate_bpm: Option<f64>,
        cadence_rpm: Option<f64>,
        speed_kmh: Option<f64>,
    ) {
        if self.state != ActivityState::Running {
            return;
        }
        if let Some(lap) = self.current_lap.as_mut() {
            lap.accumulate(
                dt_seconds,
                delta_distance_meters,
                delta_ascent_meters,
                power_watts,
                heart_rate_bpm,
                cadence_rpm,
                speed_kmh,
            );
        }
    }

    /// Starts a new lap (e.g., on segment phase or sector transitions).
    pub fn reset_lap(&mut self, lap_index: u32, label: impl Into<String>, phase: LapPhase) {
        self.current_lap = Some(LapAccumulator::new(lap_index, label, phase));
    }

    pub fn current_lap_snapshot(&self) -> Option<CurrentLapSnapshot> {
        self.current_lap.as_ref().map(LapAccumulator::snapshot)
    }

    /// Projects dynamic workout clock fields for 10Hz/20Hz `TelemetryDelta.activity_clock`.
    pub fn activity_clock_delta(&self, now_monotonic_seconds: f64) -> TelemetryDeltaActivityClock {
        let elapsed = self.elapsed_seconds(now_monotonic_seconds);
        let timeline = self.timeline_seconds(now_monotonic_seconds);
        if self.session_kind == SessionKind::SegmentSim {
            return TelemetryDeltaActivityClock {
                elapsed_seconds: elapsed,
                timeline_seconds: timeline,
                remaining_seconds: None,
                step_elapsed_seconds: None,
                step_remaining_seconds: None,
                ramp_progress: None,
                resolved_intent_target_watts: None,
            };
        }
        let duration = self.workout.duration_seconds();
        let remaining = Some((duration - timeline).max(0.0));
        let (step_elapsed, step_remaining, ramp_progress) = match self.current_step() {
            Some(step) => {
                let step_started = self.step_start_timeline_seconds(self.step_index);
                let se = (timeline - step_started).max(0.0);
                let sr = (step.duration_seconds - (timeline - step_started)).max(0.0);
                let rp = if step.target_shape == TargetShape::Ramp {
                    Some(
                        (self.current_step_elapsed_seconds(now_monotonic_seconds)
                            / step.duration_seconds)
                            .min(1.0),
                    )
                } else {
                    None
                };
                (Some(se), Some(sr), rp)
            }
            None => (None, None, None),
        };
        let resolved_watts = self
            .resolved_intent_target_watts(now_monotonic_seconds)
            .ok()
            .flatten();
        TelemetryDeltaActivityClock {
            elapsed_seconds: elapsed,
            timeline_seconds: timeline,
            remaining_seconds: remaining,
            step_elapsed_seconds: step_elapsed,
            step_remaining_seconds: step_remaining,
            ramp_progress,
            resolved_intent_target_watts: resolved_watts,
        }
    }

    /// Produces the full JSON projection matching `ActivityEngine.snapshot()` (`activity.py:233-288`).
    pub fn snapshot(&self, now_monotonic_seconds: f64) -> serde_json::Value {
        let step = if self.session_kind == SessionKind::Workout {
            self.current_step()
        } else {
            None
        };
        let step_started = self.step_start_timeline_seconds(self.step_index);
        let elapsed = self.elapsed_seconds(now_monotonic_seconds);
        let timeline = self.timeline_seconds(now_monotonic_seconds);
        let raw_ratio = self
            .resolved_intent_raw_ratio(now_monotonic_seconds)
            .ok()
            .flatten();
        let target_watts = self
            .resolved_intent_target_watts(now_monotonic_seconds)
            .ok()
            .flatten();

        let step_json = step.map(|s| {
            let ramp_progress = if s.target_shape == TargetShape::Ramp {
                Some(
                    (self.current_step_elapsed_seconds(now_monotonic_seconds) / s.duration_seconds)
                        .min(1.0),
                )
            } else {
                None
            };
            serde_json::json!({
                "index": self.step_index,
                "id": s.id,
                "elapsed_seconds": (timeline - step_started).max(0.0),
                "remaining_seconds": (s.duration_seconds - (timeline - step_started)).max(0.0),
                "duration_seconds": s.duration_seconds,
                "raw_target_watts": s.target_watts,
                "target_shape": s.target_shape.as_str(),
                "raw_target_ratio": raw_ratio,
                "raw_target_start_ratio": s.raw_target_start_ratio,
                "raw_target_end_ratio": s.raw_target_end_ratio,
                "ramp_progress": ramp_progress,
            })
        });

        let setup_json = self.setup.as_ref().map(|s| {
            serde_json::json!({
                "workout_id": s.workout_id,
                "baseline_ftp_watts": s.baseline_ftp_watts,
                "intensity_percent": s.intensity_percent,
                "global_control_mode": s.global_control_mode.as_str(),
            })
        });

        let mut map = serde_json::Map::new();
        map.insert(
            "state".to_string(),
            serde_json::to_value(self.state).unwrap_or(serde_json::Value::Null),
        );
        map.insert(
            "session_kind".to_string(),
            serde_json::to_value(self.session_kind).unwrap_or(serde_json::Value::Null),
        );
        map.insert(
            "waiting_started_monotonic".to_string(),
            serde_json::json!(self.waiting_started_at),
        );
        map.insert("workout_id".to_string(), serde_json::json!(self.workout.id));
        map.insert(
            "diagnostic".to_string(),
            serde_json::json!(self.workout.diagnostic),
        );
        map.insert("elapsed_seconds".to_string(), serde_json::json!(elapsed));
        map.insert("timeline_seconds".to_string(), serde_json::json!(timeline));
        map.insert(
            "duration_seconds".to_string(),
            if step.is_some() {
                serde_json::json!(self.workout.duration_seconds())
            } else {
                serde_json::Value::Null
            },
        );
        map.insert(
            "remaining_seconds".to_string(),
            if step.is_some() {
                serde_json::json!((self.workout.duration_seconds() - timeline).max(0.0))
            } else {
                serde_json::Value::Null
            },
        );
        map.insert(
            "step".to_string(),
            step_json.unwrap_or(serde_json::Value::Null),
        );
        map.insert(
            "setup".to_string(),
            setup_json.unwrap_or(serde_json::Value::Null),
        );
        map.insert(
            "intensity_percent".to_string(),
            serde_json::json!(self.intensity_percent),
        );
        if let Some(ref seg) = self.segment_setup {
            map.insert(
                "segment_setup".to_string(),
                serde_json::json!({
                    "segment_id": seg.segment_id,
                    "baseline_ftp_watts": seg.baseline_ftp_watts,
                    "rider_weight_kg": seg.rider_weight_kg,
                    "global_control_mode": seg.global_control_mode.as_str(),
                    "trainer_difficulty_percent": seg.trainer_difficulty_percent,
                    "warmup_enabled": seg.warmup_enabled,
                }),
            );
        }
        map.insert(
            "global_mode".to_string(),
            serde_json::json!(self.global_mode.as_str()),
        );
        map.insert(
            "resolved_intent_mode".to_string(),
            serde_json::json!(self.resolved_intent_mode.as_str()),
        );
        map.insert(
            "intent_source".to_string(),
            serde_json::json!(self.intent_source.as_str()),
        );
        map.insert(
            "resolved_intent_target_watts".to_string(),
            serde_json::json!(target_watts),
        );
        map.insert("end_reason".to_string(), serde_json::json!(self.end_reason));
        serde_json::Value::Object(map)
    }

    fn step_start_timeline_seconds(&self, index: usize) -> f64 {
        self.workout
            .steps
            .iter()
            .take(index.min(self.workout.steps.len()))
            .map(|s| s.duration_seconds)
            .sum()
    }

    fn enter_step(&mut self, index: usize) {
        if self.last_entered_step == Some(index) {
            return;
        }
        self.step_index = index;
        self.last_entered_step = Some(index);
        if let Some(step) = self.workout.steps.get(index) {
            if let Some(preset) = step.mode_preset {
                self.resolved_intent_mode = preset;
                self.intent_source = IntentSource::StepPreset;
            } else {
                self.resolved_intent_mode = self.global_mode;
                self.intent_source = IntentSource::GlobalPreset;
            }
            self.current_lap = Some(LapAccumulator::new(
                index as u32,
                step.id.clone(),
                LapPhase::WorkoutStep,
            ));
        }
    }
}

fn target_increment_unsupported() -> CycleKitCoreError {
    CycleKitCoreError::Unsupported {
        code: "target_increment_unsupported".to_string(),
        message: "target_increment_unsupported".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_workout() -> Workout {
        Workout {
            id: "test".to_string(),
            name: "Test".to_string(),
            global_mode_preset: ControlMode::Erg,
            steps: vec![
                Step::steady_watts("one", 2.0, 100),
                Step::steady_watts("two", 3.0, 120),
                Step::steady_watts("three", 2.0, 140),
                Step {
                    id: "four".to_string(),
                    duration_seconds: 2.0,
                    target_watts: Some(160),
                    mode_preset: Some(ControlMode::Erg),
                    raw_target_ratio: None,
                    target_shape: TargetShape::Steady,
                    raw_target_start_ratio: None,
                    raw_target_end_ratio: None,
                },
                Step {
                    id: "five".to_string(),
                    duration_seconds: 1.0,
                    target_watts: None,
                    mode_preset: None,
                    raw_target_ratio: None,
                    target_shape: TargetShape::Steady,
                    raw_target_start_ratio: None,
                    raw_target_end_ratio: None,
                },
            ],
            diagnostic: false,
            revision: 1,
            content_hash: "legacy".to_string(),
        }
    }

    #[test]
    fn timeline_progresses_once_and_completes() {
        let mut engine =
            ActivityEngine::new_workout(sample_workout(), None, Some(PowerRange::default()))
                .unwrap();
        let mut now = 100.0;
        engine.start(now).unwrap();
        assert_eq!(engine.state, ActivityState::WaitingForMotion);
        assert!(engine.start_on_motion(now));
        assert_eq!(engine.state, ActivityState::Running);
        assert_eq!(engine.step_index, 0);

        now += 2.0;
        assert!(engine.tick(now));
        assert_eq!(engine.step_index, 1);
        assert!(!engine.tick(now));

        now += 8.0;
        assert!(engine.tick(now));
        assert_eq!(engine.state, ActivityState::Ending);
        assert_eq!(engine.end_reason.as_deref(), Some("completed"));
    }

    #[test]
    fn intensity_and_mode_precedence_match_python() {
        let mut engine =
            ActivityEngine::new_workout(sample_workout(), None, Some(PowerRange::default()))
                .unwrap();
        let mut now = 100.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);

        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), Some(100));
        assert!(engine.set_intensity(95).unwrap());
        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), Some(95));

        engine.user_mode(ControlMode::FreeRide).unwrap();
        assert_eq!(engine.global_mode, ControlMode::FreeRide);
        assert_eq!(engine.resolved_intent_mode, ControlMode::FreeRide);
        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), None);

        now += 5.0;
        engine.tick(now);
        assert_eq!(engine.step_index, 2);
        assert_eq!(engine.resolved_intent_mode, ControlMode::FreeRide);

        now += 2.0;
        engine.tick(now);
        assert_eq!(engine.step_index, 3);
        assert_eq!(engine.resolved_intent_mode, ControlMode::Erg);
        assert_eq!(engine.global_mode, ControlMode::FreeRide);
        assert_eq!(engine.intent_source, IntentSource::StepPreset);
        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), Some(152));

        now += 2.0;
        engine.tick(now);
        assert_eq!(engine.step_index, 4);
        assert_eq!(engine.resolved_intent_mode, ControlMode::FreeRide);
    }

    #[test]
    fn user_event_after_step_preset_wins_current_step() {
        let mut engine =
            ActivityEngine::new_workout(sample_workout(), None, Some(PowerRange::default()))
                .unwrap();
        let mut now = 100.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);
        now += 7.0;
        engine.tick(now);
        assert_eq!(engine.intent_source, IntentSource::StepPreset);
        engine.user_mode(ControlMode::FreeRide).unwrap();
        assert_eq!(engine.intent_source, IntentSource::UserEvent);
    }

    #[test]
    fn setup_initializes_ftp_intensity_and_global_mode_projection() {
        let setup = ActivitySetup::new("test", 250, 105, ControlMode::Erg).unwrap();
        let mut engine =
            ActivityEngine::new_workout(sample_workout(), Some(setup), Some(PowerRange::default()))
                .unwrap();
        let now = 100.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);
        let snap = engine.snapshot(now);
        assert_eq!(snap["setup"]["baseline_ftp_watts"], 250);
        assert_eq!(snap["intensity_percent"], 105);
        assert_eq!(snap["resolved_intent_target_watts"], 105);
    }

    #[test]
    fn pause_resume_freezes_elapsed_and_skip_advances_timeline() {
        let mut engine =
            ActivityEngine::new_workout(sample_workout(), None, Some(PowerRange::default()))
                .unwrap();
        let mut now = 100.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);

        now += 1.0;
        engine.pause(now).unwrap();
        now += 30.0;
        assert_eq!(engine.elapsed_seconds(now), 1.0);
        assert_eq!(engine.snapshot(now)["step"]["remaining_seconds"], 1.0);

        engine.resume(now).unwrap();
        now += 0.5;
        assert_eq!(engine.elapsed_seconds(now), 1.5);

        let (skipped_idx, skipped_effective) = engine.skip(now).unwrap();
        assert_eq!(skipped_idx, 0);
        assert_eq!(skipped_effective, 1.5);
        assert_eq!(engine.step_index, 1);
        assert_eq!(engine.snapshot(now)["timeline_seconds"], 2.0);
        assert_eq!(engine.snapshot(now)["step"]["elapsed_seconds"], 0.0);
    }

    #[test]
    fn intensity_contract_is_50_to_125_percent_and_ramp_interpolates_with_intensity() {
        let ramp_workout = Workout {
            id: "ramp-w".to_string(),
            name: "Ramp".to_string(),
            global_mode_preset: ControlMode::Erg,
            steps: vec![Step {
                id: "ramp-1".to_string(),
                duration_seconds: 10.0,
                target_watts: None,
                mode_preset: None,
                raw_target_ratio: None,
                target_shape: TargetShape::Ramp,
                raw_target_start_ratio: Some(0.5),
                raw_target_end_ratio: Some(0.9),
            }],
            diagnostic: false,
            revision: 1,
            content_hash: "sha256:ramp".to_string(),
        };
        let setup = ActivitySetup::new("ramp-w", 200, 100, ControlMode::Erg).unwrap();
        let mut engine =
            ActivityEngine::new_workout(ramp_workout, Some(setup), Some(PowerRange::default()))
                .unwrap();
        let mut now = 1000.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);

        // t=5s -> ratio 0.7 -> 140W at 100%, 154W at 110%
        now += 5.0;
        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), Some(140));
        assert!(engine.set_intensity(110).unwrap());
        assert_eq!(engine.resolved_intent_target_watts(now).unwrap(), Some(154));

        // 50..=125 bounds
        assert!(engine.set_intensity(125).is_ok());
        assert_eq!(engine.intensity_percent, 125);
        for invalid in [49, 126] {
            let err = engine.set_intensity(invalid).expect_err("out of range");
            assert!(err.to_string().contains("50..125"));
        }

        // Lap accumulation & clock delta
        engine.record_lap_sample(
            1.0,
            9.0,
            0.2,
            Some(154.0),
            Some(140.0),
            Some(90.0),
            Some(32.4),
        );
        let lap = engine.current_lap_snapshot().expect("active lap");
        assert_eq!(lap.avg_power_watts, Some(154.0));
        assert_eq!(lap.timer_seconds, 1.0);
        let clock_delta = engine.activity_clock_delta(now);
        assert_eq!(clock_delta.ramp_progress, Some(0.5));
        assert_eq!(clock_delta.resolved_intent_target_watts, Some(175));
    }

    #[test]
    fn segment_sim_mode_restrictions_match_python() {
        let workout = Workout {
            id: "seg-route".to_string(),
            name: "测试坡".to_string(),
            global_mode_preset: ControlMode::Sim,
            steps: Vec::new(),
            diagnostic: false,
            revision: 1,
            content_hash: "sha256:seg".to_string(),
        };
        let setup = SegmentSetup::new("seg-route");
        let mut engine = ActivityEngine::new_segment(workout, setup, None).unwrap();
        let now = 500.0;
        engine.start(now).unwrap();
        engine.start_on_motion(now);

        assert_eq!(
            engine.set_intensity(105).unwrap_err().code(),
            "intensity_unsupported_in_segment_sim"
        );
        assert_eq!(
            engine.user_mode(ControlMode::Erg).unwrap_err().code(),
            "mode_unsupported_in_segment_sim"
        );
        assert_eq!(
            engine.skip(now).unwrap_err().code(),
            "skip_unsupported_in_segment_sim"
        );
        assert!(engine.user_mode(ControlMode::FreeRide).is_ok());
        assert!(engine.user_mode(ControlMode::Sim).is_ok());
        assert!(!engine.tick(now + 100.0));
    }
}
