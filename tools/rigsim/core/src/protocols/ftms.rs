//! Bluetooth SIG FTMS (`0x1826`) peripheral-side binary encoders and Control Point parser.
//!
//! Clean-room MIT / Apache-2.0 implementation derived from the Bluetooth SIG
//! Fitness Machine Service 1.0 specification.

use std::fmt::Write as _;

use crate::profiles::{SimPowerRange, SimResistanceRange};

/// FTMS Control Point Response Code header byte (`0x80`).
pub const FTMS_RESPONSE_CODE: u8 = 0x80;

/// FTMS Control Point opcodes (`0x2AD9`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FtmsOpCode {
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

impl FtmsOpCode {
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    pub const fn from_u8(code: u8) -> Option<Self> {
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

    pub const fn name(self) -> &'static str {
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

/// FTMS Control Point Result Codes (`0x2AD9` byte 2, BT SIG FTMS 1.0 Table 4.24).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FtmsResultCode {
    Success = 0x01,
    NotSupported = 0x02,
    InvalidParameter = 0x03,
    OperationFailed = 0x04,
    ControlNotPermitted = 0x05,
}

impl FtmsResultCode {
    pub const fn as_u8(self) -> u8 {
        self as u8
    }

    pub const fn from_u8(code: u8) -> Option<Self> {
        match code {
            0x01 => Some(Self::Success),
            0x02 => Some(Self::NotSupported),
            0x03 => Some(Self::InvalidParameter),
            0x04 => Some(Self::OperationFailed),
            0x05 => Some(Self::ControlNotPermitted),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Success => "SUCCESS",
            Self::NotSupported => "NOT_SUPPORTED",
            Self::InvalidParameter => "INVALID_PARAMETER",
            Self::OperationFailed => "OPERATION_FAILED",
            Self::ControlNotPermitted => "CONTROL_NOT_PERMITTED",
        }
    }
}

/// Formats any FTMS result code byte into a human-readable token.
pub fn result_code_name(code: u8) -> String {
    FtmsResultCode::from_u8(code)
        .map(|c| c.name().to_string())
        .unwrap_or_else(|| format!("UNKNOWN(0x{code:02x})"))
}

/// Formats any FTMS opcode byte into a human-readable token.
pub fn opcode_name(code: u8) -> String {
    FtmsOpCode::from_u8(code)
        .map(|o| o.name().to_string())
        .unwrap_or_else(|| format!("UNKNOWN(0x{code:02x})"))
}

/// FTMS Training Status (`0x2AD3`, BT SIG FTMS 1.0 Section 4.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum FtmsTrainingStatus {
    Other = 0x00,
    Idle = 0x01,
    WarmingUp = 0x02,
    ManualMode = 0x0D,
    PreWorkout = 0x0E,
    PostWorkout = 0x0F,
}

/// Encodes `0x2AD3` Training Status (`[flags=0x00, status_code]`).
pub fn encode_training_status(status: FtmsTrainingStatus) -> [u8; 2] {
    [0x00, status as u8]
}

/// Encodes `0x2ACC` Fitness Machine Feature (8 bytes).
///
/// Advertises:
/// - Machine features (`0x86 0x40 0x00 0x00`):
///   Cadence (`0x02`) | Total Distance (`0x04`) | Resistance Level (`0x80`) |
///   Power Measurement (`0x40` in byte 1).
/// - Target setting features (`0x0C 0x20 0x00 0x00`):
///   Resistance Target (`0x04`) | Power Target (`0x08`) |
///   Indoor Bike Simulation Parameters (`0x20` in byte 5).
pub const fn encode_features() -> [u8; 8] {
    [0x86, 0x40, 0x00, 0x00, 0x0C, 0x20, 0x00, 0x00]
}

/// Encodes `0x2AD8` Supported Power Range (6 bytes LE `<HHH`).
pub fn encode_supported_power_range(range: SimPowerRange) -> [u8; 6] {
    let min_le = range.minimum.to_le_bytes();
    let max_le = range.maximum.to_le_bytes();
    let inc_le = range.increment.to_le_bytes();
    [
        min_le[0], min_le[1], max_le[0], max_le[1], inc_le[0], inc_le[1],
    ]
}

