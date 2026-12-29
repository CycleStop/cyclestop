//! Pure-Rust Bluetooth SIG FTMS (`0x1826`) binary protocol codec.
//!
//! Replaces `pycycling` with a zero-OS, UniFFI-safe encoder and decoder for:
//! - `0x2ACC` Fitness Machine Feature (machine features + target setting features)
//! - `0x2AD8` Supported Power Range (with safe fallback to `0..=2000W, inc 1W`)
//! - `0x2AD6` Supported Resistance Level Range (signed `sint16` bounds)
//! - `0x2AD2` Indoor Bike Data (all 13 flag groups / 15 telemetry fields)
//! - `0x2AD9` Fitness Machine Control Point requests (`0x00`, `0x01`, `0x04`, `0x05`,
//!   `0x07`, `0x08`, `0x11`) and response indications (`0x80`)
//! - `0x2ADA` Fitness Machine Status (including BT SIG `0x12` signed wind/grade &
//!   `crr / 10000` fix over `pycycling`)

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::domain::{CapabilitySummary, DeviceProtocol, PowerRange, ResistanceRange};
use crate::error::CycleKitCoreError;

/// Fitness Machine Service UUID (`0x1826`).
pub const FTMS_SERVICE_UUID: &str = "00001826-0000-1000-8000-00805f9b34fb";
/// Fitness Machine Feature characteristic UUID (`0x2ACC`).
pub const FTMS_FEATURE_UUID: &str = "00002acc-0000-1000-8000-00805f9b34fb";
/// Indoor Bike Data characteristic UUID (`0x2AD2`).
pub const FTMS_INDOOR_BIKE_DATA_UUID: &str = "00002ad2-0000-1000-8000-00805f9b34fb";
/// Training Status characteristic UUID (`0x2AD3`).
pub const FTMS_TRAINING_STATUS_UUID: &str = "00002ad3-0000-1000-8000-00805f9b34fb";
/// Supported Resistance Level Range characteristic UUID (`0x2AD6`).
pub const FTMS_SUPPORTED_RESISTANCE_RANGE_UUID: &str = "00002ad6-0000-1000-8000-00805f9b34fb";
/// Supported Power Range characteristic UUID (`0x2AD8`).
pub const FTMS_SUPPORTED_POWER_RANGE_UUID: &str = "00002ad8-0000-1000-8000-00805f9b34fb";
/// Fitness Machine Control Point characteristic UUID (`0x2AD9`).
pub const FTMS_CONTROL_POINT_UUID: &str = "00002ad9-0000-1000-8000-00805f9b34fb";
/// Fitness Machine Status characteristic UUID (`0x2ADA`).
pub const FTMS_STATUS_UUID: &str = "00002ada-0000-1000-8000-00805f9b34fb";

/// FTMS Control Point Response Code header byte (`0x80`).
pub const FTMS_RESPONSE_CODE_OPCODE: u8 = 0x80;

/// Fallback power range used when `0x2AD8` is missing, unreadable, or invalid (`ble.py:48`).
pub const DEFAULT_FTMS_POWER_RANGE: PowerRange = PowerRange {
    minimum: 0.0,
    maximum: 2000.0,
    increment: 1.0,
};

/// Default neutral simulation parameters used during FTMS 3-step resistance release (`ble.py:507`).
pub const FTMS_NEUTRAL_SIM_WIND_MPS: f64 = 0.0;
pub const FTMS_NEUTRAL_SIM_GRADE_PERCENT: f64 = 0.0;
pub const FTMS_NEUTRAL_SIM_CRR: f64 = 0.004;
pub const FTMS_NEUTRAL_SIM_CW: f64 = 0.51;

/// Fitness Machine Features bitfield (first 4 bytes of `0x2ACC`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitnessMachineFeatures {
    pub avg_speed_supported: bool,
    pub cadence_supported: bool,
    pub total_distance_supported: bool,
    pub inclination_supported: bool,
    pub elevation_gain_supported: bool,
    pub pace_supported: bool,
    pub step_count_supported: bool,
    pub resistance_level_supported: bool,
    pub stride_count_supported: bool,
    pub expended_energy_supported: bool,
    pub heart_rate_measurement_supported: bool,
    pub metabolic_equivalent_supported: bool,
    pub elapsed_time_supported: bool,
    pub remaining_time_supported: bool,
    pub power_measurement_supported: bool,
    pub force_on_belt_and_power_output_supported: bool,
    pub user_data_retention_supported: bool,
}

/// Target Setting Features bitfield (second 4 bytes of `0x2ACC`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct TargetSettingFeatures {
    pub speed_target_setting_supported: bool,
    pub inclination_target_setting_supported: bool,
    pub resistance_target_setting_supported: bool,
    pub power_target_setting_supported: bool,
    pub heart_rate_target_setting_supported: bool,
    pub targeted_expended_energy_configuration_supported: bool,
    pub targeted_step_number_configuration_supported: bool,
    pub targeted_stride_number_configuration_supported: bool,
    pub targeted_distance_configuration_supported: bool,
    pub targeted_training_time_configuration_supported: bool,
    pub targeted_time_in_two_heart_rate_zones_configuration_supported: bool,
    pub targeted_time_in_three_heart_rate_zones_configuration_supported: bool,
    pub targeted_time_in_five_heart_rate_zones_configuration_supported: bool,
    pub indoor_bike_simulation_parameters_supported: bool,
    pub wheel_circumference_configuration_supported: bool,
    pub spin_down_control_supported: bool,
    pub targeted_cadence_configuration_supported: bool,
}

