//! 20Hz RK2 virtual cycling kinematics and `AlpineLakeside` arc-length table (`WP-M1-03`).
//!
//! Pure Rust display physics matching `runtime/src/cyclestop_cyclekit_runtime/kinematics.py`.
//! This module never writes trainer control or FIT data.

use std::sync::OnceLock;

use crate::domain::ALPINE_LAKESIDE;
use crate::domain::{ActivityState, MotionState, VirtualKinematicsSnapshot};
use crate::error::CycleKitCoreError;

/// Fixed physics step duration (20 Hz).
pub const DT: f64 = 0.05;
/// Maximum virtual cycling speed cap (100 km/h).
pub const MAX_SPEED_MPS: f64 = 27.78;
/// Default rolling resistance coefficient.
pub const CRR: f64 = 0.0040;
/// Standard gravitational acceleration (m/s^2).
pub const GRAVITY: f64 = 9.80665;
/// Upright / hoods aerodynamic drag area (m^2).
pub const HOODS: f64 = 0.32;
/// Steep-descent supertuck aerodynamic drag area (m^2).
pub const TUCK: f64 = 0.24;
/// Arc-length lookup table divisions for `AlpineLakeside`.
pub const DIVISIONS: usize = 4096;

/// Control points mirroring the closed uniform Catmull-Rom spline in desktop `routeModel.ts`.
const SHAPE: [(f64, f64, f64); 16] = [
    (724.0, 9.0, 680.0),
    (749.0, 10.0, 413.0),
    (836.0, 19.0, 165.0),
    (767.0, 33.0, -108.0),
    (430.0, 52.0, -395.0),
    (100.0, 86.0, -590.0),
    (-240.0, 93.0, -637.0),
    (-542.0, 72.0, -500.0),
    (-741.0, 43.0, -206.0),
    (-783.0, 31.0, 161.0),
    (-695.0, 25.0, 472.0),
    (-503.0, 20.0, 696.0),
    (-207.0, 19.0, 837.0),
    (168.0, 12.0, 874.0),
    (495.0, 10.0, 854.0),
    (663.0, 9.0, 795.0),
];

fn knot(index: isize) -> (f64, f64, f64) {
    let idx = index.rem_euclid(SHAPE.len() as isize) as usize;
    let (x, y, z) = SHAPE[idx];
    (x * 1.21, y, z * 1.21)
}

fn evaluate_spline(t: f64) -> (f64, f64, f64) {
    let i = t.floor() as isize;
    let u = t - (i as f64);
    let a = knot(i - 1);
    let b = knot(i);
    let c = knot(i + 1);
    let d = knot(i + 2);

    let eval_axis = |ak: f64, bk: f64, ck: f64, dk: f64| -> f64 {
        let p = -ak + ck;
        let q = 2.0 * ak - 5.0 * bk + 4.0 * ck - dk;
        let r = -ak + 3.0 * bk - 3.0 * ck + dk;
        bk + (p * u + q * u * u + r * u * u * u) / 2.0
    };

    (
        eval_axis(a.0, b.0, c.0, d.0),
        eval_axis(a.1, b.1, c.1, d.1),
        eval_axis(a.2, b.2, c.2, d.2),
    )
}

fn dist3(a: (f64, f64, f64), b: (f64, f64, f64)) -> f64 {
    let dx = b.0 - a.0;
    let dy = b.1 - a.1;
    let dz = b.2 - a.2;
    dx.hypot(dy).hypot(dz)
}

/// Closed-loop virtual workout route (`alpine-lakeside`) backed by a 4096-division arc-length LUT.
#[derive(Debug, Clone)]
pub struct AlpineLakeside {
    arc: Vec<f64>,
    pub total_length_meters: f64,
}

impl AlpineLakeside {
    pub const ROUTE_ID: &'static str = ALPINE_LAKESIDE;

    pub fn new() -> Self {
        let mut arc = Vec::with_capacity(DIVISIONS + 1);
        arc.push(0.0);
        let mut previous = evaluate_spline(0.0);
        let knot_count = SHAPE.len() as f64;
        let divisions = DIVISIONS as f64;
        for i in 1..=DIVISIONS {
            let point = evaluate_spline((i as f64) * knot_count / divisions);
            let next_arc = arc[i - 1] + dist3(previous, point);
            arc.push(next_arc);
            previous = point;
        }
        let total_length_meters = arc[DIVISIONS];
        Self {
            arc,
            total_length_meters,
        }
    }

