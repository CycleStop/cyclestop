use std::path::Path;

use rust_decimal::Decimal;

use crate::domain::{
    ActivitySetup, ControlMode, PowerRange, Step, TargetShape, Workout, decimal_from_f64,
    py_round_half_up_decimal, workout_from_catalog_dict,
};
use crate::error::CycleKitCoreError;

/// The 7 canonical built-in workout IDs shipped under `apps/desktop/resources/workouts/`.
pub const BUILTIN_WORKOUT_IDS: [&str; 7] = [
    "csp-test-ride-5",
    "csp-workout-threshold-2x20",
    "endurance-90",
    "ftp-test-20",
    "recovery-45",
    "sweet-spot-3x12",
    "vo2-5x4",
];

/// Interpolates the FTP ratio for a workout step (`targets.py:11-27`).
///
/// Uses `Decimal(str(...))` arithmetic to avoid binary floating-point drift on RAMP endpoints.
pub fn interpolate_ratio(
    shape: TargetShape,
    steady: Option<f64>,
    start: Option<f64>,
    end: Option<f64>,
    elapsed_seconds: f64,
    duration_seconds: f64,
) -> Result<Option<f64>, CycleKitCoreError> {
    match shape {
        TargetShape::None => Ok(None),
        TargetShape::Steady => Ok(steady),
        TargetShape::Ramp => {
            let (Some(start_v), Some(end_v)) = (start, end) else {
                return Err(CycleKitCoreError::InvalidInput {
                    message: "invalid power target".to_string(),
                });
            };
            if !elapsed_seconds.is_finite()
                || !duration_seconds.is_finite()
                || duration_seconds <= 0.0
            {
                return Err(CycleKitCoreError::InvalidInput {
                    message: "invalid power target".to_string(),
                });
            }
            let progress = (elapsed_seconds / duration_seconds).clamp(0.0, 1.0);
            let start_d = decimal_from_f64(start_v)?;
            let end_d = decimal_from_f64(end_v)?;
            let progress_d = decimal_from_f64(progress)?;
            let delta_d =
                end_d
                    .checked_sub(start_d)
                    .ok_or_else(|| CycleKitCoreError::InvalidInput {
                        message: "power target interpolation overflow".to_string(),
                    })?;
            let scaled_d =
                delta_d
                    .checked_mul(progress_d)
                    .ok_or_else(|| CycleKitCoreError::InvalidInput {
                        message: "power target interpolation overflow".to_string(),
                    })?;
            let result_d =
                start_d
                    .checked_add(scaled_d)
                    .ok_or_else(|| CycleKitCoreError::InvalidInput {
                        message: "power target interpolation overflow".to_string(),
                    })?;
            let result_f64 = result_d.to_string().parse::<f64>().map_err(|err| {
                CycleKitCoreError::InvalidInput {
                    message: format!("failed to convert interpolated ratio to f64: {err}"),
                }
            })?;
            Ok(Some(result_f64))
        }
    }
}

/// Quantizes an FTP-ratio ERG target to the trainer's supported power increment using
/// `Decimal` `ROUND_HALF_UP` without clamping out-of-range targets (`targets.py:30-53`).
pub fn quantize_erg_watts(
    ftp_watts: i32,
    ratio: f64,
    intensity_percent: i32,
    power_range: &PowerRange,
) -> Result<i32, CycleKitCoreError> {
    if !power_range.is_valid() {
        return Err(target_increment_unsupported());
    }
    let min_d = decimal_from_f64(power_range.minimum)?;
    let max_d = decimal_from_f64(power_range.maximum)?;
    let inc_d = decimal_from_f64(power_range.increment)?;
    let ratio_d = decimal_from_f64(ratio)?;

    let raw = Decimal::from(ftp_watts)
        .checked_mul(ratio_d)
        .and_then(|v| v.checked_mul(Decimal::from(intensity_percent)))
        .and_then(|v| v.checked_div(Decimal::from(100)))
        .ok_or_else(target_out_of_range)?;
    quantize_decimal_to_range(raw, min_d, max_d, inc_d)
}

/// Variant of `quantize_erg_watts` accepting an unvalidated JSON power range object
/// (matching Python's runtime check that rejects booleans and missing fields).
pub fn quantize_erg_watts_json_range(
    ftp_watts: i32,
    ratio: f64,
    intensity_percent: i32,
    power_range_json: &serde_json::Value,
) -> Result<i32, CycleKitCoreError> {
    let range = PowerRange::from_json_value(power_range_json)?;
    quantize_erg_watts(ftp_watts, ratio, intensity_percent, &range)
}