/// Combined `0x2ACC` Fitness Machine Feature payload.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FtmsFeatures {
    pub fitness_machine_features: FitnessMachineFeatures,
    pub target_setting_features: TargetSettingFeatures,
}

/// Parsed `0x2AD2` Indoor Bike Data payload.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct IndoorBikeData {
    /// Instantaneous speed in km/h (`0.01 km/h` resolution; present when `More Data` bit 0 is `0`).
    pub instant_speed: Option<f64>,
    /// Average speed in km/h (`0.01 km/h` resolution).
    pub average_speed: Option<f64>,
    /// Instantaneous cadence in rpm (`0.5 rpm` resolution).
    pub instant_cadence: Option<f64>,
    /// Average cadence in rpm (`0.5 rpm` resolution).
    pub average_cadence: Option<f64>,
    /// Total distance in meters (`uint24`).
    pub total_distance: Option<u32>,
    /// Resistance level (`sint16`, unitless).
    pub resistance_level: Option<i16>,
    /// Instantaneous power in watts (`sint16`).
    pub instant_power: Option<i16>,
    /// Average power in watts (`sint16`).
    pub average_power: Option<i16>,
    /// Total expended energy in kcal (`uint16`).
    pub total_energy: Option<u16>,
    /// Energy per hour in kcal/h (`uint16`).
    pub energy_per_hour: Option<u16>,
    /// Energy per minute in kcal/min (`uint8`).
    pub energy_per_minute: Option<u8>,
    /// Heart rate in bpm (`uint8`).
    pub heart_rate: Option<u8>,
    /// Metabolic equivalent (`0.1` resolution).
    pub metabolic_equivalent: Option<f64>,
    /// Elapsed time in seconds (`uint16`).
    pub elapsed_time: Option<u16>,
    /// Remaining time in seconds (`uint16`).
    pub remaining_time: Option<u16>,
}

/// FTMS Control Point opcodes (`0x2AD9`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FtmsControlOpCode {
    RequestControl = 0x00,
    Reset = 0x01,
    SetTargetSpeed = 0x02,
    SetTargetInclination = 0x03,
    SetTargetResistanceLevel = 0x04,
    SetTargetPower = 0x05,
    SetTargetHeartRate = 0x06,
    StartOrResume = 0x07,
    StopOrPause = 0x08,
    SetIndoorBikeSimulationParameters = 0x11,
    SetWheelCircumference = 0x12,
    SpinDownControl = 0x13,
    SetTargetedCadence = 0x14,
    ResponseCode = 0x80,
}

impl FtmsControlOpCode {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn from_u8(code: u8) -> Option<Self> {
        match code {
            0x00 => Some(Self::RequestControl),
            0x01 => Some(Self::Reset),
            0x02 => Some(Self::SetTargetSpeed),
            0x03 => Some(Self::SetTargetInclination),
            0x04 => Some(Self::SetTargetResistanceLevel),
            0x05 => Some(Self::SetTargetPower),
            0x06 => Some(Self::SetTargetHeartRate),
            0x07 => Some(Self::StartOrResume),
            0x08 => Some(Self::StopOrPause),
            0x11 => Some(Self::SetIndoorBikeSimulationParameters),
            0x12 => Some(Self::SetWheelCircumference),
            0x13 => Some(Self::SpinDownControl),
            0x14 => Some(Self::SetTargetedCadence),
            0x80 => Some(Self::ResponseCode),
            _ => None,
        }
    }

    /// Canonical opcode name matching Python Oracle / `ftms_packets.json`.
    pub fn name(self) -> &'static str {
        match self {
            Self::RequestControl => "REQUEST_CONTROL",
            Self::Reset => "RESET",
            Self::SetTargetSpeed => "SET_TARGET_SPEED",
            Self::SetTargetInclination => "SET_TARGET_INCLINATION",
            Self::SetTargetResistanceLevel => "SET_TARGET_RESISTANCE_LEVEL",
            Self::SetTargetPower => "SET_TARGET_POWER",
            Self::SetTargetHeartRate => "SET_TARGET_HEART_RATE",
            Self::StartOrResume => "START_OR_RESUME",
            Self::StopOrPause => "STOP_OR_PAUSE",
            Self::SetIndoorBikeSimulationParameters => "SET_INDOOR_BIKE_SIMULATION_PARAMETERS",
            Self::SetWheelCircumference => "SET_WHEEL_CIRCUMFERENCE",
            Self::SpinDownControl => "SPIN_DOWN_CONTROL",
            Self::SetTargetedCadence => "SET_TARGETED_CADENCE",
            Self::ResponseCode => "RESPONSE_CODE",
        }
    }
}

/// FTMS Control Point response result codes (`0x2AD9` indication byte 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FtmsControlResultCode {
    Success,
    NotSupported,
    IncorrectParameter,
    OperationFailed,
    ControlNotPermitted,
    Unknown { code: u8 },
}

impl FtmsControlResultCode {
    pub fn from_u8(code: u8) -> Self {
        match code {
            0x01 => Self::Success,
            0x02 => Self::NotSupported,
            0x03 => Self::IncorrectParameter,
            0x04 => Self::OperationFailed,
            0x05 => Self::ControlNotPermitted,
            other => Self::Unknown { code: other },
        }
    }

    pub fn as_u8(self) -> u8 {
        match self {
            Self::Success => 0x01,
            Self::NotSupported => 0x02,
            Self::IncorrectParameter => 0x03,
            Self::OperationFailed => 0x04,
            Self::ControlNotPermitted => 0x05,
            Self::Unknown { code } => code,
        }
    }