    pub fn route_id(&self) -> &'static str {
        Self::ROUTE_ID
    }

    /// Wraps `distance` into `[0, total_length_meters)` using Euclidean modulo (matching Python `%`).
    pub fn wrap_distance(&self, distance: f64) -> f64 {
        let s = distance.rem_euclid(self.total_length_meters);
        if s >= self.total_length_meters {
            0.0
        } else {
            s
        }
    }

    /// Evaluates 3D `(x, y, z)` coordinates at arc-length `distance` (meters), wrapping smoothly.
    pub fn position(&self, distance: f64) -> (f64, f64, f64) {
        let s = self.wrap_distance(distance);
        let idx = self.arc.partition_point(|&v| v <= s);
        let lo = (DIVISIONS - 1).min(idx.saturating_sub(1));
        let u = (s - self.arc[lo]) / (self.arc[lo + 1] - self.arc[lo]);
        evaluate_spline((lo as f64 + u) * (SHAPE.len() as f64) / (DIVISIONS as f64))
    }

    /// Returns `(altitude_meters, grade_ratio)` at arc-length `s` using a centered 5m finite difference.
    pub fn sample(&self, s: f64) -> (f64, f64) {
        let altitude = self.position(s).1;
        let grade = (self.position(s + 2.5).1 - self.position(s - 2.5).1) / 5.0;
        (altitude, grade)
    }
}

impl Default for AlpineLakeside {
    fn default() -> Self {
        Self::new()
    }
}

/// Shared lazily-initialized singleton for `AlpineLakeside` (matching `ALPINE_ROUTE` in Python).
pub fn alpine_route() -> &'static AlpineLakeside {
    static ROUTE: OnceLock<AlpineLakeside> = OnceLock::new();
    ROUTE.get_or_init(AlpineLakeside::new)
}

/// 20Hz RK2 virtual cycling physics engine with steep-descent tuck hysteresis, elevation
/// hysteresis (1.5 m deadband), sensor-dropout braking, pause freeze, and turnaround handling.
#[derive(Debug, Clone, PartialEq)]
pub struct VirtualKinematicsEngine {
    pub total_mass: f64,
    pub effective_mass: f64,
    pub traction_limit: f64,
    pub route_id: String,
    pub speed_mps: f64,
    pub distance_meters: f64,
    pub cda: f64,
    tuck_steps: u32,
    tucked: bool,
    pub total_ascent_meters: f64,
    pub total_descent_meters: f64,
    elevation_extreme: f64,
    elevation_direction: i8,
}

impl VirtualKinematicsEngine {
    /// Creates a new kinematics engine for an arbitrary route profile whose altitude at `s = 0` is
    /// `initial_altitude_meters`.
    pub fn new(
        rider_weight_kg: f64,
        initial_altitude_meters: f64,
        route_id: impl Into<String>,
    ) -> Result<Self, CycleKitCoreError> {
        if !rider_weight_kg.is_finite() || !(30.0..=200.0).contains(&rider_weight_kg) {
            return Err(CycleKitCoreError::InvalidInput {
                message: "rider weight must be in 30..200 kg".to_string(),
            });
        }
        let total_mass = rider_weight_kg + 8.5;
        let effective_mass = total_mass + 1.0;
        let traction_limit = 850.0_f64.min(1.1 * total_mass * GRAVITY);
        Ok(Self {
            total_mass,
            effective_mass,
            traction_limit,
            route_id: route_id.into(),
            speed_mps: 0.0,
            distance_meters: 0.0,
            cda: HOODS,
            tuck_steps: 0,
            tucked: false,
            total_ascent_meters: 0.0,
            total_descent_meters: 0.0,
            elevation_extreme: initial_altitude_meters,
            elevation_direction: 0,
        })
    }

