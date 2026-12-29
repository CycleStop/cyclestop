//! `ActivityResultBuilder`, priority-ordered `dataGaps` merging, and immutable `freeze()`
//! (`WP-M1-05`).
//!
//! 1:1 pure-Rust Sans-I/O port of `runtime/src/cyclestop_cyclekit_runtime/result.py`.
//! Phase 2A invariant: trainer `speed` / `raw_trainer_speed` NEVER enters `ActivityResult`
//! telemetry or `dataGaps`.

use std::collections::BTreeMap;

use crate::activity::ActivityEngine;
use crate::domain::{
    ActivityResult, ActivityResultCloseout, ActivityResultInitialSetup, ActivityResultRuntime,
    ActivityResultStep, ActivityResultStepStatus, ActivityResultTelemetryMetric,
    ActivityResultTiming, ActivityResultWorkout, Alert, ConnectionState, DataGap, DataGapReason,
    SegmentSummary, SessionKind, TelemetryMetric, new_uuid_v4,
};
use crate::error::CycleKitCoreError;
use crate::telemetry::TelemetrySnapshot;
use crate::{RUNTIME_API_SCHEMA_VERSION, RUNTIME_VERSION};

const RESULT_METRICS: [(TelemetryMetric, &str, &str); 3] = [
    (TelemetryMetric::Power, "power", "W"),
    (TelemetryMetric::Cadence, "cadence", "rpm"),
    (TelemetryMetric::HeartRate, "heart_rate", "bpm"),
];

/// Accumulated raw numeric observations for one `ActivityResult` metric (`result.py:20-41`).
#[derive(Debug, Clone, Default)]
pub struct MetricAccumulator {
    values: Vec<f64>,
}

impl MetricAccumulator {
    pub fn push(&mut self, value: f64) {
        self.values.push(value);
    }

    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    pub fn len(&self) -> usize {
        self.values.len()
    }

    pub fn summary(&self, unit: &str, has_gap: bool) -> ActivityResultTelemetryMetric {
        if self.values.is_empty() {
            return ActivityResultTelemetryMetric {
                sample_count: 0,
                minimum: None,
                maximum: None,
                average: None,
                unit: unit.to_string(),
                data_status: "missing".to_string(),
            };
        }
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut sum = 0.0;
        for &v in &self.values {
            if v < min {
                min = v;
            }
            if v > max {
                max = v;
            }
            sum += v;
        }
        ActivityResultTelemetryMetric {
            sample_count: self.values.len() as u64,
            minimum: Some(min),
            maximum: Some(max),
            average: Some(sum / self.values.len() as f64),
            unit: unit.to_string(),
            data_status: if has_gap { "partial" } else { "observed" }.to_string(),
        }
    }
}

/// Closeout safety and connection facts frozen into `ActivityResult.closeout` (`result.py:233-240`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloseoutFacts {
    pub release_required: bool,
    pub release_confirmed: bool,
    pub control_safe: bool,
    pub connections_retained: bool,
    pub trainer_connection: ConnectionState,
    pub heart_rate_connection: ConnectionState,
}

/// Input parameters for `ActivityResultBuilder::record_adjustment` (`result.py:125-158`).
#[derive(Debug, Clone, PartialEq)]
pub struct AdjustmentRecordParams {
    /// Optional deterministic adjustment UUID; generates a fresh UUIDv4 if `None`.
    pub id: Option<String>,
    pub kind: String,
    pub elapsed_seconds: f64,
    pub requested_from: serde_json::Value,
    pub requested_to: serde_json::Value,
    pub committed: bool,
    pub command_id: Option<String>,
    pub control_outcome: String,
    pub applied_from: Option<serde_json::Value>,
    pub applied_to: Option<serde_json::Value>,
}

