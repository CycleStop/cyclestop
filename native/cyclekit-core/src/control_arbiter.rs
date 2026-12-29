//! High-level session control arbitration (`WP-M1-06`).
//!
//! Extracted from `runtime/src/cyclestop_cyclekit_runtime/service.py` (`_control`,
//! `_finalize_command`, `_project_confirmed_control`, `_mark_control_ambiguous`,
//! `_priority_segment_control`, `admit_end`).
//!
//! Pure Sans-I/O state machine with zero OS / async-runtime dependencies.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::{RuntimeConfig, SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN};
use crate::domain::{
    ActivityState, CommandResult, CommandSettlement, CommandStatus, ConnectionState, ControlMode,
    DeviceState,
};
use crate::error::CycleKitCoreError;

/// Status of an idempotent `activity.end` operation (`service.py:1171-1222`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndOperationStatus {
    Pending,
    Completed,
    Failed,
}

/// Idempotent end operation record keyed by `"{session_id}:{request_id}"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndOperationRecord {
    pub id: String,
    pub request_id: Option<String>,
    pub session_id: String,
    pub status: EndOperationStatus,
    pub error_code: Option<String>,
    #[serde(skip)]
    pub result: Option<CommandResult>,
}

impl EndOperationRecord {
    pub fn to_snapshot_json(&self) -> Value {
        json!({
            "id": self.id,
            "request_id": self.request_id,
            "status": self.status,
            "error_code": self.error_code,
        })
    }
}

/// Active runtime safety/diagnostic alert projected into `runtime.active_alerts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActiveAlert {
    pub code: String,
    pub subsystem: String,
    pub message: String,
    pub blocks_control: bool,
    pub priority: u8,
    pub occurred_at: f64,
}

/// Pure session-level control arbiter enforcing:
/// - Single in-flight control command lock (`control_lock_held`);
/// - Priority segment control admission gating (`sim_priority_waiters` + `background_sim_in_flight`);
/// - Uncertain-state lockouts (`control_uncertain` / `recovery_required` / `block_new_control_when_uncertain`);
/// - Opcode quarantine (`"{generation}:{opcode}"`) after ambiguous responses;
/// - Physical resistance release tracking (`needs_physical_release`, `resistance_release_unconfirmed` alert);
/// - RAMP deduplication (`applied_control_identity`) and per-step RAMP rejection lockout (`ramp_blocked_step`);
/// - Idempotent `admit_end` tracking (`end_operations`).
#[derive(Debug, Clone)]
pub struct ControlArbiter {
    pub control_lock_held: bool,
    pub background_sim_in_flight: bool,
    pub sim_priority_waiters: u32,
    pub needs_physical_release: bool,
    pub control_epoch: u64,
    pub control_sync_revision: u64,
    pub planner_sequence: u64,
    pub unknown_operation: Option<String>,
    pub unknown_requires_reacquire: bool,
    pub applied_control_identity: Option<(u64, u64, String, i32)>,
    pub applied_parameters: Value,
    pub previous_confirmed_parameters: Value,
    pub ramp_blocked_step: Option<String>,
    pub last_ramp_update_at: Option<f64>,
    pub in_flight: Option<CommandResult>,
    pub last_command: Option<CommandResult>,
    pub last_release: Option<CommandResult>,
    pub commands_attempted: u64,
    pub commands_confirmed: u64,
    pub command_outcomes: BTreeMap<String, u64>,
    pub quarantined_opcodes: BTreeSet<String>,
    pub active_alerts: BTreeMap<String, ActiveAlert>,
    pub end_operations: BTreeMap<String, EndOperationRecord>,
    pub command_settlements: BTreeMap<String, CommandSettlement>,
}

