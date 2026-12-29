//! Sans-I/O trainer control & safety session state machine (`P1-2` / `N-P1`, `WP-M2-01`).
//!
//! Owns all safety-critical trainer protocol orchestration inside `cyclekit-core`
//! (zero OS / zero async-runtime dependencies) so both desktop (`cyclekit-ble`)
//! and future iPadOS (`Swift CoreBluetooth` via UniFFI) share the exact same
//! ambiguous-opcode quarantine, indication matching, FE-C ACK grace window,
//! wind-resistance caching/dedup, and 3-step resistance release rules.

use std::collections::{BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::domain::{DeviceProtocol, PowerRange};
use crate::error::CycleKitCoreError;
use crate::protocols::fec::{
    self, FEC_ACK_GRACE_MS, FEC_PAGE_BASIC_RESISTANCE, FEC_PAGE_COMMAND_STATUS,
    FEC_PAGE_TARGET_POWER, FEC_PAGE_TRACK_RESISTANCE, FEC_PAGE_WIND_RESISTANCE, FEC_RX_UUID,
    FecDecodedPage, FecStreamFramer, FecWindKey,
};
use crate::protocols::ftms::{
    self, DEFAULT_FTMS_POWER_RANGE, FTMS_CONTROL_POINT_UUID, FTMS_NEUTRAL_SIM_CRR,
    FTMS_NEUTRAL_SIM_CW, FTMS_NEUTRAL_SIM_GRADE_PERCENT, FTMS_NEUTRAL_SIM_WIND_MPS,
    FTMS_RESPONSE_CODE_OPCODE, FtmsControlOpCode, FtmsControlResultCode,
};

/// Default per-step release timeout matching `ble.py:484` (`timeout=1.1`).
pub const RELEASE_STEP_TIMEOUT_MS: u64 = 1_100;

/// Default remaining shutdown budget for full 3-step release (`BEFORE_QUIT_BUDGET_MS.runtimeShutdown`).
pub const DEFAULT_RELEASE_BUDGET_MS: u64 = 3_800;

/// Minimum remaining budget required to attempt a single GATT control write during shutdown.
const MIN_STEP_BUDGET_MS: u64 = 100;

/// Timer classes requested by the Sans-I/O state machine from its host runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlTimerKind {
    CommandResponseTimeout,
    FecAckGraceWindow,
    ReleaseStepTimeout,
}

/// Terminal settlement outcome emitted back to the host for every submitted control write.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlCommandOutcome {
    /// FTMS `0x01` (Success) or confirmed FE-C response (Page `0x47` status `0` or 50ms grace window).
    Confirmed,
    /// Peripheral explicitly rejected the command (e.g., FTMS `0x05` Control Not Permitted).
    Rejected,
    /// Response timer expired after GATT write completion; opcode/page is now quarantined.
    TimedOut,
    /// Underlying GATT write failed; opcode/page is quarantined as uncertain.
    WriteFailed,
    /// Link dropped before command settled.
    Disconnected,
}

/// Side effects emitted by `TrainerControlSession` and executed by `cyclekit-ble` or iPadOS Swift.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlIoEffect {
    WriteCharacteristic {
        op_id: u64,
        device_id: String,
        char_uuid: String,
        payload: Vec<u8>,
        with_response: bool,
    },
    ScheduleTimer {
        timer_id: u64,
        delay_ms: u64,
        kind: ControlTimerKind,
    },
    CancelTimer {
        timer_id: u64,
    },
    /// Delivers the command outcome and raw protocol result code (e.g., FTMS `payload[2]` or FE-C Page `0x47` status)
    /// so higher layers can confirm or fail closed on ERG/SIM/3-step release steps.
    CommandSettled {
        op_id: u64,
        opcode_or_page: u8,
        outcome: ControlCommandOutcome,
        result_code: Option<u8>,
    },
    DisconnectDevice {
        device_id: String,
    },
}

/// Asynchronous I/O completion / indication / timer receipts fed back into `TrainerControlSession`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ControlIoEvent {
    WriteCompleted {
        op_id: u64,
        ok: bool,
        error: Option<String>,
        monotonic_ms: u64,
    },
    CharacteristicValue {
        char_uuid: String,
        payload: Vec<u8>,
        monotonic_ms: u64,
    },
    TimerFired {
        timer_id: u64,
        monotonic_ms: u64,
    },
    DeviceDisconnected {
        monotonic_ms: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReleasePhase {
    Acquire,
    Neutral,
    Stop,
    Reset,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ReleaseStepFact {
    pub phase: ReleasePhase,
    pub opcode: u8,
    pub protocol: DeviceProtocol,
    pub response_code: String,
}

/// Physical resistance release confirmation level (`devices/base.py:17-21`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum ReleaseConfirmationLevel {
    Confirmed,
    ShallowStop,
    Unconfirmed,
}

impl ReleaseConfirmationLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Confirmed => "confirmed",
            Self::ShallowStop => "shallow_stop",
            Self::Unconfirmed => "unconfirmed",
        }
    }
}

/// Terminal summary produced by the 3-step resistance release state machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ReleaseSummary {
    pub confirmation: ReleaseConfirmationLevel,
    pub steps: Vec<ReleaseStepFact>,
    pub pruned_for_budget: bool,
}

/// Trainer control capability subset consumed by `TrainerControlSession`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TrainerControlCapabilities {
    pub supports_erg: bool,
    pub supports_sim: bool,
    pub supports_manual: bool,
    pub power_range: PowerRange,
    pub minimum_resistance: Option<i16>,
}

