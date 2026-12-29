use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::config::RuntimeConfig;
use crate::domain::{Observation, TelemetryDeltaMetrics, TelemetryMetric, TelemetryMetricSnapshot};
use crate::error::CycleKitCoreError;

/// Per-metric freshness windows in seconds (`telemetry.py:10`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetryDeadlines {
    pub power_seconds: f64,
    pub cadence_seconds: f64,
    pub heart_rate_seconds: f64,
    pub speed_seconds: f64,
}

impl Default for TelemetryDeadlines {
    fn default() -> Self {
        Self {
            power_seconds: 2.5,
            cadence_seconds: 2.5,
            heart_rate_seconds: 5.0,
            speed_seconds: 2.5,
        }
    }
}

impl TelemetryDeadlines {
    pub fn from_config(config: &RuntimeConfig) -> Self {
        Self {
            power_seconds: config.power_freshness_seconds,
            cadence_seconds: config.cadence_freshness_seconds,
            heart_rate_seconds: config.heart_rate_freshness_seconds,
            speed_seconds: config.speed_freshness_seconds,
        }
    }

    pub fn deadline_for(&self, metric: TelemetryMetric) -> f64 {
        match metric {
            TelemetryMetric::Power => self.power_seconds,
            TelemetryMetric::Cadence => self.cadence_seconds,
            TelemetryMetric::HeartRate => self.heart_rate_seconds,
            TelemetryMetric::Speed | TelemetryMetric::RawTrainerSpeed => self.speed_seconds,
        }
    }
}

/// Complete telemetry snapshot mirroring `TelemetryStore.snapshot()` (`telemetry.py:35-54`).
///
/// Phase 2A contract: `raw_trainer_speed` reflects raw trainer `instant_speed` isolation and
/// NEVER leaks into virtual kinematics speed, pedaling-motion detection, `TrainingContextCache`,
/// or `ActivityResult`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TelemetrySnapshot {
    pub power: TelemetryMetricSnapshot,
    pub cadence: TelemetryMetricSnapshot,
    pub heart_rate: TelemetryMetricSnapshot,
    pub speed: TelemetryMetricSnapshot,
    pub raw_trainer_speed: TelemetryMetricSnapshot,
}

impl TelemetrySnapshot {
    pub fn get(&self, metric: TelemetryMetric) -> &TelemetryMetricSnapshot {
        match metric {
            TelemetryMetric::Power => &self.power,
            TelemetryMetric::Cadence => &self.cadence,
            TelemetryMetric::HeartRate => &self.heart_rate,
            TelemetryMetric::Speed => &self.speed,
            TelemetryMetric::RawTrainerSpeed => &self.raw_trainer_speed,
        }
    }

    pub fn to_delta_metrics(&self) -> TelemetryDeltaMetrics {
        TelemetryDeltaMetrics {
            power: Some(self.power.clone()),
            cadence: Some(self.cadence.clone()),
            heart_rate: Some(self.heart_rate.clone()),
            speed: Some(self.speed.clone()),
            raw_trainer_speed: Some(self.raw_trainer_speed.clone()),
        }
    }

    pub fn to_json_value(&self) -> serde_json::Value {
        serde_json::json!({
            "power": self.power,
            "cadence": self.cadence,
            "heart_rate": self.heart_rate,
            "speed": self.speed,
            "raw_trainer_speed": self.raw_trainer_speed,
        })
    }
}

/// Maximum queued HRV R-R intervals held in `TelemetryStore` when not actively drained.
const MAX_PENDING_HRV_RR_SAMPLES: usize = 512;

/// Fresh optional cycling telemetry extras exported from `TelemetryStore` into the 1 Hz FIT recorder.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitTelemetryExtras {
    /// Secondary power source (watts) when >= 2 fresh power sources are active simultaneously
    /// (e.g. dedicated power meter primary + smart trainer secondary).
    pub secondary_power_watts: Option<f64>,
    /// Fresh FTMS trainer resistance level (`0..=254`).
    pub resistance: Option<u8>,
    /// Fresh cumulative calories in kcal (from FTMS `total_energy` or HRS `energy_expended_kj`).
    pub calories_kcal: Option<u16>,
    /// Fresh CPS pedal power balance percentage (`0.0..=100.0`, left% when `known_ref == true`).
    pub left_right_balance_left_pct: Option<f64>,
    /// Whether `left_right_balance_left_pct` has a known Left/Right reference bit (`true`) or unknown (`false`).
    pub left_right_balance_known_ref: Option<bool>,
}