/// Encodes `0x2AD6` Supported Resistance Level Range (6 bytes LE `<hhH`).
pub fn encode_supported_resistance_range(range: SimResistanceRange) -> [u8; 6] {
    let min_le = range.minimum.to_le_bytes();
    let max_le = range.maximum.to_le_bytes();
    let inc_le = range.increment.to_le_bytes();
    [
        min_le[0], min_le[1], max_le[0], max_le[1], inc_le[0], inc_le[1],
    ]
}

/// Encodes `0x2AD2` Indoor Bike Data (11 bytes, Flags `0x0054` LE).
///
/// Field layout:
/// - Bytes `0..2`: Flags `0x0054` LE (`[0x54, 0x00]`):
///   - bit 0 (`0x01`) = `0` -> Instantaneous Speed present (`u16` LE, `0.01 km/h`)
///   - bit 2 (`0x04`) = `1` -> Instantaneous Cadence present (`u16` LE, `0.5 rpm`)
///   - bit 4 (`0x10`) = `1` -> Total Distance present (`u24` LE, `1 m`)
///   - bit 6 (`0x40`) = `1` -> Instantaneous Power present (`i16` LE, `1 W`)
/// - Bytes `2..4`: Instantaneous Speed (`0.01 km/h`)
/// - Bytes `4..6`: Instantaneous Cadence (`0.5 rpm`)
/// - Bytes `6..9`: Total Distance (`u24` LE meters)
/// - Bytes `9..11`: Instantaneous Power (`i16` LE watts)
pub fn encode_indoor_bike_data(
    speed_kmh: f64,
    cadence_rpm: f64,
    total_distance_m: u32,
    power_watts: i16,
) -> [u8; 11] {
    let speed_raw = (speed_kmh.max(0.0) * 100.0)
        .round()
        .clamp(0.0, f64::from(u16::MAX)) as u16;
    let cadence_raw = (cadence_rpm.max(0.0) * 2.0)
        .round()
        .clamp(0.0, f64::from(u16::MAX)) as u16;
    let dist = total_distance_m & 0x00FF_FFFF;

    let speed_le = speed_raw.to_le_bytes();
    let cadence_le = cadence_raw.to_le_bytes();
    let power_le = power_watts.to_le_bytes();

    [
        0x54,
        0x00,
        speed_le[0],
        speed_le[1],
        cadence_le[0],
        cadence_le[1],
        (dist & 0xFF) as u8,
        ((dist >> 8) & 0xFF) as u8,
        ((dist >> 16) & 0xFF) as u8,
        power_le[0],
        power_le[1],
    ]
}

/// Encodes `0x2AD9` Control Point Response Indication (`[0x80, req_opcode, result_code]`).
pub const fn encode_control_point_response(request_opcode: u8, result_code: u8) -> [u8; 3] {
    [FTMS_RESPONSE_CODE, request_opcode, result_code]
}

/// Outbound `0x2ADA` Fitness Machine Status notifications.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FtmsStatusEvent {
    Reset,
    StoppedOrPausedByUser {
        control_info: u8,
    },
    StartedOrResumedByUser,
    TargetResistanceLevelChanged {
        level: i16,
    },
    TargetPowerChanged {
        watts: i16,
    },
    IndoorBikeSimulationParametersChanged {
        wind_raw: i16,
        grade_raw: i16,
        crr_raw: u8,
        cw_raw: u8,
    },
    ControlPermissionLost,
}

impl FtmsStatusEvent {
    pub fn encode(&self) -> Vec<u8> {
        match *self {
            Self::Reset => vec![0x01],
            Self::StoppedOrPausedByUser { control_info } => vec![0x02, control_info],
            Self::StartedOrResumedByUser => vec![0x04],
            Self::TargetResistanceLevelChanged { level } => {
                let le = level.to_le_bytes();
                vec![0x07, le[0], le[1]]
            }
            Self::TargetPowerChanged { watts } => {
                let le = watts.to_le_bytes();
                vec![0x08, le[0], le[1]]
            }
            Self::IndoorBikeSimulationParametersChanged {
                wind_raw,
                grade_raw,
                crr_raw,
                cw_raw,
            } => {
                let w = wind_raw.to_le_bytes();
                let g = grade_raw.to_le_bytes();
                vec![0x12, w[0], w[1], g[0], g[1], crr_raw, cw_raw]
            }
            Self::ControlPermissionLost => vec![0xFF],
        }
    }