impl Default for TrainerControlCapabilities {
    fn default() -> Self {
        Self {
            supports_erg: true,
            supports_sim: true,
            supports_manual: false,
            power_range: DEFAULT_FTMS_POWER_RANGE,
            minimum_resistance: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingControlOp {
    op_id: u64,
    timer_id: Option<u64>,
    timer_kind: Option<ControlTimerKind>,
    opcode_or_page: u8,
    write_confirmed: bool,
    is_release_step: bool,
    release_step_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PendingFecTrack {
    wind_key: FecWindKey,
    track_frame: Vec<u8>,
    is_release_step: bool,
    release_step_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PlannedReleaseStep {
    FtmsAcquire,
    FtmsNeutralSim,
    FtmsNeutralManual { level: i16 },
    FtmsNeutralUnavailable,
    FtmsStop,
    FtmsReset,
    FecNeutralSim,
    FecNeutralManual,
    FecNeutralUnavailable,
    BudgetExhausted { phase: ReleasePhase, opcode: u8 },
}

impl PlannedReleaseStep {
    fn phase(&self) -> ReleasePhase {
        match self {
            Self::FtmsAcquire => ReleasePhase::Acquire,
            Self::FtmsNeutralSim
            | Self::FtmsNeutralManual { .. }
            | Self::FtmsNeutralUnavailable
            | Self::FecNeutralSim
            | Self::FecNeutralManual
            | Self::FecNeutralUnavailable => ReleasePhase::Neutral,
            Self::FtmsStop => ReleasePhase::Stop,
            Self::FtmsReset => ReleasePhase::Reset,
            Self::BudgetExhausted { phase, .. } => *phase,
        }
    }

    fn opcode(&self) -> u8 {
        match self {
            Self::FtmsAcquire => FtmsControlOpCode::RequestControl.as_u8(),
            Self::FtmsNeutralSim => FtmsControlOpCode::SetIndoorBikeSimulationParameters.as_u8(),
            Self::FtmsNeutralManual { .. } | Self::FtmsNeutralUnavailable => {
                FtmsControlOpCode::SetTargetResistanceLevel.as_u8()
            }
            Self::FtmsStop => FtmsControlOpCode::StopOrPause.as_u8(),
            Self::FtmsReset => FtmsControlOpCode::Reset.as_u8(),
            Self::FecNeutralSim => FEC_PAGE_TRACK_RESISTANCE,
            Self::FecNeutralManual | Self::FecNeutralUnavailable => FEC_PAGE_BASIC_RESISTANCE,
            Self::BudgetExhausted { opcode, .. } => *opcode,
        }
    }
}

#[derive(Debug, Clone)]
struct ReleaseExecution {
    queue: VecDeque<PlannedReleaseStep>,
    active_step: Option<PlannedReleaseStep>,
    deadline_ms: Option<u64>,
    pruned_for_budget: bool,
}

const FTMS_RESULT_SUCCESS: u8 = 0x01;
const FTMS_RESULT_NOT_SUPPORTED: u8 = 0x02;
const FTMS_RESULT_OPERATION_FAILED: u8 = 0x04;
const FTMS_RESULT_CONTROL_NOT_PERMITTED: u8 = 0x05;

/// Sans-I/O trainer control safety coordinator matching `ble.py` + `fec.py` safety invariants:
/// - Single in-flight command per connected trainer generation;
/// - Response timeout timer starts ONLY after `WriteCompleted { ok: true }` (matching
///   Python `ble.py:_exchange` so slow GATT writes never trigger premature quarantine);
/// - Timed-out or failed writes quarantine their FTMS opcode / FE-C page in
///   `ambiguous_ftms_opcodes` / `ambiguous_fec_pages` until disconnect so a late
///   indication/Page 71 can NEVER falsely confirm a subsequent command;
/// - FE-C writes enter a 50ms `FecAckGraceWindow` after `WriteCompleted { ok: true }`
///   and auto-confirm if no unsolicited Page `0x47` rejection arrives (`ble.py:726-753`);
/// - FE-C SIM deduplicates Page `0x32` wind resistance writes via `FecWindKey`;
/// - Complete 3-step resistance release (`neutral -> stop -> reset`) with honest
///   3.8s remaining-budget step pruning (`P2-2`: pruned runs NEVER claim `Confirmed`).
#[derive(Debug, Clone)]
pub struct TrainerControlSession {
    device_id: String,
    protocol: DeviceProtocol,
    generation: u64,
    response_timeout_ms: u64,
    capabilities: TrainerControlCapabilities,
    control_acquired: bool,
    ftms_training_started: bool,
    ftms_reset_unsupported: bool,
    next_op_id: u64,
    next_timer_id: u64,
    in_flight: Option<PendingControlOp>,
    pending_fec_track: Option<PendingFecTrack>,
    fec_last_wind: Option<FecWindKey>,
    fec_framer: FecStreamFramer,
    ambiguous_ftms_opcodes: BTreeSet<u8>,
    ambiguous_fec_pages: BTreeSet<u8>,
    control_uncertain: bool,
    recovery_required: bool,
    release_steps: Vec<ReleaseStepFact>,
    release_exec: Option<ReleaseExecution>,
    last_release_summary: Option<ReleaseSummary>,
}

impl TrainerControlSession {
    pub fn new(
        device_id: String,
        protocol: DeviceProtocol,
        generation: u64,
        response_timeout_ms: u64,
    ) -> Self {
        Self {
            device_id,
            protocol,
            generation,
            response_timeout_ms: response_timeout_ms.max(1),
            capabilities: TrainerControlCapabilities::default(),
            control_acquired: false,
            ftms_training_started: false,
            ftms_reset_unsupported: false,
            next_op_id: 1,
            next_timer_id: 1,
            in_flight: None,
            pending_fec_track: None,
            fec_last_wind: None,
            fec_framer: FecStreamFramer::new(),
            ambiguous_ftms_opcodes: BTreeSet::new(),
            ambiguous_fec_pages: BTreeSet::new(),
            control_uncertain: false,
            recovery_required: false,
            release_steps: Vec::new(),
            release_exec: None,
            last_release_summary: None,
        }
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn protocol(&self) -> DeviceProtocol {
        self.protocol
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn capabilities(&self) -> &TrainerControlCapabilities {
        &self.capabilities
    }

    pub fn set_capabilities(&mut self, capabilities: TrainerControlCapabilities) {
        self.capabilities = capabilities;
    }

    pub fn is_control_acquired(&self) -> bool {
        self.control_acquired
    }

    pub fn set_control_acquired(&mut self, acquired: bool) {
        self.control_acquired = acquired;
        if !acquired {
            self.ftms_training_started = false;
        }
    }

    pub fn is_ftms_training_started(&self) -> bool {
        self.ftms_training_started
    }

    pub fn set_ftms_training_started(&mut self, started: bool) {
        self.ftms_training_started = started;
    }

    pub fn is_ftms_reset_unsupported(&self) -> bool {
        self.ftms_reset_unsupported
    }

    pub fn is_control_uncertain(&self) -> bool {
        self.control_uncertain
    }

    pub fn is_recovery_required(&self) -> bool {
        self.recovery_required
    }

    /// Explicitly places a reconnected session into uncertain + recovery-required state (`P0-5`).
    pub fn mark_reconnected_uncertain(&mut self) {
        self.control_acquired = false;
        self.ftms_training_started = false;
        self.ftms_reset_unsupported = false;
        self.control_uncertain = true;
        self.recovery_required = true;
    }

    /// Clears uncertain / recovery-required flags after an explicit user-triggered recovery succeeds.
    pub fn clear_control_uncertain(&mut self) {
        self.control_uncertain = false;
        self.recovery_required = false;
    }

    /// Aborts any in-flight command (or interrupted release) when terminal shutdown cancels an
    /// active control wait (`AUD-02`): cancels timers, quarantines the ambiguous opcode/page,
    /// sets `control_uncertain = true`, and clears `in_flight` / `release_exec` so `begin_release`
    /// can immediately issue `Stop (0x08)` without failing with `CONTROL_COMMAND_IN_FLIGHT`.
    pub fn abort_in_flight_for_shutdown(&mut self, _monotonic_ms: u64) -> Vec<ControlIoEffect> {
        let mut effects = Vec::new();
        if let Some(op) = self.in_flight.take() {
            if let Some(tid) = op.timer_id {
                effects.push(ControlIoEffect::CancelTimer { timer_id: tid });
            }
            self.quarantine(op.opcode_or_page);
            effects.push(ControlIoEffect::CommandSettled {
                op_id: op.op_id,
                opcode_or_page: op.opcode_or_page,
                outcome: ControlCommandOutcome::TimedOut,
                result_code: None,
            });
        }
        self.pending_fec_track = None;
        if let Some(exec) = self.release_exec.take() {
            self.control_uncertain = true;
            self.finalize_release(true || exec.pruned_for_budget);
        }
        effects
    }

    pub fn has_in_flight(&self) -> bool {
        self.in_flight.is_some()
    }

    pub fn is_releasing(&self) -> bool {
        self.release_exec.is_some()
    }

    pub fn is_opcode_quarantined(&self, opcode_or_page: u8) -> bool {
        match self.protocol {
            DeviceProtocol::Fec => self.ambiguous_fec_pages.contains(&opcode_or_page),
            _ => self.ambiguous_ftms_opcodes.contains(&opcode_or_page),
        }
    }

    pub fn release_steps(&self) -> &[ReleaseStepFact] {
        &self.release_steps
    }

    pub fn last_release_summary(&self) -> Option<&ReleaseSummary> {
        self.last_release_summary.as_ref()
    }

    pub fn fec_last_wind_key(&self) -> Option<FecWindKey> {
        self.fec_last_wind
    }

    pub fn clear_fec_wind_cache(&mut self) {
        self.fec_last_wind = None;
    }

    /// Evaluates the current release confirmation level using `devices/base.py:17-21`
    /// plus the honest budget-pruning guard (`P2-2`).
    pub fn release_confirmation(&self) -> ReleaseConfirmationLevel {
        if let Some(ref summary) = self.last_release_summary {
            return summary.confirmation;
        }
        evaluate_release_confirmation(&self.release_steps, false)
    }

    /// Acquires trainer control (`0x00` Request Control on FTMS; immediate local confirmation on FE-C).
    pub fn request_control(&mut self) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if self.in_flight.is_some() || self.release_exec.is_some() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is already in flight".to_string(),
            });
        }
        if self.protocol == DeviceProtocol::Fec {
            self.control_acquired = true;
            let op_id = self.alloc_op_id();
            return Ok(vec![ControlIoEffect::CommandSettled {
                op_id,
                opcode_or_page: 0,
                outcome: ControlCommandOutcome::Confirmed,
                result_code: Some(0),
            }]);
        }
        self.submit_control_write(
            FTMS_CONTROL_POINT_UUID.to_string(),
            FtmsControlOpCode::RequestControl.as_u8(),
            ftms::encode_request_control(),
            true,
        )
    }

    /// Starts or resumes FTMS training (`0x07` Start or Resume) so strict FTMS 1.0 trainers
    /// (e.g. Magene) transition out of `Stopped` state before ERG/SIM/Manual commands.
    pub fn start_or_resume(&mut self) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if self.in_flight.is_some() || self.release_exec.is_some() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is already in flight".to_string(),
            });
        }
        if self.protocol != DeviceProtocol::Ftms {
            self.ftms_training_started = true;
            let op_id = self.alloc_op_id();
            return Ok(vec![ControlIoEffect::CommandSettled {
                op_id,
                opcode_or_page: 0,
                outcome: ControlCommandOutcome::Confirmed,
                result_code: Some(0),
            }]);
        }
        self.submit_control_write(
            FTMS_CONTROL_POINT_UUID.to_string(),
            FtmsControlOpCode::StartOrResume.as_u8(),
            ftms::encode_start_or_resume(),
            true,
        )
    }

    /// Sends an ERG target power command validated against `Supported Power Range` (`ble.py:395-402`).
    pub fn set_erg(&mut self, watts: i32) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if !self.capabilities.supports_erg {
            return Err(CycleKitCoreError::Unsupported {
                code: "ERG_UNSUPPORTED".to_string(),
                message: "trainer does not advertise ERG target power support".to_string(),
            });
        }
        // Validate against Supported Power Range identically for FTMS & FE-C.
        let ftms_payload =
            ftms::encode_set_target_power_in_range(watts, &self.capabilities.power_range)?;
        match self.protocol {
            DeviceProtocol::Fec => {
                let frame = fec::encode_target_power(watts)?;
                self.submit_control_write(
                    FEC_RX_UUID.to_string(),
                    FEC_PAGE_TARGET_POWER,
                    frame,
                    true,
                )
            }
            _ => self.submit_control_write(
                FTMS_CONTROL_POINT_UUID.to_string(),
                FtmsControlOpCode::SetTargetPower.as_u8(),
                ftms_payload,
                true,
            ),
        }
    }

    /// Sends Indoor Bike Simulation Parameters (`0x11` on FTMS; Page `0x32` cached wind + Page `0x33` track on FE-C).
    pub fn set_sim(
        &mut self,
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if !self.capabilities.supports_sim {
            return Err(CycleKitCoreError::Unsupported {
                code: "SIM_UNSUPPORTED".to_string(),
                message: "Indoor Bike Simulation Parameters are not supported".to_string(),
            });
        }
        match self.protocol {
            DeviceProtocol::Fec => {
                if self.in_flight.is_some() || self.release_exec.is_some() {
                    return Err(CycleKitCoreError::ControlBlocked {
                        code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                        message: "another control command is already in flight".to_string(),
                    });
                }
                let wind_enc = fec::encode_wind_resistance(wind_mps, cw, 1.0)?;
                let track_frame = fec::encode_track_resistance(grade_percent, crr)?;
                if self.fec_last_wind != Some(wind_enc.wind_key) {
                    // Quarantine check on Page 0x32 AND Page 0x33 up front.
                    if self.is_opcode_quarantined(FEC_PAGE_WIND_RESISTANCE) {
                        return Err(quarantined_err(FEC_PAGE_WIND_RESISTANCE));
                    }
                    if self.is_opcode_quarantined(FEC_PAGE_TRACK_RESISTANCE) {
                        return Err(quarantined_err(FEC_PAGE_TRACK_RESISTANCE));
                    }
                    self.pending_fec_track = Some(PendingFecTrack {
                        wind_key: wind_enc.wind_key,
                        track_frame,
                        is_release_step: false,
                        release_step_timeout_ms: None,
                    });
                    self.submit_write_internal(
                        FEC_RX_UUID.to_string(),
                        FEC_PAGE_WIND_RESISTANCE,
                        wind_enc.frame,
                        true,
                        false,
                        None,
                    )
                } else {
                    self.submit_control_write(
                        FEC_RX_UUID.to_string(),
                        FEC_PAGE_TRACK_RESISTANCE,
                        track_frame,
                        true,
                    )
                }
            }
            _ => {
                let payload = ftms::encode_set_indoor_bike_simulation_parameters(
                    wind_mps,
                    grade_percent,
                    crr,
                    cw,
                )?;
                self.submit_control_write(
                    FTMS_CONTROL_POINT_UUID.to_string(),
                    FtmsControlOpCode::SetIndoorBikeSimulationParameters.as_u8(),
                    payload,
                    true,
                )
            }
        }
    }

    /// Sends a manual resistance level (`0x04` on FTMS; Page `0x30` on FE-C).
    pub fn set_manual(&mut self, level: i32) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if !self.capabilities.supports_manual {
            return Err(CycleKitCoreError::Unsupported {
                code: "MANUAL_UNSUPPORTED".to_string(),
                message: "manual resistance is not supported".to_string(),
            });
        }
        match self.protocol {
            DeviceProtocol::Fec => {
                let frame = fec::encode_basic_resistance(level)?;
                self.submit_control_write(
                    FEC_RX_UUID.to_string(),
                    FEC_PAGE_BASIC_RESISTANCE,
                    frame,
                    true,
                )
            }
            _ => {
                let payload = ftms::encode_set_target_resistance_level_checked(level)?;
                self.submit_control_write(
                    FTMS_CONTROL_POINT_UUID.to_string(),
                    FtmsControlOpCode::SetTargetResistanceLevel.as_u8(),
                    payload,
                    true,
                )
            }
        }
    }

    /// Initiates the 3-step resistance release state machine (`neutral -> stop -> reset`)
    /// matching `ble.py:407-523` plus `P2-2` remaining-budget step pruning.
    ///
    /// - When `remaining_budget_ms` is `Some(b)` with `b < 1_100ms`, FTMS skips `neutral` and `reset`
    ///   to prioritize `stop (0x08)` immediately and marks `pruned_for_budget = true` so the final
    ///   summary NEVER claims `Confirmed` (at best `ShallowStop` if `stop` succeeds, else `Unconfirmed`).
    /// - When `remaining_budget_ms` is `Some(b)` with `1_100ms <= b < 2_200ms`, FTMS skips `reset`
    ///   and marks `pruned_for_budget = true`.
    /// - When `remaining_budget_ms` is `None` or `>= 2_200ms` (e.g., `3_800ms`), full 3-step release runs.
    pub fn begin_release(
        &mut self,
        reacquire: bool,
        remaining_budget_ms: Option<u64>,
        monotonic_ms: u64,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if self.in_flight.is_some() || self.release_exec.is_some() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is already in flight".to_string(),
            });
        }
        self.release_steps.clear();
        self.last_release_summary = None;
        self.pending_fec_track = None;

        if !self.control_acquired && !reacquire {
            self.last_release_summary = Some(ReleaseSummary {
                confirmation: ReleaseConfirmationLevel::Unconfirmed,
                steps: Vec::new(),
                pruned_for_budget: false,
            });
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_NOT_PERMITTED".to_string(),
                message: "cannot release trainer resistance without acquired control".to_string(),
            });
        }

        let deadline_ms = remaining_budget_ms.map(|b| monotonic_ms.saturating_add(b));
        let mut queue = VecDeque::new();
        let mut pruned_for_budget = false;

        match self.protocol {
            DeviceProtocol::Fec => {
                if !self.control_acquired && reacquire {
                    // FE-C has no Request Control opcode; mark acquired and record acquire step.
                    self.control_acquired = true;
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Acquire,
                        opcode: 0,
                        protocol: DeviceProtocol::Fec,
                        response_code: "SUCCESS".to_string(),
                    });
                }
                if self.capabilities.supports_sim {
                    self.fec_last_wind = None;
                    queue.push_back(PlannedReleaseStep::FecNeutralSim);
                } else if self.capabilities.supports_manual {
                    queue.push_back(PlannedReleaseStep::FecNeutralManual);
                } else {
                    queue.push_back(PlannedReleaseStep::FecNeutralUnavailable);
                }
            }
            _ => {
                if !self.control_acquired && reacquire {
                    queue.push_back(PlannedReleaseStep::FtmsAcquire);
                }
                let budget_is_tiny =
                    remaining_budget_ms.is_some_and(|b| b <= RELEASE_STEP_TIMEOUT_MS);
                let budget_is_tight =
                    remaining_budget_ms.is_some_and(|b| b <= RELEASE_STEP_TIMEOUT_MS * 2);
                let neutral_opcode = if self.capabilities.supports_sim {
                    FtmsControlOpCode::SetIndoorBikeSimulationParameters.as_u8()
                } else {
                    FtmsControlOpCode::SetTargetResistanceLevel.as_u8()
                };

                if budget_is_tiny {
                    // Prioritize Stop (0x08) immediately when <= 1.1s remains; record pruned
                    // steps explicitly as BUDGET_EXHAUSTED and never claim Confirmed (`P1-2`).
                    pruned_for_budget = true;
                    queue.push_back(PlannedReleaseStep::BudgetExhausted {
                        phase: ReleasePhase::Neutral,
                        opcode: neutral_opcode,
                    });
                    queue.push_back(PlannedReleaseStep::FtmsStop);
                    queue.push_back(PlannedReleaseStep::BudgetExhausted {
                        phase: ReleasePhase::Reset,
                        opcode: FtmsControlOpCode::Reset.as_u8(),
                    });
                } else {
                    if self.capabilities.supports_sim {
                        queue.push_back(PlannedReleaseStep::FtmsNeutralSim);
                    } else if self.capabilities.supports_manual {
                        if let Some(min_level) = self.capabilities.minimum_resistance {
                            queue.push_back(PlannedReleaseStep::FtmsNeutralManual {
                                level: min_level,
                            });
                        } else {
                            queue.push_back(PlannedReleaseStep::FtmsNeutralUnavailable);
                        }
                    }
                    queue.push_back(PlannedReleaseStep::FtmsStop);
                    if budget_is_tight {
                        pruned_for_budget = true;
                        queue.push_back(PlannedReleaseStep::BudgetExhausted {
                            phase: ReleasePhase::Reset,
                            opcode: FtmsControlOpCode::Reset.as_u8(),
                        });
                    } else {
                        queue.push_back(PlannedReleaseStep::FtmsReset);
                    }
                }
            }
        }

        self.release_exec = Some(ReleaseExecution {
            queue,
            active_step: None,
            deadline_ms,
            pruned_for_budget,
        });

        let mut effects = Vec::new();
        self.advance_release(monotonic_ms, &mut effects);
        Ok(effects)
    }

    /// Submits a single GATT control write if neither busy nor quarantined.
    ///
    /// Note: the response timeout timer is NOT started here; it starts when
    /// `ControlIoEvent::WriteCompleted { op_id, ok: true, .. }` is delivered,
    /// matching Python `ble.py:_exchange`.
    pub fn submit_control_write(
        &mut self,
        char_uuid: String,
        opcode_or_page: u8,
        payload: Vec<u8>,
        with_response: bool,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if self.release_exec.is_some() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "resistance release sequence is already in flight".to_string(),
            });
        }
        self.submit_write_internal(
            char_uuid,
            opcode_or_page,
            payload,
            with_response,
            false,
            None,
        )
    }

    fn submit_write_internal(
        &mut self,
        char_uuid: String,
        opcode_or_page: u8,
        payload: Vec<u8>,
        with_response: bool,
        is_release_step: bool,
        release_step_timeout_ms: Option<u64>,
    ) -> Result<Vec<ControlIoEffect>, CycleKitCoreError> {
        if self.in_flight.is_some() {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_COMMAND_IN_FLIGHT".to_string(),
                message: "another control command is already in flight".to_string(),
            });
        }
        if self.is_opcode_quarantined(opcode_or_page) {
            return Err(quarantined_err(opcode_or_page));
        }

        let op_id = self.alloc_op_id();
        self.in_flight = Some(PendingControlOp {
            op_id,
            timer_id: None,
            timer_kind: None,
            opcode_or_page,
            write_confirmed: false,
            is_release_step,
            release_step_timeout_ms,
        });

        Ok(vec![ControlIoEffect::WriteCharacteristic {
            op_id,
            device_id: self.device_id.clone(),
            char_uuid,
            payload,
            with_response,
        }])
    }

    /// Advances the session from an asynchronous transport/timer receipt.
    pub fn handle_event(&mut self, event: ControlIoEvent) -> Vec<ControlIoEffect> {
        match event {
            ControlIoEvent::WriteCompleted {
                op_id,
                ok,
                monotonic_ms,
                ..
            } => {
                let Some(current) = self.in_flight.as_mut() else {
                    return Vec::new();
                };
                if current.op_id != op_id {
                    return Vec::new();
                }
                if ok {
                    let release_deadline = self.release_exec.as_ref().and_then(|e| e.deadline_ms);
                    let current = self.in_flight.as_mut().expect("checked");
                    current.write_confirmed = true;
                    let timer_id = self.next_timer_id;
                    self.next_timer_id += 1;
                    let (delay_ms, kind) = if self.protocol == DeviceProtocol::Fec {
                        let base = if current.is_release_step {
                            if let Some(deadline) = release_deadline {
                                deadline
                                    .saturating_sub(monotonic_ms)
                                    .clamp(1, FEC_ACK_GRACE_MS)
                            } else {
                                FEC_ACK_GRACE_MS
                            }
                        } else {
                            FEC_ACK_GRACE_MS
                        };
                        (base, ControlTimerKind::FecAckGraceWindow)
                    } else if current.is_release_step {
                        let base = current
                            .release_step_timeout_ms
                            .unwrap_or(RELEASE_STEP_TIMEOUT_MS);
                        // Deduct actual GATT write elapsed time from the remaining release deadline (`P1-2`).
                        let effective = if let Some(deadline) = release_deadline {
                            deadline.saturating_sub(monotonic_ms).min(base)
                        } else {
                            base
                        };
                        (effective.max(1), ControlTimerKind::ReleaseStepTimeout)
                    } else {
                        (
                            self.response_timeout_ms,
                            ControlTimerKind::CommandResponseTimeout,
                        )
                    };
                    current.timer_id = Some(timer_id);
                    current.timer_kind = Some(kind);
                    vec![ControlIoEffect::ScheduleTimer {
                        timer_id,
                        delay_ms,
                        kind,
                    }]
                } else {
                    let op = self.in_flight.take().expect("checked");
                    self.pending_fec_track = None;
                    self.quarantine(op.opcode_or_page);
                    let mut effects = Vec::with_capacity(3);
                    if let Some(tid) = op.timer_id {
                        effects.push(ControlIoEffect::CancelTimer { timer_id: tid });
                    }
                    effects.push(ControlIoEffect::CommandSettled {
                        op_id: op.op_id,
                        opcode_or_page: op.opcode_or_page,
                        outcome: ControlCommandOutcome::WriteFailed,
                        result_code: None,
                    });
                    if op.is_release_step {
                        self.on_release_op_settled(
                            ControlCommandOutcome::WriteFailed,
                            None,
                            monotonic_ms,
                            &mut effects,
                        );
                    }
                    effects
                }
            }
            ControlIoEvent::TimerFired {
                timer_id,
                monotonic_ms,
            } => {
                let Some(current) = self.in_flight.as_ref() else {
                    return Vec::new();
                };
                if current.timer_id != Some(timer_id) {
                    return Vec::new();
                }
                let op = self.in_flight.take().expect("checked");
                if op.timer_kind == Some(ControlTimerKind::FecAckGraceWindow) {
                    // FE-C GATT Write With Response succeeded and 50ms grace window elapsed
                    // without an unsolicited Page 0x47 error -> confirm (`ble.py:735-744`).
                    let mut effects = vec![ControlIoEffect::CommandSettled {
                        op_id: op.op_id,
                        opcode_or_page: op.opcode_or_page,
                        outcome: ControlCommandOutcome::Confirmed,
                        result_code: Some(0),
                    }];
                    self.on_command_confirmed_followups(&op, Some(0), monotonic_ms, &mut effects);
                    return effects;
                }

                self.pending_fec_track = None;
                let is_trailing_ftms_reset_after_neutral_and_stop = op.is_release_step
                    && self.protocol == DeviceProtocol::Ftms
                    && op.opcode_or_page == FtmsControlOpCode::Reset.as_u8()
                    && self.has_confirmed_neutral_and_stop();
                if is_trailing_ftms_reset_after_neutral_and_stop {
                    // Best-effort trailing Reset (0x01) timed out after Neutral + Stop already
                    // succeeded: remember unsupported for this connection without quarantining
                    // Stop/Neutral or poisoning control_uncertain.
                    self.ftms_reset_unsupported = true;
                } else {
                    self.quarantine(op.opcode_or_page);
                }
                let mut effects = vec![ControlIoEffect::CommandSettled {
                    op_id: op.op_id,
                    opcode_or_page: op.opcode_or_page,
                    outcome: ControlCommandOutcome::TimedOut,
                    result_code: None,
                }];
                if op.is_release_step {
                    self.on_release_op_settled(
                        ControlCommandOutcome::TimedOut,
                        None,
                        monotonic_ms,
                        &mut effects,
                    );
                }
                effects
            }
            ControlIoEvent::CharacteristicValue {
                payload,
                monotonic_ms,
                ..
            } => match self.protocol {
                DeviceProtocol::Ftms => self.handle_ftms_value(&payload, monotonic_ms),
                DeviceProtocol::Fec => self.handle_fec_value(&payload, monotonic_ms),
                _ => Vec::new(),
            },
            ControlIoEvent::DeviceDisconnected { .. } => {
                let mut effects = Vec::with_capacity(2);
                if let Some(op) = self.in_flight.take() {
                    if let Some(timer_id) = op.timer_id {
                        effects.push(ControlIoEffect::CancelTimer { timer_id });
                    }
                    effects.push(ControlIoEffect::CommandSettled {
                        op_id: op.op_id,
                        opcode_or_page: op.opcode_or_page,
                        outcome: ControlCommandOutcome::Disconnected,
                        result_code: None,
                    });
                }
                self.pending_fec_track = None;
                self.fec_last_wind = None;
                self.fec_framer.clear();
                self.control_acquired = false;
                self.ftms_training_started = false;
                self.ftms_reset_unsupported = false;
                if let Some(exec) = self.release_exec.take() {
                    if let Some(step) = exec.active_step {
                        self.release_steps.push(ReleaseStepFact {
                            phase: step.phase(),
                            opcode: step.opcode(),
                            protocol: self.protocol,
                            response_code: "DISCONNECTED".to_string(),
                        });
                    }
                    self.finalize_release(exec.pruned_for_budget);
                }
                self.ambiguous_ftms_opcodes.clear();
                self.ambiguous_fec_pages.clear();
                self.control_uncertain = true;
                effects
            }
        }
    }

    fn handle_ftms_value(&mut self, payload: &[u8], monotonic_ms: u64) -> Vec<ControlIoEffect> {
        // FTMS Control Point Response Code frame: [0x80, request_opcode, result_code]
        if payload.len() < 3 || payload[0] != FTMS_RESPONSE_CODE_OPCODE {
            return Vec::new();
        }
        let response_opcode = payload[1];
        let result_code = payload[2];
        if self.ambiguous_ftms_opcodes.contains(&response_opcode) {
            // Late response for a previously timed-out opcode MUST be ignored.
            return Vec::new();
        }
        let matches = self
            .in_flight
            .as_ref()
            .is_some_and(|cur| cur.opcode_or_page == response_opcode);
        if !matches {
            return Vec::new();
        }
        let op = self.in_flight.take().expect("checked");
        let outcome = if result_code == FTMS_RESULT_SUCCESS {
            ControlCommandOutcome::Confirmed
        } else {
            ControlCommandOutcome::Rejected
        };

        if response_opcode == FtmsControlOpCode::RequestControl.as_u8() {
            self.control_acquired = outcome == ControlCommandOutcome::Confirmed;
            if !self.control_acquired {
                self.ftms_training_started = false;
            }
        } else if response_opcode == FtmsControlOpCode::StartOrResume.as_u8() {
            if matches!(
                result_code,
                FTMS_RESULT_SUCCESS | FTMS_RESULT_NOT_SUPPORTED | FTMS_RESULT_OPERATION_FAILED
            ) {
                self.ftms_training_started = true;
            } else if result_code == FTMS_RESULT_CONTROL_NOT_PERMITTED {
                self.control_acquired = false;
                self.ftms_training_started = false;
            }
        } else if (response_opcode == FtmsControlOpCode::StopOrPause.as_u8()
            || response_opcode == FtmsControlOpCode::Reset.as_u8())
            && matches!(
                result_code,
                FTMS_RESULT_SUCCESS | FTMS_RESULT_CONTROL_NOT_PERMITTED
            )
        {
            self.control_acquired = false;
            self.ftms_training_started = false;
        }

        if op.is_release_step
            && response_opcode == FtmsControlOpCode::Reset.as_u8()
            && result_code == FTMS_RESULT_NOT_SUPPORTED
        {
            self.ftms_reset_unsupported = true;
        }

        let mut effects = Vec::with_capacity(3);
        if let Some(tid) = op.timer_id {
            effects.push(ControlIoEffect::CancelTimer { timer_id: tid });
        }
        effects.push(ControlIoEffect::CommandSettled {
            op_id: op.op_id,
            opcode_or_page: response_opcode,
            outcome,
            result_code: Some(result_code),
        });
        if op.is_release_step {
            self.on_release_op_settled(outcome, Some(result_code), monotonic_ms, &mut effects);
        }
        effects
    }

    fn handle_fec_value(&mut self, payload: &[u8], monotonic_ms: u64) -> Vec<ControlIoEffect> {
        let pages = self.fec_framer.push(payload);
        let mut effects = Vec::new();
        for page in pages {
            if page[0] != FEC_PAGE_COMMAND_STATUS {
                continue;
            }
            let Ok(FecDecodedPage::CommandStatus { status }) = fec::parse_fec_page(&page) else {
                continue;
            };
            if self.ambiguous_fec_pages.contains(&status.last_command_id) {
                // Late Page 0x47 status for a previously quarantined page MUST be ignored.
                continue;
            }
            let matches = self
                .in_flight
                .as_ref()
                .is_some_and(|cur| cur.opcode_or_page == status.last_command_id);
            if !matches {
                continue;
            }
            if status.status_code == 4 {
                // ANT+ FE-C Page 0x47 status 4 (PENDING): command is still executing;
                // keep `in_flight` alive rather than immediately settling as Rejected (`P2`).
                continue;
            }
            let op = self.in_flight.take().expect("checked");
            if let Some(tid) = op.timer_id {
                effects.push(ControlIoEffect::CancelTimer { timer_id: tid });
            }
            let outcome = if status.status_code == 0 {
                ControlCommandOutcome::Confirmed
            } else {
                ControlCommandOutcome::Rejected
            };
            effects.push(ControlIoEffect::CommandSettled {
                op_id: op.op_id,
                opcode_or_page: op.opcode_or_page,
                outcome,
                result_code: Some(status.status_code),
            });
            if outcome == ControlCommandOutcome::Confirmed {
                self.on_command_confirmed_followups(
                    &op,
                    Some(status.status_code),
                    monotonic_ms,
                    &mut effects,
                );
            } else {
                self.pending_fec_track = None;
                if op.is_release_step {
                    self.on_release_op_settled(
                        outcome,
                        Some(status.status_code),
                        monotonic_ms,
                        &mut effects,
                    );
                }
            }
        }
        effects
    }

    fn on_command_confirmed_followups(
        &mut self,
        op: &PendingControlOp,
        result_code: Option<u8>,
        monotonic_ms: u64,
        effects: &mut Vec<ControlIoEffect>,
    ) {
        if self.protocol == DeviceProtocol::Fec
            && op.opcode_or_page == FEC_PAGE_WIND_RESISTANCE
            && let Some(pending) = self.pending_fec_track.take()
        {
            self.fec_last_wind = Some(pending.wind_key);
            let mut track_timeout = pending.release_step_timeout_ms;
            if pending.is_release_step
                && let Some(deadline) = self.release_exec.as_ref().and_then(|e| e.deadline_ms)
            {
                let remaining = deadline.saturating_sub(monotonic_ms);
                if remaining < MIN_STEP_BUDGET_MS {
                    if let Some(ref mut exec) = self.release_exec {
                        exec.pruned_for_budget = true;
                        exec.active_step = None;
                        exec.queue.clear();
                    }
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Neutral,
                        opcode: FEC_PAGE_TRACK_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "BUDGET_EXHAUSTED".to_string(),
                    });
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Stop,
                        opcode: FEC_PAGE_TRACK_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "UNCONFIRMED".to_string(),
                    });
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Reset,
                        opcode: FEC_PAGE_TRACK_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "UNCONFIRMED".to_string(),
                    });
                    if let Some(exec) = self.release_exec.take() {
                        self.finalize_release(exec.pruned_for_budget);
                    }
                    return;
                }
                track_timeout = Some(remaining.min(RELEASE_STEP_TIMEOUT_MS));
            }
            match self.submit_write_internal(
                FEC_RX_UUID.to_string(),
                FEC_PAGE_TRACK_RESISTANCE,
                pending.track_frame,
                true,
                pending.is_release_step,
                track_timeout,
            ) {
                Ok(next_effects) => {
                    effects.extend(next_effects);
                    return;
                }
                Err(_) => {
                    if pending.is_release_step {
                        self.on_release_op_settled(
                            ControlCommandOutcome::Rejected,
                            None,
                            monotonic_ms,
                            effects,
                        );
                    }
                    return;
                }
            }
        }
        if op.is_release_step {
            self.on_release_op_settled(
                ControlCommandOutcome::Confirmed,
                result_code,
                monotonic_ms,
                effects,
            );
        }
    }

    fn on_release_op_settled(
        &mut self,
        outcome: ControlCommandOutcome,
        result_code: Option<u8>,
        monotonic_ms: u64,
        effects: &mut Vec<ControlIoEffect>,
    ) {
        let Some(ref mut exec) = self.release_exec else {
            return;
        };
        let Some(step) = exec.active_step.take() else {
            return;
        };
        let response_name = match outcome {
            ControlCommandOutcome::Confirmed => "SUCCESS".to_string(),
            ControlCommandOutcome::Rejected => match self.protocol {
                DeviceProtocol::Fec => result_code
                    .map(|c| fec::fec_command_status_name(c).to_string())
                    .unwrap_or_else(|| "OPERATION_FAILED".to_string()),
                _ => result_code
                    .map(|c| FtmsControlResultCode::from_u8(c).oracle_name().to_string())
                    .unwrap_or_else(|| "OPERATION_FAILED".to_string()),
            },
            ControlCommandOutcome::TimedOut => "TIMED_OUT".to_string(),
            ControlCommandOutcome::WriteFailed => "WRITE_FAILED".to_string(),
            ControlCommandOutcome::Disconnected => "DISCONNECTED".to_string(),
        };
        self.release_steps.push(ReleaseStepFact {
            phase: step.phase(),
            opcode: step.opcode(),
            protocol: self.protocol,
            response_code: response_name.clone(),
        });

        // If FTMS `Acquire` step failed, abort remaining release steps (`ble.py:500-502`).
        if matches!(step, PlannedReleaseStep::FtmsAcquire) && response_name != "SUCCESS" {
            let pruned = exec.pruned_for_budget;
            self.release_exec = None;
            self.finalize_release(pruned);
            return;
        }

        // FE-C has no separate stop/reset opcodes (`ble.py:459-468`): synthesize stop+reset
        // as SUCCESS only if neutral succeeded, otherwise UNCONFIRMED.
        if matches!(
            step,
            PlannedReleaseStep::FecNeutralSim | PlannedReleaseStep::FecNeutralManual
        ) {
            let synth = if response_name == "SUCCESS" {
                self.control_acquired = false;
                "SUCCESS"
            } else {
                "UNCONFIRMED"
            };
            let neutral_op = step.opcode();
            self.release_steps.push(ReleaseStepFact {
                phase: ReleasePhase::Stop,
                opcode: neutral_op,
                protocol: DeviceProtocol::Fec,
                response_code: synth.to_string(),
            });
            self.release_steps.push(ReleaseStepFact {
                phase: ReleasePhase::Reset,
                opcode: neutral_op,
                protocol: DeviceProtocol::Fec,
                response_code: synth.to_string(),
            });
            let pruned = exec.pruned_for_budget;
            self.release_exec = None;
            self.finalize_release(pruned);
            return;
        }

        self.advance_release(monotonic_ms, effects);
    }

    fn advance_release(&mut self, monotonic_ms: u64, effects: &mut Vec<ControlIoEffect>) {
        loop {
            let (next_step, deadline_ms) = match self.release_exec.as_mut() {
                Some(exec) => match exec.queue.pop_front() {
                    Some(step) => (step, exec.deadline_ms),
                    None => {
                        let pruned = exec.pruned_for_budget;
                        self.release_exec = None;
                        self.finalize_release(pruned);
                        return;
                    }
                },
                None => return,
            };

            if let PlannedReleaseStep::BudgetExhausted { phase, opcode } = next_step {
                self.release_steps.push(ReleaseStepFact {
                    phase,
                    opcode,
                    protocol: self.protocol,
                    response_code: "BUDGET_EXHAUSTED".to_string(),
                });
                continue;
            }

            // Check remaining shutdown budget before dispatching this step (`P2-2`, `P1-2`).
            let step_timeout_ms = if let Some(deadline) = deadline_ms {
                let remaining = deadline.saturating_sub(monotonic_ms);
                if remaining < MIN_STEP_BUDGET_MS {
                    let mut remaining_steps = Vec::new();
                    if let Some(ref mut exec) = self.release_exec {
                        exec.pruned_for_budget = true;
                        while let Some(s) = exec.queue.pop_front() {
                            remaining_steps.push(s);
                        }
                    }
                    self.release_steps.push(ReleaseStepFact {
                        phase: next_step.phase(),
                        opcode: next_step.opcode(),
                        protocol: self.protocol,
                        response_code: "BUDGET_EXHAUSTED".to_string(),
                    });
                    for skipped in remaining_steps {
                        self.release_steps.push(ReleaseStepFact {
                            phase: skipped.phase(),
                            opcode: skipped.opcode(),
                            protocol: self.protocol,
                            response_code: "BUDGET_EXHAUSTED".to_string(),
                        });
                    }
                    if let Some(exec) = self.release_exec.take() {
                        self.finalize_release(exec.pruned_for_budget);
                    }
                    return;
                }
                Some(remaining.min(RELEASE_STEP_TIMEOUT_MS))
            } else {
                Some(RELEASE_STEP_TIMEOUT_MS)
            };

            match &next_step {
                PlannedReleaseStep::FtmsNeutralUnavailable => {
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Neutral,
                        opcode: FtmsControlOpCode::SetTargetResistanceLevel.as_u8(),
                        protocol: DeviceProtocol::Ftms,
                        response_code: "UNAVAILABLE".to_string(),
                    });
                    continue;
                }
                PlannedReleaseStep::FecNeutralUnavailable => {
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Neutral,
                        opcode: FEC_PAGE_BASIC_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "UNAVAILABLE".to_string(),
                    });
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Stop,
                        opcode: FEC_PAGE_BASIC_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "UNCONFIRMED".to_string(),
                    });
                    self.release_steps.push(ReleaseStepFact {
                        phase: ReleasePhase::Reset,
                        opcode: FEC_PAGE_BASIC_RESISTANCE,
                        protocol: DeviceProtocol::Fec,
                        response_code: "UNCONFIRMED".to_string(),
                    });
                    if let Some(exec) = self.release_exec.take() {
                        self.finalize_release(exec.pruned_for_budget);
                    }
                    return;
                }
                PlannedReleaseStep::FecNeutralSim => {
                    if self.is_opcode_quarantined(FEC_PAGE_WIND_RESISTANCE)
                        || self.is_opcode_quarantined(FEC_PAGE_TRACK_RESISTANCE)
                    {
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Neutral,
                            opcode: FEC_PAGE_TRACK_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "QUARANTINED".to_string(),
                        });
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Stop,
                            opcode: FEC_PAGE_TRACK_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "UNCONFIRMED".to_string(),
                        });
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Reset,
                            opcode: FEC_PAGE_TRACK_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "UNCONFIRMED".to_string(),
                        });
                        if let Some(exec) = self.release_exec.take() {
                            self.finalize_release(exec.pruned_for_budget);
                        }
                        return;
                    }
                    let wind_enc = fec::encode_wind_resistance(0.0, 0.51, 1.0)
                        .expect("constant neutral wind is valid");
                    let track_frame = fec::encode_track_resistance(0.0, 0.004)
                        .expect("constant neutral track is valid");
                    if let Some(ref mut exec) = self.release_exec {
                        exec.active_step = Some(next_step);
                    }
                    self.pending_fec_track = Some(PendingFecTrack {
                        wind_key: wind_enc.wind_key,
                        track_frame,
                        is_release_step: true,
                        release_step_timeout_ms: step_timeout_ms,
                    });
                    if let Ok(next_effects) = self.submit_write_internal(
                        FEC_RX_UUID.to_string(),
                        FEC_PAGE_WIND_RESISTANCE,
                        wind_enc.frame,
                        true,
                        true,
                        step_timeout_ms,
                    ) {
                        effects.extend(next_effects);
                    }
                    return;
                }
                PlannedReleaseStep::FecNeutralManual => {
                    if self.is_opcode_quarantined(FEC_PAGE_BASIC_RESISTANCE) {
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Neutral,
                            opcode: FEC_PAGE_BASIC_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "QUARANTINED".to_string(),
                        });
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Stop,
                            opcode: FEC_PAGE_BASIC_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "UNCONFIRMED".to_string(),
                        });
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Reset,
                            opcode: FEC_PAGE_BASIC_RESISTANCE,
                            protocol: DeviceProtocol::Fec,
                            response_code: "UNCONFIRMED".to_string(),
                        });
                        if let Some(exec) = self.release_exec.take() {
                            self.finalize_release(exec.pruned_for_budget);
                        }
                        return;
                    }
                    let frame = fec::encode_basic_resistance(0).expect("0% resistance is valid");
                    if let Some(ref mut exec) = self.release_exec {
                        exec.active_step = Some(next_step);
                    }
                    if let Ok(next_effects) = self.submit_write_internal(
                        FEC_RX_UUID.to_string(),
                        FEC_PAGE_BASIC_RESISTANCE,
                        frame,
                        true,
                        true,
                        step_timeout_ms,
                    ) {
                        effects.extend(next_effects);
                    }
                    return;
                }
                PlannedReleaseStep::BudgetExhausted { .. } => unreachable!(),
                PlannedReleaseStep::FtmsAcquire
                | PlannedReleaseStep::FtmsNeutralSim
                | PlannedReleaseStep::FtmsNeutralManual { .. }
                | PlannedReleaseStep::FtmsStop
                | PlannedReleaseStep::FtmsReset => {
                    let opcode = next_step.opcode();
                    if matches!(next_step, PlannedReleaseStep::FtmsReset)
                        && self.ftms_reset_unsupported
                        && self.has_confirmed_neutral_and_stop()
                    {
                        self.release_steps.push(ReleaseStepFact {
                            phase: ReleasePhase::Reset,
                            opcode,
                            protocol: self.protocol,
                            response_code: "NOT_SUPPORTED".to_string(),
                        });
                        continue;
                    }
                    if self.is_opcode_quarantined(opcode) {
                        self.release_steps.push(ReleaseStepFact {
                            phase: next_step.phase(),
                            opcode,
                            protocol: self.protocol,
                            response_code: "QUARANTINED".to_string(),
                        });
                        if matches!(next_step, PlannedReleaseStep::FtmsAcquire) {
                            if let Some(exec) = self.release_exec.take() {
                                self.finalize_release(exec.pruned_for_budget);
                            }
                            return;
                        }
                        continue;
                    }
                    let payload = match &next_step {
                        PlannedReleaseStep::BudgetExhausted { .. } => unreachable!(),
                        PlannedReleaseStep::FtmsAcquire => ftms::encode_request_control(),
                        PlannedReleaseStep::FtmsNeutralSim => {
                            ftms::encode_set_indoor_bike_simulation_parameters(
                                FTMS_NEUTRAL_SIM_WIND_MPS,
                                FTMS_NEUTRAL_SIM_GRADE_PERCENT,
                                FTMS_NEUTRAL_SIM_CRR,
                                FTMS_NEUTRAL_SIM_CW,
                            )
                            .expect("constant neutral FTMS sim params are valid")
                        }
                        PlannedReleaseStep::FtmsNeutralManual { level } => {
                            ftms::encode_set_target_resistance_level(*level)
                        }
                        PlannedReleaseStep::FtmsStop => ftms::encode_stop_or_pause(false),
                        PlannedReleaseStep::FtmsReset => ftms::encode_reset(),
                        _ => unreachable!(),
                    };
                    if let Some(ref mut exec) = self.release_exec {
                        exec.active_step = Some(next_step);
                    }
                    if let Ok(next_effects) = self.submit_write_internal(
                        FTMS_CONTROL_POINT_UUID.to_string(),
                        opcode,
                        payload,
                        true,
                        true,
                        step_timeout_ms,
                    ) {
                        effects.extend(next_effects);
                    }
                    return;
                }
            }
        }
    }

    fn has_confirmed_neutral_and_stop(&self) -> bool {
        let neutral_ok = self
            .release_steps
            .iter()
            .any(|s| s.phase == ReleasePhase::Neutral && s.response_code == "SUCCESS");
        let stop_ok = self
            .release_steps
            .iter()
            .any(|s| s.phase == ReleasePhase::Stop && s.response_code == "SUCCESS");
        neutral_ok && stop_ok
    }

    fn finalize_release(&mut self, pruned_for_budget: bool) {
        let confirmation = evaluate_release_confirmation(&self.release_steps, pruned_for_budget);
        self.last_release_summary = Some(ReleaseSummary {
            confirmation,
            steps: self.release_steps.clone(),
            pruned_for_budget,
        });
    }

    fn alloc_op_id(&mut self) -> u64 {
        let id = self.next_op_id;
        self.next_op_id += 1;
        id
    }

    fn quarantine(&mut self, opcode_or_page: u8) {
        self.control_uncertain = true;
        match self.protocol {
            DeviceProtocol::Fec => {
                self.ambiguous_fec_pages.insert(opcode_or_page);
            }
            _ => {
                self.ambiguous_ftms_opcodes.insert(opcode_or_page);
            }
        }
    }
}