    /// Creates a new kinematics engine bound to the default `AlpineLakeside` route.
    pub fn new_alpine(rider_weight_kg: f64) -> Result<Self, CycleKitCoreError> {
        let initial_alt = alpine_route().sample(0.0).0;
        Self::new(rider_weight_kg, initial_alt, ALPINE_LAKESIDE)
    }

    pub fn is_tucked(&self) -> bool {
        self.tucked
    }

    pub fn tuck_steps(&self) -> u32 {
        self.tuck_steps
    }

    fn track_elevation(&mut self, h: f64) {
        // Ignore reversals smaller than 1.5 m. On confirmation count the
        // full vertical leg, including its initial 1.5 m.
        let extreme = self.elevation_extreme;
        let direction = self.elevation_direction;
        let delta = h - extreme;
        if (direction == 0 || delta * f64::from(direction) < 0.0) && delta.abs() < 1.5 {
            return;
        }
        if delta > 0.0 {
            self.total_ascent_meters += delta;
            self.elevation_direction = 1;
        } else if delta < 0.0 {
            self.total_descent_meters -= delta;
            self.elevation_direction = -1;
        }
        self.elevation_extreme = h;
    }

    /// Resets aerodynamic tuck state back to upright hoods.
    pub fn reset_aero(&mut self) {
        self.tuck_steps = 0;
        self.tucked = false;
        self.cda = HOODS;
    }

    /// Advances one 20Hz turnaround tick using the supplied `(altitude_m, grade_ratio)` sampler.
    #[allow(clippy::too_many_arguments)]
    pub fn step_turnaround_with<F>(
        &mut self,
        power: f64,
        power_current: bool,
        cadence: Option<f64>,
        brake_target: Option<f64>,
        exit_cap: f64,
        exiting: bool,
        sample: F,
    ) where
        F: Fn(f64) -> (f64, f64),
    {
        let distance = self.distance_meters;
        self.reset_aero();
        let flat = brake_target.is_none() || self.speed_mps <= exit_cap;
        if !power_current || flat {
            self.step_with(
                ActivityState::Running,
                power,
                power_current,
                cadence,
                None,
                &sample,
            );
        } else if let Some(target) = brake_target {
            // Don't restore speed lost to a pause or to sensor-dropout braking.
            self.speed_mps = self.speed_mps.min(target);
        }
        if exiting || (power_current && flat) {
            self.speed_mps = exit_cap.min(self.speed_mps);
        }
        self.distance_meters = distance + self.speed_mps * DT;
        let final_h = sample(self.distance_meters).0;
        self.track_elevation(final_h);
    }

    /// Advances one 20Hz RK2 physics step using the supplied `(altitude_m, grade_ratio)` sampler.
    pub fn step_with<F>(
        &mut self,
        state: ActivityState,
        power: f64,
        power_current: bool,
        cadence: Option<f64>,
        distance_limit: Option<f64>,
        sample: F,
    ) where
        F: Fn(f64) -> (f64, f64),
    {
        if state != ActivityState::Running {
            if matches!(state, ActivityState::Paused | ActivityState::Ended) {
                self.speed_mps = 0.0;
            }
            self.reset_aero();
            return;
        }

        let v = self.speed_mps;
        let s = self.distance_meters;
        if !power_current {
            self.tuck_steps = 0;
            self.speed_mps = (v - 1.5 * DT).max(0.0);
            return;
        }

        let (h, grade) = sample(s);
        let pedaling = power > 0.0 || cadence.is_some_and(|c| c >= 5.0);
        let can_tuck = power == 0.0 && !pedaling && grade <= -0.05 && v >= 13.89;
        if pedaling || grade > -0.03 {
            self.tucked = false;
        } else if can_tuck && self.tuck_steps >= 30 {
            self.tucked = true;
        }
        self.tuck_steps = if can_tuck { self.tuck_steps + 1 } else { 0 };
        let target = if self.tucked { TUCK } else { HOODS };
        let cda_mid = target + (self.cda - target) * (-DT / 1.6).exp();
        self.cda = target + (self.cda - target) * (-DT / 0.8).exp();

        let acceleration = |speed: f64, elevation: f64, g: f64| -> f64 {
            let hyp = 1.0_f64.hypot(g);
            let drive = if power > 0.0 {
                (0.97 * power / speed.max(1.0)).min(self.traction_limit)
            } else {
                0.0
            };
            let slope_roll = self.total_mass * GRAVITY * (g / hyp + CRR / hyp);
            let drag = 0.5 * 1.225 * (-elevation / 8500.0).exp() * cda_mid * speed * speed;
            (drive - slope_roll - drag - 0.10 * speed) / self.effective_mass
        };

        if power == 0.0 && grade >= -CRR && v < 0.15 {
            self.speed_mps = 0.0;
            return;
        }
        let a = acceleration(v, h, grade);
        if v <= 0.0 && a <= 0.0 {
            // Ratchet at rest.
            return;
        }
        let vm = (v + DT * a / 2.0).clamp(0.0, MAX_SPEED_MPS);
        let (hm, gm) = sample(s + DT * v / 2.0);
        let am = acceleration(vm, hm, gm);
        let next_v = (v + DT * am).clamp(0.0, MAX_SPEED_MPS);
        // Clip the displacement at the stop event, not merely the speed.
        let ds = if am < 0.0 && next_v == 0.0 {
            v * v / (-2.0 * am)
        } else {
            DT * vm
        };
        self.distance_meters += ds.max(0.0);
        if let Some(limit) = distance_limit {
            self.distance_meters = self.distance_meters.min(limit);
        }
        self.speed_mps = if power == 0.0 && gm >= -CRR && next_v < 0.15 {
            0.0
        } else {
            next_v
        };
        let final_h = sample(self.distance_meters).0;
        self.track_elevation(final_h);
    }

