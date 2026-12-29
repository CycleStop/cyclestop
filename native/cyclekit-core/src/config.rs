use std::collections::BTreeSet;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::CycleKitCoreError;
use crate::{CONFIG_SCHEMA_VERSION, RUNTIME_API_SCHEMA_VERSION, RUNTIME_VERSION};

pub const SAFETY_POLICY_DISABLE_AUTO_RETRY: &str = "disable_automatic_control_retry";
pub const SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN: &str = "block_new_control_when_uncertain";

/// Validated runtime configuration matching `runtime/src/cyclestop_cyclekit_runtime/config.py`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct RuntimeConfig {
    pub start_timeout_seconds: f64,
    pub end_operation_timeout_seconds: f64,
    pub power_freshness_seconds: f64,
    pub cadence_freshness_seconds: f64,
    pub heart_rate_freshness_seconds: f64,
    pub speed_freshness_seconds: f64,
    pub response_timeout_seconds: f64,
    pub ramp_update_interval_seconds: f64,
    pub device_scan_window_seconds: f64,
    pub dashboard_enabled: bool,
    pub enabled_safety_policies: Vec<String>,
    pub config_hash: String,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            start_timeout_seconds: 3600.0,
            end_operation_timeout_seconds: 5.0,
            power_freshness_seconds: 2.5,
            cadence_freshness_seconds: 2.5,
            heart_rate_freshness_seconds: 5.0,
            speed_freshness_seconds: 2.5,
            response_timeout_seconds: 1.0,
            ramp_update_interval_seconds: 1.0,
            device_scan_window_seconds: 15.0,
            dashboard_enabled: false,
            enabled_safety_policies: vec![
                SAFETY_POLICY_DISABLE_AUTO_RETRY.to_string(),
                SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN.to_string(),
            ],
            config_hash: "injected".to_string(),
        }
    }
}

/// Public health projection aligned with `RuntimeConfig.health_summary()` (`config.py:30-39`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct HealthSummary {
    pub ready: bool,
    pub runtime_api_schema_version: u32,
    pub runtime_version: String,
    pub config_schema_version: u32,
    pub config_hash: String,
    pub start_timeout_seconds: f64,
    pub dashboard_enabled: bool,
    pub end_operation_timeout_seconds: f64,
    pub response_timeout_seconds: f64,
    pub ramp_update_interval_seconds: f64,
    pub device_scan_window_seconds: f64,
    pub enabled_safety_policies: Vec<String>,
}

/// Convenience alias mirroring Python `config.load_config(path)`.
pub fn load_config(path: &Path) -> Result<RuntimeConfig, CycleKitCoreError> {
    RuntimeConfig::from_file(path)
}

impl RuntimeConfig {
    pub fn health_summary(&self) -> HealthSummary {
        HealthSummary {
            ready: true,
            runtime_api_schema_version: RUNTIME_API_SCHEMA_VERSION,
            runtime_version: RUNTIME_VERSION.to_string(),
            config_schema_version: CONFIG_SCHEMA_VERSION,
            config_hash: self.config_hash.clone(),
            start_timeout_seconds: self.start_timeout_seconds,
            dashboard_enabled: self.dashboard_enabled,
            end_operation_timeout_seconds: self.end_operation_timeout_seconds,
            response_timeout_seconds: self.response_timeout_seconds,
            ramp_update_interval_seconds: self.ramp_update_interval_seconds,
            device_scan_window_seconds: self.device_scan_window_seconds,
            enabled_safety_policies: self.enabled_safety_policies.clone(),
        }
    }

    pub fn has_safety_policy(&self, policy: &str) -> bool {
        self.enabled_safety_policies
            .iter()
            .any(|item| item == policy)
    }

    pub fn response_timeout_ms(&self) -> u64 {
        (self.response_timeout_seconds * 1000.0).round().max(1.0) as u64
    }

    pub fn from_file(path: &Path) -> Result<Self, CycleKitCoreError> {
        let raw = std::fs::read(path).map_err(|err| CycleKitCoreError::Io {
            message: format!("failed to read runtime config {}: {err}", path.display()),
        })?;
        Self::from_json_bytes(&raw)
    }

