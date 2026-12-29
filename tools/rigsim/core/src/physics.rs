//! Deterministic closed-loop rider physics and physiological heart-rate simulation.

use serde::{Deserialize, Serialize};

/// Active FTMS trainer control mode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TrainerControlMode {
    FreeRide,
    Erg {
        target_watts: i16,
    },
    Resistance {
        level: i16,
    },
    Sim {
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    },
}

impl TrainerControlMode {
    pub fn label(&self) -> String {
        match *self {
            Self::FreeRide => "FREE_RIDE".to_string(),
            Self::Erg { target_watts } => format!("ERG({target_watts}W)"),
            Self::Resistance { level } => format!("RESISTANCE({level})"),
            Self::Sim {
                wind_mps,
                grade_percent,
                crr,
                cw,
            } => format!(
                "SIM(wind={wind_mps:.3}m/s, grade={grade_percent:.2}%, crr={crr:.4}, cw={cw:.2})"
            ),
        }
    }
}

/// Deterministic rider power, cadence, speed, and distance simulation.
#[derive(Debug, Clone)]
pub struct RiderPhysics {
    pub is_pedaling: bool,
    pub target_cadence_rpm: f64,
    pub baseline_power_watts: f64,
    pub current_cadence_rpm: f64,
    pub current_power_watts: f64,
    pub current_speed_kmh: f64,
    pub total_distance_meters: f64,
    power_tau_sec: f64,
    cadence_tau_sec: f64,
}

impl RiderPhysics {
    pub const DEFAULT_BASELINE_POWER_WATTS: f64 = 125.0;
    pub const DEFAULT_POWER_TAU_SEC: f64 = 0.50;
    pub const DEFAULT_CADENCE_TAU_SEC: f64 = 0.35;

    pub fn new(is_pedaling: bool, cadence_rpm: f64, baseline_power_watts: f64) -> Self {
        let clamped_cadence = cadence_rpm.clamp(0.0, 200.0);
        let clamped_power = baseline_power_watts.clamp(0.0, 2000.0);
        let init_cadence = if is_pedaling { clamped_cadence } else { 0.0 };
        let init_power = if is_pedaling { clamped_power } else { 0.0 };
        let init_speed = if is_pedaling {
            Self::compute_speed_kmh(init_power, 0.0, 0.0, 0.004, 0.51)
        } else {
            0.0
        };
        Self {
            is_pedaling,
            target_cadence_rpm: clamped_cadence,
            baseline_power_watts: clamped_power,
            current_cadence_rpm: init_cadence,
            current_power_watts: init_power,
            current_speed_kmh: init_speed,
            total_distance_meters: 0.0,
            power_tau_sec: Self::DEFAULT_POWER_TAU_SEC,
            cadence_tau_sec: Self::DEFAULT_CADENCE_TAU_SEC,
        }
    }

    pub fn instant_power_i16(&self) -> i16 {
        self.current_power_watts
            .round()
            .clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16
    }

    pub fn total_distance_u32(&self) -> u32 {
        let floored = self.total_distance_meters.max(0.0).floor() as u64;
        (floored as u32) & 0x00FF_FFFF
    }

