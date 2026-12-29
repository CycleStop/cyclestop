//! Deterministic built-in and custom JSON pedal script engine for automated pedaling patterns.
//!
//! Drives rider `is_pedaling`, `target_cadence_rpm`, and `baseline_power_watts` automatically
//! inside `PeripheralEngine::on_tick(dt_ms)` without overwriting ERG/SIM/Resistance control modes.

use serde::{Deserialize, Serialize};

/// Built-in or custom automated pedaling script preset.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize,
)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum ScriptPreset {
    #[default]
    None,
    RampStep,
    SprintIntervals,
    CoastPauseResume,
    Custom,
}

impl ScriptPreset {
    pub const ALL: [Self; 5] = [
        Self::None,
        Self::RampStep,
        Self::SprintIntervals,
        Self::CoastPauseResume,
        Self::Custom,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::RampStep => "ramp",
            Self::SprintIntervals => "sprint",
            Self::CoastPauseResume => "coast",
            Self::Custom => "custom",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::None => "无脚本",
            Self::RampStep => "阶梯爬坡 (Ramp)",
            Self::SprintIntervals => "冲刺间歇 (Sprint)",
            Self::CoastPauseResume => "滑行停脚恢复 (Coast)",
            Self::Custom => "自定义脚本 (Custom)",
        }
    }

    pub fn from_str_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "none" | "off" | "stop" | "clear" => Some(Self::None),
            "ramp" | "ramp-step" | "ramp_step" | "step" => Some(Self::RampStep),
            "sprint" | "sprint-intervals" | "sprint_intervals" | "intervals" => {
                Some(Self::SprintIntervals)
            }
            "coast" | "coast-pause-resume" | "coast_pause_resume" | "pause" => {
                Some(Self::CoastPauseResume)
            }
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    /// Returns the built-in step sequence for this preset.
    pub fn built_in_steps(self) -> Vec<ScriptStep> {
        match self {
            Self::None | Self::Custom => Vec::new(),
            Self::RampStep => vec![
                ScriptStep {
                    duration_ms: 20_000,
                    is_pedaling: true,
                    cadence_rpm: 80.0,
                    base_power_watts: 100.0,
                },
                ScriptStep {
                    duration_ms: 20_000,
                    is_pedaling: true,
                    cadence_rpm: 85.0,
                    base_power_watts: 150.0,
                },
                ScriptStep {
                    duration_ms: 20_000,
                    is_pedaling: true,
                    cadence_rpm: 90.0,
                    base_power_watts: 200.0,
                },
                ScriptStep {
                    duration_ms: 20_000,
                    is_pedaling: true,
                    cadence_rpm: 95.0,
                    base_power_watts: 250.0,
                },
            ],
            Self::SprintIntervals => vec![
                ScriptStep {
                    duration_ms: 20_000,
                    is_pedaling: true,
                    cadence_rpm: 80.0,
                    base_power_watts: 120.0,
                },
                ScriptStep {
                    duration_ms: 10_000,
                    is_pedaling: true,
                    cadence_rpm: 105.0,
                    base_power_watts: 380.0,
                },
            ],
            Self::CoastPauseResume => vec![
                ScriptStep {
                    duration_ms: 15_000,
                    is_pedaling: true,
                    cadence_rpm: 85.0,
                    base_power_watts: 150.0,
                },
                ScriptStep {
                    duration_ms: 10_000,
                    is_pedaling: false,
                    cadence_rpm: 0.0,
                    base_power_watts: 0.0,
                },
                ScriptStep {
                    duration_ms: 15_000,
                    is_pedaling: true,
                    cadence_rpm: 90.0,
                    base_power_watts: 180.0,
                },
            ],
        }
    }
}

/// Single step in a built-in or custom JSON pedaling script.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ScriptStep {
    pub duration_ms: u32,
    pub is_pedaling: bool,
    pub cadence_rpm: f64,
    pub base_power_watts: f64,
}