    pub fn describe(&self) -> String {
        match *self {
            Self::Reset => "RESET".to_string(),
            Self::StoppedOrPausedByUser { control_info } => {
                format!("STOPPED_OR_PAUSED_BY_USER(control_info=0x{control_info:02x})")
            }
            Self::StartedOrResumedByUser => "STARTED_OR_RESUMED_BY_USER".to_string(),
            Self::TargetResistanceLevelChanged { level } => {
                format!("NEW_RESISTANCE(raw={level})")
            }
            Self::TargetPowerChanged { watts } => format!("NEW_POWER({watts}W)"),
            Self::IndoorBikeSimulationParametersChanged {
                wind_raw,
                grade_raw,
                crr_raw,
                cw_raw,
            } => format!(
                "NEW_INDOOR_BIKE_SIMULATION_PARAMETERS(wind={:.3}, grade={:.2}%, crr={:.4}, cw={:.2})",
                f64::from(wind_raw) / 1000.0,
                f64::from(grade_raw) / 100.0,
                f64::from(crr_raw) / 10000.0,
                f64::from(cw_raw) / 100.0
            ),
            Self::ControlPermissionLost => "CONTROL_PERMISSION_LOST".to_string(),
        }
    }
}

/// Parsed inbound write to `0x2AD9` Fitness Machine Control Point.
#[derive(Debug, Clone, PartialEq)]
pub enum FtmsControlRequest {
    RequestControl,
    Reset,
    SetTargetResistanceLevel {
        level: i16,
    },
    SetTargetPower {
        watts: i16,
    },
    StartOrResume,
    StopOrPause {
        control_info: u8,
    },
    SetIndoorBikeSimulationParameters {
        wind_raw: i16,
        grade_raw: i16,
        crr_raw: u8,
        cw_raw: u8,
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    },
    Unsupported {
        opcode: u8,
    },
    Malformed {
        opcode: Option<u8>,
        reason: String,
    },
}

impl FtmsControlRequest {
    pub fn opcode_byte(&self) -> u8 {
        match *self {
            Self::RequestControl => FtmsOpCode::RequestControl.as_u8(),
            Self::Reset => FtmsOpCode::Reset.as_u8(),
            Self::SetTargetResistanceLevel { .. } => FtmsOpCode::SetTargetResistanceLevel.as_u8(),
            Self::SetTargetPower { .. } => FtmsOpCode::SetTargetPower.as_u8(),
            Self::StartOrResume => FtmsOpCode::StartOrResume.as_u8(),
            Self::StopOrPause { .. } => FtmsOpCode::StopOrPause.as_u8(),
            Self::SetIndoorBikeSimulationParameters { .. } => {
                FtmsOpCode::SetIndoorBikeSimulationParameters.as_u8()
            }
            Self::Unsupported { opcode } => opcode,
            Self::Malformed { opcode, .. } => opcode.unwrap_or(0x00),
        }
    }

    pub fn describe(&self) -> String {
        match self {
            Self::RequestControl => "REQUEST_CONTROL".to_string(),
            Self::Reset => "RESET".to_string(),
            Self::SetTargetResistanceLevel { level } => {
                format!("SET_TARGET_RESISTANCE_LEVEL(level={level})")
            }
            Self::SetTargetPower { watts } => format!("SET_TARGET_POWER({watts}W)"),
            Self::StartOrResume => "START_OR_RESUME".to_string(),
            Self::StopOrPause { control_info } => {
                let kind = if *control_info == 0x02 {
                    "PAUSE"
                } else {
                    "STOP"
                };
                format!("STOP_OR_PAUSE({kind})")
            }
            Self::SetIndoorBikeSimulationParameters {
                wind_mps,
                grade_percent,
                crr,
                cw,
                ..
            } => format!(
                "SET_INDOOR_BIKE_SIMULATION_PARAMETERS(wind={wind_mps:.3}m/s, grade={grade_percent:.2}%, crr={crr:.4}, cw={cw:.2})"
            ),
            Self::Unsupported { opcode } => {
                format!(
                    "UNSUPPORTED_OPCODE({}: 0x{opcode:02x})",
                    opcode_name(*opcode)
                )
            }
            Self::Malformed { opcode, reason } => match opcode {
                Some(op) => format!("MALFORMED({}: {reason})", opcode_name(*op)),
                None => format!("MALFORMED({reason})"),
            },
        }
    }
}

