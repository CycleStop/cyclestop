//! Pure-data BLE trainer control safety limits shared across desktop (`cyclekit-napi`)
//! and mobile (`cyclekit-mobile`).
//!
//! Zero OS / zero `std::env` dependencies: desktop hosts read `CYCLEKIT_BLE_MAX_ERG_WATTS`
//! from the process environment and pass the raw string into [`BleSafetyLimits::parse_max_erg_watts`],
//! while mobile hosts construct or deserialize [`BleSafetyLimits`] directly.

use serde::{Deserialize, Serialize};

use crate::error::CycleKitCoreError;

/// Hard ceiling for trainer ERG target watts (`R2-01`).
pub const DEFAULT_MAX_ERG_WATTS: i32 = 2_000;

/// Default minimum allowed SIM grade in percent (`P1-7`).
pub const DEFAULT_MIN_SIM_GRADE_PERCENT: f64 = -10.0;

/// Default maximum allowed SIM grade in percent (`P1-7`).
pub const DEFAULT_MAX_SIM_GRADE_PERCENT: f64 = 20.0;

/// Hard safety limits enforced before any BLE trainer control write (`P1-7`, `R2-01`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct BleSafetyLimits {
    pub max_erg_watts: i32,
    pub min_sim_grade_percent: f64,
    pub max_sim_grade_percent: f64,
}

impl Default for BleSafetyLimits {
    fn default() -> Self {
        Self {
            max_erg_watts: DEFAULT_MAX_ERG_WATTS,
            min_sim_grade_percent: DEFAULT_MIN_SIM_GRADE_PERCENT,
            max_sim_grade_percent: DEFAULT_MAX_SIM_GRADE_PERCENT,
        }
    }
}

impl BleSafetyLimits {
    /// Parses a raw ERG watts cap string strictly (`R2-01`):
    /// - `None` or whitespace-only -> `Ok(DEFAULT_MAX_ERG_WATTS)` (`2000`).
    /// - Non-empty -> MUST consist solely of ASCII digits (`^\d+$`) representing an integer in `1..=2000`.
    /// - Floats (`"250.0"`, `"250.5"`), signed/zero/negative (`"+250"`, `"0"`, `"-1"`),
    ///   out-of-range (`"2001"`), or non-numeric strings (`"abc"`) MUST fail closed.
    pub fn parse_max_erg_watts(raw: Option<&str>) -> Result<i32, CycleKitCoreError> {
        let Some(value) = raw else {
            return Ok(DEFAULT_MAX_ERG_WATTS);
        };
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Ok(DEFAULT_MAX_ERG_WATTS);
        }
        if !trimmed.bytes().all(|b| b.is_ascii_digit()) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "CYCLEKIT_BLE_MAX_ERG_WATTS must be a positive integer in 1..={DEFAULT_MAX_ERG_WATTS}, got {trimmed:?}"
                ),
            });
        }
        match trimmed.parse::<i32>() {
            Ok(watts) if (1..=DEFAULT_MAX_ERG_WATTS).contains(&watts) => Ok(watts),
            _ => Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "CYCLEKIT_BLE_MAX_ERG_WATTS must be an integer in 1..={DEFAULT_MAX_ERG_WATTS}, got {trimmed:?}"
                ),
            }),
        }
    }

    /// Constructs [`BleSafetyLimits`] from an optional raw ERG watts cap string.
    pub fn from_max_erg_watts_str(raw: Option<&str>) -> Result<Self, CycleKitCoreError> {
        let max_erg_watts = Self::parse_max_erg_watts(raw)?;
        Ok(Self {
            max_erg_watts,
            ..Self::default()
        })
    }

    /// Validates an ERG target power request against `0..=self.max_erg_watts`.
    pub fn validate_erg_watts(&self, watts: i32) -> Result<(), CycleKitCoreError> {
        if watts < 0 || watts > self.max_erg_watts {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "ERG_CAP_EXCEEDED".to_string(),
                message: format!(
                    "requested ERG target {watts}W exceeds BLE safety cap (0..={}W)",
                    self.max_erg_watts
                ),
            });
        }
        Ok(())
    }

    /// Validates finiteness and clamps a SIM grade percentage into `[min_sim_grade_percent, max_sim_grade_percent]`.
    pub fn clamp_sim_grade(&self, grade_percent: f64) -> Result<f64, CycleKitCoreError> {
        if !grade_percent.is_finite() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "INVALID_SIM_GRADE".to_string(),
                message: "SIM grade_percent must be finite".to_string(),
            });
        }
        Ok(grade_percent.clamp(self.min_sim_grade_percent, self.max_sim_grade_percent))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_max_erg_watts_parser_fails_closed() {
        assert_eq!(BleSafetyLimits::parse_max_erg_watts(None).unwrap(), 2_000);
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("")).unwrap(),
            2_000
        );
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("   ")).unwrap(),
            2_000
        );
        assert_eq!(BleSafetyLimits::parse_max_erg_watts(Some("1")).unwrap(), 1);
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some("250")).unwrap(),
            250
        );
        assert_eq!(
            BleSafetyLimits::parse_max_erg_watts(Some(" 2000 ")).unwrap(),
            2_000
        );

        for invalid in [
            "250.0",
            "250.5",
            "-1",
            "0",
            "2001",
            "abc",
            "+250",
            "250W",
            "1e2",
            "99999999999999999",
        ] {
            assert!(
                BleSafetyLimits::parse_max_erg_watts(Some(invalid)).is_err(),
                "invalid value {invalid:?} MUST fail closed"
            );
        }
    }

    #[test]
    fn validates_erg_bounds_and_clamps_sim_grade() {
        let limits = BleSafetyLimits::from_max_erg_watts_str(Some("250")).unwrap();
        assert_eq!(limits.max_erg_watts, 250);
        assert!(limits.validate_erg_watts(0).is_ok());
        assert!(limits.validate_erg_watts(250).is_ok());

        let err_hi = limits.validate_erg_watts(251).unwrap_err();
        assert_eq!(err_hi.code(), "ERG_CAP_EXCEEDED");

        let err_lo = limits.validate_erg_watts(-5).unwrap_err();
        assert_eq!(err_lo.code(), "ERG_CAP_EXCEEDED");

        assert_eq!(limits.clamp_sim_grade(-15.0).unwrap(), -10.0);
        assert_eq!(limits.clamp_sim_grade(25.0).unwrap(), 20.0);
        assert_eq!(limits.clamp_sim_grade(6.5).unwrap(), 6.5);
        assert_eq!(
            limits.clamp_sim_grade(f64::NAN).unwrap_err().code(),
            "INVALID_SIM_GRADE"
        );
    }
}