/// Quantizes a legacy watt-based step target with intensity scaling (`targets.py:56-76`).
pub fn quantize_legacy_watts(
    base_watts: i32,
    intensity_percent: i32,
    power_range: &PowerRange,
) -> Result<i32, CycleKitCoreError> {
    if !power_range.is_valid() {
        return Err(target_increment_unsupported());
    }
    let min_d = decimal_from_f64(power_range.minimum)?;
    let max_d = decimal_from_f64(power_range.maximum)?;
    let inc_d = decimal_from_f64(power_range.increment)?;

    let raw = Decimal::from(base_watts)
        .checked_mul(Decimal::from(intensity_percent))
        .and_then(|v| v.checked_div(Decimal::from(100)))
        .ok_or_else(target_out_of_range)?;
    quantize_decimal_to_range(raw, min_d, max_d, inc_d)
}

/// Variant of `quantize_legacy_watts` accepting an unvalidated JSON power range object.
pub fn quantize_legacy_watts_json_range(
    base_watts: i32,
    intensity_percent: i32,
    power_range_json: &serde_json::Value,
) -> Result<i32, CycleKitCoreError> {
    let range = PowerRange::from_json_value(power_range_json)?;
    quantize_legacy_watts(base_watts, intensity_percent, &range)
}

fn quantize_decimal_to_range(
    raw: Decimal,
    min_d: Decimal,
    max_d: Decimal,
    inc_d: Decimal,
) -> Result<i32, CycleKitCoreError> {
    if raw < min_d || raw > max_d {
        return Err(target_out_of_range());
    }
    let offset = raw.checked_sub(min_d).ok_or_else(target_out_of_range)?;
    let unrounded_steps = offset.checked_div(inc_d).ok_or_else(target_out_of_range)?;
    let steps = py_round_half_up_decimal(unrounded_steps);
    let quantized = steps
        .checked_mul(inc_d)
        .and_then(|v| min_d.checked_add(v))
        .ok_or_else(target_out_of_range)?;
    if quantized < min_d || quantized > max_d {
        return Err(target_out_of_range());
    }
    // Python `int(quantized)` truncates fractional Decimal values toward zero
    // (e.g., `increment = 2.5`, `41 * 2.5 = 102.5` -> `102`).
    i32::try_from(quantized.trunc()).map_err(|_| target_out_of_range())
}

/// Resolves the effective control mode for a step (`step.mode_preset or global_mode`).
pub fn resolve_step_mode(step: &Step, global_mode: ControlMode) -> ControlMode {
    step.mode_preset.unwrap_or(global_mode)
}

/// Resolves the quantized target watts for a workout step at `elapsed_seconds` and
/// `intensity_percent` (`activity.py:207-227`).
pub fn resolve_step_target_watts(
    step: &Step,
    setup: Option<&ActivitySetup>,
    global_mode: ControlMode,
    intensity_percent: i32,
    elapsed_seconds: f64,
    power_range: &PowerRange,
    force_erg: bool,
) -> Result<Option<i32>, CycleKitCoreError> {
    let resolved_mode = resolve_step_mode(step, global_mode);
    if !force_erg && resolved_mode != ControlMode::Erg {
        return Ok(None);
    }
    let ratio = interpolate_ratio(
        step.target_shape,
        step.raw_target_ratio,
        step.raw_target_start_ratio,
        step.raw_target_end_ratio,
        elapsed_seconds,
        step.duration_seconds,
    )?;
    if let (Some(r), Some(s)) = (ratio, setup) {
        return quantize_erg_watts(s.baseline_ftp_watts, r, intensity_percent, power_range)
            .map(Some);
    }
    if let Some(base_watts) = step.target_watts {
        return quantize_legacy_watts(base_watts, intensity_percent, power_range).map(Some);
    }
    Ok(None)
}

/// Computes the nominal 100% intensity watts for an FTP ratio, falling back to
/// `ROUND_HALF_UP(ftp * ratio)` if `power_range` is absent, invalid, or out of range
/// (`service.py:191-208`, used for `agent.read_workout_details`).
pub fn nominal_watts_for_ratio(
    ftp_watts: i32,
    ratio: f64,
    power_range: Option<&PowerRange>,
) -> Result<i32, CycleKitCoreError> {
    if let Some(range) = power_range
        && range.is_valid()
    {
        match quantize_erg_watts(ftp_watts, ratio, 100, range) {
            Ok(watts) => return Ok(watts),
            Err(err) if err.code() == "target_out_of_range" => {}
            Err(err) => return Err(err),
        }
    }
    let raw = Decimal::from(ftp_watts)
        .checked_mul(decimal_from_f64(ratio)?)
        .ok_or_else(target_out_of_range)?;
    let rounded = py_round_half_up_decimal(raw);
    i32::try_from(rounded).map_err(|_| target_out_of_range())
}