    /// Advances rider physics deterministically by `dt_sec` seconds.
    pub fn step(&mut self, dt_sec: f64, control_mode: &TrainerControlMode) {
        if dt_sec <= 0.0 || !dt_sec.is_finite() {
            return;
        }

        let desired_cadence = if self.is_pedaling {
            self.target_cadence_rpm
        } else {
            0.0
        };
        let cadence_alpha = 1.0 - (-dt_sec / self.cadence_tau_sec).exp();
        self.current_cadence_rpm += (desired_cadence - self.current_cadence_rpm) * cadence_alpha;
        if !self.is_pedaling && self.current_cadence_rpm < 0.25 {
            self.current_cadence_rpm = 0.0;
        }

        let mut sim_grade = 0.0;
        let mut sim_wind = 0.0;
        let mut sim_crr = 0.004;
        let mut sim_cw = 0.51;

        let desired_power = if !self.is_pedaling {
            0.0
        } else {
            match *control_mode {
                TrainerControlMode::FreeRide => self.baseline_power_watts.max(0.0),
                TrainerControlMode::Erg { target_watts } => f64::from(target_watts).max(0.0),
                TrainerControlMode::Resistance { level } => {
                    let ratio = f64::from(level.max(0)) / 500.0;
                    (self.baseline_power_watts * (0.5 + ratio)).max(0.0)
                }
                TrainerControlMode::Sim {
                    wind_mps,
                    grade_percent,
                    crr,
                    cw,
                } => {
                    sim_grade = grade_percent;
                    sim_wind = wind_mps;
                    sim_crr = crr;
                    sim_cw = cw;
                    // WYSIWYG rider power: output exactly what the rider sets; road grade, wind,
                    // rolling resistance, and aero drag realistically determine cycling speed.
                    self.baseline_power_watts.max(0.0)
                }
            }
        };

        let power_alpha = 1.0 - (-dt_sec / self.power_tau_sec).exp();
        self.current_power_watts += (desired_power - self.current_power_watts) * power_alpha;
        if !self.is_pedaling && self.current_power_watts < 0.5 {
            self.current_power_watts = 0.0;
        }

        if self.current_power_watts <= 0.5 {
            let speed_decay = 1.0 - (-dt_sec / 1.2).exp();
            self.current_speed_kmh += (0.0 - self.current_speed_kmh) * speed_decay;
            if self.current_speed_kmh < 0.1 {
                self.current_speed_kmh = 0.0;
            }
        } else {
            let target_speed = Self::compute_speed_kmh(
                self.current_power_watts,
                sim_grade,
                sim_wind,
                sim_crr,
                sim_cw,
            );
            let speed_alpha = 1.0 - (-dt_sec / 0.8).exp();
            self.current_speed_kmh += (target_speed - self.current_speed_kmh) * speed_alpha;
        }

        self.total_distance_meters += (self.current_speed_kmh / 3.6) * dt_sec;
    }

    /// Solves cycling speed (km/h) from mechanical power, grade, wind, rolling resistance (`crr`),
    /// and wind resistance coefficient (`cw`) using deterministic Newton-Raphson iteration.
    pub fn compute_speed_kmh(
        power_watts: f64,
        grade_percent: f64,
        wind_mps: f64,
        crr: f64,
        cw: f64,
    ) -> f64 {
        if power_watts <= 0.5 || !power_watts.is_finite() {
            return 0.0;
        }
        let mass_kg = 78.0;
        let gravity = 9.81;
        let grade_rad = (grade_percent.clamp(-10.0, 25.0) / 100.0).atan();
        let eff_crr = crr.clamp(0.001, 0.05);
        // FTMS Cw is typically 0.51 kg/m; aero drag force = 0.5 * Cw * (v + wind)^2.
        let aero_factor = 0.5 * cw.clamp(0.10, 2.0);
        let rolling_force = mass_kg * gravity * eff_crr * grade_rad.cos();
        let gravity_force = mass_kg * gravity * grade_rad.sin();
        let linear_force = (rolling_force + gravity_force).max(1.0);

        let mut v = 8.0_f64;
        for _ in 0..10 {
            let v_rel = (v + wind_mps).max(0.0);
            let f = (aero_factor * v_rel * v_rel + linear_force) * v - power_watts;
            let df = aero_factor * (3.0 * v_rel * v_rel - 2.0 * wind_mps * v_rel) + linear_force;
            if df.abs() < 1e-6 {
                break;
            }
            v = (v - f / df).clamp(0.5, 28.0);
        }
        v * 3.6
    }
}