/// Validates a custom script step sequence before loading it into [`PedalScriptRunner`].
pub fn validate_script_steps(steps: &[ScriptStep]) -> Result<(), String> {
    if steps.is_empty() {
        return Err("custom script must contain at least one step".to_string());
    }
    for (idx, step) in steps.iter().enumerate() {
        if step.duration_ms == 0 {
            return Err(format!("script step {idx} duration_ms must be > 0"));
        }
        if !step.cadence_rpm.is_finite() || !(0.0..=200.0).contains(&step.cadence_rpm) {
            return Err(format!(
                "script step {idx} cadence_rpm out of range 0..=200: {}",
                step.cadence_rpm
            ));
        }
        if !step.base_power_watts.is_finite() || !(0.0..=2000.0).contains(&step.base_power_watts) {
            return Err(format!(
                "script step {idx} base_power_watts out of range 0..=2000: {}",
                step.base_power_watts
            ));
        }
    }
    Ok(())
}

/// Deterministic looping pedal script runner stepped inside `PeripheralEngine::on_tick`.
#[derive(Debug, Clone, Default)]
pub struct PedalScriptRunner {
    preset: ScriptPreset,
    steps: Vec<ScriptStep>,
    step_index: usize,
    elapsed_in_step_ms: u64,
}

impl PedalScriptRunner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn active_preset(&self) -> ScriptPreset {
        self.preset
    }

    pub fn step_index(&self) -> u32 {
        if self.steps.is_empty() {
            0
        } else {
            u32::try_from(self.step_index).unwrap_or(u32::MAX)
        }
    }

    pub fn step_total(&self) -> u32 {
        u32::try_from(self.steps.len()).unwrap_or(u32::MAX)
    }

    pub fn is_active(&self) -> bool {
        self.preset != ScriptPreset::None && !self.steps.is_empty()
    }

    pub fn steps(&self) -> &[ScriptStep] {
        &self.steps
    }

    pub fn script_name(&self) -> String {
        if self.is_active() {
            self.preset.display_name().to_string()
        } else {
            String::new()
        }
    }

    pub fn elapsed_in_step_ms(&self) -> u32 {
        if !self.is_active() {
            return 0;
        }
        u32::try_from(self.elapsed_in_step_ms).unwrap_or(u32::MAX)
    }

    pub fn total_duration_ms(&self) -> u32 {
        if !self.is_active() {
            return 0;
        }
        self.steps
            .iter()
            .fold(0u32, |acc, step| acc.saturating_add(step.duration_ms))
    }

    pub fn total_elapsed_ms(&self) -> u32 {
        if !self.is_active() {
            return 0;
        }
        let completed_ms = self
            .steps
            .iter()
            .take(self.step_index)
            .fold(0u32, |acc, step| acc.saturating_add(step.duration_ms));
        completed_ms.saturating_add(self.elapsed_in_step_ms())
    }

    pub fn current_step(&self) -> Option<&ScriptStep> {
        if self.is_active() {
            self.steps.get(self.step_index)
        } else {
            None
        }
    }

    /// Activates a built-in [`ScriptPreset`] (or stops scripting on [`ScriptPreset::None`]).
    /// Returns the initial step if active so the engine can apply it immediately.
    pub fn set_preset(&mut self, preset: ScriptPreset) -> Option<ScriptStep> {
        self.preset = preset;
        self.steps = preset.built_in_steps();
        self.step_index = 0;
        self.elapsed_in_step_ms = 0;
        self.steps.first().cloned()
    }

    /// Parses and activates a JSON array of [`ScriptStep`] entries as [`ScriptPreset::Custom`].
    pub fn load_custom_json(&mut self, json: &str) -> Result<ScriptStep, String> {
        let steps: Vec<ScriptStep> = serde_json::from_str(json)
            .map_err(|err| format!("invalid custom script JSON: {err}"))?;
        self.load_custom_steps(steps)
    }

    /// Validates and activates a custom step list as [`ScriptPreset::Custom`].
    pub fn load_custom_steps(&mut self, steps: Vec<ScriptStep>) -> Result<ScriptStep, String> {
        validate_script_steps(&steps)?;
        self.preset = ScriptPreset::Custom;
        self.steps = steps;
        self.step_index = 0;
        self.elapsed_in_step_ms = 0;
        Ok(self.steps[0].clone())
    }

    /// Advances the script clock by `dt_ms` (looping cleanly across steps) and returns
    /// `(current_step, step_changed)` when active.
    pub fn advance(&mut self, dt_ms: u32) -> Option<(ScriptStep, bool)> {
        if !self.is_active() {
            return None;
        }
        let prev_index = self.step_index;
        self.elapsed_in_step_ms = self.elapsed_in_step_ms.saturating_add(u64::from(dt_ms));

        while let Some(step) = self.steps.get(self.step_index) {
            let duration = u64::from(step.duration_ms.max(1));
            if self.elapsed_in_step_ms >= duration {
                self.elapsed_in_step_ms -= duration;
                self.step_index = (self.step_index + 1) % self.steps.len();
            } else {
                break;
            }
        }

        let changed = self.step_index != prev_index;
        self.steps
            .get(self.step_index)
            .cloned()
            .map(|step| (step, changed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ramp_step_loops_deterministically() {
        let mut runner = PedalScriptRunner::new();
        let init = runner.set_preset(ScriptPreset::RampStep).unwrap();
        assert_eq!(init.base_power_watts, 100.0);
        assert_eq!(init.cadence_rpm, 80.0);
        assert_eq!(runner.step_index(), 0);
        assert_eq!(runner.step_total(), 4);

        let (s1, changed1) = runner.advance(20_000).unwrap();
        assert!(changed1);
        assert_eq!(runner.step_index(), 1);
        assert_eq!(s1.base_power_watts, 150.0);
        assert_eq!(s1.cadence_rpm, 85.0);
        assert_eq!(runner.total_duration_ms(), 80_000);
        assert_eq!(runner.total_elapsed_ms(), 20_000);
        assert_eq!(runner.elapsed_in_step_ms(), 0);

        let (s1_mid, changed_mid) = runner.advance(5_000).unwrap();
        assert!(!changed_mid);
        assert_eq!(s1_mid.base_power_watts, 150.0);
        assert_eq!(runner.elapsed_in_step_ms(), 5_000);
        assert_eq!(runner.total_elapsed_ms(), 25_000);

        let (s2, _) = runner.advance(15_000).unwrap();
        assert_eq!(runner.step_index(), 2);
        assert_eq!(s2.base_power_watts, 200.0);

        let (s3, _) = runner.advance(20_000).unwrap();
        assert_eq!(runner.step_index(), 3);
        assert_eq!(s3.base_power_watts, 250.0);

        // Loops back to step 0
        let (s0, changed0) = runner.advance(20_000).unwrap();
        assert!(changed0);
        assert_eq!(runner.step_index(), 0);
        assert_eq!(s0.base_power_watts, 100.0);
    }

    #[test]
    fn custom_script_json_loads_and_validates() {
        let mut runner = PedalScriptRunner::new();
        let json = r#"[
            {"duration_ms": 5000, "is_pedaling": true, "cadence_rpm": 88.0, "base_power_watts": 190.0},
            {"duration_ms": 3000, "is_pedaling": false, "cadence_rpm": 0.0, "base_power_watts": 0.0}
        ]"#;
        let first = runner.load_custom_json(json).unwrap();
        assert_eq!(runner.active_preset(), ScriptPreset::Custom);
        assert_eq!(runner.step_total(), 2);
        assert_eq!(first.base_power_watts, 190.0);

        let (second, changed) = runner.advance(5_000).unwrap();
        assert!(changed);
        assert!(!second.is_pedaling);

        assert!(runner.load_custom_json("[]").is_err());
        assert!(
            runner
                .load_custom_json(
                    r#"[{"duration_ms": 0, "is_pedaling": true, "cadence_rpm": 80, "base_power_watts": 100}]"#
                )
                .is_err()
        );
    }
}