/// Pure-Rust accumulator that collects runtime telemetry, priority-merged `dataGaps`,
/// adjustments, skipped steps, and diagnostic alerts, then freezes an immutable `ActivityResult`
/// (`schemaVersion: 1`).
#[derive(Debug, Clone)]
pub struct ActivityResultBuilder {
    activity_id: String,
    created_at: String,
    started_at: Option<String>,
    metrics: BTreeMap<TelemetryMetric, MetricAccumulator>,
    gaps: Vec<DataGap>,
    open_gaps: BTreeMap<TelemetryMetric, usize>,
    adjustments: Vec<serde_json::Value>,
    skipped_steps: BTreeMap<usize, f64>,
    alerts: Vec<Alert>,
}

impl ActivityResultBuilder {
    pub fn new(activity_id: impl Into<String>, created_at_iso: impl Into<String>) -> Self {
        let mut metrics = BTreeMap::new();
        for (metric, _, _) in RESULT_METRICS {
            metrics.insert(metric, MetricAccumulator::default());
        }
        Self {
            activity_id: activity_id.into(),
            created_at: created_at_iso.into(),
            started_at: None,
            metrics,
            gaps: Vec::new(),
            open_gaps: BTreeMap::new(),
            adjustments: Vec::new(),
            skipped_steps: BTreeMap::new(),
            alerts: Vec::new(),
        }
    }

    pub fn activity_id(&self) -> &str {
        &self.activity_id
    }

    pub fn created_at(&self) -> &str {
        &self.created_at
    }

    pub fn started_at(&self) -> Option<&str> {
        self.started_at.as_deref()
    }

    pub fn gaps(&self) -> &[DataGap] {
        &self.gaps
    }

    pub fn adjustments(&self) -> &[serde_json::Value] {
        &self.adjustments
    }

    pub fn alerts(&self) -> &[Alert] {
        &self.alerts
    }

    pub fn record_alert(&mut self, alert: Alert) {
        self.alerts.push(alert);
    }

    /// Marks activity start and opens `missing_at_start` gaps for any non-current core metric
    /// (`result.py:62-66`).
    pub fn begin(
        &mut self,
        activity_seconds: f64,
        telemetry: &TelemetrySnapshot,
        started_at_iso: impl Into<String>,
    ) {
        self.started_at = Some(started_at_iso.into());
        for (metric, _, _) in RESULT_METRICS {
            if !telemetry.get(metric).current {
                self.open_gap(metric, DataGapReason::MissingAtStart, activity_seconds);
            }
        }
    }

    /// Records a telemetry sample if running, generation matches, value is finite, and metric is
    /// one of `{power, cadence, heart_rate}` (`result.py:68-80`).
    ///
    /// Phase 2A invariant: `Speed` and `RawTrainerSpeed` are strictly ignored.
    pub fn observe(
        &mut self,
        metric: TelemetryMetric,
        value: f64,
        activity_seconds: f64,
        running: bool,
        generation_matches: bool,
    ) {
        if !matches!(
            metric,
            TelemetryMetric::Power | TelemetryMetric::Cadence | TelemetryMetric::HeartRate
        ) {
            return;
        }
        if !running || !generation_matches || !value.is_finite() {
            return;
        }
        self.close_gap(metric, activity_seconds);
        if let Some(acc) = self.metrics.get_mut(&metric) {
            acc.push(value);
        }
    }

    /// Synchronizes open telemetry gaps from current connection and freshness state
    /// (`result.py:82-100`).
    pub fn sync_gaps(
        &mut self,
        activity_seconds: f64,
        telemetry: &TelemetrySnapshot,
        trainer_connected: bool,
        heart_rate_connected: bool,
    ) {
        for (metric, _, _) in RESULT_METRICS {
            let connected = if metric == TelemetryMetric::HeartRate {
                heart_rate_connected
            } else {
                trainer_connected
            };
            if !connected {
                self.open_gap(metric, DataGapReason::DeviceDisconnected, activity_seconds);
            } else if !telemetry.get(metric).current {
                let has_values = self.metrics.get(&metric).is_some_and(|acc| !acc.is_empty());
                let reason = if has_values {
                    DataGapReason::Stale
                } else {
                    DataGapReason::MissingAtStart
                };
                self.open_gap(metric, reason, activity_seconds);
            }
        }
    }

