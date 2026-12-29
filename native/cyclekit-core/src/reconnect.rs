//! Sans-I/O in-activity disconnect auto-reconnect & manual reconnect state machine (`#11`, `WP-M2-06`).
//!
//! Zero OS / zero async-runtime dependencies; UniFFI-safe flat types.
//!
//! Safety redlines enforced here:
//! 1. Strictly binds reconnection ONLY to the original bound `device_id` (never switches devices).
//! 2. Bounded exponential backoff (`1s -> 2s -> 4s -> 8s -> 15s`, max 5 attempts / 30s window).
//! 3. Never preempts an active user BLE scan (`scan_active == true` defers attempts to `DeferredForScan`).
//! 4. On successful trainer reconnect, ALWAYS emits `TrainerReconnectedRequiresRecovery` with
//!    `auto_erg_replay_count == 0`, `preserve_activity_and_wal == true`, and
//!    `keep_segment_tainted == true` — NEVER blindly replays stale ERG/SIM targets!
//! 5. Cancels cleanly on activity end, explicit user disconnect, or runtime shutdown.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::domain::DeviceKind;
use crate::error::CycleKitCoreError;

/// Default bounded exponential backoff schedule in milliseconds (`1s -> 2s -> 4s -> 8s -> 15s`).
pub const DEFAULT_BACKOFF_SCHEDULE_MS: &[u64] = &[1_000, 2_000, 4_000, 8_000, 15_000];
/// Default single reconnect attempt timeout (`10s`, matching `g1b` / `M2` threshold).
pub const DEFAULT_SINGLE_ATTEMPT_TIMEOUT_MS: u64 = 10_000;
/// Default total auto-reconnect window (`30s`).
pub const DEFAULT_MAX_RECONNECT_WINDOW_MS: u64 = 30_000;
/// Default maximum reconnect attempts per disconnect episode.
pub const DEFAULT_MAX_RECONNECT_ATTEMPTS: u32 = 5;

/// Configurable bounded reconnect policy (`WP-M2-06`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ReconnectPolicy {
    pub backoff_schedule_ms: Vec<u64>,
    pub single_attempt_timeout_ms: u64,
    pub max_window_ms: u64,
    pub max_attempts: u32,
}

impl Default for ReconnectPolicy {
    fn default() -> Self {
        Self {
            backoff_schedule_ms: DEFAULT_BACKOFF_SCHEDULE_MS.to_vec(),
            single_attempt_timeout_ms: DEFAULT_SINGLE_ATTEMPT_TIMEOUT_MS,
            max_window_ms: DEFAULT_MAX_RECONNECT_WINDOW_MS,
            max_attempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
        }
    }
}

impl ReconnectPolicy {
    fn delay_for_retry_index(&self, retry_index: usize) -> u64 {
        if self.backoff_schedule_ms.is_empty() {
            return 1_000;
        }
        let idx = retry_index.min(self.backoff_schedule_ms.len() - 1);
        self.backoff_schedule_ms[idx].max(1)
    }
}

/// Lifecycle phase of a per-device reconnect slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReconnectPhase {
    Idle,
    WaitingBackoff,
    DeferredForScan,
    Attempting,
    Exhausted,
    Cancelled,
}

/// Trigger source for a reconnect attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReconnectTrigger {
    Automatic,
    Manual,
}

/// Reason why reconnect orchestration was stopped/cancelled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReconnectStopReason {
    ActivityEnded,
    ExplicitDisconnect,
    Shutdown,
}

/// Side effects emitted by [`ReconnectStateMachine`] to `cyclekit-ble` / Swift / engine host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReconnectEffect {
    ScheduleRetryTimer {
        device_kind: DeviceKind,
        device_id: String,
        attempt: u32,
        delay_ms: u64,
    },
    CancelRetryTimer {
        device_kind: DeviceKind,
    },
    AttemptReconnect {
        device_kind: DeviceKind,
        device_id: String,
        attempt: u32,
        timeout_ms: u64,
        trigger: ReconnectTrigger,
    },
    /// Mandatory safety transition emitted on trainer reconnect:
    /// - Sets `recovery_required = true` & `control_uncertain = true`
    /// - Guarantees `auto_erg_replay_count == 0` (ZERO blind ERG/SIM target re-send!)
    /// - Preserves running `Activity` & FIT WAL continuity while keeping Segment `clean_effort = false`
    TrainerReconnectedRequiresRecovery {
        device_id: String,
        preserve_activity_and_wal: bool,
        keep_segment_tainted: bool,
        auto_erg_replay_count: u32,
    },
    AuxiliarySensorReconnected {
        device_kind: DeviceKind,
        device_id: String,
    },
    ReconnectExhausted {
        device_kind: DeviceKind,
        device_id: String,
        attempts: u32,
    },
}