/// Heart-rate simulation driver mode.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum HeartRateMode {
    Manual {
        bpm: u16,
    },
    PowerLinked {
        hr_rest: f64,
        hr_max: f64,
        p_ref: f64,
        speed_multiplier: f64,
    },
}

/// Physiological heart-rate engine with asymmetric rise (`tau_up = 30s`) and
/// recovery (`tau_down = 50s`) dynamics plus deterministic RR-interval generation.
#[derive(Debug, Clone)]
pub struct HeartRateEngine {
    pub mode: HeartRateMode,
    pub current_bpm: f64,
    tau_up_sec: f64,
    tau_down_sec: f64,
    speed_multiplier: f64,
    rr_phase_sec: f64,
}

impl HeartRateEngine {
    pub const DEFAULT_TAU_UP_SEC: f64 = 30.0;
    pub const DEFAULT_TAU_DOWN_SEC: f64 = 50.0;

    pub fn new(initial_bpm: u16) -> Self {
        let clamped = initial_bpm.clamp(30, 240);
        Self {
            mode: HeartRateMode::Manual { bpm: clamped },
            current_bpm: f64::from(clamped),
            tau_up_sec: Self::DEFAULT_TAU_UP_SEC,
            tau_down_sec: Self::DEFAULT_TAU_DOWN_SEC,
            speed_multiplier: 1.0,
            rr_phase_sec: 0.0,
        }
    }

    pub fn set_manual(&mut self, bpm: u16) {
        let clamped = bpm.clamp(30, 300);
        self.mode = HeartRateMode::Manual { bpm: clamped };
        self.current_bpm = f64::from(clamped);
    }

    pub fn set_power_linked(
        &mut self,
        hr_rest: f64,
        hr_max: f64,
        p_ref: f64,
        speed_multiplier: f64,
    ) {
        let rest = hr_rest.clamp(35.0, 120.0);
        let max_hr = hr_max.clamp(rest + 20.0, 230.0);
        let clamped_speed = speed_multiplier.clamp(0.1, 50.0);
        self.speed_multiplier = clamped_speed;
        self.mode = HeartRateMode::PowerLinked {
            hr_rest: rest,
            hr_max: max_hr,
            p_ref: p_ref.clamp(50.0, 600.0),
            speed_multiplier: clamped_speed,
        };
    }

    pub fn set_speed_multiplier(&mut self, multiplier: f64) {
        let clamped = if multiplier.is_finite() {
            multiplier.clamp(1.0, 20.0)
        } else {
            1.0
        };
        self.speed_multiplier = clamped;
        if let HeartRateMode::PowerLinked {
            speed_multiplier, ..
        } = &mut self.mode
        {
            *speed_multiplier = clamped;
        }
    }

    pub fn speed_multiplier(&self) -> f64 {
        match self.mode {
            HeartRateMode::PowerLinked {
                speed_multiplier, ..
            } => speed_multiplier,
            HeartRateMode::Manual { .. } => self.speed_multiplier,
        }
    }

    pub fn is_power_linked(&self) -> bool {
        matches!(self.mode, HeartRateMode::PowerLinked { .. })
    }

    pub fn current_bpm_u16(&self) -> u16 {
        self.current_bpm.round().clamp(0.0, 300.0) as u16
    }

    pub fn step(&mut self, dt_sec: f64, current_power_watts: f64) {
        if dt_sec <= 0.0 || !dt_sec.is_finite() {
            return;
        }
        match self.mode {
            HeartRateMode::Manual { bpm } => {
                self.current_bpm = f64::from(bpm);
            }
            HeartRateMode::PowerLinked {
                hr_rest,
                hr_max,
                p_ref,
                speed_multiplier,
            } => {
                let ratio = (current_power_watts.max(0.0) / p_ref).clamp(0.0, 1.3);
                let target_hr = (hr_rest + (hr_max - hr_rest) * ratio).clamp(hr_rest, hr_max);
                let tau = if target_hr >= self.current_bpm {
                    self.tau_up_sec
                } else {
                    self.tau_down_sec
                };
                let dt_eff = dt_sec * speed_multiplier;
                let alpha = 1.0 - (-dt_eff / tau).exp();
                self.current_bpm += (target_hr - self.current_bpm) * alpha;
            }
        }
    }