    /// Opens a priority-merged data gap (`missing_at_start: 0 < stale: 1 < device_disconnected: 2`,
    /// `result.py:102-115`).
    pub fn open_gap(
        &mut self,
        metric: TelemetryMetric,
        reason: DataGapReason,
        activity_seconds: f64,
    ) {
        if !matches!(
            metric,
            TelemetryMetric::Power | TelemetryMetric::Cadence | TelemetryMetric::HeartRate
        ) {
            return;
        }
        if let Some(&open_idx) = self.open_gaps.get(&metric) {
            if self.gaps[open_idx].reason.priority() >= reason.priority() {
                return;
            }
            self.gaps[open_idx].ended_at_activity_seconds = Some(activity_seconds);
        }
        let idx = self.gaps.len();
        self.gaps.push(DataGap {
            metric,
            reason,
            started_at_activity_seconds: activity_seconds,
            ended_at_activity_seconds: None,
        });
        self.open_gaps.insert(metric, idx);
    }

    /// Closes an open data gap for `metric`, if any (`result.py:117-120`).
    pub fn close_gap(&mut self, metric: TelemetryMetric, activity_seconds: f64) {
        if let Some(open_idx) = self.open_gaps.remove(&metric) {
            self.gaps[open_idx].ended_at_activity_seconds = Some(activity_seconds);
        }
    }

    /// Records the effective duration spent in a skipped step (`result.py:122-123`).
    pub fn record_skip(&mut self, step_index: usize, effective_seconds: f64) {
        self.skipped_steps
            .insert(step_index, effective_seconds.max(0.0));
    }

    /// Records a user adjustment (intensity / mode / trainer_difficulty) without fabricating
    /// `domainStateChange` or `appliedControlChange` on rejected commands (`result.py:125-158`).
    pub fn record_adjustment(&mut self, params: AdjustmentRecordParams) {
        let id = params.id.unwrap_or_else(new_uuid_v4);
        let intent_outcome = if params.committed {
            "committed"
        } else {
            "not_committed"
        };
        let domain_state_change = if params.committed {
            serde_json::json!({
                "from": params.requested_from,
                "to": params.requested_to,
            })
        } else {
            serde_json::Value::Null
        };
        let applied_control_change = if params.committed && params.command_id.is_some() {
            serde_json::json!({
                "from": params.applied_from.unwrap_or(serde_json::Value::Null),
                "to": params.applied_to.unwrap_or(serde_json::Value::Null),
            })
        } else {
            serde_json::Value::Null
        };

        self.adjustments.push(serde_json::json!({
            "id": id,
            "kind": params.kind,
            "activityElapsedSeconds": params.elapsed_seconds,
            "requestedFrom": params.requested_from,
            "requestedTo": params.requested_to,
            "source": "user",
            "intentOutcome": intent_outcome,
            "commandId": params.command_id,
            "controlOutcome": params.control_outcome,
            "domainStateChange": domain_state_change,
            "appliedControlChange": applied_control_change,
        }));
    }