    /// Result code name aligned with Python Oracle (`ble.py` / `pycycling` contract).
    pub fn oracle_name(self) -> &'static str {
        match self {
            Self::Success => "SUCCESS",
            Self::NotSupported => "NOT_SUPPORTED",
            Self::IncorrectParameter => "INCORRECT_PARAMETER",
            Self::OperationFailed => "OPERATION_FAILED",
            Self::ControlNotPermitted => "CONTROL_NOT_PERMITTED",
            Self::Unknown { .. } => "UNKNOWN",
        }
    }

    /// Result code name per Bluetooth SIG FTMS 1.0 Table 4.24.
    pub fn bt_sig_name(self) -> &'static str {
        match self {
            Self::Success => "SUCCESS",
            Self::NotSupported => "OP_CODE_NOT_SUPPORTED",
            Self::IncorrectParameter => "INVALID_PARAMETER",
            Self::OperationFailed => "OPERATION_FAILED",
            Self::ControlNotPermitted => "CONTROL_NOT_PERMITTED",
            Self::Unknown { .. } => "UNKNOWN",
        }
    }

    pub fn is_success(self) -> bool {
        matches!(self, Self::Success)
    }
}

/// Parsed `0x2AD9` Control Point Response indication (`[0x80, request_opcode, result_code, ...]`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FtmsControlPointResponse {
    pub request_opcode_raw: u8,
    pub request_opcode: Option<FtmsControlOpCode>,
    pub result_code_raw: u8,
    pub result_code: FtmsControlResultCode,
    pub response_parameter: Vec<u8>,
}

impl FtmsControlPointResponse {
    pub fn request_opcode_name(&self) -> &'static str {
        self.request_opcode
            .map_or("UNKNOWN", FtmsControlOpCode::name)
    }

    pub fn result_code_name(&self) -> &'static str {
        self.result_code.oracle_name()
    }

    pub fn bt_sig_result_code_name(&self) -> &'static str {
        self.result_code.bt_sig_name()
    }
}

/// Parsed `0x2ADA` Fitness Machine Status notification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FtmsMachineStatus {
    Reset,
    StoppedOrPausedByUser {
        control_info: u8,
    },
    StoppedBySafetyKey,
    StartedOrResumedByUser,
    TargetSpeedChanged {
        speed_kmh: f64,
    },
    TargetInclineChanged {
        incline_percent: f64,
    },
    TargetResistanceLevelChanged {
        resistance_level: f64,
    },
    TargetPowerChanged {
        power_watts: i16,
    },
    TargetHeartRateChanged {
        heart_rate_bpm: u8,
    },
    IndoorBikeSimulationParametersChanged {
        wind_speed_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    },
    WheelCircumferenceChanged {
        circumference_mm: f64,
    },
    SpinDownStatus {
        status: u8,
    },
    TargetedCadenceChanged {
        cadence_rpm: f64,
    },
    ControlPermissionLost,
    Unknown {
        status_code: u8,
        payload: Vec<u8>,
    },
}

impl FtmsMachineStatus {
    pub fn status_code(&self) -> u8 {
        match self {
            Self::Reset => 0x01,
            Self::StoppedOrPausedByUser { .. } => 0x02,
            Self::StoppedBySafetyKey => 0x03,
            Self::StartedOrResumedByUser => 0x04,
            Self::TargetSpeedChanged { .. } => 0x05,
            Self::TargetInclineChanged { .. } => 0x06,
            Self::TargetResistanceLevelChanged { .. } => 0x07,
            Self::TargetPowerChanged { .. } => 0x08,
            Self::TargetHeartRateChanged { .. } => 0x09,
            Self::IndoorBikeSimulationParametersChanged { .. } => 0x12,
            Self::WheelCircumferenceChanged { .. } => 0x13,
            Self::SpinDownStatus { .. } => 0x14,
            Self::TargetedCadenceChanged { .. } => 0x15,
            Self::ControlPermissionLost => 0xFF,
            Self::Unknown { status_code, .. } => *status_code,
        }
    }

    pub fn status_name(&self) -> &'static str {
        match self {
            Self::Reset => "RESET",
            Self::StoppedOrPausedByUser { .. } => "STOPPED_OR_PAUSED_BY_USER",
            Self::StoppedBySafetyKey => "STOPPED_BY_SAFETY_KEY",
            Self::StartedOrResumedByUser => "STARTED_OR_RESUMED_BY_USER",
            Self::TargetSpeedChanged { .. } => "NEW_SPEED",
            Self::TargetInclineChanged { .. } => "NEW_INCLINE",
            Self::TargetResistanceLevelChanged { .. } => "NEW_RESISTANCE",
            Self::TargetPowerChanged { .. } => "NEW_POWER",
            Self::TargetHeartRateChanged { .. } => "NEW_HEART_RATE",
            Self::IndoorBikeSimulationParametersChanged { .. } => {
                "NEW_INDOOR_BIKE_SIMULATION_PARAMETERS"
            }
            Self::WheelCircumferenceChanged { .. } => "NEW_WHEEL_CIRCUMFERENCE",
            Self::SpinDownStatus { .. } => "SPIN_DOWN_STATUS",
            Self::TargetedCadenceChanged { .. } => "NEW_TARGETED_CADENCE",
            Self::ControlPermissionLost => "CONTROL_PERMISSION_LOST",
            Self::Unknown { .. } => "UNKNOWN",
        }
    }
}