/// Converts a Bluetooth SIG HRS R-R interval in `1/1024 s` units to FIT HRV milliseconds (`1..=65534`),
/// rejecting zero and invalid `0xFFFF` sentinels.
pub fn rr_interval_1024_to_ms(rr_1024: u16) -> Option<u16> {
    if rr_1024 == 0 || rr_1024 == 0xFFFF {
        return None;
    }
    let ms = ((f64::from(rr_1024) * 1000.0) / 1024.0).round() as u32;
    if (1..=65_534).contains(&ms) {
        Some(ms as u16)
    } else {
        None
    }
}

#[derive(Debug, Clone)]
struct SourcedObservation {
    observation: Observation,
    generation: Option<u64>,
    update_order: u64,
}

#[derive(Debug, Clone)]
struct SourcedLrBalanceObservation {
    entry: SourcedObservation,
    known_ref: bool,
}

/// Multi-source telemetry store with independent per-metric freshness windows,
/// deterministic source priority arbitration (`power_meter` > `trainer`,
/// `cadence_sensor`/`cadence_speed` > `power_meter` > `trainer`,
/// `hr_monitor`/`heart_rate` > `trainer`), and strict `raw_trainer_speed` isolation.
///
/// Zero OS / wall-clock dependencies: callers explicitly supply `monotonic_seconds`
/// and optional `received_at_iso` timestamps.
#[derive(Debug, Clone)]
pub struct TelemetryStore {
    deadlines: TelemetryDeadlines,
    entries: BTreeMap<TelemetryMetric, BTreeMap<String, SourcedObservation>>,
    resistance_entries: BTreeMap<String, SourcedObservation>,
    calories_entries: BTreeMap<String, SourcedObservation>,
    lr_balance_entries: BTreeMap<String, SourcedLrBalanceObservation>,
    pending_hrv_rr_ms: Vec<u16>,
    next_order: u64,
}

impl Default for TelemetryStore {
    fn default() -> Self {
        Self::new(TelemetryDeadlines::default())
    }
}

impl TelemetryStore {
    pub fn new(deadlines: TelemetryDeadlines) -> Self {
        let mut entries = BTreeMap::new();
        for metric in [
            TelemetryMetric::Power,
            TelemetryMetric::Cadence,
            TelemetryMetric::HeartRate,
            TelemetryMetric::Speed,
        ] {
            entries.insert(metric, BTreeMap::new());
        }
        Self {
            deadlines,
            entries,
            resistance_entries: BTreeMap::new(),
            calories_entries: BTreeMap::new(),
            lr_balance_entries: BTreeMap::new(),
            pending_hrv_rr_ms: Vec::new(),
            next_order: 1,
        }
    }

    pub fn from_config(config: &RuntimeConfig) -> Self {
        Self::new(TelemetryDeadlines::from_config(config))
    }

    pub fn deadlines(&self) -> TelemetryDeadlines {
        self.deadlines
    }

    /// Source arbitration priority (higher wins when multiple sources are fresh).
    pub fn source_priority(metric: TelemetryMetric, source: &str) -> u8 {
        match metric {
            TelemetryMetric::Power => match source {
                "power_meter" => 30,
                "trainer" => 20,
                _ => 10,
            },
            TelemetryMetric::Cadence => match source {
                "cadence_sensor" | "cadence_speed" => 30,
                "power_meter" => 25,
                "trainer" => 20,
                _ => 10,
            },
            TelemetryMetric::HeartRate => match source {
                "hr_monitor" | "heart_rate" => 30,
                "trainer" => 20,
                _ => 10,
            },
            TelemetryMetric::Speed | TelemetryMetric::RawTrainerSpeed => match source {
                "trainer" => 20,
                _ => 10,
            },
        }
    }