    /// Freezes the accumulated state into an immutable `ActivityResult` (`schemaVersion: 1`)
    /// matching `result.py:160-270` and `fixtures/golden/service_fsm/expected/*.result.json`.
    pub fn freeze(
        &self,
        activity: &ActivityEngine,
        now_monotonic_seconds: f64,
        final_activity_revision: u64,
        ended_at_iso: impl Into<String>,
        closeout: CloseoutFacts,
        segment_summary: Option<SegmentSummary>,
    ) -> Result<ActivityResult, CycleKitCoreError> {
        if self.activity_id.is_empty() || activity.workout.id.is_empty() {
            return Err(CycleKitCoreError::InvalidState {
                message: "result invariant failed".to_string(),
            });
        }

        let mut steps = Vec::with_capacity(activity.workout.steps.len());
        let mut cursor = 0.0;
        let timeline = activity.timeline_seconds(now_monotonic_seconds);
        let completed_all = activity.end_reason.as_deref() == Some("completed");

        for (index, step) in activity.workout.steps.iter().enumerate() {
            let start = cursor;
            cursor += step.duration_seconds;
            let (status, effective) =
                if let Some(&skipped_effective) = self.skipped_steps.get(&index) {
                    (ActivityResultStepStatus::Skipped, skipped_effective)
                } else if completed_all || timeline >= cursor {
                    (ActivityResultStepStatus::Completed, step.duration_seconds)
                } else if timeline > start {
                    (
                        ActivityResultStepStatus::Partial,
                        (timeline - start).min(step.duration_seconds),
                    )
                } else {
                    (ActivityResultStepStatus::NotStarted, 0.0)
                };
            steps.push(ActivityResultStep {
                id: step.id.clone(),
                index: index as u32,
                planned_duration_seconds: step.duration_seconds,
                effective_duration_seconds: effective,
                status,
            });
        }

        let is_segment = segment_summary.is_some();
        let mut initial_setup = ActivityResultInitialSetup {
            baseline_ftp_watts: activity
                .setup
                .as_ref()
                .map(|s| s.baseline_ftp_watts)
                .unwrap_or(0),
            intensity_percent: activity
                .setup
                .as_ref()
                .map(|s| s.intensity_percent)
                .unwrap_or(100),
            global_control_mode: activity
                .setup
                .as_ref()
                .map(|s| s.global_control_mode)
                .unwrap_or(activity.workout.global_mode_preset),
            rider_weight_kg: None,
            trainer_difficulty_percent: None,
            warmup_enabled: None,
        };
        if is_segment && let Some(ref seg_setup) = activity.segment_setup {
            initial_setup.baseline_ftp_watts = seg_setup.baseline_ftp_watts;
            initial_setup.rider_weight_kg = Some(seg_setup.rider_weight_kg);
            initial_setup.trainer_difficulty_percent = Some(seg_setup.trainer_difficulty_percent);
            initial_setup.warmup_enabled = Some(seg_setup.warmup_enabled);
        }

        let mut telemetry = BTreeMap::new();
        for (metric, key, unit) in RESULT_METRICS {
            let has_gap = self.gaps.iter().any(|gap| gap.metric == metric);
            let summary = self
                .metrics
                .get(&metric)
                .map(|acc| acc.summary(unit, has_gap))
                .unwrap_or_else(|| MetricAccumulator::default().summary(unit, has_gap));
            telemetry.insert(key.to_string(), summary);
        }

        Ok(ActivityResult {
            schema_version: 1,
            activity_id: self.activity_id.clone(),
            final_activity_revision,
            workout: ActivityResultWorkout {
                id: activity.workout.id.clone(),
                revision: activity.workout.revision,
                content_hash: activity.workout.content_hash.clone(),
                name: activity.workout.name.clone(),
            },
            runtime: ActivityResultRuntime {
                version: RUNTIME_VERSION.to_string(),
                api_schema_version: RUNTIME_API_SCHEMA_VERSION,
            },
            timing: ActivityResultTiming {
                created_at: self.created_at.clone(),
                started_at: self.started_at.clone(),
                ended_at: ended_at_iso.into(),
                end_reason: activity
                    .end_reason
                    .clone()
                    .unwrap_or_else(|| "activity_error".to_string()),
                effective_duration_seconds: activity.elapsed_seconds(now_monotonic_seconds),
                planned_duration_seconds: if is_segment {
                    None
                } else {
                    Some(activity.workout.duration_seconds())
                },
            },
            initial_setup,
            steps,
            adjustments: self.adjustments.clone(),
            telemetry,
            data_gaps: self.gaps.clone(),
            closeout: ActivityResultCloseout {
                release_required: closeout.release_required,
                release_confirmed: closeout.release_confirmed,
                control_safe: closeout.control_safe,
                connections_retained: closeout.connections_retained,
                trainer_connection: closeout.trainer_connection,
                heart_rate_connection: closeout.heart_rate_connection,
            },
            session_kind: if is_segment {
                Some(SessionKind::SegmentSim)
            } else {
                None
            },
            segment_summary,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use crate::domain::{
        ActivitySetup, ControlMode, PowerRange, SegmentPhase, SegmentSectorSnapshot,
        SegmentSectorStatus, SegmentSetup, Step, TargetShape, Workout,
    };
    use crate::telemetry::TelemetryStore;

    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }



    #[test]
    fn rejected_adjustments_never_fabricate_domain_or_applied_changes() {
        let mut builder = ActivityResultBuilder::new("act-1", "2026-12-11T00:00:00Z");
        builder.record_adjustment(AdjustmentRecordParams {
            id: Some("adj-fail".to_string()),
            kind: "intensity".to_string(),
            elapsed_seconds: 12.0,
            requested_from: serde_json::json!(105),
            requested_to: serde_json::json!(110),
            committed: false,
            command_id: Some("cmd-2".to_string()),
            control_outcome: "rejected".to_string(),
            applied_from: Some(serde_json::json!(105)),
            applied_to: Some(serde_json::json!(110)),
        });
        let adj = &builder.adjustments()[0];
        assert_eq!(adj["intentOutcome"], "not_committed");
        assert!(adj["domainStateChange"].is_null());
        assert!(adj["appliedControlChange"].is_null());
    }

    #[test]
    fn start_timeout_has_null_started_at_missing_metrics_and_not_started_steps() {
        let workout = Workout {
            id: "w1".to_string(),
            name: "W1".to_string(),
            global_mode_preset: ControlMode::Erg,
            steps: vec![Step::steady_watts("s1", 10.0, 100)],
            diagnostic: false,
            revision: 1,
            content_hash: "h1".to_string(),
        };
        let mut engine =
            ActivityEngine::new_workout(workout, None, Some(PowerRange::default())).unwrap();
        engine.end("start_timeout", 100.0).unwrap();

        let builder = ActivityResultBuilder::new("act-timeout", "2026-12-11T00:00:00Z");
        let res = builder
            .freeze(
                &engine,
                100.0,
                1,
                "2026-12-11T00:01:00Z",
                CloseoutFacts {
                    release_required: false,
                    release_confirmed: false,
                    control_safe: true,
                    connections_retained: true,
                    trainer_connection: ConnectionState::Connected,
                    heart_rate_connection: ConnectionState::Disconnected,
                },
                None,
            )
            .unwrap();
        assert_eq!(res.timing.started_at, None);
        assert_eq!(res.telemetry["power"].data_status, "missing");
        assert_eq!(res.steps[0].status, ActivityResultStepStatus::NotStarted);
    }

    fn assert_json_semantically_eq(
        actual: &serde_json::Value,
        expected: &serde_json::Value,
        path: &str,
    ) {
        use serde_json::Value;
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
                assert_eq!(a.len(), b.len(), "array length mismatch at {path}");
                for (i, (ai, bi)) in a.iter().zip(b.iter()).enumerate() {
                    assert_json_semantically_eq(ai, bi, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(a), Value::Object(b)) => {
                assert_eq!(a.len(), b.len(), "object key count mismatch at {path}");
                for (k, bv) in b {
                    let av = a
                        .get(k)
                        .unwrap_or_else(|| panic!("missing key {k} at {path}"));
                    assert_json_semantically_eq(av, bv, &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(actual, expected, "value mismatch at {path}"),
        }
    }
}