/// Parses `0x2ACC` Fitness Machine Feature (8 bytes: 4-byte machine + 4-byte target setting).
pub fn parse_ftms_features(raw: &[u8]) -> Result<FtmsFeatures, CycleKitCoreError> {
    if raw.len() != 8 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2ACC feature payload must be 8 bytes, got {}",
                raw.len()
            ),
        });
    }
    let (b0, b1, b2) = (raw[0], raw[1], raw[2]);
    let (t0, t1, t2) = (raw[4], raw[5], raw[6]);

    let fitness_machine_features = FitnessMachineFeatures {
        avg_speed_supported: (b0 & 0x01) != 0,
        cadence_supported: (b0 & 0x02) != 0,
        total_distance_supported: (b0 & 0x04) != 0,
        inclination_supported: (b0 & 0x08) != 0,
        elevation_gain_supported: (b0 & 0x10) != 0,
        pace_supported: (b0 & 0x20) != 0,
        step_count_supported: (b0 & 0x40) != 0,
        resistance_level_supported: (b0 & 0x80) != 0,
        stride_count_supported: (b1 & 0x01) != 0,
        expended_energy_supported: (b1 & 0x02) != 0,
        heart_rate_measurement_supported: (b1 & 0x04) != 0,
        metabolic_equivalent_supported: (b1 & 0x08) != 0,
        elapsed_time_supported: (b1 & 0x10) != 0,
        remaining_time_supported: (b1 & 0x20) != 0,
        power_measurement_supported: (b1 & 0x40) != 0,
        force_on_belt_and_power_output_supported: (b1 & 0x80) != 0,
        user_data_retention_supported: (b2 & 0x01) != 0,
    };

    let target_setting_features = TargetSettingFeatures {
        speed_target_setting_supported: (t0 & 0x01) != 0,
        inclination_target_setting_supported: (t0 & 0x02) != 0,
        resistance_target_setting_supported: (t0 & 0x04) != 0,
        power_target_setting_supported: (t0 & 0x08) != 0,
        heart_rate_target_setting_supported: (t0 & 0x10) != 0,
        targeted_expended_energy_configuration_supported: (t0 & 0x20) != 0,
        targeted_step_number_configuration_supported: (t0 & 0x40) != 0,
        targeted_stride_number_configuration_supported: (t0 & 0x80) != 0,
        targeted_distance_configuration_supported: (t1 & 0x01) != 0,
        targeted_training_time_configuration_supported: (t1 & 0x02) != 0,
        targeted_time_in_two_heart_rate_zones_configuration_supported: (t1 & 0x04) != 0,
        targeted_time_in_three_heart_rate_zones_configuration_supported: (t1 & 0x08) != 0,
        targeted_time_in_five_heart_rate_zones_configuration_supported: (t1 & 0x10) != 0,
        indoor_bike_simulation_parameters_supported: (t1 & 0x20) != 0,
        wheel_circumference_configuration_supported: (t1 & 0x40) != 0,
        spin_down_control_supported: (t1 & 0x80) != 0,
        targeted_cadence_configuration_supported: (t2 & 0x01) != 0,
    };

    Ok(FtmsFeatures {
        fitness_machine_features,
        target_setting_features,
    })
}

/// Parses `0x2AD8` Supported Power Range (`<HHH`: `minimum`, `maximum`, `increment`).
///
/// Rejects payloads whose length is not 6, where `minimum > maximum`, or `increment == 0`.
pub fn parse_supported_power_range(raw: &[u8]) -> Result<PowerRange, CycleKitCoreError> {
    if raw.len() != 6 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2AD8 power range payload must be 6 bytes, got {}",
                raw.len()
            ),
        });
    }
    let minimum = u16::from_le_bytes([raw[0], raw[1]]);
    let maximum = u16::from_le_bytes([raw[2], raw[3]]);
    let increment = u16::from_le_bytes([raw[4], raw[5]]);
    if minimum > maximum || increment == 0 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "invalid FTMS power range: min={minimum}, max={maximum}, inc={increment}"
            ),
        });
    }
    Ok(PowerRange {
        minimum: f64::from(minimum),
        maximum: f64::from(maximum),
        increment: f64::from(increment),
    })
}

/// Parses `0x2AD8` Supported Power Range or falls back to `DEFAULT_FTMS_POWER_RANGE` (`ble.py:313-326`).
pub fn parse_supported_power_range_or_default(raw: Option<&[u8]>) -> PowerRange {
    raw.and_then(|bytes| parse_supported_power_range(bytes).ok())
        .unwrap_or(DEFAULT_FTMS_POWER_RANGE)
}

/// Parses `0x2AD6` Supported Resistance Level Range (`<hhH`: signed `minimum`, signed `maximum`, unsigned `increment`).
///
/// Rejects payloads whose length is not 6, where `minimum > maximum`, or `increment == 0`.
pub fn parse_supported_resistance_range(raw: &[u8]) -> Result<ResistanceRange, CycleKitCoreError> {
    if raw.len() != 6 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2AD6 resistance range payload must be 6 bytes, got {}",
                raw.len()
            ),
        });
    }
    let minimum = i16::from_le_bytes([raw[0], raw[1]]);
    let maximum = i16::from_le_bytes([raw[2], raw[3]]);
    let increment = u16::from_le_bytes([raw[4], raw[5]]);
    if minimum > maximum || increment == 0 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "invalid FTMS resistance range: min={minimum}, max={maximum}, inc={increment}"
            ),
        });
    }
    Ok(ResistanceRange {
        minimum: f64::from(minimum),
        maximum: f64::from(maximum),
        increment: f64::from(increment),
    })
}