/// Evaluates `release_confirmation(steps)` with real-hardware FTMS compatibility
/// plus `P2-2`: if any step was pruned for budget, `Confirmed` is strictly forbidden.
///
/// - Remains strictly unsafe (`!Confirmed`) whenever `pruned_for_budget` is true, `Neutral`
///   failed/timed out/was unavailable/quarantined, or `Stop` failed (except FTMS `NOT_SUPPORTED`
///   when `Neutral` succeeded and `Reset` was compatible).
/// - Confirms (`Confirmed`) on FTMS when `Neutral == SUCCESS` and `Stop == SUCCESS` even if
///   trailing `Reset (0x01)` returned `NOT_SUPPORTED`, `CONTROL_NOT_PERMITTED` (since `Stop`
///   relinquishes FTMS control per spec), or `TIMED_OUT` (silent firmware drop).
pub fn evaluate_release_confirmation(
    steps: &[ReleaseStepFact],
    pruned_for_budget: bool,
) -> ReleaseConfirmationLevel {
    let successful: BTreeSet<ReleasePhase> = steps
        .iter()
        .filter(|s| s.response_code == "SUCCESS")
        .map(|s| s.phase)
        .collect();
    let neutral_ok = successful.contains(&ReleasePhase::Neutral);
    let stop_ok = successful.contains(&ReleasePhase::Stop);
    let reset_ok = successful.contains(&ReleasePhase::Reset);

    let is_ftms = steps.iter().any(|s| s.protocol == DeviceProtocol::Ftms);
    let stop_not_supported = is_ftms
        && steps
            .iter()
            .any(|s| s.phase == ReleasePhase::Stop && s.response_code == "NOT_SUPPORTED");
    let reset_compat_after_neutral_and_stop = is_ftms
        && neutral_ok
        && stop_ok
        && steps.iter().any(|s| {
            s.phase == ReleasePhase::Reset
                && matches!(
                    s.response_code.as_str(),
                    "SUCCESS" | "NOT_SUPPORTED" | "CONTROL_NOT_PERMITTED" | "TIMED_OUT"
                )
        });
    let reset_compat_when_stop_not_supported = is_ftms
        && neutral_ok
        && stop_not_supported
        && steps.iter().any(|s| {
            s.phase == ReleasePhase::Reset
                && matches!(
                    s.response_code.as_str(),
                    "SUCCESS" | "NOT_SUPPORTED" | "CONTROL_NOT_PERMITTED"
                )
        });

    if !pruned_for_budget
        && neutral_ok
        && ((stop_ok && (reset_ok || reset_compat_after_neutral_and_stop))
            || reset_compat_when_stop_not_supported)
    {
        ReleaseConfirmationLevel::Confirmed
    } else if stop_ok {
        ReleaseConfirmationLevel::ShallowStop
    } else {
        ReleaseConfirmationLevel::Unconfirmed
    }
}