    /// Records a telemetry observation from `source` at explicit `monotonic_seconds`
    /// and optional wall-clock `received_at_iso`.
    ///
    /// Invalid values (non-finite numbers, or negative `speed`) are safely ignored
    /// (`Ok(false)`) without overwriting prior valid observations.
    pub fn observe(
        &mut self,
        metric: TelemetryMetric,
        value: f64,
        source: &str,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> Result<bool, CycleKitCoreError> {
        self.observe_internal(
            metric,
            value,
            source,
            None,
            monotonic_seconds,
            received_at_iso,
        )
    }

    /// Records a telemetry observation by string metric name (`"power"`, `"cadence"`,
    /// `"heart_rate"`, `"speed"`), returning `InvalidInput` for unknown metrics.
    pub fn observe_by_name(
        &mut self,
        metric_name: &str,
        value: f64,
        source: &str,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> Result<bool, CycleKitCoreError> {
        let metric = TelemetryMetric::parse(metric_name)?;
        self.observe(metric, value, source, monotonic_seconds, received_at_iso)
    }

    /// Records a telemetry observation tagged with a device `generation`, dropping frames
    /// that do not match `active_generation`.
    #[allow(clippy::too_many_arguments)]
    pub fn observe_with_generation(
        &mut self,
        metric: TelemetryMetric,
        value: f64,
        source: &str,
        generation: u64,
        active_generation: Option<u64>,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> Result<bool, CycleKitCoreError> {
        if active_generation != Some(generation) {
            return Ok(false);
        }
        self.observe_internal(
            metric,
            value,
            source,
            Some(generation),
            monotonic_seconds,
            received_at_iso,
        )
    }

    fn observe_internal(
        &mut self,
        metric: TelemetryMetric,
        value: f64,
        source: &str,
        generation: Option<u64>,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> Result<bool, CycleKitCoreError> {
        if metric == TelemetryMetric::RawTrainerSpeed {
            return Err(CycleKitCoreError::InvalidInput {
                message: "unknown metric: raw_trainer_speed".to_string(),
            });
        }
        if !value.is_finite() || !monotonic_seconds.is_finite() {
            return Ok(false);
        }
        if metric == TelemetryMetric::Speed && value < 0.0 {
            return Ok(false);
        }

        let order = self.next_order;
        self.next_order += 1;

        let bucket = self
            .entries
            .get_mut(&metric)
            .ok_or_else(|| CycleKitCoreError::InvalidInput {
                message: format!("unknown metric: {}", metric.as_str()),
            })?;
        bucket.insert(
            source.to_string(),
            SourcedObservation {
                observation: Observation {
                    value: Some(value),
                    source: Some(source.to_string()),
                    received_at: received_at_iso,
                    received_monotonic: Some(monotonic_seconds),
                    current: true,
                },
                generation,
                update_order: order,
            },
        );
        Ok(true)
    }

    /// Marks all observations from `source` as non-current without erasing their last values
    /// (`telemetry.py:30-33`).
    pub fn invalidate_source(&mut self, source: &str) {
        for bucket in self.entries.values_mut() {
            if let Some(entry) = bucket.get_mut(source) {
                entry.observation.current = false;
            }
        }
        if let Some(entry) = self.resistance_entries.get_mut(source) {
            entry.observation.current = false;
        }
        if let Some(entry) = self.calories_entries.get_mut(source) {
            entry.observation.current = false;
        }
        if let Some(entry) = self.lr_balance_entries.get_mut(source) {
            entry.entry.observation.current = false;
        }
    }

    /// Marks only observations from `source` whose recorded connection `generation` matches
    /// as non-current (supporting overlapping reconnect handshake rollback).
    pub fn invalidate_source_generation(&mut self, source: &str, generation: u64) {
        for bucket in self.entries.values_mut() {
            if let Some(entry) = bucket.get_mut(source)
                && entry.generation == Some(generation)
            {
                entry.observation.current = false;
            }
        }
        if let Some(entry) = self.resistance_entries.get_mut(source)
            && entry.generation == Some(generation)
        {
            entry.observation.current = false;
        }
        if let Some(entry) = self.calories_entries.get_mut(source)
            && entry.generation == Some(generation)
        {
            entry.observation.current = false;
        }
        if let Some(entry) = self.lr_balance_entries.get_mut(source)
            && entry.entry.generation == Some(generation)
        {
            entry.entry.observation.current = false;
        }
    }

    /// Records a trainer resistance level observation (`0..=254`, negative values ignored).
    pub fn observe_resistance(
        &mut self,
        value: f64,
        source: &str,
        generation: Option<u64>,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> bool {
        if !value.is_finite() || !monotonic_seconds.is_finite() || value < 0.0 {
            return false;
        }
        let clamped = value.clamp(0.0, 254.0).round();
        let order = self.next_order;
        self.next_order += 1;
        self.resistance_entries.insert(
            source.to_string(),
            SourcedObservation {
                observation: Observation {
                    value: Some(clamped),
                    source: Some(source.to_string()),
                    received_at: received_at_iso,
                    received_monotonic: Some(monotonic_seconds),
                    current: true,
                },
                generation,
                update_order: order,
            },
        );
        true
    }

    /// Records cumulative calories in kcal (FTMS `total_energy` or HRS `energy_expended_kj / 4.184`).
    pub fn observe_calories_kcal(
        &mut self,
        kcal: f64,
        source: &str,
        generation: Option<u64>,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> bool {
        if !kcal.is_finite() || !monotonic_seconds.is_finite() || !(0.0..=65_534.0).contains(&kcal)
        {
            return false;
        }
        let order = self.next_order;
        self.next_order += 1;
        self.calories_entries.insert(
            source.to_string(),
            SourcedObservation {
                observation: Observation {
                    value: Some(kcal),
                    source: Some(source.to_string()),
                    received_at: received_at_iso,
                    received_monotonic: Some(monotonic_seconds),
                    current: true,
                },
                generation,
                update_order: order,
            },
        );
        true
    }

    /// Records CPS pedal power balance (`0.0..=100.0`, left% when `known_ref == true`).
    pub fn observe_left_right_balance(
        &mut self,
        left_pct: f64,
        known_ref: bool,
        source: &str,
        generation: Option<u64>,
        monotonic_seconds: f64,
        received_at_iso: Option<String>,
    ) -> bool {
        if !left_pct.is_finite()
            || !monotonic_seconds.is_finite()
            || !(0.0..=100.0).contains(&left_pct)
        {
            return false;
        }
        let order = self.next_order;
        self.next_order += 1;
        self.lr_balance_entries.insert(
            source.to_string(),
            SourcedLrBalanceObservation {
                entry: SourcedObservation {
                    observation: Observation {
                        value: Some(left_pct),
                        source: Some(source.to_string()),
                        received_at: received_at_iso,
                        received_monotonic: Some(monotonic_seconds),
                        current: true,
                    },
                    generation,
                    update_order: order,
                },
                known_ref,
            },
        );
        true
    }

    /// Appends BLE HRS R-R intervals (`1/1024 s` units), converting to milliseconds and dropping invalid `0`/`0xFFFF`.
    pub fn push_hrv_rr_1024(&mut self, rr_intervals_1024: &[u16]) {
        for &raw in rr_intervals_1024 {
            if let Some(ms) = rr_interval_1024_to_ms(raw) {
                self.push_single_hrv_ms(ms);
            }
        }
    }

    /// Appends pre-converted HRV R-R intervals in milliseconds (`1..=65534`), dropping `0`/`0xFFFF`.
    pub fn push_hrv_rr_ms(&mut self, rr_intervals_ms: &[u16]) {
        for &ms in rr_intervals_ms {
            if (1..=65_534).contains(&ms) {
                self.push_single_hrv_ms(ms);
            }
        }
    }

    fn push_single_hrv_ms(&mut self, ms: u16) {
        if self.pending_hrv_rr_ms.len() >= MAX_PENDING_HRV_RR_SAMPLES {
            let overflow = self.pending_hrv_rr_ms.len() + 1 - MAX_PENDING_HRV_RR_SAMPLES;
            self.pending_hrv_rr_ms.drain(..overflow);
        }
        self.pending_hrv_rr_ms.push(ms);
    }

    /// Drains all queued HRV R-R intervals in milliseconds.
    pub fn drain_hrv_rr_ms(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.pending_hrv_rr_ms)
    }

    /// Returns the secondary fresh power source when >= 2 distinct power sources are fresh
    /// simultaneously (e.g. dedicated power meter winning primary + trainer bypassed to `power2`).
    pub fn secondary_power_snapshot(
        &self,
        now_monotonic_seconds: f64,
    ) -> Option<TelemetryMetricSnapshot> {
        let bucket = self.entries.get(&TelemetryMetric::Power)?;
        let deadline = self.deadlines.power_seconds;
        let mut fresh: Vec<(&str, &SourcedObservation)> = bucket
            .iter()
            .filter(|(_, entry)| is_fresh(&entry.observation, now_monotonic_seconds, deadline))
            .map(|(src, entry)| (src.as_str(), entry))
            .collect();
        if fresh.len() < 2 {
            return None;
        }
        fresh.sort_by(|(src_a, a), (src_b, b)| {
            let key_a = (
                Self::source_priority(TelemetryMetric::Power, src_a),
                a.update_order,
            );
            let key_b = (
                Self::source_priority(TelemetryMetric::Power, src_b),
                b.update_order,
            );
            key_b.cmp(&key_a)
        });
        let (_, secondary) = fresh[1];
        Some(to_metric_snapshot(
            &secondary.observation,
            now_monotonic_seconds,
            deadline,
        ))
    }

    /// Returns a fresh snapshot of all optional FIT cycling bonus fields (`power2`, `resistance`,
    /// `calories`, `left_right_balance`) without altering the core `TelemetrySnapshot` contract.
    pub fn fit_extras_snapshot(&self, now_monotonic_seconds: f64) -> FitTelemetryExtras {
        let secondary_power_watts = self
            .secondary_power_snapshot(now_monotonic_seconds)
            .and_then(|s| s.value)
            .filter(|v| v.is_finite() && *v >= 0.0);

        let resistance = self
            .resistance_entries
            .iter()
            .filter(|(_, e)| {
                is_fresh(
                    &e.observation,
                    now_monotonic_seconds,
                    self.deadlines.power_seconds,
                )
            })
            .max_by_key(|(src, e)| (if src.as_str() == "trainer" { 20u8 } else { 10u8 }, e.update_order))
            .and_then(|(_, e)| e.observation.value)
            .filter(|v| v.is_finite() && (0.0..=254.0).contains(v))
            .map(|v| v.round() as u8);

        let calories_kcal = self
            .calories_entries
            .iter()
            .filter(|(_, e)| {
                is_fresh(
                    &e.observation,
                    now_monotonic_seconds,
                    self.deadlines.heart_rate_seconds,
                )
            })
            .max_by_key(|(src, e)| {
                let prio = match src.as_str() {
                    "trainer" => 30u8,
                    "heart_rate" | "hr_monitor" => 20u8,
                    _ => 10u8,
                };
                (prio, e.update_order)
            })
            .and_then(|(_, e)| e.observation.value)
            .filter(|v| v.is_finite() && (0.0..=65_534.0).contains(v))
            .map(|v| v.round() as u16);

        let lr = self
            .lr_balance_entries
            .iter()
            .filter(|(_, e)| {
                is_fresh(
                    &e.entry.observation,
                    now_monotonic_seconds,
                    self.deadlines.power_seconds,
                )
            })
            .max_by_key(|(src, e)| {
                (
                    Self::source_priority(TelemetryMetric::Power, src),
                    e.entry.update_order,
                )
            })
            .and_then(|(_, e)| {
                e.entry
                    .observation
                    .value
                    .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
                    .map(|v| (v, e.known_ref))
            });

        FitTelemetryExtras {
            secondary_power_watts,
            resistance,
            calories_kcal,
            left_right_balance_left_pct: lr.map(|(pct, _)| pct),
            left_right_balance_known_ref: lr.map(|(_, known)| known),
        }
    }

    /// Returns the most recent raw observation for a metric (for diagnostics / motion timing).
    pub fn latest_observation(
        &self,
        metric: TelemetryMetric,
        now_monotonic_seconds: f64,
    ) -> Observation {
        let Some(bucket) = self.entries.get(&metric) else {
            return Observation::default();
        };
        let deadline = self.deadlines.deadline_for(metric);
        match select_observation(metric, bucket, now_monotonic_seconds, deadline) {
            Some(entry) => entry.observation.clone(),
            None => Observation::default(),
        }
    }

    /// Computes the arbitrated telemetry snapshot at `now_monotonic_seconds`.
    pub fn snapshot(&self, now_monotonic_seconds: f64) -> TelemetrySnapshot {
        let power = self.metric_snapshot(TelemetryMetric::Power, now_monotonic_seconds);
        let cadence = self.metric_snapshot(TelemetryMetric::Cadence, now_monotonic_seconds);
        let heart_rate = self.metric_snapshot(TelemetryMetric::HeartRate, now_monotonic_seconds);
        let speed = self.metric_snapshot(TelemetryMetric::Speed, now_monotonic_seconds);
        // Phase 2A strict isolation: `raw_trainer_speed` tracks trainer's raw FTMS speed only.
        let raw_trainer_speed = self.trainer_speed_snapshot(now_monotonic_seconds, &speed);

        TelemetrySnapshot {
            power,
            cadence,
            heart_rate,
            speed,
            raw_trainer_speed,
        }
    }

    /// Returns `true` iff fresh positive pedaling motion is observed from power or cadence.
    ///
    /// Phase 2A invariant: trainer `speed` / `raw_trainer_speed` alone NEVER starts motion.
    pub fn has_fresh_pedaling_motion(&self, now_monotonic_seconds: f64) -> bool {
        let snap = self.snapshot(now_monotonic_seconds);
        let fresh_power = snap.power.current && snap.power.value.is_some_and(|v| v > 0.0);
        let fresh_cadence = snap.cadence.current && snap.cadence.value.is_some_and(|v| v > 0.0);
        fresh_power || fresh_cadence
    }

    fn metric_snapshot(
        &self,
        metric: TelemetryMetric,
        now_monotonic_seconds: f64,
    ) -> TelemetryMetricSnapshot {
        let Some(bucket) = self.entries.get(&metric) else {
            return TelemetryMetricSnapshot::empty();
        };
        let deadline = self.deadlines.deadline_for(metric);
        let Some(selected) = select_observation(metric, bucket, now_monotonic_seconds, deadline)
        else {
            return TelemetryMetricSnapshot::empty();
        };
        to_metric_snapshot(&selected.observation, now_monotonic_seconds, deadline)
    }

    fn trainer_speed_snapshot(
        &self,
        now_monotonic_seconds: f64,
        speed_snapshot: &TelemetryMetricSnapshot,
    ) -> TelemetryMetricSnapshot {
        let deadline = self.deadlines.speed_seconds;
        if let Some(trainer_entry) = self
            .entries
            .get(&TelemetryMetric::Speed)
            .and_then(|bucket| bucket.get("trainer"))
        {
            return to_metric_snapshot(&trainer_entry.observation, now_monotonic_seconds, deadline);
        }
        // When no trainer speed has been observed, mirror `speed` only if it is empty
        // (never leak non-trainer speed into `raw_trainer_speed`).
        if speed_snapshot.source.is_none() {
            speed_snapshot.clone()
        } else {
            TelemetryMetricSnapshot::empty()
        }
    }
}

fn is_fresh(obs: &Observation, now_monotonic_seconds: f64, deadline: f64) -> bool {
    obs.current
        && obs
            .received_monotonic
            .is_some_and(|t| (now_monotonic_seconds - t).max(0.0) <= deadline)
}

fn select_observation(
    metric: TelemetryMetric,
    bucket: &BTreeMap<String, SourcedObservation>,
    now_monotonic_seconds: f64,
    deadline: f64,
) -> Option<&SourcedObservation> {
    // 1. Prefer fresh observations ordered by (source_priority, update_order).
    let best_fresh = bucket
        .iter()
        .filter(|(_, entry)| is_fresh(&entry.observation, now_monotonic_seconds, deadline))
        .max_by_key(|(source, entry)| {
            (
                TelemetryStore::source_priority(metric, source),
                entry.update_order,
            )
        })
        .map(|(_, entry)| entry);

    if best_fresh.is_some() {
        return best_fresh;
    }

    // 2. Otherwise fall back to the most recently updated observation (stale/invalidated),
    // preserving its last value and source while reporting `current: false`.
    bucket.values().max_by_key(|entry| entry.update_order)
}

fn to_metric_snapshot(
    obs: &Observation,
    now_monotonic_seconds: f64,
    deadline: f64,
) -> TelemetryMetricSnapshot {
    let age = obs
        .received_monotonic
        .map(|t| (now_monotonic_seconds - t).max(0.0));
    let current = obs.current && age.is_some_and(|a| a <= deadline);
    TelemetryMetricSnapshot {
        value: obs.value,
        source: obs.source.clone(),
        received_at: obs.received_at.clone(),
        received_age_seconds: age,
        current,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metric_freshness_windows_are_independent() {
        let mut store = TelemetryStore::default();
        store
            .observe(TelemetryMetric::Power, 100.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 80.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::HeartRate, 140.0, "heart_rate", 10.0, None)
            .unwrap();

        let snap = store.snapshot(13.0);
        assert!(!snap.power.current);
        assert!(!snap.cadence.current);
        assert!(snap.heart_rate.current);
    }

    #[test]
    fn disconnect_invalidates_without_erasing_value() {
        let mut store = TelemetryStore::default();
        store
            .observe(
                TelemetryMetric::Power,
                123.0,
                "trainer",
                10.0,
                Some("2026-12-11T00:00:10Z".to_string()),
            )
            .unwrap();
        store.invalidate_source("trainer");
        let snap = store.snapshot(10.5);
        assert_eq!(snap.power.value, Some(123.0));
        assert_eq!(snap.power.source.as_deref(), Some("trainer"));
        assert!(!snap.power.current);
    }

    #[test]
    fn speed_freshness_boundary_and_raw_trainer_speed_isolation() {
        let mut store = TelemetryStore::default();
        store
            .observe(TelemetryMetric::Power, 120.0, "trainer", 100.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 85.0, "trainer", 100.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Speed, 38.5, "trainer", 100.0, None)
            .unwrap();

        // Invalid speeds are ignored and do not overwrite 38.5.
        assert!(
            !store
                .observe(TelemetryMetric::Speed, -2.0, "trainer", 100.1, None)
                .unwrap()
        );
        assert!(
            !store
                .observe(TelemetryMetric::Speed, f64::NAN, "trainer", 100.1, None)
                .unwrap()
        );
        assert!(
            !store
                .observe(
                    TelemetryMetric::Speed,
                    f64::INFINITY,
                    "trainer",
                    100.1,
                    None
                )
                .unwrap()
        );
        assert_eq!(store.snapshot(100.2).speed.value, Some(38.5));

        // Exact boundary 2.5s is still current.
        let at_deadline = store.snapshot(102.5);
        assert!(at_deadline.speed.current);
        assert_eq!(at_deadline.raw_trainer_speed, at_deadline.speed);

        // 2.501s expires speed while fresh power/cadence remain current.
        store
            .observe(TelemetryMetric::Power, 130.0, "trainer", 102.501, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 88.0, "trainer", 102.501, None)
            .unwrap();
        let after_deadline = store.snapshot(102.501);
        assert!(!after_deadline.speed.current);
        assert!(after_deadline.speed.received_age_seconds.unwrap() > 2.5);
        assert!(after_deadline.power.current);
        assert!(after_deadline.cadence.current);

        // Speed alone NEVER starts pedaling motion.
        let mut speed_only = TelemetryStore::default();
        speed_only
            .observe(TelemetryMetric::Power, 0.0, "trainer", 10.0, None)
            .unwrap();
        speed_only
            .observe(TelemetryMetric::Cadence, 0.0, "trainer", 10.0, None)
            .unwrap();
        speed_only
            .observe(TelemetryMetric::Speed, 38.5, "trainer", 10.0, None)
            .unwrap();
        assert!(!speed_only.has_fresh_pedaling_motion(10.1));
        speed_only
            .observe(TelemetryMetric::Cadence, 75.0, "trainer", 10.2, None)
            .unwrap();
        assert!(speed_only.has_fresh_pedaling_motion(10.3));
    }

    #[test]
    fn multi_source_priority_arbitration_and_stale_fallback() {
        let mut store = TelemetryStore::default();
        // Trainer reports power/cadence/hr; dedicated sensors report higher-priority values.
        store
            .observe(TelemetryMetric::Power, 200.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Power, 212.0, "power_meter", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 82.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 86.0, "cadence_sensor", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::HeartRate, 145.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::HeartRate, 151.0, "hr_monitor", 10.0, None)
            .unwrap();

        let snap = store.snapshot(10.5);
        assert_eq!(snap.power.value, Some(212.0));
        assert_eq!(snap.power.source.as_deref(), Some("power_meter"));
        assert_eq!(snap.cadence.value, Some(86.0));
        assert_eq!(snap.cadence.source.as_deref(), Some("cadence_sensor"));
        assert_eq!(snap.heart_rate.value, Some(151.0));
        assert_eq!(snap.heart_rate.source.as_deref(), Some("hr_monitor"));

        // Dedicated power meter disconnects -> smooth fallback to fresh trainer power.
        store.invalidate_source("power_meter");
        let after_pm_drop = store.snapshot(11.0);
        assert!(after_pm_drop.power.current);
        assert_eq!(after_pm_drop.power.value, Some(200.0));
        assert_eq!(after_pm_drop.power.source.as_deref(), Some("trainer"));

        // Trainer refreshes cadence while cadence_sensor goes stale (>2.5s) -> falls back to trainer.
        store
            .observe(TelemetryMetric::Cadence, 84.0, "trainer", 13.0, None)
            .unwrap();
        let after_cad_stale = store.snapshot(13.0);
        assert!(after_cad_stale.cadence.current);
        assert_eq!(after_cad_stale.cadence.value, Some(84.0));
        assert_eq!(after_cad_stale.cadence.source.as_deref(), Some("trainer"));
    }

    #[test]
    fn connection_generation_filtering_drops_stale_generation_frames() {
        let mut store = TelemetryStore::default();
        assert!(
            store
                .observe_with_generation(
                    TelemetryMetric::Speed,
                    31.0,
                    "trainer",
                    1,
                    Some(1),
                    100.0,
                    None
                )
                .unwrap()
        );
        // Old generation frame rejected once active generation is 2.
        assert!(
            !store
                .observe_with_generation(
                    TelemetryMetric::Speed,
                    99.0,
                    "trainer",
                    1,
                    Some(2),
                    100.5,
                    None
                )
                .unwrap()
        );
        assert_eq!(store.snapshot(100.5).speed.value, Some(31.0));

        // Generation-scoped invalidation only clears matching generation.
        store.invalidate_source_generation("trainer", 2);
        assert!(store.snapshot(100.5).speed.current);
        store.invalidate_source_generation("trainer", 1);
        assert!(!store.snapshot(100.5).speed.current);
    }

    #[test]
    fn unknown_metric_returns_invalid_input() {
        let mut store = TelemetryStore::default();
        assert!(
            store
                .observe_by_name("raw_trainer_speed", 30.0, "trainer", 1.0, None)
                .is_err()
        );
        assert!(
            store
                .observe_by_name("temperature", 25.0, "trainer", 1.0, None)
                .is_err()
        );
    }

    #[test]
    fn dual_source_power2_and_ble_bonus_fields_freshness_and_invalidation() {
        let mut store = TelemetryStore::default();
        // Single power source -> no secondary power2.
        store
            .observe(TelemetryMetric::Power, 210.0, "trainer", 10.0, None)
            .unwrap();
        assert_eq!(store.secondary_power_snapshot(10.5), None);

        // Dual power sources fresh -> power_meter wins primary, trainer bypassed as power2!
        store
            .observe(TelemetryMetric::Power, 224.0, "power_meter", 10.2, None)
            .unwrap();
        assert_eq!(store.snapshot(10.5).power.value, Some(224.0));
        let p2 = store.secondary_power_snapshot(10.5).unwrap();
        assert_eq!(p2.value, Some(210.0));
        assert_eq!(p2.source.as_deref(), Some("trainer"));
        assert!(p2.current);

        // BLE bonus fields: resistance, calories (trainer > heart_rate), L/R balance, HRV RR.
        assert!(store.observe_resistance(42.0, "trainer", Some(1), 10.2, None));
        assert!(!store.observe_resistance(-5.0, "trainer", Some(1), 10.3, None));
        assert!(store.observe_calories_kcal(120.0, "heart_rate", Some(1), 10.1, None));
        assert!(store.observe_calories_kcal(135.0, "trainer", Some(1), 10.2, None));
        assert!(store.observe_left_right_balance(52.5, true, "power_meter", Some(1), 10.2, None));
        store.push_hrv_rr_1024(&[0, 820, 0xFFFF, 800]); // 820/1024*1000=801ms, 800/1024*1000=781ms

        let extras = store.fit_extras_snapshot(10.5);
        assert_eq!(extras.secondary_power_watts, Some(210.0));
        assert_eq!(extras.resistance, Some(42));
        assert_eq!(extras.calories_kcal, Some(135));
        assert_eq!(extras.left_right_balance_left_pct, Some(52.5));
        assert_eq!(extras.left_right_balance_known_ref, Some(true));
        assert_eq!(store.drain_hrv_rr_ms(), vec![801, 781]);
        assert!(store.drain_hrv_rr_ms().is_empty());

        // Power meter disconnects -> primary falls back to trainer, power2 & L/R balance clear!
        store.invalidate_source("power_meter");
        assert_eq!(store.snapshot(10.6).power.value, Some(210.0));
        let after_pm_drop = store.fit_extras_snapshot(10.6);
        assert_eq!(after_pm_drop.secondary_power_watts, None);
        assert_eq!(after_pm_drop.left_right_balance_left_pct, None);
        assert_eq!(after_pm_drop.resistance, Some(42));
        assert_eq!(after_pm_drop.calories_kcal, Some(135));

        // Trainer disconnects -> calories falls back to fresh heart_rate!
        store.invalidate_source("trainer");
        let after_trainer_drop = store.fit_extras_snapshot(10.7);
        assert_eq!(after_trainer_drop.resistance, None);
        assert_eq!(after_trainer_drop.calories_kcal, Some(120));
    }
}