/// Builds a `CapabilitySummary` from parsed FTMS features and ranges.
///
/// Unlike legacy `pycycling`, this native codec natively implements `0x04`
/// `SET_TARGET_RESISTANCE_LEVEL`, so manual support depends solely on the trainer's
/// advertised `resistance_target_setting_supported` bit.
pub fn ftms_capability_summary(
    features: &FtmsFeatures,
    power_range: PowerRange,
    resistance_range: Option<ResistanceRange>,
) -> CapabilitySummary {
    let tf = features.target_setting_features;
    let manual = tf.resistance_target_setting_supported;
    let sim = tf.indoor_bike_simulation_parameters_supported;
    let mut unsupported_reasons = HashMap::new();
    if !manual {
        unsupported_reasons.insert(
            "manual".to_string(),
            "trainer does not advertise target resistance support".to_string(),
        );
    }
    CapabilitySummary {
        erg: tf.power_target_setting_supported,
        free_ride: true,
        sim,
        supports_simulation: sim,
        manual,
        protocol: Some(DeviceProtocol::Ftms),
        power_range: Some(power_range),
        resistance_range,
        unsupported_reasons,
    }
}

/// Parses `0x2AD2` Indoor Bike Data notification bytes.
pub fn parse_indoor_bike_data(raw: &[u8]) -> Result<IndoorBikeData, CycleKitCoreError> {
    if raw.len() < 2 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2AD2 Indoor Bike Data must be at least 2 bytes, got {}",
                raw.len()
            ),
        });
    }

    let flags0 = raw[0];
    let flags1 = raw[1];
    let flag_more_data = (flags0 & 0x01) != 0;
    let flag_avg_speed = (flags0 & 0x02) != 0;
    let flag_inst_cadence = (flags0 & 0x04) != 0;
    let flag_avg_cadence = (flags0 & 0x08) != 0;
    let flag_total_dist = (flags0 & 0x10) != 0;
    let flag_resistance = (flags0 & 0x20) != 0;
    let flag_inst_power = (flags0 & 0x40) != 0;
    let flag_avg_power = (flags0 & 0x80) != 0;
    let flag_energy = (flags1 & 0x01) != 0;
    let flag_hr = (flags1 & 0x02) != 0;
    let flag_met = (flags1 & 0x04) != 0;
    let flag_elapsed = (flags1 & 0x08) != 0;
    let flag_remaining = (flags1 & 0x10) != 0;

    let mut out = IndoorBikeData::default();
    let mut i = 2usize;

    let read_u16 = |buf: &[u8], offset: &mut usize, field: &str| -> Result<u16, CycleKitCoreError> {
        let end = *offset + 2;
        if end > buf.len() {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "FTMS 0x2AD2 truncated while reading {field} at offset {}",
                    *offset
                ),
            });
        }
        let val = u16::from_le_bytes([buf[*offset], buf[*offset + 1]]);
        *offset = end;
        Ok(val)
    };

    let read_i16 = |buf: &[u8], offset: &mut usize, field: &str| -> Result<i16, CycleKitCoreError> {
        let end = *offset + 2;
        if end > buf.len() {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "FTMS 0x2AD2 truncated while reading {field} at offset {}",
                    *offset
                ),
            });
        }
        let val = i16::from_le_bytes([buf[*offset], buf[*offset + 1]]);
        *offset = end;
        Ok(val)
    };

    let read_u8 = |buf: &[u8], offset: &mut usize, field: &str| -> Result<u8, CycleKitCoreError> {
        if *offset >= buf.len() {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "FTMS 0x2AD2 truncated while reading {field} at offset {}",
                    *offset
                ),
            });
        }
        let val = buf[*offset];
        *offset += 1;
        Ok(val)
    };

    if !flag_more_data {
        out.instant_speed = Some(f64::from(read_u16(raw, &mut i, "instant_speed")?) / 100.0);
    }
    if flag_avg_speed {
        out.average_speed = Some(f64::from(read_u16(raw, &mut i, "average_speed")?) / 100.0);
    }
    if flag_inst_cadence {
        out.instant_cadence = Some(f64::from(read_u16(raw, &mut i, "instant_cadence")?) / 2.0);
    }
    if flag_avg_cadence {
        out.average_cadence = Some(f64::from(read_u16(raw, &mut i, "average_cadence")?) / 2.0);
    }
    if flag_total_dist {
        if i + 3 > raw.len() {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!(
                    "FTMS 0x2AD2 truncated while reading total_distance at offset {i}"
                ),
            });
        }
        let dist = u32::from(raw[i]) | (u32::from(raw[i + 1]) << 8) | (u32::from(raw[i + 2]) << 16);
        out.total_distance = Some(dist);
        i += 3;
    }
    if flag_resistance {
        out.resistance_level = Some(read_i16(raw, &mut i, "resistance_level")?);
    }
    if flag_inst_power {
        out.instant_power = Some(read_i16(raw, &mut i, "instant_power")?);
    }
    if flag_avg_power {
        out.average_power = Some(read_i16(raw, &mut i, "average_power")?);
    }
    if flag_energy {
        if i + 5 > raw.len() {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("FTMS 0x2AD2 truncated while reading energy block at offset {i}"),
            });
        }
        out.total_energy = Some(u16::from_le_bytes([raw[i], raw[i + 1]]));
        out.energy_per_hour = Some(u16::from_le_bytes([raw[i + 2], raw[i + 3]]));
        out.energy_per_minute = Some(raw[i + 4]);
        i += 5;
    }
    if flag_hr {
        out.heart_rate = Some(read_u8(raw, &mut i, "heart_rate")?);
    }
    if flag_met {
        out.metabolic_equivalent =
            Some(f64::from(read_u8(raw, &mut i, "metabolic_equivalent")?) / 10.0);
    }
    if flag_elapsed {
        out.elapsed_time = Some(read_u16(raw, &mut i, "elapsed_time")?);
    }
    if flag_remaining {
        out.remaining_time = Some(read_u16(raw, &mut i, "remaining_time")?);
    }

    Ok(out)
}