    pub fn from_json_bytes(raw: &[u8]) -> Result<Self, CycleKitCoreError> {
        let value: serde_json::Value =
            serde_json::from_slice(raw).map_err(|_| CycleKitCoreError::InvalidConfig {
                message: "runtime config is invalid JSON".to_string(),
            })?;

        let root = value
            .as_object()
            .ok_or_else(|| invalid_config("runtime config schema is invalid"))?;

        let expected_root: BTreeSet<&str> = [
            "schemaVersion",
            "session",
            "telemetry",
            "commands",
            "devices",
            "diagnostics",
            "safetyPolicies",
        ]
        .into_iter()
        .collect();
        let actual_root: BTreeSet<&str> = root.keys().map(String::as_str).collect();
        if actual_root != expected_root || !is_schema_version_two(root.get("schemaVersion")) {
            return Err(invalid_config("runtime config schema is invalid"));
        }

        let telemetry = root
            .get("telemetry")
            .and_then(|v| v.as_object())
            .ok_or_else(|| {
                invalid_config("runtime config contains unknown or missing telemetry fields")
            })?;
        let mut telemetry_keys: BTreeSet<&str> = telemetry.keys().map(String::as_str).collect();
        telemetry_keys.remove("speedFreshnessSeconds");
        let expected_telemetry: BTreeSet<&str> = [
            "powerFreshnessSeconds",
            "cadenceFreshnessSeconds",
            "heartRateFreshnessSeconds",
        ]
        .into_iter()
        .collect();
        if telemetry_keys != expected_telemetry {
            return Err(invalid_config(
                "runtime config contains unknown or missing telemetry fields",
            ));
        }

        let session = require_exact_keys(
            root.get("session"),
            &["startTimeoutSeconds", "endOperationTimeoutSeconds"],
            "runtime config contains unknown or missing fields",
        )?;
        let commands = require_exact_keys(
            root.get("commands"),
            &["responseTimeoutSeconds", "rampUpdateIntervalSeconds"],
            "runtime config contains unknown or missing fields",
        )?;
        let devices = require_exact_keys(
            root.get("devices"),
            &["scanWindowSeconds"],
            "runtime config contains unknown or missing fields",
        )?;
        let diagnostics = require_exact_keys(
            root.get("diagnostics"),
            &["dashboardEnabled"],
            "runtime config contains unknown or missing fields",
        )?;
        let safety_policies = require_exact_keys(
            root.get("safetyPolicies"),
            &["enabled"],
            "runtime config contains unknown or missing fields",
        )?;

        let dashboard_enabled = diagnostics
            .get("dashboardEnabled")
            .and_then(|v| v.as_bool())
            .ok_or_else(|| {
                invalid_config("runtime config diagnostics.dashboardEnabled is invalid")
            })?;

        let enabled_arr = safety_policies
            .get("enabled")
            .and_then(|v| v.as_array())
            .ok_or_else(|| invalid_config("runtime config safetyPolicies.enabled is invalid"))?;
        let mut seen = BTreeSet::new();
        let mut enabled_safety_policies = Vec::with_capacity(enabled_arr.len());
        for entry in enabled_arr {
            let policy = entry.as_str().ok_or_else(|| {
                invalid_config("runtime config safetyPolicies.enabled is invalid")
            })?;
            if (policy != SAFETY_POLICY_DISABLE_AUTO_RETRY
                && policy != SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN)
                || !seen.insert(policy)
            {
                return Err(invalid_config(
                    "runtime config safetyPolicies.enabled is invalid",
                ));
            }
            enabled_safety_policies.push(policy.to_string());
        }

        let defaults = Self::default();
        let mut hasher = Sha256::new();
        hasher.update(raw);
        let digest = hasher.finalize();
        let mut hex = String::with_capacity(64);
        for byte in digest {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{byte:02x}");
        }

        Ok(Self {
            start_timeout_seconds: parse_positive_number(
                session,
                "session",
                "startTimeoutSeconds",
                None,
                None,
            )?,
            end_operation_timeout_seconds: parse_positive_number(
                session,
                "session",
                "endOperationTimeoutSeconds",
                Some(5.0),
                None,
            )?,
            power_freshness_seconds: parse_positive_number(
                telemetry,
                "telemetry",
                "powerFreshnessSeconds",
                None,
                None,
            )?,
            cadence_freshness_seconds: parse_positive_number(
                telemetry,
                "telemetry",
                "cadenceFreshnessSeconds",
                None,
                None,
            )?,
            heart_rate_freshness_seconds: parse_positive_number(
                telemetry,
                "telemetry",
                "heartRateFreshnessSeconds",
                None,
                None,
            )?,
            speed_freshness_seconds: parse_positive_number(
                telemetry,
                "telemetry",
                "speedFreshnessSeconds",
                None,
                Some(defaults.speed_freshness_seconds),
            )?,
            response_timeout_seconds: parse_positive_number(
                commands,
                "commands",
                "responseTimeoutSeconds",
                None,
                None,
            )?,
            ramp_update_interval_seconds: parse_positive_number(
                commands,
                "commands",
                "rampUpdateIntervalSeconds",
                None,
                None,
            )?,
            device_scan_window_seconds: parse_positive_number(
                devices,
                "devices",
                "scanWindowSeconds",
                Some(15.0),
                None,
            )?,
            dashboard_enabled,
            enabled_safety_policies,
            config_hash: format!("sha256:{hex}"),
        })
    }
}