    /// Convenience wrapper stepping on the default `AlpineLakeside` route.
    pub fn step_alpine(
        &mut self,
        state: ActivityState,
        power: f64,
        power_current: bool,
        cadence: Option<f64>,
    ) {
        let route = alpine_route();
        self.step_with(state, power, power_current, cadence, None, |s| {
            route.sample(s)
        });
    }

    /// Builds a `VirtualKinematicsSnapshot` using the supplied sampler and route position projection.
    pub fn snapshot_with<Fs, Fp>(
        &self,
        state: ActivityState,
        power: f64,
        power_current: bool,
        sample: Fs,
        route_position: Fp,
    ) -> VirtualKinematicsSnapshot
    where
        Fs: Fn(f64) -> (f64, f64),
        Fp: Fn(f64) -> f64,
    {
        let speed = if matches!(state, ActivityState::Running | ActivityState::Ending) {
            self.speed_mps
        } else {
            0.0
        };
        let motion_state = if state == ActivityState::Running {
            if !power_current {
                MotionState::SensorDropoutBraking
            } else if speed > 0.0 {
                if power > 0.0 {
                    MotionState::Pedaling
                } else {
                    MotionState::Coasting
                }
            } else {
                MotionState::Stopped
            }
        } else {
            MotionState::Stopped
        };
        let (altitude, grade) = sample(self.distance_meters);
        let route_s = route_position(self.distance_meters);
        VirtualKinematicsSnapshot {
            enabled: true,
            route_id: Some(self.route_id.clone()),
            motion_state,
            speed_mps: speed,
            speed_kmh: speed * 3.6,
            distance_meters: self.distance_meters,
            route_s_meters: route_s,
            route_offset_meters: Some(route_s - self.distance_meters),
            altitude_meters: Some(altitude),
            grade_ratio: Some(grade),
            grade_percent: Some(grade * 100.0),
            total_ascent_meters: self.total_ascent_meters,
            total_descent_meters: self.total_descent_meters,
        }
    }

    /// Convenience snapshot wrapper for the default `AlpineLakeside` route.
    pub fn snapshot_alpine(
        &self,
        state: ActivityState,
        power: f64,
        power_current: bool,
    ) -> VirtualKinematicsSnapshot {
        let route = alpine_route();
        self.snapshot_with(
            state,
            power,
            power_current,
            |s| route.sample(s),
            |d| route.wrap_distance(d),
        )
    }
}