/// Encodes FTMS Control Point `0x00` Request Control.
pub fn encode_request_control() -> Vec<u8> {
    vec![FtmsControlOpCode::RequestControl.as_u8()]
}

/// Encodes FTMS Control Point `0x01` Reset.
pub fn encode_reset() -> Vec<u8> {
    vec![FtmsControlOpCode::Reset.as_u8()]
}

/// Encodes FTMS Control Point `0x04` Set Target Resistance Level (`sint16` LE, matching `ble.py:549`).
pub fn encode_set_target_resistance_level(level: i16) -> Vec<u8> {
    let bytes = level.to_le_bytes();
    vec![
        FtmsControlOpCode::SetTargetResistanceLevel.as_u8(),
        bytes[0],
        bytes[1],
    ]
}

/// Checked `i32` encoder for FTMS Control Point `0x04` Set Target Resistance Level.
pub fn encode_set_target_resistance_level_checked(level: i32) -> Result<Vec<u8>, CycleKitCoreError> {
    let clamped = i16::try_from(level).map_err(|_| CycleKitCoreError::InvalidInput {
        message: format!("FTMS resistance level out of sint16 range: {level}"),
    })?;
    Ok(encode_set_target_resistance_level(clamped))
}

/// Encodes FTMS Control Point `0x05` Set Target Power (`sint16` LE watts).
pub fn encode_set_target_power(watts: i16) -> Vec<u8> {
    let bytes = watts.to_le_bytes();
    vec![
        FtmsControlOpCode::SetTargetPower.as_u8(),
        bytes[0],
        bytes[1],
    ]
}

/// Checked encoder for FTMS Control Point `0x05` validating against `PowerRange` (`ble.py:396-399`).
pub fn encode_set_target_power_in_range(
    watts: i32,
    power_range: &PowerRange,
) -> Result<Vec<u8>, CycleKitCoreError> {
    if !power_range.is_valid() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "invalid Supported Power Range".to_string(),
        });
    }
    let watts_f = f64::from(watts);
    if watts_f < power_range.minimum || watts_f > power_range.maximum {
        return Err(CycleKitCoreError::InvalidInput {
            message: "target does not match Supported Power Range".to_string(),
        });
    }
    let min_i = power_range.minimum.round_ties_even() as i64;
    let inc_i = power_range.increment.round_ties_even() as i64;
    if inc_i > 0
        && (power_range.minimum - min_i as f64).abs() < 1e-9
        && (power_range.increment - inc_i as f64).abs() < 1e-9
        && (i64::from(watts) - min_i) % inc_i != 0
    {
        return Err(CycleKitCoreError::InvalidInput {
            message: "target does not match Supported Power Range".to_string(),
        });
    }
    let raw_i16 = i16::try_from(watts).map_err(|_| CycleKitCoreError::InvalidInput {
        message: format!("FTMS target power out of sint16 range: {watts}"),
    })?;
    Ok(encode_set_target_power(raw_i16))
}

/// Snaps and clamps an ERG target power (watts) to the nearest valid multiple of
/// `power_range.increment` from `power_range.minimum` within `[minimum, maximum]`.
///
/// Keeps [`encode_set_target_power_in_range`] strict while allowing real-hardware
/// trainers advertising non-1W `0x2AD8` increments (e.g. 5W) to accept arbitrary targets.
pub fn snap_target_power_to_range(
    watts: i32,
    power_range: &PowerRange,
) -> Result<i32, CycleKitCoreError> {
    if !power_range.is_valid() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "invalid Supported Power Range".to_string(),
        });
    }
    let clamped = f64::from(watts).clamp(power_range.minimum, power_range.maximum);
    let steps = ((clamped - power_range.minimum) / power_range.increment).round();
    let mut snapped = power_range.minimum + steps * power_range.increment;
    if snapped > power_range.maximum + 1e-9 {
        let max_steps =
            ((power_range.maximum - power_range.minimum) / power_range.increment).floor();
        snapped = power_range.minimum + max_steps * power_range.increment;
    }
    if snapped < power_range.minimum - 1e-9 {
        snapped = power_range.minimum;
    }
    let snapped_i = snapped.round() as i32;
    if snapped_i < i32::from(i16::MIN) || snapped_i > i32::from(i16::MAX) {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FTMS target power out of sint16 range: {snapped_i}"),
        });
    }
    Ok(snapped_i)
}

/// Encodes FTMS Control Point `0x07` Start or Resume.
pub fn encode_start_or_resume() -> Vec<u8> {
    vec![FtmsControlOpCode::StartOrResume.as_u8()]
}

/// Encodes FTMS Control Point `0x08` Stop (`0x01`) or Pause (`0x02`).
pub fn encode_stop_or_pause(pause: bool) -> Vec<u8> {
    vec![
        FtmsControlOpCode::StopOrPause.as_u8(),
        if pause { 0x02 } else { 0x01 },
    ]
}