/// Parses a catalog workout JSON document and its default `ActivitySetup` from `executionDefaults`.
pub fn load_catalog_workout_from_json(
    value: &serde_json::Value,
) -> Result<(Workout, ActivitySetup), CycleKitCoreError> {
    let root = value
        .as_object()
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: "catalog workout must be a JSON object".to_string(),
        })?;
    let id =
        root.get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| CycleKitCoreError::InvalidInput {
                message: "catalog workout requires id".to_string(),
            })?;
    let defaults = root
        .get("executionDefaults")
        .and_then(|v| v.as_object())
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: "catalog workout requires executionDefaults".to_string(),
        })?;
    let baseline_ftp_watts = defaults
        .get("baselineFtpWatts")
        .and_then(|v| v.as_i64())
        .and_then(|v| i32::try_from(v).ok())
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: "invalid executionDefaults.baselineFtpWatts".to_string(),
        })?;
    let intensity_percent = defaults
        .get("intensityPercent")
        .and_then(|v| v.as_i64())
        .and_then(|v| i32::try_from(v).ok())
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: "invalid executionDefaults.intensityPercent".to_string(),
        })?;
    let control_mode_str = defaults
        .get("controlMode")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: "invalid executionDefaults.controlMode".to_string(),
        })?;
    let global_control_mode = ControlMode::parse_case_insensitive(control_mode_str)?;
    let setup = ActivitySetup::new(
        id,
        baseline_ftp_watts,
        intensity_percent,
        global_control_mode,
    )?;
    let workout = workout_from_catalog_dict(value, &setup, false)?;
    Ok((workout, setup))
}

/// Loads and validates a catalog workout JSON file from disk.
pub fn load_catalog_workout_from_file(
    path: &Path,
) -> Result<(Workout, ActivitySetup), CycleKitCoreError> {
    let raw = std::fs::read_to_string(path).map_err(|err| CycleKitCoreError::Io {
        message: format!("failed to read workout {}: {err}", path.display()),
    })?;
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|err| CycleKitCoreError::InvalidInput {
            message: format!("invalid workout JSON {}: {err}", path.display()),
        })?;
    load_catalog_workout_from_json(&value)
}

/// Loads all `*.json` built-in workouts from `dir` sorted lexicographically by filename.
pub fn load_builtin_workouts_from_dir(
    dir: &Path,
) -> Result<Vec<(Workout, ActivitySetup)>, CycleKitCoreError> {
    let entries = std::fs::read_dir(dir).map_err(|err| CycleKitCoreError::Io {
        message: format!("failed to read workouts directory {}: {err}", dir.display()),
    })?;
    let mut paths = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to read directory entry: {err}"),
        })?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("json") {
            paths.push(path);
        }
    }
    paths.sort();
    let mut workouts = Vec::with_capacity(paths.len());
    for path in paths {
        workouts.push(load_catalog_workout_from_file(&path)?);
    }
    Ok(workouts)
}

fn target_out_of_range() -> CycleKitCoreError {
    CycleKitCoreError::Unsupported {
        code: "target_out_of_range".to_string(),
        message: "target_out_of_range".to_string(),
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
    use std::path::PathBuf;

    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }


    #[test]
    fn nominal_watts_falls_back_to_round_half_up_when_out_of_range_or_invalid() {
        let range = PowerRange::new(25.0, 1000.0, 5.0);
        assert_eq!(
            nominal_watts_for_ratio(251, 0.5, Some(&range)).unwrap(),
            125
        );
        assert_eq!(
            nominal_watts_for_ratio(251, 0.75, Some(&range)).unwrap(),
            190
        );
        // No power range -> ROUND_HALF_UP(251 * 0.5 = 125.5) = 126, ROUND_HALF_UP(251 * 0.75 = 188.25) = 188
        assert_eq!(nominal_watts_for_ratio(251, 0.5, None).unwrap(), 126);
        assert_eq!(nominal_watts_for_ratio(251, 0.75, None).unwrap(), 188);
        // Invalid increment -> fallback
        let bad = PowerRange::new(25.0, 1000.0, 0.0);
        assert_eq!(nominal_watts_for_ratio(251, 0.5, Some(&bad)).unwrap(), 126);
        // Out of range at 100% -> fallback (matching test_training_context.py:123)
        let narrow = PowerRange::new(25.0, 100.0, 5.0);
        assert_eq!(
            nominal_watts_for_ratio(251, 0.5, Some(&narrow)).unwrap(),
            126
        );
        assert_eq!(
            nominal_watts_for_ratio(251, 0.75, Some(&narrow)).unwrap(),
            188
        );
    }

    #[test]
    fn checked_decimal_arithmetic_never_panics_on_extreme_ranges() {
        let extreme = PowerRange::new(0.0, 1e20, 1e-9);
        assert!(quantize_erg_watts(i32::MAX, 1e10, 100, &extreme).is_err());
        assert!(quantize_legacy_watts(i32::MAX, i32::MAX, &extreme).is_err());
        assert!(nominal_watts_for_ratio(i32::MAX, 1e20, None).is_err());
    }
}