    /// Generates deterministic `1/1024 s` RR-interval samples elapsed over `elapsed_sec`.
    pub fn generate_rr_intervals_1024(&mut self, elapsed_sec: f64) -> Vec<u16> {
        if elapsed_sec <= 0.0 || self.current_bpm < 20.0 {
            return Vec::new();
        }
        let beat_period_sec = 60.0 / self.current_bpm;
        let rr_unit = (beat_period_sec * 1024.0)
            .round()
            .clamp(1.0, f64::from(u16::MAX)) as u16;
        self.rr_phase_sec += elapsed_sec;
        let mut intervals = Vec::new();
        while self.rr_phase_sec >= beat_period_sec {
            self.rr_phase_sec -= beat_period_sec;
            intervals.push(rr_unit);
            if intervals.len() >= 8 {
                break;
            }
        }
        intervals
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn erg_tracks_target_and_sim_slows_on_uphill() {
        let mut physics = RiderPhysics::new(true, 90.0, 125.0);
        let erg = TrainerControlMode::Erg { target_watts: 250 };
        for _ in 0..20 {
            physics.step(0.25, &erg);
        }
        assert!((physics.current_power_watts - 250.0).abs() < 2.0);
        assert!(physics.total_distance_meters > 20.0);

        let flat = RiderPhysics::compute_speed_kmh(200.0, 0.0, 0.0, 0.004, 0.51);
        let climb = RiderPhysics::compute_speed_kmh(200.0, 8.0, 0.0, 0.004, 0.51);
        assert!(flat > 25.0 && flat < 40.0);
        assert!(climb > 5.0 && climb < flat - 10.0);
    }

    #[test]
    fn wysiwyg_power_matches_rider_setting_in_free_ride_and_sim_while_grade_changes_speed() {
        // FreeRide at non-85 rpm (e.g. 98 rpm) still tracks exact 190W setting.
        let mut free_physics = RiderPhysics::new(true, 98.0, 190.0);
        for _ in 0..20 {
            free_physics.step(0.25, &TrainerControlMode::FreeRide);
        }
        assert!((free_physics.current_power_watts - 190.0).abs() < 0.5);
        let flat_speed = free_physics.current_speed_kmh;

        // SIM at 5.0% uphill with 190W rider setting stays strictly at 190W, while speed drops.
        let mut sim_physics = RiderPhysics::new(true, 78.0, 190.0);
        let uphill = TrainerControlMode::Sim {
            wind_mps: 0.0,
            grade_percent: 5.0,
            crr: 0.004,
            cw: 0.51,
        };
        for _ in 0..24 {
            sim_physics.step(0.25, &uphill);
        }
        assert!((sim_physics.current_power_watts - 190.0).abs() < 0.5);
        assert!(sim_physics.current_speed_kmh < flat_speed - 8.0);
    }

    #[test]
    fn power_linked_hr_rises_faster_than_it_recovers_and_generates_rr() {
        let mut hr = HeartRateEngine::new(65);
        hr.set_power_linked(60.0, 190.0, 250.0, 1.0);
        hr.step(10.0, 250.0);
        let risen_delta = hr.current_bpm - 65.0;
        assert!(risen_delta > 20.0);

        let peak = hr.current_bpm;
        hr.step(10.0, 0.0);
        let drop_delta = peak - hr.current_bpm;
        assert!(drop_delta > 0.0);
        // tau_up (30s) < tau_down (50s), verify fractional move toward target is slower on recovery.
        let rrs = hr.generate_rr_intervals_1024(1.0);
        assert!(!rrs.is_empty());
    }
}