/// Encodes FTMS Control Point `0x11` Set Indoor Bike Simulation Parameters (`<hhBB`).
///
/// Scaling and rounding match Python Oracle (`ble.py:536`) using `f64::round_ties_even()`:
/// - `wind_mps`: `sint16` in `0.001 m/s` units (`round_ties_even(wind_mps * 1000.0)`)
/// - `grade_percent`: `sint16` in `0.01%` units (`round_ties_even(grade_percent * 100.0)`)
/// - `crr`: `uint8` in `0.0001` units (`round_ties_even(crr * 10000.0)`)
/// - `cw`: `uint8` in `0.01 kg/m` units (`round_ties_even(cw * 100.0)`)
pub fn encode_set_indoor_bike_simulation_parameters(
    wind_mps: f64,
    grade_percent: f64,
    crr: f64,
    cw: f64,
) -> Result<Vec<u8>, CycleKitCoreError> {
    if !wind_mps.is_finite() || !grade_percent.is_finite() || !crr.is_finite() || !cw.is_finite() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FTMS simulation parameters must be finite numbers".to_string(),
        });
    }

    let wind_i = round_to_i16(wind_mps * 1000.0, "wind_mps")?;
    let grade_i = round_to_i16(grade_percent * 100.0, "grade_percent")?;
    let crr_u = round_to_u8(crr * 10000.0, "crr")?;
    let cw_u = round_to_u8(cw * 100.0, "cw")?;

    let wind_le = wind_i.to_le_bytes();
    let grade_le = grade_i.to_le_bytes();
    Ok(vec![
        FtmsControlOpCode::SetIndoorBikeSimulationParameters.as_u8(),
        wind_le[0],
        wind_le[1],
        grade_le[0],
        grade_le[1],
        crr_u,
        cw_u,
    ])
}

/// Parses `0x2AD9` Control Point Response indication (`[0x80, request_opcode, result_code, ...]`).
pub fn parse_control_point_response(
    raw: &[u8],
) -> Result<FtmsControlPointResponse, CycleKitCoreError> {
    if raw.len() < 3 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2AD9 control point response must be at least 3 bytes, got {}",
                raw.len()
            ),
        });
    }
    if raw[0] != FTMS_RESPONSE_CODE_OPCODE {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "FTMS 0x2AD9 control point response must start with 0x80, got 0x{:02x}",
                raw[0]
            ),
        });
    }
    let request_opcode_raw = raw[1];
    let result_code_raw = raw[2];
    Ok(FtmsControlPointResponse {
        request_opcode_raw,
        request_opcode: FtmsControlOpCode::from_u8(request_opcode_raw),
        result_code_raw,
        result_code: FtmsControlResultCode::from_u8(result_code_raw),
        response_parameter: raw[3..].to_vec(),
    })
}

/// Parses `0x2ADA` Fitness Machine Status notification.
///
/// Explicitly implements Bluetooth SIG FTMS `0x12` using signed `sint16` wind (`0.001 m/s`),
/// signed `sint16` grade (`0.01%`), `uint8` crr (`0.0001`), and `uint8` cw (`0.01 kg/m`),
/// fixing `pycycling`'s unsigned/1000 scaling bug.
pub fn parse_fitness_machine_status(raw: &[u8]) -> Result<FtmsMachineStatus, CycleKitCoreError> {
    if raw.is_empty() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FTMS 0x2ADA status payload is empty".to_string(),
        });
    }
    let code = raw[0];
    match code {
        0x01 => Ok(FtmsMachineStatus::Reset),
        0x02 => {
            if raw.len() < 2 {
                return Err(truncated_status_err(code, 2, raw.len()));
            }
            Ok(FtmsMachineStatus::StoppedOrPausedByUser {
                control_info: raw[1],
            })
        }
        0x03 => Ok(FtmsMachineStatus::StoppedBySafetyKey),
        0x04 => Ok(FtmsMachineStatus::StartedOrResumedByUser),
        0x05 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let speed = u16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::TargetSpeedChanged {
                speed_kmh: f64::from(speed) / 100.0,
            })
        }
        0x06 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let incline = i16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::TargetInclineChanged {
                incline_percent: f64::from(incline) / 10.0,
            })
        }
        0x07 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let resistance = i16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::TargetResistanceLevelChanged {
                resistance_level: f64::from(resistance) / 10.0,
            })
        }
        0x08 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let power_watts = i16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::TargetPowerChanged { power_watts })
        }
        0x09 => {
            if raw.len() < 2 {
                return Err(truncated_status_err(code, 2, raw.len()));
            }
            Ok(FtmsMachineStatus::TargetHeartRateChanged {
                heart_rate_bpm: raw[1],
            })
        }
        0x12 => {
            if raw.len() < 7 {
                return Err(truncated_status_err(code, 7, raw.len()));
            }
            let wind_raw = i16::from_le_bytes([raw[1], raw[2]]);
            let grade_raw = i16::from_le_bytes([raw[3], raw[4]]);
            let crr_raw = raw[5];
            let cw_raw = raw[6];
            Ok(FtmsMachineStatus::IndoorBikeSimulationParametersChanged {
                wind_speed_mps: f64::from(wind_raw) / 1000.0,
                grade_percent: f64::from(grade_raw) / 100.0,
                crr: f64::from(crr_raw) / 10000.0,
                cw: f64::from(cw_raw) / 100.0,
            })
        }
        0x13 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let circumference = u16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::WheelCircumferenceChanged {
                circumference_mm: f64::from(circumference) / 10.0,
            })
        }
        0x14 => {
            if raw.len() < 2 {
                return Err(truncated_status_err(code, 2, raw.len()));
            }
            Ok(FtmsMachineStatus::SpinDownStatus { status: raw[1] })
        }
        0x15 => {
            if raw.len() < 3 {
                return Err(truncated_status_err(code, 3, raw.len()));
            }
            let cadence = u16::from_le_bytes([raw[1], raw[2]]);
            Ok(FtmsMachineStatus::TargetedCadenceChanged {
                cadence_rpm: f64::from(cadence) / 2.0,
            })
        }
        0xFF => Ok(FtmsMachineStatus::ControlPermissionLost),
        other => Ok(FtmsMachineStatus::Unknown {
            status_code: other,
            payload: raw[1..].to_vec(),
        }),
    }
}