impl Default for ControlArbiter {
    fn default() -> Self {
        let mut command_outcomes = BTreeMap::new();
        for key in ["timeout", "failure", "rejection", "suppressed"] {
            command_outcomes.insert(key.to_string(), 0);
        }
        Self {
            control_lock_held: false,
            background_sim_in_flight: false,
            sim_priority_waiters: 0,
            needs_physical_release: false,
            control_epoch: 0,
            control_sync_revision: 0,
            planner_sequence: 0,
            unknown_operation: None,
            unknown_requires_reacquire: false,
            applied_control_identity: None,
            applied_parameters: json!({}),
            previous_confirmed_parameters: json!({}),
            ramp_blocked_step: None,
            last_ramp_update_at: None,
            in_flight: None,
            last_command: None,
            last_release: None,
            commands_attempted: 0,
            commands_confirmed: 0,
            command_outcomes,
            quarantined_opcodes: BTreeSet::new(),
            active_alerts: BTreeMap::new(),
            end_operations: BTreeMap::new(),
            command_settlements: BTreeMap::new(),
        }
    }
}

impl ControlArbiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Resets per-activity tracking when a new activity is created (preserving connection-scoped
    /// control ownership & quarantine across activities).
    pub fn reset_for_new_activity(&mut self) {
        self.ramp_blocked_step = None;
        self.last_ramp_update_at = None;
        self.background_sim_in_flight = false;
        self.sim_priority_waiters = 0;
        self.end_operations.clear();
        self.command_settlements.clear();
    }

    /// Clears stale uncertainty caused solely by a prior ended activity's unconfirmed `release`
    /// so starting a brand-new activity while the trainer is connected is never permanently
    /// locked out. Mid-ride ambiguity (`recovery_required == true`) or non-release unknown
    /// operations remain strictly preserved.
    pub fn clear_prior_release_uncertainty_for_new_activity(&mut self, devices: &mut DeviceState) {
        if self.unknown_operation.as_deref() == Some("release")
            && !devices.recovery_required
            && devices.trainer_connection == ConnectionState::Connected
        {
            self.unknown_operation = None;
            self.unknown_requires_reacquire = false;
            devices.control_uncertain = false;
            if devices.applied_status == "unknown" {
                devices.applied_status = "none".to_string();
            }
            self.clear_alert("control_state_uncertain");
            self.clear_alert("resistance_release_unconfirmed");
        }
    }

    pub fn policy_blocks_control(&self, devices: &DeviceState, config: &RuntimeConfig) -> bool {
        (devices.recovery_required || devices.control_uncertain)
            && config.has_safety_policy(SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN)
    }

    pub fn is_control_blocked(&self, devices: &DeviceState, config: &RuntimeConfig) -> bool {
        (devices.control_uncertain || devices.recovery_required)
            && config.has_safety_policy(SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN)
    }

    pub fn require_control_admission(
        &self,
        activity_state: Option<ActivityState>,
    ) -> Result<(), CycleKitCoreError> {
        if activity_state == Some(ActivityState::Error) {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "activity_runtime_error".to_string(),
                message: "activity_runtime_error".to_string(),
            });
        }
        if self.control_lock_held {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is in flight; command queue is disabled"
                    .to_string(),
            });
        }
        Ok(())
    }

    pub fn opcode_for_operation(operation: &str) -> &str {
        match operation {
            "erg" => "set_target_power",
            "free_ride" | "release" => "stop_pause",
            "sim" => "set_simulation",
            "manual" => "set_resistance",
            other => other,
        }
    }

    pub fn quarantine_opcode(&mut self, devices: &mut DeviceState, opcode: &str) {
        let key = format!("{}:{opcode}", devices.connection_generation);
        if self.quarantined_opcodes.insert(key.clone()) {
            devices.quarantined_opcodes = self.quarantined_opcodes.iter().cloned().collect();
        }
    }

    pub fn is_opcode_quarantined(&self, connection_generation: u64, opcode: &str) -> bool {
        let key = format!("{connection_generation}:{opcode}");
        self.quarantined_opcodes.contains(&key)
    }

    pub fn clear_quarantine_for_new_connection(&mut self, devices: &mut DeviceState) {
        self.quarantined_opcodes.clear();
        devices.quarantined_opcodes.clear();
        self.applied_control_identity = None;
        self.unknown_operation = None;
        self.unknown_requires_reacquire = false;
    }

    /// Semantic override rules when `block_new_control_when_uncertain` is disabled
    /// (`service.py:2147-2166`).
    pub fn is_semantic_override(&mut self, operation: &str, config: &RuntimeConfig) -> bool {
        if config.has_safety_policy(SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN) {
            return false;
        }
        let Some(unknown) = self.unknown_operation.as_deref() else {
            return false;
        };
        match unknown {
            "release" => false,
            "erg" => matches!(operation, "free_ride" | "sim" | "manual"),
            "free_ride" => {
                if operation == "acquire_control" {
                    self.unknown_requires_reacquire = false;
                    return false;
                }
                !self.unknown_requires_reacquire && matches!(operation, "erg" | "sim" | "manual")
            }
            "sim" => matches!(operation, "free_ride" | "erg" | "manual"),
            "manual" => matches!(operation, "free_ride" | "erg" | "sim"),
            _ => false,
        }
    }

    pub fn next_correlation(
        &mut self,
        devices: &DeviceState,
        activity_revision: u64,
        activity_state: Option<ActivityState>,
        opcode: &str,
        step_id: Option<&str>,
        now_mono_s: f64,
    ) -> Value {
        self.planner_sequence += 1;
        json!({
            "connection_generation": devices.connection_generation,
            "control_epoch": self.control_epoch,
            "request_opcode": opcode,
            "activity_revision": activity_revision,
            "control_sync_revision": self.control_sync_revision,
            "activity_state": activity_state.map(|s| serde_json::to_value(s).unwrap_or(Value::Null)).unwrap_or(Value::Null),
            "step_id": step_id,
            "planner_sequence": self.planner_sequence,
            "planned_at": now_mono_s,
        })
    }

    /// Evaluates whether a confirmed command became stale before settlement (`service.py:1991-2007`).
    pub fn command_is_stale(
        &self,
        command: &CommandResult,
        devices: &DeviceState,
        activity_revision: u64,
        activity_state: Option<ActivityState>,
        current_step_id: Option<&str>,
        segment_turnaround_count: Option<u32>,
    ) -> bool {
        let Some(corr) = command
            .requested
            .get("correlation")
            .and_then(Value::as_object)
        else {
            return false;
        };
        let Some(state) = activity_state else {
            return false;
        };
        let mut expected_revision = corr
            .get("activity_revision")
            .and_then(Value::as_u64)
            .unwrap_or(activity_revision);
        if let Some(current_turns) = segment_turnaround_count
            && command.operation == "sim"
            && let Some(corr_turns) = corr.get("turnaround_count").and_then(Value::as_u64)
        {
            let diff = i64::from(current_turns) - (corr_turns as i64);
            expected_revision = (expected_revision as i64 + diff).max(0) as u64;
        }
        let state_str = serde_json::to_value(state)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));

        corr.get("connection_generation").and_then(Value::as_u64)
            != Some(devices.connection_generation)
            || corr.get("control_epoch").and_then(Value::as_u64) != Some(self.control_epoch)
            || expected_revision != activity_revision
            || corr.get("control_sync_revision").and_then(Value::as_u64)
                != Some(self.control_sync_revision)
            || corr.get("step_id").and_then(Value::as_str) != current_step_id
            || corr.get("activity_state").and_then(Value::as_str) != state_str.as_deref()
    }

    /// Marks control state as ambiguous after timeout, write failure, or unconfirmed release
    /// (`service.py:2122-2145`).
    pub fn mark_control_ambiguous(
        &mut self,
        devices: &mut DeviceState,
        command: &CommandResult,
        activity_state: Option<ActivityState>,
        config: &RuntimeConfig,
        now_mono_s: f64,
    ) {
        if command.operation == "release" {
            self.unknown_operation = Some("release".to_string());
            devices.control_uncertain = true;
            self.set_alert(
                "control_state_uncertain",
                "cleanup",
                "release response was not confirmed",
                false,
                now_mono_s,
            );
            return;
        }
        devices.applied_mode = None;
        devices.applied_target_watts = None;
        self.applied_parameters = json!({});
        devices.applied_status = "unknown".to_string();
        devices.applied_at = Some(now_mono_s);
        self.applied_control_identity = None;
        devices.control_uncertain = true;
        self.unknown_operation = Some(command.operation.clone());
        self.unknown_requires_reacquire =
            matches!(command.operation.as_str(), "free_ride" | "release");
        devices.recovery_required = matches!(
            activity_state,
            Some(ActivityState::Running | ActivityState::Paused)
        );
        self.set_alert(
            "control_state_uncertain",
            "control",
            "control response was not confirmed",
            config.has_safety_policy(SAFETY_POLICY_BLOCK_WHEN_UNCERTAIN),
            now_mono_s,
        );
    }

    /// Projects a confirmed control command onto `DeviceState` and updates release & alert flags
    /// (`service.py:2057-2120`).
    pub fn project_confirmed_control(
        &mut self,
        devices: &mut DeviceState,
        command: &CommandResult,
        config: &RuntimeConfig,
        now_mono_s: f64,
    ) {
        let operation = command.operation.as_str();
        if operation == "request_control" {
            devices.control_acquired = true;
            return;
        }
        let semantic_override = self.is_semantic_override(operation, config);
        let prior_release_override = matches!(operation, "erg" | "sim" | "manual")
            && self.unknown_operation.as_deref() == Some("release")
            && !devices.recovery_required;
        let clears_uncertain = semantic_override || prior_release_override;
        let preserve_uncertain = self.unknown_operation.is_some() && !clears_uncertain;

        match operation {
            "erg" => {
                let watts = command
                    .requested
                    .get("watts")
                    .and_then(Value::as_i64)
                    .map(|v| v as i32);
                devices.applied_mode = Some(ControlMode::Erg);
                devices.applied_target_watts = watts;
                self.applied_parameters = json!({});
                devices.applied_status = "confirmed".to_string();
                devices.control_acquired = true;
                devices.control_uncertain = preserve_uncertain;
                if let Some(w) = watts {
                    self.applied_control_identity = Some((
                        devices.connection_generation,
                        self.control_epoch,
                        "erg".to_string(),
                        w,
                    ));
                }
            }
            "sim" => {
                let mut params = serde_json::Map::new();
                if let Some(req_obj) = command.requested.as_object() {
                    for (k, v) in req_obj {
                        if k != "reason" && k != "correlation" {
                            params.insert(k.clone(), v.clone());
                        }
                    }
                }
                devices.applied_mode = Some(ControlMode::Sim);
                devices.applied_target_watts = None;
                self.applied_parameters = Value::Object(params);
                devices.applied_status = "confirmed".to_string();
                devices.control_acquired = true;
                devices.control_uncertain = preserve_uncertain;
            }
            "manual" => {
                devices.applied_mode = Some(ControlMode::Manual);
                devices.applied_target_watts = None;
                self.applied_parameters = json!({
                    "level": command.requested.get("level").cloned().unwrap_or(Value::Null),
                });
                devices.applied_status = "confirmed".to_string();
                devices.control_acquired = true;
                devices.control_uncertain = preserve_uncertain;
            }
            "free_ride" | "release" => {
                devices.applied_mode = if operation == "free_ride" {
                    Some(ControlMode::FreeRide)
                } else {
                    None
                };
                devices.applied_target_watts = None;
                self.applied_parameters = json!({});
                devices.applied_status = if operation == "free_ride" {
                    "confirmed"
                } else {
                    "released"
                }
                .to_string();
                devices.control_acquired = false;
                devices.control_uncertain = preserve_uncertain;

                let release_confirmed = command
                    .release_metadata
                    .as_ref()
                    .and_then(|m| m.get("confirmation"))
                    .and_then(Value::as_str)
                    == Some("confirmed");
                if release_confirmed {
                    self.needs_physical_release = false;
                    self.clear_alert("resistance_release_unconfirmed");
                } else if self.needs_physical_release {
                    self.set_alert(
                        "resistance_release_unconfirmed",
                        "cleanup",
                        "Stop confirmed, but neutral/reset release unconfirmed",
                        false,
                        now_mono_s,
                    );
                }
                self.last_release = Some(command.clone());
                self.applied_control_identity = None;
            }
            _ => {}
        }

        devices.applied_at = Some(now_mono_s);
        if operation != "release" {
            devices.previous_confirmed_mode = devices.applied_mode;
            devices.previous_confirmed_target_watts = devices.applied_target_watts;
            self.previous_confirmed_parameters = self.applied_parameters.clone();
            devices.previous_confirmed_at = devices.applied_at;
        }
        if clears_uncertain {
            devices.control_uncertain = false;
            devices.recovery_required = false;
            self.clear_alert("control_state_uncertain");
            self.clear_alert("resistance_release_unconfirmed");
            self.unknown_operation = None;
            self.unknown_requires_reacquire = false;
        }
    }

    /// Finalizes a settled `CommandResult` (`service.py:1953-1990`).
    #[allow(clippy::too_many_arguments)]
    pub fn finalize_command(
        &mut self,
        devices: &mut DeviceState,
        command: &mut CommandResult,
        activity_revision: u64,
        activity_state: Option<ActivityState>,
        current_step_id: Option<&str>,
        segment_turnaround_count: Option<u32>,
        config: &RuntimeConfig,
        now_mono_s: f64,
    ) {
        command.completed_at = Some(now_mono_s);
        if matches!(command.operation.as_str(), "erg" | "sim" | "manual")
            && (matches!(
                command.status,
                CommandStatus::Confirmed | CommandStatus::TimedOut | CommandStatus::Failed
            ) || command.protocol_result.as_deref() == Some("UNCONFIRMED"))
        {
            self.needs_physical_release = true;
        }

        match command.status {
            CommandStatus::Confirmed => {
                self.commands_confirmed += 1;
                if self.command_is_stale(
                    command,
                    devices,
                    activity_revision,
                    activity_state,
                    current_step_id,
                    segment_turnaround_count,
                ) {
                    command.error_code = Some("stale_command".to_string());
                    devices.recovery_required = true;
                    devices.control_uncertain = true;
                    if command.operation == "free_ride" {
                        devices.control_acquired = false;
                        devices.applied_mode = None;
                        devices.applied_target_watts = None;
                        devices.applied_status = "unknown".to_string();
                    }
                    self.applied_control_identity = None;
                } else {
                    self.project_confirmed_control(devices, command, config, now_mono_s);
                }
            }
            CommandStatus::TimedOut => {
                *self
                    .command_outcomes
                    .entry("timeout".to_string())
                    .or_insert(0) += 1;
                let opcode = Self::opcode_for_operation(&command.operation).to_string();
                self.quarantine_opcode(devices, &opcode);
                self.mark_control_ambiguous(devices, command, activity_state, config, now_mono_s);
            }
            CommandStatus::Failed => {
                *self
                    .command_outcomes
                    .entry("failure".to_string())
                    .or_insert(0) += 1;
                self.mark_control_ambiguous(devices, command, activity_state, config, now_mono_s);
            }
            CommandStatus::Rejected => {
                *self
                    .command_outcomes
                    .entry("rejection".to_string())
                    .or_insert(0) += 1;
            }
            CommandStatus::Unsupported | CommandStatus::Requested => {}
        }

        self.last_command = Some(command.clone());
        self.in_flight = None;
        self.control_lock_held = false;
    }

    pub fn set_alert(
        &mut self,
        code: &str,
        subsystem: &str,
        message: &str,
        blocks_control: bool,
        occurred_at: f64,
    ) {
        let priority = match code {
            "resistance_release_unconfirmed" | "control_state_uncertain" => 40,
            "trainer_disconnected" => 60,
            "activity_runtime_error" => 80,
            _ => 20,
        };
        self.active_alerts.insert(
            code.to_string(),
            ActiveAlert {
                code: code.to_string(),
                subsystem: subsystem.to_string(),
                message: message.to_string(),
                blocks_control,
                priority,
                occurred_at,
            },
        );
    }

    pub fn clear_alert(&mut self, code: &str) {
        self.active_alerts.remove(code);
    }

    pub fn alert_codes(&self) -> Vec<String> {
        self.active_alerts.keys().cloned().collect()
    }

    pub fn on_trainer_disconnect(
        &mut self,
        devices: &mut DeviceState,
        active_running_or_paused: bool,
        now_mono_s: f64,
    ) {
        devices.control_acquired = false;
        self.applied_control_identity = None;
        if active_running_or_paused {
            devices.recovery_required = true;
            self.set_alert(
                "trainer_disconnected",
                "device",
                "trainer disconnected during active workout",
                true,
                now_mono_s,
            );
        }
    }

    pub fn record_settlement(&mut self, settlement: CommandSettlement) {
        // Bound map size to prevent unbounded growth in long sessions.
        if self.command_settlements.len() >= 64
            && let Some(first_key) = self.command_settlements.keys().next().cloned()
        {
            self.command_settlements.remove(&first_key);
        }
        self.command_settlements
            .insert(settlement.request_id.clone(), settlement);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiguous_free_ride_marks_uncertain_and_preserves_previous_confirmed() {
        let config = RuntimeConfig::default();
        let mut devices = DeviceState::default();
        let mut arbiter = ControlArbiter::new();

        // Confirm initial ERG 100W
        let mut erg_cmd = CommandResult {
            id: "cmd-1".to_string(),
            operation: "erg".to_string(),
            requested: json!({"watts": 100}),
            status: CommandStatus::Confirmed,
            requested_at: 1000.0,
            completed_at: None,
            protocol_result: Some("SUCCESS".to_string()),
            error: None,
            error_code: None,
            attempted: true,
            release_metadata: None,
        };
        arbiter.finalize_command(
            &mut devices,
            &mut erg_cmd,
            1,
            Some(ActivityState::Running),
            Some("step-1"),
            None,
            &config,
            1000.1,
        );
        assert!(arbiter.needs_physical_release);
        assert_eq!(devices.applied_mode, Some(ControlMode::Erg));
        assert_eq!(devices.applied_target_watts, Some(100));
        assert_eq!(devices.previous_confirmed_target_watts, Some(100));

        // Fail free_ride -> control_uncertain + recovery_required + previous_confirmed preserved
        let mut fail_cmd = CommandResult {
            id: "cmd-2".to_string(),
            operation: "free_ride".to_string(),
            requested: json!({"reason": "user_mode"}),
            status: CommandStatus::Failed,
            requested_at: 1002.0,
            completed_at: None,
            protocol_result: None,
            error: Some("transport failed".to_string()),
            error_code: None,
            attempted: true,
            release_metadata: None,
        };
        arbiter.finalize_command(
            &mut devices,
            &mut fail_cmd,
            1,
            Some(ActivityState::Running),
            Some("step-1"),
            None,
            &config,
            1002.1,
        );
        assert!(devices.control_uncertain);
        assert!(devices.recovery_required);
        assert_eq!(devices.applied_status, "unknown");
        assert_eq!(devices.previous_confirmed_mode, Some(ControlMode::Erg));
        assert_eq!(devices.previous_confirmed_target_watts, Some(100));
        assert!(arbiter.is_control_blocked(&devices, &config));
    }
}