/// Observable snapshot of a device's reconnect state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ReconnectStatusSnapshot {
    pub device_kind: DeviceKind,
    pub bound_device_id: String,
    pub phase: ReconnectPhase,
    pub attempts: u32,
    pub max_attempts: u32,
    pub next_retry_at_mono_ms: Option<u64>,
    pub scan_deferred: bool,
    pub recovery_required_on_reconnect: bool,
}

#[derive(Debug, Clone)]
struct ReconnectSlot {
    bound_device_id: String,
    phase: ReconnectPhase,
    attempts: u32,
    window_started_mono_ms: Option<u64>,
    next_retry_at_mono_ms: Option<u64>,
    pending_trigger: ReconnectTrigger,
}

impl ReconnectSlot {
    fn new(bound_device_id: String) -> Self {
        Self {
            bound_device_id,
            phase: ReconnectPhase::Idle,
            attempts: 0,
            window_started_mono_ms: None,
            next_retry_at_mono_ms: None,
            pending_trigger: ReconnectTrigger::Automatic,
        }
    }
}

/// Deterministic Sans-I/O reconnect coordinator (`#11`, `WP-M2-06`).
#[derive(Debug, Clone)]
pub struct ReconnectStateMachine {
    policy: ReconnectPolicy,
    activity_active: bool,
    scan_active: bool,
    slots: HashMap<DeviceKind, ReconnectSlot>,
}

impl Default for ReconnectStateMachine {
    fn default() -> Self {
        Self::new(ReconnectPolicy::default())
    }
}

impl ReconnectStateMachine {
    pub fn new(policy: ReconnectPolicy) -> Self {
        Self {
            policy,
            activity_active: false,
            scan_active: false,
            slots: HashMap::new(),
        }
    }

    pub fn policy(&self) -> &ReconnectPolicy {
        &self.policy
    }

    pub fn is_activity_active(&self) -> bool {
        self.activity_active
    }

    pub fn is_scan_active(&self) -> bool {
        self.scan_active
    }

    /// Binds the original connected `device_id` for `kind` so in-activity reconnects
    /// can NEVER attach to a different peripheral.
    pub fn register_bound_device(&mut self, kind: DeviceKind, device_id: impl Into<String>) {
        self.slots
            .insert(kind, ReconnectSlot::new(device_id.into()));
    }

    /// Removes the bound device and cancels any active retry timer for `kind`.
    pub fn clear_bound_device(&mut self, kind: DeviceKind) -> Vec<ReconnectEffect> {
        let had_timer = self.slots.remove(&kind).is_some_and(|s| {
            matches!(
                s.phase,
                ReconnectPhase::WaitingBackoff | ReconnectPhase::DeferredForScan
            )
        });
        if had_timer {
            vec![ReconnectEffect::CancelRetryTimer { device_kind: kind }]
        } else {
            Vec::new()
        }
    }

    /// Updates whether an activity is actively running/paused/waiting.
    ///
    /// When `active` transitions to `false`, cancels any in-progress auto-reconnect timers.
    pub fn set_activity_active(&mut self, active: bool) -> Vec<ReconnectEffect> {
        self.activity_active = active;
        if !active {
            self.cancel_all(ReconnectStopReason::ActivityEnded)
        } else {
            Vec::new()
        }
    }

    /// Updates whether a user-initiated BLE discovery scan is currently running.
    ///
    /// Reconnects NEVER preempt an active scan; when scanning ends (`active == false`),
    /// any deferred reconnect slots resume immediately.
    pub fn set_scan_active(&mut self, active: bool, now_mono_ms: u64) -> Vec<ReconnectEffect> {
        self.scan_active = active;
        if active {
            return Vec::new();
        }

        let deferred_kinds: Vec<DeviceKind> = self
            .slots
            .iter()
            .filter_map(|(&kind, slot)| {
                (slot.phase == ReconnectPhase::DeferredForScan).then_some(kind)
            })
            .collect();

        let mut effects = Vec::new();
        for kind in deferred_kinds {
            if let Some(effect) = self.dispatch_attempt_for_slot(kind, now_mono_ms) {
                effects.push(effect);
            }
        }
        effects
    }