/// Parses an inbound write payload on `0x2AD9` Control Point.
pub fn parse_control_point_request(raw: &[u8]) -> FtmsControlRequest {
    let Some(&op) = raw.first() else {
        return FtmsControlRequest::Malformed {
            opcode: None,
            reason: "empty payload".to_string(),
        };
    };

    match FtmsOpCode::from_u8(op) {
        Some(FtmsOpCode::RequestControl) => {
            if raw.len() != 1 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 1 byte, got {}", raw.len()),
                }
            } else {
                FtmsControlRequest::RequestControl
            }
        }
        Some(FtmsOpCode::Reset) => {
            if raw.len() != 1 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 1 byte, got {}", raw.len()),
                }
            } else {
                FtmsControlRequest::Reset
            }
        }
        Some(FtmsOpCode::SetTargetResistanceLevel) => {
            // Strict 3-byte sint16 LE `[0x04, lo, hi]`.
            if raw.len() != 3 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 3 bytes (sint16 LE), got {}", raw.len()),
                }
            } else {
                FtmsControlRequest::SetTargetResistanceLevel {
                    level: i16::from_le_bytes([raw[1], raw[2]]),
                }
            }
        }
        Some(FtmsOpCode::SetTargetPower) => {
            if raw.len() != 3 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 3 bytes (sint16 LE), got {}", raw.len()),
                }
            } else {
                FtmsControlRequest::SetTargetPower {
                    watts: i16::from_le_bytes([raw[1], raw[2]]),
                }
            }
        }
        Some(FtmsOpCode::StartOrResume) => {
            if raw.len() != 1 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 1 byte, got {}", raw.len()),
                }
            } else {
                FtmsControlRequest::StartOrResume
            }
        }
        Some(FtmsOpCode::StopOrPause) => {
            if raw.len() != 2 || (raw[1] != 0x01 && raw[1] != 0x02) {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!(
                        "expected 2 bytes with param 0x01 or 0x02, got len={}",
                        raw.len()
                    ),
                }
            } else {
                FtmsControlRequest::StopOrPause {
                    control_info: raw[1],
                }
            }
        }
        Some(FtmsOpCode::SetIndoorBikeSimulationParameters) => {
            if raw.len() != 7 {
                FtmsControlRequest::Malformed {
                    opcode: Some(op),
                    reason: format!("expected 7 bytes (<hhBB), got {}", raw.len()),
                }
            } else {
                let wind_raw = i16::from_le_bytes([raw[1], raw[2]]);
                let grade_raw = i16::from_le_bytes([raw[3], raw[4]]);
                let crr_raw = raw[5];
                let cw_raw = raw[6];
                FtmsControlRequest::SetIndoorBikeSimulationParameters {
                    wind_raw,
                    grade_raw,
                    crr_raw,
                    cw_raw,
                    wind_mps: f64::from(wind_raw) / 1000.0,
                    grade_percent: f64::from(grade_raw) / 100.0,
                    crr: f64::from(crr_raw) / 10000.0,
                    cw: f64::from(cw_raw) / 100.0,
                }
            }
        }
        _ => FtmsControlRequest::Unsupported { opcode: op },
    }
}

/// Formats a byte slice as lowercase space-separated hex (e.g. `"80 05 01"`).
pub fn format_hex(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(bytes.len() * 3 - 1);
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_invalid_control_point_requests() {
        assert_eq!(
            parse_control_point_request(&[0x00]),
            FtmsControlRequest::RequestControl
        );
        assert_eq!(
            parse_control_point_request(&[0x01]),
            FtmsControlRequest::Reset
        );
        assert_eq!(
            parse_control_point_request(&[0x04, 0x90, 0x01]),
            FtmsControlRequest::SetTargetResistanceLevel { level: 400 }
        );
        assert!(matches!(
            parse_control_point_request(&[0x04, 0x0A]),
            FtmsControlRequest::Malformed {
                opcode: Some(0x04),
                ..
            }
        ));
        assert_eq!(
            parse_control_point_request(&[0x05, 0xFA, 0x00]),
            FtmsControlRequest::SetTargetPower { watts: 250 }
        );
        assert_eq!(
            parse_control_point_request(&[0x07]),
            FtmsControlRequest::StartOrResume
        );
        assert_eq!(
            parse_control_point_request(&[0x08, 0x01]),
            FtmsControlRequest::StopOrPause { control_info: 0x01 }
        );
        assert!(matches!(
            parse_control_point_request(&[0x08, 0x03]),
            FtmsControlRequest::Malformed {
                opcode: Some(0x08),
                ..
            }
        ));
        assert_eq!(format_hex(&[0x80, 0x05, 0x01]), "80 05 01");
    }
}