fn invalid_config(message: &str) -> CycleKitCoreError {
    CycleKitCoreError::InvalidConfig {
        message: message.to_string(),
    }
}

/// Aligns with Python `config.py:49` (`value.get("schemaVersion") != 2`):
/// accepts JSON integer `2` or exact float `2.0`, while rejecting booleans, strings, or other numbers.
fn is_schema_version_two(value: Option<&serde_json::Value>) -> bool {
    match value {
        Some(serde_json::Value::Number(num)) => {
            num.as_u64() == Some(2) || num.as_f64() == Some(2.0)
        }
        _ => false,
    }
}

fn require_exact_keys<'a>(
    value: Option<&'a serde_json::Value>,
    expected: &[&str],
    err_msg: &str,
) -> Result<&'a serde_json::Map<String, serde_json::Value>, CycleKitCoreError> {
    let map = value
        .and_then(|v| v.as_object())
        .ok_or_else(|| invalid_config(err_msg))?;
    let expected_set: BTreeSet<&str> = expected.iter().copied().collect();
    let actual_set: BTreeSet<&str> = map.keys().map(String::as_str).collect();
    if actual_set != expected_set {
        return Err(invalid_config(err_msg));
    }
    Ok(map)
}

fn parse_positive_number(
    group: &serde_json::Map<String, serde_json::Value>,
    group_name: &str,
    key: &str,
    max_value: Option<f64>,
    default: Option<f64>,
) -> Result<f64, CycleKitCoreError> {
    let raw = match group.get(key) {
        Some(v) => v,
        None => {
            if let Some(fallback) = default {
                return Ok(fallback);
            }
            return Err(invalid_config(&format!(
                "runtime config {group_name}.{key} is invalid"
            )));
        }
    };
    let num = raw
        .as_f64()
        .ok_or_else(|| invalid_config(&format!("runtime config {group_name}.{key} is invalid")))?;
    if !num.is_finite() || num <= 0.0 || max_value.is_some_and(|max| num > max) {
        return Err(invalid_config(&format!(
            "runtime config {group_name}.{key} is invalid"
        )));
    }
    Ok(num)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn repo_config_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("config")
            .join("cyclekit-runtime.json")
    }

    #[test]
    fn loads_actual_repo_cyclekit_runtime_config_with_deterministic_hash() {
        let path = repo_config_path();
        let cfg = load_config(&path).expect("repo cyclekit-runtime.json must be valid");
        let cfg_again = RuntimeConfig::from_file(&path).expect("second read must succeed");
        assert_eq!(cfg, cfg_again);
        assert_eq!(cfg.start_timeout_seconds, 3600.0);
        assert_eq!(cfg.end_operation_timeout_seconds, 5.0);
        assert_eq!(cfg.power_freshness_seconds, 2.5);
        assert_eq!(cfg.cadence_freshness_seconds, 2.5);
        assert_eq!(cfg.heart_rate_freshness_seconds, 5.0);
        assert_eq!(cfg.speed_freshness_seconds, 2.5);
        assert_eq!(cfg.response_timeout_seconds, 2.5);
        assert_eq!(cfg.response_timeout_ms(), 2500);
        assert_eq!(cfg.ramp_update_interval_seconds, 1.0);
        assert_eq!(cfg.device_scan_window_seconds, 15.0);
        assert!(!cfg.dashboard_enabled);
        assert!(cfg.has_safety_policy(SAFETY_POLICY_DISABLE_AUTO_RETRY));
        assert!(cfg.has_safety_policy(SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN));
        assert!(cfg.config_hash.starts_with("sha256:"));
        assert_eq!(cfg.config_hash.len(), "sha256:".len() + 64);

        let health = cfg.health_summary();
        assert!(health.ready);
        assert_eq!(health.runtime_api_schema_version, 1);
        assert_eq!(health.config_schema_version, 2);
        assert_eq!(health.runtime_version, "1.0.0");
        assert_eq!(health.config_hash, cfg.config_hash);
    }

    #[test]
    fn accepts_optional_speed_freshness_and_rejects_invalid_values() {
        let with_speed = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5, "speedFreshnessSeconds": 4},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": ["disable_automatic_control_retry", "block_new_control_when_uncertain"]}
}"#;
        let cfg = RuntimeConfig::from_json_bytes(with_speed).expect("valid optional speed");
        assert_eq!(cfg.speed_freshness_seconds, 4.0);

        for bad_speed in ["null", "true", "\"2.5\"", "0", "-1"] {
            let raw = format!(
                r#"{{
  "schemaVersion": 2,
  "session": {{"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5}},
  "telemetry": {{"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5, "speedFreshnessSeconds": {bad_speed}}},
  "commands": {{"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1}},
  "devices": {{"scanWindowSeconds": 15}},
  "diagnostics": {{"dashboardEnabled": false}},
  "safetyPolicies": {{"enabled": []}}
}}"#
            );
            let err = RuntimeConfig::from_json_bytes(raw.as_bytes())
                .expect_err("invalid speedFreshnessSeconds must fail");
            assert_eq!(err.code(), "INVALID_CONFIG");
            assert!(
                err.to_string().contains("telemetry.speedFreshnessSeconds"),
                "unexpected error message: {err}"
            );
        }
    }

    #[test]
    fn rejects_unknown_keys_bad_policies_and_excessive_limits() {
        let extra_root = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 1, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 1, "cadenceFreshnessSeconds": 1, "heartRateFreshnessSeconds": 1},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": []},
  "extra": true
}"#;
        assert!(RuntimeConfig::from_json_bytes(extra_root).is_err());

        let excessive_end = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 6},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": ["disable_automatic_control_retry"]}
}"#;
        assert!(RuntimeConfig::from_json_bytes(excessive_end).is_err());

        let excessive_scan = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 16},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": []}
}"#;
        assert!(RuntimeConfig::from_json_bytes(excessive_scan).is_err());

        let duplicate_policy = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": ["disable_automatic_control_retry", "disable_automatic_control_retry"]}
}"#;
        assert!(RuntimeConfig::from_json_bytes(duplicate_policy).is_err());

        let unknown_policy = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": ["unknown_policy"]}
}"#;
        assert!(RuntimeConfig::from_json_bytes(unknown_policy).is_err());

        let non_bool_dashboard = br#"{
  "schemaVersion": 2,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": 0},
  "safetyPolicies": {"enabled": []}
}"#;
        assert!(RuntimeConfig::from_json_bytes(non_bool_dashboard).is_err());
    }

    #[test]
    fn schema_version_matches_python_int_and_float_two_only() {
        let float_two = br#"{
  "schemaVersion": 2.0,
  "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
  "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
  "commands": {"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1},
  "devices": {"scanWindowSeconds": 15},
  "diagnostics": {"dashboardEnabled": false},
  "safetyPolicies": {"enabled": ["disable_automatic_control_retry", "block_new_control_when_uncertain"]}
}"#;
        assert!(RuntimeConfig::from_json_bytes(float_two).is_ok());

        for bad_ver in ["true", "\"2\"", "1", "2.5", "null"] {
            let raw = format!(
                r#"{{
  "schemaVersion": {bad_ver},
  "session": {{"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5}},
  "telemetry": {{"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5}},
  "commands": {{"responseTimeoutSeconds": 1, "rampUpdateIntervalSeconds": 1}},
  "devices": {{"scanWindowSeconds": 15}},
  "diagnostics": {{"dashboardEnabled": false}},
  "safetyPolicies": {{"enabled": ["disable_automatic_control_retry"]}}
}}"#
            );
            assert!(
                RuntimeConfig::from_json_bytes(raw.as_bytes()).is_err(),
                "expected schemaVersion={bad_ver} to be rejected"
            );
        }
    }
}