    /// Handles an unexpected link drop for `kind` / `device_id`.
    ///
    /// Starts bounded automatic backoff ONLY if an activity is active AND `device_id` matches
    /// the original bound peripheral.
    pub fn on_unexpected_disconnect(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        now_mono_ms: u64,
    ) -> Vec<ReconnectEffect> {
        if !self.activity_active {
            return Vec::new();
        }
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Vec::new();
        };
        if slot.bound_device_id != device_id {
            return Vec::new();
        }
        if matches!(
            slot.phase,
            ReconnectPhase::WaitingBackoff
                | ReconnectPhase::DeferredForScan
                | ReconnectPhase::Attempting
        ) {
            return Vec::new();
        }
        if self.policy.max_attempts == 0 {
            slot.phase = ReconnectPhase::Exhausted;
            return vec![ReconnectEffect::ReconnectExhausted {
                device_kind: kind,
                device_id: slot.bound_device_id.clone(),
                attempts: 0,
            }];
        }

        slot.attempts = 0;
        slot.window_started_mono_ms = Some(now_mono_ms);
        slot.pending_trigger = ReconnectTrigger::Automatic;

        if self.scan_active {
            slot.phase = ReconnectPhase::DeferredForScan;
            slot.next_retry_at_mono_ms = None;
            return Vec::new();
        }