/// Returns the canonical disabled-kinematics snapshot (`kinematics.py:200-206`).
pub fn disabled_kinematics() -> VirtualKinematicsSnapshot {
    VirtualKinematicsSnapshot {
        enabled: false,
        route_id: None,
        motion_state: MotionState::Stopped,
        speed_mps: 0.0,
        speed_kmh: 0.0,
        distance_meters: 0.0,
        route_s_meters: 0.0,
        route_offset_meters: Some(0.0),
        altitude_meters: None,
        grade_ratio: None,
        grade_percent: None,
        total_ascent_meters: 0.0,
        total_descent_meters: 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }

    fn assert_close(actual: f64, expected: f64, tol: f64, label: &str) {
        let diff = (actual - expected).abs();
        assert!(
            diff <= tol,
            "{label}: actual={actual:.15} expected={expected:.15} diff={diff:.3e} > tol={tol:.1e}"
        );
    }

    fn parse_activity_state(raw: &str) -> ActivityState {
        match raw {
            "created" => ActivityState::Created,
            "waiting_for_motion" => ActivityState::WaitingForMotion,
            "running" => ActivityState::Running,
            "paused" => ActivityState::Paused,
            "ending" => ActivityState::Ending,
            "ended" => ActivityState::Ended,
            "error" => ActivityState::Error,
            other => panic!("unexpected activity state in fixture: {other}"),
        }
    }

    fn parse_motion_state(raw: &str) -> MotionState {
        match raw {
            "stopped" => MotionState::Stopped,
            "pedaling" => MotionState::Pedaling,
            "coasting" => MotionState::Coasting,
            "sensor_dropout_braking" => MotionState::SensorDropoutBraking,
            other => panic!("unexpected motion state in fixture: {other}"),
        }
    }



    #[test]
    fn weight_validation_and_disabled_snapshot() {
        assert!(VirtualKinematicsEngine::new_alpine(29.99).is_err());
        assert!(VirtualKinematicsEngine::new_alpine(200.01).is_err());
        assert!(VirtualKinematicsEngine::new_alpine(f64::NAN).is_err());
        assert!(VirtualKinematicsEngine::new_alpine(70.0).is_ok());

        let disabled = disabled_kinematics();
        assert!(!disabled.enabled);
        assert_eq!(disabled.route_id, None);
        assert_eq!(disabled.motion_state, MotionState::Stopped);
        assert_eq!(disabled.altitude_meters, None);
        assert_eq!(disabled.grade_ratio, None);
        assert_eq!(disabled.grade_percent, None);
        assert_eq!(disabled.route_offset_meters, Some(0.0));
    }

    #[test]
    fn alpine_convenience_and_lifecycle_snapshot_states() {
        let mut eng = VirtualKinematicsEngine::new_alpine(70.0).unwrap();
        let waiting = eng.snapshot_alpine(ActivityState::WaitingForMotion, 250.0, true);
        assert_eq!(waiting.motion_state, MotionState::Stopped);
        assert_eq!(waiting.speed_mps, 0.0);

        for _ in 0..40 {
            eng.step_alpine(ActivityState::Running, 250.0, true, Some(85.0));
        }
        let pedaling = eng.snapshot_alpine(ActivityState::Running, 250.0, true);
        assert_eq!(pedaling.motion_state, MotionState::Pedaling);
        assert!(pedaling.speed_mps > 0.0);
        assert!(pedaling.distance_meters > 0.0);

        let ending = eng.snapshot_alpine(ActivityState::Ending, 0.0, true);
        assert_eq!(ending.motion_state, MotionState::Stopped);
        assert_eq!(ending.speed_mps, eng.speed_mps);

        let coasting = eng.snapshot_alpine(ActivityState::Running, 0.0, true);
        assert_eq!(coasting.motion_state, MotionState::Coasting);

        let dropout = eng.snapshot_alpine(ActivityState::Running, 0.0, false);
        assert_eq!(dropout.motion_state, MotionState::SensorDropoutBraking);

        eng.step_alpine(ActivityState::Paused, 250.0, true, Some(85.0));
        assert_eq!(eng.speed_mps, 0.0);
        assert_eq!(
            eng.snapshot_alpine(ActivityState::Paused, 250.0, true)
                .motion_state,
            MotionState::Stopped
        );
    }
}