fn quarantined_err(opcode_or_page: u8) -> CycleKitCoreError {
    CycleKitCoreError::ControlBlocked {
        code: "AMBIGUOUS_OPCODE_QUARANTINED".to_string(),
        message: format!(
            "opcode/page 0x{opcode_or_page:02x} is quarantined after a previous timeout"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocols::fec::{FEC_MSG_BROADCAST_DATA, FEC_TX_UUID, build_fec_frame_with_header};

    fn extract_write(effects: &[ControlIoEffect]) -> (u64, String, Vec<u8>) {
        effects
            .iter()
            .find_map(|e| match e {
                ControlIoEffect::WriteCharacteristic {
                    op_id,
                    char_uuid,
                    payload,
                    ..
                } => Some((*op_id, char_uuid.clone(), payload.clone())),
                _ => None,
            })
            .expect("expected WriteCharacteristic effect")
    }

    fn extract_timer(effects: &[ControlIoEffect]) -> (u64, u64, ControlTimerKind) {
        effects
            .iter()
            .find_map(|e| match e {
                ControlIoEffect::ScheduleTimer {
                    timer_id,
                    delay_ms,
                    kind,
                } => Some((*timer_id, *delay_ms, *kind)),
                _ => None,
            })
            .expect("expected ScheduleTimer effect")
    }

    fn ftms_ok_indication(opcode: u8, result: u8, mono_ms: u64) -> ControlIoEvent {
        ControlIoEvent::CharacteristicValue {
            char_uuid: FTMS_CONTROL_POINT_UUID.to_string(),
            payload: vec![0x80, opcode, result],
            monotonic_ms: mono_ms,
        }
    }

    fn fec_status_notification(last_cmd: u8, status_code: u8, mono_ms: u64) -> ControlIoEvent {
        let page = [
            FEC_PAGE_COMMAND_STATUS,
            last_cmd,
            1,
            status_code,
            0xFF,
            0xFF,
            0xFF,
            0xFF,
        ];
        let frame = build_fec_frame_with_header(&page, FEC_MSG_BROADCAST_DATA, 0x05).unwrap();
        ControlIoEvent::CharacteristicValue {
            char_uuid: FEC_TX_UUID.to_string(),
            payload: frame,
            monotonic_ms: mono_ms,
        }
    }

    #[test]
    fn response_timer_starts_after_write_completed_and_timeout_emits_settled() {
        let mut session =
            TrainerControlSession::new("trainer-1".to_string(), DeviceProtocol::Ftms, 1, 1_000);

        let submit_effects = session
            .submit_control_write("00002ad9".to_string(), 0x05, vec![0x05, 0xc8, 0x00], true)
            .expect("submit ERG write");
        assert_eq!(submit_effects.len(), 1);
        let (op_id, _, _) = extract_write(&submit_effects);

        let write_effects = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id,
            ok: true,
            error: None,
            monotonic_ms: 1_250,
        });
        assert_eq!(write_effects.len(), 1);
        let (timer_id, delay_ms, kind) = extract_timer(&write_effects);
        assert_eq!(delay_ms, 1_000);
        assert_eq!(kind, ControlTimerKind::CommandResponseTimeout);

        let timeout_effects = session.handle_event(ControlIoEvent::TimerFired {
            timer_id,
            monotonic_ms: 2_250,
        });
        assert_eq!(
            timeout_effects,
            vec![ControlIoEffect::CommandSettled {
                op_id,
                opcode_or_page: 0x05,
                outcome: ControlCommandOutcome::TimedOut,
                result_code: None,
            }]
        );
        assert!(session.is_control_uncertain());
        assert!(session.is_opcode_quarantined(0x05));
        assert!(!session.has_in_flight());

        let err = session
            .submit_control_write("00002ad9".to_string(), 0x05, vec![0x05, 0x96, 0x00], true)
            .expect_err("quarantined opcode must be blocked");
        assert_eq!(err.code(), "AMBIGUOUS_OPCODE_QUARANTINED");

        let late = session.handle_event(ftms_ok_indication(0x05, 0x01, 2_500));
        assert!(late.is_empty());
        assert!(session.is_opcode_quarantined(0x05));

        let _ = session.handle_event(ControlIoEvent::DeviceDisconnected {
            monotonic_ms: 3_000,
        });
        assert!(!session.is_opcode_quarantined(0x05));
    }

    #[test]
    fn ftms_indication_propagates_success_and_rejection_result_codes() {
        let mut session =
            TrainerControlSession::new("trainer-1".to_string(), DeviceProtocol::Ftms, 1, 1_000);

        let submit = session.request_control().expect("submit Request Control");
        let (op1, _, _) = extract_write(&submit);
        let (timer1, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op1,
            ok: true,
            error: None,
            monotonic_ms: 1_010,
        }));

        let confirmed = session.handle_event(ftms_ok_indication(0x00, 0x01, 1_120));
        assert_eq!(
            confirmed,
            vec![
                ControlIoEffect::CancelTimer { timer_id: timer1 },
                ControlIoEffect::CommandSettled {
                    op_id: op1,
                    opcode_or_page: 0x00,
                    outcome: ControlCommandOutcome::Confirmed,
                    result_code: Some(0x01),
                },
            ]
        );
        assert!(session.is_control_acquired());
        assert!(!session.is_control_uncertain());

        let submit2 = session
            .submit_control_write(
                FTMS_CONTROL_POINT_UUID.to_string(),
                0x08,
                vec![0x08, 0x01],
                true,
            )
            .expect("submit Stop");
        let (op2, _, _) = extract_write(&submit2);
        let rejected = session.handle_event(ftms_ok_indication(0x08, 0x04, 1_200));
        assert_eq!(
            rejected,
            vec![ControlIoEffect::CommandSettled {
                op_id: op2,
                opcode_or_page: 0x08,
                outcome: ControlCommandOutcome::Rejected,
                result_code: Some(0x04),
            }]
        );
    }

    #[test]
    fn ftms_full_three_step_release_confirms_neutral_stop_and_reset() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_control_acquired(true);

        let step1 = session
            .begin_release(false, Some(DEFAULT_RELEASE_BUDGET_MS), 10_000)
            .expect("begin 3-step release");
        let (op1, _, payload1) = extract_write(&step1);
        assert_eq!(payload1[0], 0x11, "step 1 must be Neutral SIM (0x11)");

        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op1,
            ok: true,
            error: None,
            monotonic_ms: 10_050,
        });
        let after_neutral = session.handle_event(ftms_ok_indication(0x11, 0x01, 10_120));
        let (op2, _, payload2) = extract_write(&after_neutral);
        assert_eq!(
            payload2,
            vec![0x08, 0x01],
            "step 2 must be Stop (0x08 0x01)"
        );

        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op2,
            ok: true,
            error: None,
            monotonic_ms: 10_180,
        });
        let after_stop = session.handle_event(ftms_ok_indication(0x08, 0x01, 10_250));
        let (op3, _, payload3) = extract_write(&after_stop);
        assert_eq!(payload3, vec![0x01], "step 3 must be Reset (0x01)");
        assert!(!session.is_control_acquired());

        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op3,
            ok: true,
            error: None,
            monotonic_ms: 10_300,
        });
        let _ = session.handle_event(ftms_ok_indication(0x01, 0x01, 10_360));

        assert!(!session.is_releasing());
        let summary = session.last_release_summary().expect("release summary");
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::Confirmed);
        assert!(!summary.pruned_for_budget);
        assert_eq!(summary.steps.len(), 3);
        assert_eq!(summary.steps[0].phase, ReleasePhase::Neutral);
        assert_eq!(summary.steps[1].phase, ReleasePhase::Stop);
        assert_eq!(summary.steps[2].phase, ReleasePhase::Reset);
    }

    #[test]
    fn ftms_shallow_stop_when_neutral_and_reset_rejected() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_control_acquired(true);

        let step1 = session.begin_release(false, Some(3_800), 1_000).unwrap();
        let (op1, _, _) = extract_write(&step1);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op1,
            ok: true,
            error: None,
            monotonic_ms: 1_020,
        });
        // Neutral returns NOT_SUPPORTED (0x02) -> advances to Stop
        let step2 = session.handle_event(ftms_ok_indication(0x11, 0x02, 1_050));
        let (op2, _, payload2) = extract_write(&step2);
        assert_eq!(payload2, vec![0x08, 0x01]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op2,
            ok: true,
            error: None,
            monotonic_ms: 1_070,
        });
        // Stop succeeds (0x01) -> advances to Reset
        let step3 = session.handle_event(ftms_ok_indication(0x08, 0x01, 1_100));
        let (op3, _, payload3) = extract_write(&step3);
        assert_eq!(payload3, vec![0x01]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op3,
            ok: true,
            error: None,
            monotonic_ms: 1_120,
        });
        // Reset returns NOT_SUPPORTED (0x02)
        let _ = session.handle_event(ftms_ok_indication(0x01, 0x02, 1_150));

        let summary = session.last_release_summary().expect("release summary");
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::ShallowStop);
        assert_eq!(summary.steps[0].response_code, "NOT_SUPPORTED");
        assert_eq!(summary.steps[1].response_code, "SUCCESS");
        assert_eq!(summary.steps[2].response_code, "NOT_SUPPORTED");
    }

    #[test]
    fn ftms_tight_budget_prunes_to_stop_and_never_claims_confirmed() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_control_acquired(true);

        // < 1.1s remaining budget: prioritize Stop (0x08) immediately and forbid Confirmed!
        let step = session
            .begin_release(false, Some(800), 5_000)
            .expect("tight budget release");
        let (op1, _, payload1) = extract_write(&step);
        assert_eq!(
            payload1,
            vec![0x08, 0x01],
            "budget < 1.1s must prioritize Stop (0x08)"
        );

        let w = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op1,
            ok: true,
            error: None,
            monotonic_ms: 5_050,
        });
        let (_, delay_ms, kind) = extract_timer(&w);
        assert_eq!(kind, ControlTimerKind::ReleaseStepTimeout);
        assert!(delay_ms <= 800);

        let _ = session.handle_event(ftms_ok_indication(0x08, 0x01, 5_100));
        let summary = session.last_release_summary().expect("summary");
        assert!(summary.pruned_for_budget);
        assert_eq!(
            summary.confirmation,
            ReleaseConfirmationLevel::ShallowStop,
            "pruned release MUST NEVER report Confirmed"
        );
    }

    #[test]
    fn ftms_release_skips_quarantined_opcode_and_reacquires_when_requested() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        // Simulate earlier SIM (0x11) timeout -> quarantined & control lost
        let sim_eff = session.set_sim(0.0, 4.0, 0.004, 0.51).unwrap();
        let (sim_op, _, _) = extract_write(&sim_eff);
        let (sim_t, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: sim_op,
            ok: true,
            error: None,
            monotonic_ms: 100,
        }));
        let _ = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: sim_t,
            monotonic_ms: 1_100,
        });
        assert!(session.is_opcode_quarantined(0x11));

        // Begin release with reacquire=true -> Acquire (0x00) -> Neutral (0x11 QUARANTINED skipped!) -> Stop (0x08) -> Reset (0x01)
        let acq = session.begin_release(true, Some(3_800), 2_000).unwrap();
        let (op_acq, _, payload_acq) = extract_write(&acq);
        assert_eq!(payload_acq, vec![0x00]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_acq,
            ok: true,
            error: None,
            monotonic_ms: 2_020,
        });
        let next = session.handle_event(ftms_ok_indication(0x00, 0x01, 2_050));
        // Neutral (0x11) was quarantined so Stop (0x08) is dispatched immediately!
        let (op_stop, _, payload_stop) = extract_write(&next);
        assert_eq!(payload_stop, vec![0x08, 0x01]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_stop,
            ok: true,
            error: None,
            monotonic_ms: 2_070,
        });
        let next2 = session.handle_event(ftms_ok_indication(0x08, 0x01, 2_100));
        let (op_reset, _, payload_reset) = extract_write(&next2);
        assert_eq!(payload_reset, vec![0x01]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_reset,
            ok: true,
            error: None,
            monotonic_ms: 2_120,
        });
        let _ = session.handle_event(ftms_ok_indication(0x01, 0x01, 2_150));

        let summary = session.last_release_summary().expect("summary");
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::ShallowStop);
        assert_eq!(summary.steps[0].phase, ReleasePhase::Acquire);
        assert_eq!(summary.steps[1].phase, ReleasePhase::Neutral);
        assert_eq!(summary.steps[1].response_code, "QUARANTINED");
        assert_eq!(summary.steps[2].phase, ReleasePhase::Stop);
        assert_eq!(summary.steps[3].phase, ReleasePhase::Reset);
    }

    #[test]
    fn fec_ack_grace_window_wind_dedup_quarantine_and_release_match_ble_py() {
        let mut session =
            TrainerControlSession::new("trainer-fec".to_string(), DeviceProtocol::Fec, 1, 1_000);
        session.set_capabilities(TrainerControlCapabilities {
            supports_erg: true,
            supports_sim: true,
            supports_manual: true,
            power_range: DEFAULT_FTMS_POWER_RANGE,
            minimum_resistance: Some(0),
        });

        // 1. FE-C request_control confirms immediately with no GATT write.
        let acq = session.request_control().unwrap();
        assert!(matches!(
            acq[0],
            ControlIoEffect::CommandSettled {
                outcome: ControlCommandOutcome::Confirmed,
                ..
            }
        ));
        assert!(session.is_control_acquired());

        // 2. First set_sim sends Page 0x32 (wind) -> 50ms grace window -> auto-confirms & chains Page 0x33 (track)!
        let sim1 = session.set_sim(0.0, 5.0, 0.004, 0.51).unwrap();
        let (op_wind, uuid_w, frame_w) = extract_write(&sim1);
        assert_eq!(uuid_w, FEC_RX_UUID);
        assert_eq!(frame_w[4], FEC_PAGE_WIND_RESISTANCE);

        let w_timer = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_wind,
            ok: true,
            error: None,
            monotonic_ms: 100,
        });
        let (tid_w, delay_w, kind_w) = extract_timer(&w_timer);
        assert_eq!(delay_w, FEC_ACK_GRACE_MS);
        assert_eq!(kind_w, ControlTimerKind::FecAckGraceWindow);

        let chained = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid_w,
            monotonic_ms: 150,
        });
        assert!(session.fec_last_wind_key().is_some());
        let (op_track, _, frame_t) = extract_write(&chained);
        assert_eq!(frame_t[4], FEC_PAGE_TRACK_RESISTANCE);

        let t_timer = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_track,
            ok: true,
            error: None,
            monotonic_ms: 160,
        });
        let (tid_t, _, _) = extract_timer(&t_timer);
        // Explicit Page 0x47 SUCCESS cancels grace timer immediately.
        let ack_t =
            session.handle_event(fec_status_notification(FEC_PAGE_TRACK_RESISTANCE, 0, 175));
        assert!(ack_t.contains(&ControlIoEffect::CancelTimer { timer_id: tid_t }));
        assert!(ack_t.iter().any(|e| matches!(
            e,
            ControlIoEffect::CommandSettled {
                opcode_or_page: FEC_PAGE_TRACK_RESISTANCE,
                outcome: ControlCommandOutcome::Confirmed,
                ..
            }
        )));

        // 3. Second set_sim with SAME wind/cw skips Page 0x32 and sends Page 0x33 directly!
        let sim2 = session.set_sim(0.0, 7.5, 0.004, 0.51).unwrap();
        let (op_t2, _, frame_t2) = extract_write(&sim2);
        assert_eq!(
            frame_t2[4], FEC_PAGE_TRACK_RESISTANCE,
            "unchanged wind/cw must deduplicate Page 0x32"
        );
        let t2_timer = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_t2,
            ok: true,
            error: None,
            monotonic_ms: 300,
        });
        let (tid_t2, _, _) = extract_timer(&t2_timer);
        let _ = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid_t2,
            monotonic_ms: 350,
        });

        // 4. ERG write failure quarantines Page 0x31 and ignores late Page 0x47.
        let erg = session.set_erg(200).unwrap();
        let (op_erg, _, frame_erg) = extract_write(&erg);
        assert_eq!(frame_erg[4], FEC_PAGE_TARGET_POWER);
        let fail_eff = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_erg,
            ok: false,
            error: Some("gatt write error".to_string()),
            monotonic_ms: 400,
        });
        assert!(matches!(
            fail_eff[0],
            ControlIoEffect::CommandSettled {
                outcome: ControlCommandOutcome::WriteFailed,
                ..
            }
        ));
        assert!(session.is_opcode_quarantined(FEC_PAGE_TARGET_POWER));
        assert_eq!(
            session.set_erg(180).unwrap_err().code(),
            "AMBIGUOUS_OPCODE_QUARANTINED"
        );
        assert!(
            session
                .handle_event(fec_status_notification(FEC_PAGE_TARGET_POWER, 0, 420))
                .is_empty()
        );

        // 5. FE-C Release clears wind cache, sends Page 0x32 + Page 0x33 neutral, and confirms stop+reset!
        let rel = session.begin_release(false, Some(3_800), 1_000).unwrap();
        let (rel_w, _, rel_wf) = extract_write(&rel);
        assert_eq!(rel_wf[4], FEC_PAGE_WIND_RESISTANCE);
        let (tid_rw, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: rel_w,
            ok: true,
            error: None,
            monotonic_ms: 1_020,
        }));
        let rel_chain = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid_rw,
            monotonic_ms: 1_070,
        });
        let (rel_t, _, rel_tf) = extract_write(&rel_chain);
        assert_eq!(rel_tf[4], FEC_PAGE_TRACK_RESISTANCE);
        let (tid_rt, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: rel_t,
            ok: true,
            error: None,
            monotonic_ms: 1_090,
        }));
        let _ = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid_rt,
            monotonic_ms: 1_140,
        });

        let summary = session
            .last_release_summary()
            .expect("FE-C release summary");
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::Confirmed);
        assert!(!session.is_control_acquired());
        assert_eq!(summary.steps.len(), 3);
    }

    #[test]
    fn erg_validates_power_range_before_emitting_write() {
        let mut session =
            TrainerControlSession::new("trainer-1".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_capabilities(TrainerControlCapabilities {
            supports_erg: true,
            supports_sim: true,
            supports_manual: false,
            power_range: PowerRange {
                minimum: 50.0,
                maximum: 1000.0,
                increment: 5.0,
            },
            minimum_resistance: None,
        });
        assert!(session.set_erg(45).is_err());
        assert!(session.set_erg(103).is_err());
        assert!(session.set_erg(105).is_ok());
    }

    #[test]
    fn release_budget_1100_skips_neutral_deducts_write_elapsed_and_records_budget_exhausted() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_control_acquired(true);

        // Exactly 1100ms remaining budget MUST skip Neutral so Stop (0x08) is never starved (`P1-2`).
        let eff = session.begin_release(false, Some(1_100), 10_000).unwrap();
        let (op_stop, _, payload_stop) = extract_write(&eff);
        assert_eq!(payload_stop, vec![0x08, 0x01]);

        // GATT write took 450ms (10_000 -> 10_450): timer delay MUST deduct write elapsed (650ms, not 1100ms).
        let timer_eff = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_stop,
            ok: true,
            error: None,
            monotonic_ms: 10_450,
        });
        let (_, delay_ms, kind) = extract_timer(&timer_eff);
        assert_eq!(kind, ControlTimerKind::ReleaseStepTimeout);
        assert_eq!(delay_ms, 650);

        let _ = session.handle_event(ftms_ok_indication(0x08, 0x01, 10_500));
        let summary = session.last_release_summary().expect("release summary");
        assert!(summary.pruned_for_budget);
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::ShallowStop);
        assert_eq!(summary.steps.len(), 3);
        assert_eq!(summary.steps[0].phase, ReleasePhase::Neutral);
        assert_eq!(summary.steps[0].response_code, "BUDGET_EXHAUSTED");
        assert_eq!(summary.steps[1].phase, ReleasePhase::Stop);
        assert_eq!(summary.steps[1].response_code, "SUCCESS");
        assert_eq!(summary.steps[2].phase, ReleasePhase::Reset);
        assert_eq!(summary.steps[2].response_code, "BUDGET_EXHAUSTED");
    }

    #[test]
    fn fec_pending_status_stays_in_flight_and_manual_release_uses_basic_resistance_opcode() {
        let mut session =
            TrainerControlSession::new("trainer-fec".to_string(), DeviceProtocol::Fec, 1, 1_000);
        session.set_capabilities(TrainerControlCapabilities {
            supports_erg: true,
            supports_sim: false,
            supports_manual: true,
            power_range: DEFAULT_FTMS_POWER_RANGE,
            minimum_resistance: Some(0),
        });
        let _ = session.request_control().unwrap();

        let erg = session.set_erg(200).unwrap();
        let (op_erg, _, _) = extract_write(&erg);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_erg,
            ok: true,
            error: None,
            monotonic_ms: 100,
        });

        // Status 4 (PENDING) must keep op in flight (no CommandSettled emitted yet).
        let pending_eff =
            session.handle_event(fec_status_notification(FEC_PAGE_TARGET_POWER, 4, 110));
        assert!(pending_eff.is_empty());
        assert!(session.has_in_flight());

        // Subsequent Status 0 (SUCCESS) settles as Confirmed.
        let ok_eff = session.handle_event(fec_status_notification(FEC_PAGE_TARGET_POWER, 0, 125));
        assert!(ok_eff.iter().any(|e| matches!(
            e,
            ControlIoEffect::CommandSettled {
                opcode_or_page: FEC_PAGE_TARGET_POWER,
                outcome: ControlCommandOutcome::Confirmed,
                ..
            }
        )));
        assert!(!session.has_in_flight());

        // Manual-only FE-C release uses truthful FEC_PAGE_BASIC_RESISTANCE (0x30) opcode.
        let rel = session.begin_release(false, Some(3_800), 1_000).unwrap();
        let (op_rel, _, frame_rel) = extract_write(&rel);
        assert_eq!(frame_rel[4], FEC_PAGE_BASIC_RESISTANCE);
        let (tid, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_rel,
            ok: true,
            error: None,
            monotonic_ms: 1_010,
        }));
        let _ = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid,
            monotonic_ms: 1_060,
        });
        let summary = session.last_release_summary().expect("summary");
        assert_eq!(summary.confirmation, ReleaseConfirmationLevel::Confirmed);
        assert!(
            summary
                .steps
                .iter()
                .all(|s| s.opcode == FEC_PAGE_BASIC_RESISTANCE)
        );
    }

    #[test]
    fn fec_release_checks_deadline_before_track_resistance_followup() {
        let mut session =
            TrainerControlSession::new("trainer-fec".to_string(), DeviceProtocol::Fec, 1, 1_000);
        session.set_capabilities(TrainerControlCapabilities {
            supports_erg: true,
            supports_sim: true,
            supports_manual: true,
            power_range: DEFAULT_FTMS_POWER_RANGE,
            minimum_resistance: Some(0),
        });
        let _ = session.request_control().unwrap();

        let rel = session.begin_release(false, Some(150), 2_000).unwrap();
        let (op_wind, _, _) = extract_write(&rel);
        let (tid, _, _) = extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_wind,
            ok: true,
            error: None,
            monotonic_ms: 2_060,
        }));
        // Wind finishes at 2_110 -> only 40ms (< 100ms MIN_STEP_BUDGET_MS) remain before deadline 2_150!
        let next = session.handle_event(ControlIoEvent::TimerFired {
            timer_id: tid,
            monotonic_ms: 2_110,
        });
        assert!(
            !next
                .iter()
                .any(|e| matches!(e, ControlIoEffect::WriteCharacteristic { .. })),
            "must not emit Page 0x33 write when remaining budget < MIN_STEP_BUDGET_MS"
        );
        let summary = session.last_release_summary().expect("summary");
        assert!(summary.pruned_for_budget);
        assert_ne!(summary.confirmation, ReleaseConfirmationLevel::Confirmed);
        assert!(
            summary
                .steps
                .iter()
                .any(|s| s.response_code == "BUDGET_EXHAUSTED")
        );
    }

    #[test]
    fn abort_in_flight_for_shutdown_quarantines_opcode_and_unblocks_begin_release() {
        let mut session =
            TrainerControlSession::new("trainer-ftms".to_string(), DeviceProtocol::Ftms, 1, 1_000);
        session.set_control_acquired(true);

        // SetErg (0x05) is written and awaiting indication when shutdown cancels it (`AUD-02`).
        let erg = session.set_erg(200).unwrap();
        let (op_erg, _, _) = extract_write(&erg);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_erg,
            ok: true,
            error: None,
            monotonic_ms: 100,
        });
        assert!(session.has_in_flight());

        let abort_eff = session.abort_in_flight_for_shutdown(250);
        assert!(!session.has_in_flight());
        assert!(session.is_control_uncertain());
        assert!(session.is_opcode_quarantined(FtmsControlOpCode::SetTargetPower.as_u8()));
        assert!(abort_eff.iter().any(|e| matches!(
            e,
            ControlIoEffect::CommandSettled {
                opcode_or_page: 0x05,
                outcome: ControlCommandOutcome::TimedOut,
                ..
            }
        )));

        // `begin_release` MUST now succeed immediately instead of returning CONTROL_COMMAND_IN_FLIGHT!
        let rel = session
            .begin_release(true, Some(1_100), 260)
            .expect("begin_release must succeed after shutdown abort");
        let (_, _, payload) = extract_write(&rel);
        assert_eq!(payload, vec![0x08, 0x01]);
    }

    #[test]
    fn ftms_start_or_resume_tracks_started_state_and_handles_not_supported_and_operation_failed() {
        // 1. SUCCESS (0x01) -> started = true; Stop (0x08) resets started = false
        let mut session =
            TrainerControlSession::new("magene-t300".to_string(), DeviceProtocol::Ftms, 1, 2_500);
        assert!(!session.is_ftms_training_started());
        let acq = session.request_control().unwrap();
        let (op_acq, _, _) = extract_write(&acq);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_acq,
            ok: true,
            error: None,
            monotonic_ms: 100,
        });
        let _ = session.handle_event(ftms_ok_indication(0x00, 0x01, 120));
        assert!(session.is_control_acquired());
        assert!(!session.is_ftms_training_started());

        let start = session.start_or_resume().unwrap();
        let (op_start, _, payload_start) = extract_write(&start);
        assert_eq!(payload_start, vec![0x07]);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_start,
            ok: true,
            error: None,
            monotonic_ms: 150,
        });
        let start_settled = session.handle_event(ftms_ok_indication(0x07, 0x01, 170));
        assert!(start_settled.iter().any(|e| matches!(
            e,
            ControlIoEffect::CommandSettled {
                opcode_or_page: 0x07,
                outcome: ControlCommandOutcome::Confirmed,
                result_code: Some(0x01),
                ..
            }
        )));
        assert!(session.is_ftms_training_started());

        // Stop (0x08) resets both control_acquired and ftms_training_started
        let stop = session
            .submit_control_write(
                FTMS_CONTROL_POINT_UUID.to_string(),
                0x08,
                vec![0x08, 0x01],
                true,
            )
            .unwrap();
        let (op_stop, _, _) = extract_write(&stop);
        let _ = session.handle_event(ControlIoEvent::WriteCompleted {
            op_id: op_stop,
            ok: true,
            error: None,
            monotonic_ms: 200,
        });
        let _ = session.handle_event(ftms_ok_indication(0x08, 0x01, 220));
        assert!(!session.is_control_acquired());
        assert!(!session.is_ftms_training_started());

        // 2. NOT_SUPPORTED (0x02) and OPERATION_FAILED (0x04) are non-fatal compatibility
        for compat_code in [0x02u8, 0x04u8] {
            let mut s2 =
                TrainerControlSession::new("trainer".to_string(), DeviceProtocol::Ftms, 1, 2_500);
            s2.set_control_acquired(true);
            let eff = s2.start_or_resume().unwrap();
            let (op, _, _) = extract_write(&eff);
            let _ = s2.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op,
                ok: true,
                error: None,
                monotonic_ms: 10,
            });
            let _ = s2.handle_event(ftms_ok_indication(0x07, compat_code, 30));
            assert!(
                s2.is_ftms_training_started(),
                "compat code 0x{compat_code:02x} must mark ftms_training_started"
            );
            assert!(!s2.is_opcode_quarantined(0x00));
            assert!(!s2.is_opcode_quarantined(0x05));
            assert!(!s2.is_opcode_quarantined(0x07));
            assert!(!s2.is_control_uncertain());
            assert!(s2.set_erg(180).is_ok());
        }
    }

    #[test]
    fn ftms_magene_release_compatibility_confirms_neutral_plus_stop_while_neutral_failure_stays_shallow_stop()
    {
        // (a) Neutral (SUCCESS) + Stop (SUCCESS) + Reset (CONTROL_NOT_PERMITTED / NOT_SUPPORTED) -> Confirmed
        for reset_code in [0x02u8, 0x05u8] {
            let mut session = TrainerControlSession::new(
                "magene-t300".to_string(),
                DeviceProtocol::Ftms,
                1,
                2_500,
            );
            session.set_control_acquired(true);
            let s1 = session.begin_release(false, Some(3_800), 1_000).unwrap();
            let (op1, _, _) = extract_write(&s1);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op1,
                ok: true,
                error: None,
                monotonic_ms: 1_020,
            });
            let s2 = session.handle_event(ftms_ok_indication(0x11, 0x01, 1_040));
            let (op2, _, _) = extract_write(&s2);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op2,
                ok: true,
                error: None,
                monotonic_ms: 1_060,
            });
            let s3 = session.handle_event(ftms_ok_indication(0x08, 0x01, 1_080));
            let (op3, _, p3) = extract_write(&s3);
            assert_eq!(p3, vec![0x01]);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op3,
                ok: true,
                error: None,
                monotonic_ms: 1_100,
            });
            let _ = session.handle_event(ftms_ok_indication(0x01, reset_code, 1_120));

            let summary = session.last_release_summary().expect("summary");
            assert_eq!(
                summary.confirmation,
                ReleaseConfirmationLevel::Confirmed,
                "Neutral+Stop SUCCESS with Reset 0x{reset_code:02x} must confirm"
            );
            assert!(!session.is_control_uncertain());
            assert!(!session.is_opcode_quarantined(0x01));
            assert!(!session.is_opcode_quarantined(0x08));
            assert!(!session.is_opcode_quarantined(0x11));
        }

        // (b) Neutral (SUCCESS) + Stop (SUCCESS) + Reset (TIMED_OUT) -> Confirmed, NO quarantine,
        // remembers ftms_reset_unsupported so second release skips 0x01 wire write!
        {
            let mut session = TrainerControlSession::new(
                "magene-silent-reset".to_string(),
                DeviceProtocol::Ftms,
                1,
                2_500,
            );
            session.set_control_acquired(true);
            let s1 = session.begin_release(false, Some(3_800), 1_000).unwrap();
            let (op1, _, _) = extract_write(&s1);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op1,
                ok: true,
                error: None,
                monotonic_ms: 1_020,
            });
            let s2 = session.handle_event(ftms_ok_indication(0x11, 0x01, 1_040));
            let (op2, _, _) = extract_write(&s2);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op2,
                ok: true,
                error: None,
                monotonic_ms: 1_060,
            });
            let s3 = session.handle_event(ftms_ok_indication(0x08, 0x01, 1_080));
            let (op3, _, p3) = extract_write(&s3);
            assert_eq!(p3, vec![0x01]);
            let (tid3, _, _) =
                extract_timer(&session.handle_event(ControlIoEvent::WriteCompleted {
                    op_id: op3,
                    ok: true,
                    error: None,
                    monotonic_ms: 1_100,
                }));
            let _ = session.handle_event(ControlIoEvent::TimerFired {
                timer_id: tid3,
                monotonic_ms: 2_200,
            });

            let summary = session.last_release_summary().expect("summary");
            assert_eq!(summary.confirmation, ReleaseConfirmationLevel::Confirmed);
            assert!(session.is_ftms_reset_unsupported());
            assert!(!session.is_control_uncertain());
            assert!(!session.is_opcode_quarantined(0x01));
            assert!(!session.is_opcode_quarantined(0x08));
            assert!(!session.is_opcode_quarantined(0x11));

            // Second release skips trailing Reset (0x01) write and confirms immediately after Stop!
            session.set_control_acquired(true);
            let r1 = session.begin_release(false, Some(3_800), 5_000).unwrap();
            let (rop1, _, _) = extract_write(&r1);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: rop1,
                ok: true,
                error: None,
                monotonic_ms: 5_010,
            });
            let r2 = session.handle_event(ftms_ok_indication(0x11, 0x01, 5_020));
            let (rop2, _, rp2) = extract_write(&r2);
            assert_eq!(rp2, vec![0x08, 0x01]);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: rop2,
                ok: true,
                error: None,
                monotonic_ms: 5_030,
            });
            let after_stop = session.handle_event(ftms_ok_indication(0x08, 0x01, 5_040));
            assert!(
                !after_stop
                    .iter()
                    .any(|e| matches!(e, ControlIoEffect::WriteCharacteristic { .. })),
                "second release must skip unsupported Reset (0x01) write"
            );
            assert!(!session.is_releasing());
            let summary2 = session.last_release_summary().expect("summary2");
            assert_eq!(summary2.confirmation, ReleaseConfirmationLevel::Confirmed);
        }

        // (c) Neutral failed (OPERATION_FAILED) + Stop (SUCCESS) + Reset (SUCCESS) -> MUST stay ShallowStop!
        {
            let mut session =
                TrainerControlSession::new("trainer".to_string(), DeviceProtocol::Ftms, 1, 2_500);
            session.set_control_acquired(true);
            let s1 = session.begin_release(false, Some(3_800), 1_000).unwrap();
            let (op1, _, _) = extract_write(&s1);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op1,
                ok: true,
                error: None,
                monotonic_ms: 1_010,
            });
            let s2 = session.handle_event(ftms_ok_indication(0x11, 0x04, 1_020));
            let (op2, _, _) = extract_write(&s2);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op2,
                ok: true,
                error: None,
                monotonic_ms: 1_030,
            });
            let s3 = session.handle_event(ftms_ok_indication(0x08, 0x01, 1_040));
            let (op3, _, _) = extract_write(&s3);
            let _ = session.handle_event(ControlIoEvent::WriteCompleted {
                op_id: op3,
                ok: true,
                error: None,
                monotonic_ms: 1_050,
            });
            let _ = session.handle_event(ftms_ok_indication(0x01, 0x01, 1_060));

            let summary = session.last_release_summary().expect("summary");
            assert_eq!(
                summary.confirmation,
                ReleaseConfirmationLevel::ShallowStop,
                "Neutral failure MUST remain unsafe ShallowStop even if Stop+Reset succeeded"
            );
        }

        // (d) Neutral (SUCCESS) + Stop (OPERATION_FAILED) -> Unconfirmed
        {
            let steps = vec![
                ReleaseStepFact {
                    phase: ReleasePhase::Neutral,
                    opcode: 0x11,
                    protocol: DeviceProtocol::Ftms,
                    response_code: "SUCCESS".to_string(),
                },
                ReleaseStepFact {
                    phase: ReleasePhase::Stop,
                    opcode: 0x08,
                    protocol: DeviceProtocol::Ftms,
                    response_code: "OPERATION_FAILED".to_string(),
                },
                ReleaseStepFact {
                    phase: ReleasePhase::Reset,
                    opcode: 0x01,
                    protocol: DeviceProtocol::Ftms,
                    response_code: "SUCCESS".to_string(),
                },
            ];
            assert_eq!(
                evaluate_release_confirmation(&steps, false),
                ReleaseConfirmationLevel::Unconfirmed
            );
        }
    }
}