        let delay_ms = self.policy.delay_for_retry_index(0);
        slot.phase = ReconnectPhase::WaitingBackoff;
        slot.next_retry_at_mono_ms = Some(now_mono_ms.saturating_add(delay_ms));
        vec![ReconnectEffect::ScheduleRetryTimer {
            device_kind: kind,
            device_id: slot.bound_device_id.clone(),
            attempt: 1,
            delay_ms,
        }]
    }

    /// User-triggered manual reconnect (`#11`) for `kind` / `device_id`.
    ///
    /// Strictly enforces original `device_id` binding, resets backoff counters/window,
    /// defers cleanly if a user scan is active, or emits an immediate `AttemptReconnect`.
    pub fn request_manual_reconnect(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        now_mono_ms: u64,
    ) -> Result<Vec<ReconnectEffect>, CycleKitCoreError> {
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Err(CycleKitCoreError::InvalidState {
                message: format!("no bound {} device available to reconnect", kind.as_str()),
            });
        };
        if slot.bound_device_id != device_id {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "RECONNECT_DEVICE_MISMATCH".to_string(),
                message: format!(
                    "reconnect may only target original bound device '{}' (requested '{device_id}')",
                    slot.bound_device_id
                ),
            });
        }
        if slot.phase == ReconnectPhase::Attempting {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "RECONNECT_IN_PROGRESS".to_string(),
                message: format!("{} reconnect attempt is already in flight", kind.as_str()),
            });
        }

        let mut effects = Vec::new();
        if slot.phase == ReconnectPhase::WaitingBackoff {
            effects.push(ReconnectEffect::CancelRetryTimer { device_kind: kind });
        }

        slot.attempts = 0;
        slot.window_started_mono_ms = Some(now_mono_ms);
        slot.pending_trigger = ReconnectTrigger::Manual;
        slot.next_retry_at_mono_ms = None;

        if self.scan_active {
            slot.phase = ReconnectPhase::DeferredForScan;
            return Ok(effects);
        }

        if let Some(attempt_eff) = self.dispatch_attempt_for_slot(kind, now_mono_ms) {
            effects.push(attempt_eff);
        }
        Ok(effects)
    }

    /// Handles expiry of a scheduled retry backoff timer for `kind`.
    pub fn on_retry_timer_fired(
        &mut self,
        kind: DeviceKind,
        now_mono_ms: u64,
    ) -> Vec<ReconnectEffect> {
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Vec::new();
        };
        if slot.phase != ReconnectPhase::WaitingBackoff {
            return Vec::new();
        }
        if self.scan_active {
            slot.phase = ReconnectPhase::DeferredForScan;
            slot.next_retry_at_mono_ms = None;
            return Vec::new();
        }
        if let Some(effect) = self.dispatch_attempt_for_slot(kind, now_mono_ms) {
            vec![effect]
        } else {
            Vec::new()
        }
    }

    /// Records a successful reconnect for `kind` and emits the mandatory safety transition.
    ///
    /// - Rejects any stale completion when the slot is not in [`ReconnectPhase::Attempting`] (`R2-03`).
    /// - Rejects any mismatched `connected_device_id` (`RECONNECT_DEVICE_MISMATCH`).
    /// - For `DeviceKind::Trainer`, ALWAYS emits `TrainerReconnectedRequiresRecovery` with
    ///   `auto_erg_replay_count: 0`, `preserve_activity_and_wal: true`, `keep_segment_tainted: true`.
    pub fn on_attempt_succeeded(
        &mut self,
        kind: DeviceKind,
        connected_device_id: &str,
    ) -> Result<Vec<ReconnectEffect>, CycleKitCoreError> {
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Err(CycleKitCoreError::InvalidState {
                message: format!("no reconnect slot for {}", kind.as_str()),
            });
        };
        if slot.phase != ReconnectPhase::Attempting {
            return Err(CycleKitCoreError::InvalidState {
                message: format!(
                    "reconnect slot for {} is not attempting (phase={:?})",
                    kind.as_str(),
                    slot.phase
                ),
            });
        }
        if slot.bound_device_id != connected_device_id {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "RECONNECT_DEVICE_MISMATCH".to_string(),
                message: format!(
                    "reconnected device '{connected_device_id}' does not match bound device '{}'",
                    slot.bound_device_id
                ),
            });
        }
        let device_id = slot.bound_device_id.clone();
        slot.phase = ReconnectPhase::Idle;
        slot.attempts = 0;
        slot.window_started_mono_ms = None;
        slot.next_retry_at_mono_ms = None;
        slot.pending_trigger = ReconnectTrigger::Automatic;

        let effect = match kind {
            DeviceKind::Trainer => ReconnectEffect::TrainerReconnectedRequiresRecovery {
                device_id,
                preserve_activity_and_wal: true,
                keep_segment_tainted: true,
                auto_erg_replay_count: 0,
            },
            _ => ReconnectEffect::AuxiliarySensorReconnected {
                device_kind: kind,
                device_id,
            },
        };
        Ok(vec![effect])
    }

    /// Records a failed reconnect attempt and schedules the next bounded backoff retry
    /// (or transitions to `Exhausted` once `max_attempts` or `max_window_ms` is reached).
    pub fn on_attempt_failed(
        &mut self,
        kind: DeviceKind,
        now_mono_ms: u64,
    ) -> Vec<ReconnectEffect> {
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Vec::new();
        };
        if slot.phase != ReconnectPhase::Attempting {
            return Vec::new();
        }
        let elapsed_ms = slot
            .window_started_mono_ms
            .map(|start| now_mono_ms.saturating_sub(start))
            .unwrap_or(0);

        if slot.attempts >= self.policy.max_attempts || elapsed_ms >= self.policy.max_window_ms {
            slot.phase = ReconnectPhase::Exhausted;
            slot.next_retry_at_mono_ms = None;
            return vec![ReconnectEffect::ReconnectExhausted {
                device_kind: kind,
                device_id: slot.bound_device_id.clone(),
                attempts: slot.attempts,
            }];
        }

        // Subsequent retries after an initial manual attempt fall back to bounded automatic backoff.
        slot.pending_trigger = ReconnectTrigger::Automatic;
        if self.scan_active {
            slot.phase = ReconnectPhase::DeferredForScan;
            slot.next_retry_at_mono_ms = None;
            return Vec::new();
        }

        let remaining_window = self.policy.max_window_ms.saturating_sub(elapsed_ms);
        let raw_delay = self.policy.delay_for_retry_index(slot.attempts as usize);
        let delay_ms = raw_delay.min(remaining_window).max(1);
        slot.phase = ReconnectPhase::WaitingBackoff;
        slot.next_retry_at_mono_ms = Some(now_mono_ms.saturating_add(delay_ms));
        vec![ReconnectEffect::ScheduleRetryTimer {
            device_kind: kind,
            device_id: slot.bound_device_id.clone(),
            attempt: slot.attempts + 1,
            delay_ms,
        }]
    }

    /// Cancels reconnect orchestration for a single `DeviceKind` (e.g. explicit disconnect).
    pub fn cancel(
        &mut self,
        kind: DeviceKind,
        _reason: ReconnectStopReason,
    ) -> Vec<ReconnectEffect> {
        let Some(slot) = self.slots.get_mut(&kind) else {
            return Vec::new();
        };
        let had_timer = slot.phase == ReconnectPhase::WaitingBackoff;
        if slot.phase != ReconnectPhase::Idle {
            slot.phase = ReconnectPhase::Cancelled;
            slot.next_retry_at_mono_ms = None;
            slot.window_started_mono_ms = None;
        }
        if had_timer {
            vec![ReconnectEffect::CancelRetryTimer { device_kind: kind }]
        } else {
            Vec::new()
        }
    }

    /// Cancels reconnect orchestration for all devices (e.g. activity end or shutdown).
    pub fn cancel_all(&mut self, reason: ReconnectStopReason) -> Vec<ReconnectEffect> {
        let kinds: Vec<DeviceKind> = self.slots.keys().copied().collect();
        let mut effects = Vec::new();
        for kind in kinds {
            effects.extend(self.cancel(kind, reason));
        }
        effects
    }

    /// Returns an observable reconnect status projection for `kind`.
    pub fn status(&self, kind: DeviceKind) -> Option<ReconnectStatusSnapshot> {
        let slot = self.slots.get(&kind)?;
        Some(ReconnectStatusSnapshot {
            device_kind: kind,
            bound_device_id: slot.bound_device_id.clone(),
            phase: slot.phase,
            attempts: slot.attempts,
            max_attempts: self.policy.max_attempts,
            next_retry_at_mono_ms: slot.next_retry_at_mono_ms,
            scan_deferred: slot.phase == ReconnectPhase::DeferredForScan,
            recovery_required_on_reconnect: kind == DeviceKind::Trainer,
        })
    }

    fn dispatch_attempt_for_slot(
        &mut self,
        kind: DeviceKind,
        now_mono_ms: u64,
    ) -> Option<ReconnectEffect> {
        let slot = self.slots.get_mut(&kind)?;
        let elapsed_ms = slot
            .window_started_mono_ms
            .map(|start| now_mono_ms.saturating_sub(start))
            .unwrap_or(0);

        if slot.attempts >= self.policy.max_attempts || elapsed_ms > self.policy.max_window_ms {
            slot.phase = ReconnectPhase::Exhausted;
            slot.next_retry_at_mono_ms = None;
            return Some(ReconnectEffect::ReconnectExhausted {
                device_kind: kind,
                device_id: slot.bound_device_id.clone(),
                attempts: slot.attempts,
            });
        }

        slot.attempts += 1;
        slot.phase = ReconnectPhase::Attempting;
        slot.next_retry_at_mono_ms = None;
        Some(ReconnectEffect::AttemptReconnect {
            device_kind: kind,
            device_id: slot.bound_device_id.clone(),
            attempt: slot.attempts,
            timeout_ms: self.policy.single_attempt_timeout_ms,
            trigger: slot.pending_trigger,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_exponential_backoff_and_exhaustion_within_window() {
        let mut fsm = ReconnectStateMachine::new(ReconnectPolicy {
            backoff_schedule_ms: vec![1_000, 2_000, 4_000, 8_000, 15_000],
            single_attempt_timeout_ms: 10_000,
            max_window_ms: 30_000,
            max_attempts: 4,
        });
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-uuid-1");
        fsm.set_activity_active(true);

        let e0 = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-uuid-1", 10_000);
        assert_eq!(
            e0,
            vec![ReconnectEffect::ScheduleRetryTimer {
                device_kind: DeviceKind::Trainer,
                device_id: "trainer-uuid-1".to_string(),
                attempt: 1,
                delay_ms: 1_000,
            }]
        );

        let expected_delays = [2_000u64, 4_000, 8_000];
        let mut t = 11_000u64;
        for (idx, next_delay) in expected_delays.iter().enumerate() {
            let attempt_num = (idx + 1) as u32;
            let fired = fsm.on_retry_timer_fired(DeviceKind::Trainer, t);
            assert_eq!(
                fired,
                vec![ReconnectEffect::AttemptReconnect {
                    device_kind: DeviceKind::Trainer,
                    device_id: "trainer-uuid-1".to_string(),
                    attempt: attempt_num,
                    timeout_ms: 10_000,
                    trigger: ReconnectTrigger::Automatic,
                }]
            );
            t += 500;
            let failed = fsm.on_attempt_failed(DeviceKind::Trainer, t);
            assert_eq!(
                failed,
                vec![ReconnectEffect::ScheduleRetryTimer {
                    device_kind: DeviceKind::Trainer,
                    device_id: "trainer-uuid-1".to_string(),
                    attempt: attempt_num + 1,
                    delay_ms: *next_delay,
                }]
            );
            t += *next_delay;
        }

        // 4th attempt fails -> Exhausted (bounded by max_attempts = 4)
        let fired4 = fsm.on_retry_timer_fired(DeviceKind::Trainer, t);
        assert!(matches!(
            fired4[0],
            ReconnectEffect::AttemptReconnect { attempt: 4, .. }
        ));
        let exhausted = fsm.on_attempt_failed(DeviceKind::Trainer, t + 500);
        assert_eq!(
            exhausted,
            vec![ReconnectEffect::ReconnectExhausted {
                device_kind: DeviceKind::Trainer,
                device_id: "trainer-uuid-1".to_string(),
                attempts: 4,
            }]
        );
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Exhausted
        );
    }

    #[test]
    fn never_preempts_active_user_scan_and_resumes_when_scan_stops() {
        let mut fsm = ReconnectStateMachine::default();
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-1");
        fsm.set_activity_active(true);
        let _ = fsm.set_scan_active(true, 1_000);

        // Disconnect during active scan -> deferred, zero AttemptReconnect or timer emitted!
        let disc = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-1", 1_500);
        assert!(disc.is_empty());
        let st = fsm.status(DeviceKind::Trainer).unwrap();
        assert_eq!(st.phase, ReconnectPhase::DeferredForScan);
        assert!(st.scan_deferred);

        // Stopping scan immediately dispatches the deferred reconnect attempt.
        let resumed = fsm.set_scan_active(false, 2_000);
        assert_eq!(
            resumed,
            vec![ReconnectEffect::AttemptReconnect {
                device_kind: DeviceKind::Trainer,
                device_id: "trainer-1".to_string(),
                attempt: 1,
                timeout_ms: DEFAULT_SINGLE_ATTEMPT_TIMEOUT_MS,
                trigger: ReconnectTrigger::Automatic,
            }]
        );
    }

    #[test]
    fn trainer_reconnect_requires_explicit_recovery_and_never_replays_targets() {
        let mut fsm = ReconnectStateMachine::default();
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-1");
        fsm.set_activity_active(true);

        let _ = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-1", 5_000);
        let _ = fsm.on_retry_timer_fired(DeviceKind::Trainer, 6_000);
        let effects = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-1")
            .expect("original device_id succeeds");
        assert_eq!(
            effects,
            vec![ReconnectEffect::TrainerReconnectedRequiresRecovery {
                device_id: "trainer-1".to_string(),
                preserve_activity_and_wal: true,
                keep_segment_tainted: true,
                auto_erg_replay_count: 0,
            }]
        );
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Idle
        );
    }

    #[test]
    fn original_device_id_guard_and_manual_reconnect_reset_backoff() {
        let mut fsm = ReconnectStateMachine::default();
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-orig");
        fsm.set_activity_active(true);

        // Disconnect of unknown device is ignored.
        assert!(
            fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-other", 1_000)
                .is_empty()
        );

        // Manual reconnect to a different device is blocked!
        let mismatch = fsm
            .request_manual_reconnect(DeviceKind::Trainer, "trainer-other", 2_000)
            .expect_err("must reject different device_id");
        assert_eq!(mismatch.code(), "RECONNECT_DEVICE_MISMATCH");

        // Manual reconnect to original device cancels any backoff timer and attempts immediately.
        let _ = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-orig", 2_500);
        let manual = fsm
            .request_manual_reconnect(DeviceKind::Trainer, "trainer-orig", 2_800)
            .expect("manual reconnect to original device succeeds");
        assert_eq!(
            manual,
            vec![
                ReconnectEffect::CancelRetryTimer {
                    device_kind: DeviceKind::Trainer,
                },
                ReconnectEffect::AttemptReconnect {
                    device_kind: DeviceKind::Trainer,
                    device_id: "trainer-orig".to_string(),
                    attempt: 1,
                    timeout_ms: DEFAULT_SINGLE_ATTEMPT_TIMEOUT_MS,
                    trigger: ReconnectTrigger::Manual,
                },
            ]
        );

        // Succeeded callback also guards against mismatched device_id.
        let bad_ok = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-spoof")
            .expect_err("must reject spoofed device_id");
        assert_eq!(bad_ok.code(), "RECONNECT_DEVICE_MISMATCH");
    }

    #[test]
    fn cancels_cleanly_on_activity_end_explicit_disconnect_and_shutdown() {
        let mut fsm = ReconnectStateMachine::default();
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-1");
        fsm.register_bound_device(DeviceKind::HeartRate, "hr-1");
        fsm.set_activity_active(true);

        let _ = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-1", 1_000);
        let _ = fsm.on_unexpected_disconnect(DeviceKind::HeartRate, "hr-1", 1_000);

        // Explicit disconnect cancels only HR.
        let cancel_hr = fsm.cancel(
            DeviceKind::HeartRate,
            ReconnectStopReason::ExplicitDisconnect,
        );
        assert_eq!(
            cancel_hr,
            vec![ReconnectEffect::CancelRetryTimer {
                device_kind: DeviceKind::HeartRate,
            }]
        );
        assert_eq!(
            fsm.status(DeviceKind::HeartRate).unwrap().phase,
            ReconnectPhase::Cancelled
        );
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::WaitingBackoff
        );

        // Activity ending cancels remaining trainer timer.
        let end_eff = fsm.set_activity_active(false);
        assert_eq!(
            end_eff,
            vec![ReconnectEffect::CancelRetryTimer {
                device_kind: DeviceKind::Trainer,
            }]
        );
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Cancelled
        );
    }

    #[test]
    fn on_attempt_succeeded_rejects_non_attempting_phases() {
        let mut fsm = ReconnectStateMachine::new(ReconnectPolicy {
            max_attempts: 1,
            max_window_ms: 10_000,
            single_attempt_timeout_ms: 2_000,
            backoff_schedule_ms: vec![1_000],
        });
        fsm.register_bound_device(DeviceKind::Trainer, "trainer-1");
        fsm.set_activity_active(true);

        // Idle -> must reject.
        let err_idle = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-1")
            .expect_err("Idle slot must reject on_attempt_succeeded");
        assert!(matches!(err_idle, CycleKitCoreError::InvalidState { .. }));
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Idle
        );

        // WaitingBackoff -> must reject.
        let _ = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-1", 1_000);
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::WaitingBackoff
        );
        let err_backoff = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-1")
            .expect_err("WaitingBackoff slot must reject on_attempt_succeeded");
        assert!(matches!(err_backoff, CycleKitCoreError::InvalidState { .. }));
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::WaitingBackoff
        );

        // Attempting -> Cancelled (activity ended / explicit disconnect) -> must reject stale completion!
        let _ = fsm.on_retry_timer_fired(DeviceKind::Trainer, 2_000);
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Attempting
        );
        let _ = fsm.set_activity_active(false);
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Cancelled
        );
        let err_cancelled = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-1")
            .expect_err("Cancelled slot must reject stale on_attempt_succeeded");
        assert!(matches!(err_cancelled, CycleKitCoreError::InvalidState { .. }));
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Cancelled
        );

        // Exhausted -> must reject.
        fsm.set_activity_active(true);
        let _ = fsm.on_unexpected_disconnect(DeviceKind::Trainer, "trainer-1", 5_000);
        let _ = fsm.on_retry_timer_fired(DeviceKind::Trainer, 6_000);
        let _ = fsm.on_attempt_failed(DeviceKind::Trainer, 7_000);
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Exhausted
        );
        let err_exhausted = fsm
            .on_attempt_succeeded(DeviceKind::Trainer, "trainer-1")
            .expect_err("Exhausted slot must reject stale on_attempt_succeeded");
        assert!(matches!(err_exhausted, CycleKitCoreError::InvalidState { .. }));
        assert_eq!(
            fsm.status(DeviceKind::Trainer).unwrap().phase,
            ReconnectPhase::Exhausted
        );
    }
}