fn truncated_status_err(code: u8, expected: usize, actual: usize) -> CycleKitCoreError {
    CycleKitCoreError::InvalidInput {
        message: format!(
            "FTMS 0x2ADA status 0x{code:02x} requires at least {expected} bytes, got {actual}"
        ),
    }
}

fn round_to_i16(scaled: f64, field: &str) -> Result<i16, CycleKitCoreError> {
    let rounded = scaled.round_ties_even();
    if !rounded.is_finite() || rounded < f64::from(i16::MIN) || rounded > f64::from(i16::MAX) {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FTMS {field} scaled value out of sint16 range: {rounded}"),
        });
    }
    Ok(rounded as i16)
}

fn round_to_u8(scaled: f64, field: &str) -> Result<u8, CycleKitCoreError> {
    let rounded = scaled.round_ties_even();
    if !rounded.is_finite() || rounded < 0.0 || rounded > f64::from(u8::MAX) {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FTMS {field} scaled value out of uint8 range: {rounded}"),
        });
    }
    Ok(rounded as u8)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::Value;

    use super::*;


    fn decode_hex(hex: &str) -> Vec<u8> {
        let clean: String = hex.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(clean.len() % 2, 0, "odd hex length: {hex}");
        (0..clean.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&clean[i..i + 2], 16).expect("valid hex byte"))
            .collect()
    }

    fn encode_hex(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{byte:02x}");
        }
        out
    }


    #[test]
    fn rejects_malformed_and_truncated_ftms_packets() {
        assert!(parse_ftms_features(&[0u8; 7]).is_err());
        assert!(parse_ftms_features(&[0u8; 9]).is_err());
        assert!(parse_indoor_bike_data(&[]).is_err());
        assert!(parse_indoor_bike_data(&[0x00]).is_err());
        // more_data=0 expects 2-byte instant_speed
        assert!(parse_indoor_bike_data(&[0x00, 0x00]).is_err());
        // total_distance flag expects 3 bytes
        assert!(parse_indoor_bike_data(&[0x11, 0x00, 0x01, 0x02]).is_err());
        // control point response wrong header or too short
        assert!(parse_control_point_response(&[0x80, 0x05]).is_err());
        assert!(parse_control_point_response(&[0x81, 0x05, 0x01]).is_err());
        // status empty or truncated 0x12 / 0x08 / 0x14
        assert!(parse_fitness_machine_status(&[]).is_err());
        assert!(parse_fitness_machine_status(&[0x12, 0x00, 0x00, 0x00]).is_err());
        assert!(parse_fitness_machine_status(&[0x08, 0x01]).is_err());
        assert!(parse_fitness_machine_status(&[0x14]).is_err());
        // non-finite or out-of-range simulation params
        assert!(encode_set_indoor_bike_simulation_parameters(f64::NAN, 0.0, 0.004, 0.51).is_err());
        assert!(encode_set_indoor_bike_simulation_parameters(0.0, 400.0, 0.004, 0.51).is_err());
        assert!(encode_set_indoor_bike_simulation_parameters(0.0, 0.0, -0.001, 0.51).is_err());
    }

    #[test]
    fn capability_summary_and_checked_target_power_match_oracle() {
        let full = parse_ftms_features(&decode_hex("864000000c200000")).unwrap();
        let pr = PowerRange::new(25.0, 1000.0, 5.0);
        let rr = ResistanceRange {
            minimum: -25.0,
            maximum: 2000.0,
            increment: 1.0,
        };
        let caps = ftms_capability_summary(&full, pr, Some(rr));
        assert!(caps.erg);
        assert!(caps.free_ride);
        assert!(caps.sim);
        assert!(caps.supports_simulation);
        assert!(caps.manual);
        assert_eq!(caps.protocol, Some(DeviceProtocol::Ftms));
        assert!(caps.unsupported_reasons.is_empty());

        let erg_only = parse_ftms_features(&decode_hex("0240000008000000")).unwrap();
        let erg_caps = ftms_capability_summary(&erg_only, DEFAULT_FTMS_POWER_RANGE, None);
        assert!(erg_caps.erg);
        assert!(!erg_caps.manual);
        assert_eq!(
            erg_caps
                .unsupported_reasons
                .get("manual")
                .map(String::as_str),
            Some("trainer does not advertise target resistance support")
        );

        assert_eq!(
            encode_set_target_power_in_range(200, &pr).unwrap(),
            vec![0x05, 0xc8, 0x00]
        );
        assert!(encode_set_target_power_in_range(202, &pr).is_err());
        assert!(encode_set_target_power_in_range(20, &pr).is_err());
        assert!(encode_set_target_power_in_range(1005, &pr).is_err());
    }

    #[test]
    fn snap_target_power_to_range_snaps_and_clamps_non_1w_increments() {
        let pr = PowerRange {
            minimum: 50.0,
            maximum: 998.0,
            increment: 5.0,
        };
        assert_eq!(snap_target_power_to_range(163, &pr).unwrap(), 165);
        assert_eq!(snap_target_power_to_range(162, &pr).unwrap(), 160);
        assert_eq!(snap_target_power_to_range(165, &pr).unwrap(), 165);
        assert_eq!(snap_target_power_to_range(30, &pr).unwrap(), 50);
        assert_eq!(snap_target_power_to_range(1050, &pr).unwrap(), 995);
        for raw in [30, 50, 162, 163, 165, 998, 1050] {
            let snapped = snap_target_power_to_range(raw, &pr).unwrap();
            assert!(
                encode_set_target_power_in_range(snapped, &pr).is_ok(),
                "snapped value {snapped} for raw {raw} must pass strict encoder"
            );
        }
    }
}
