//! Pure-Rust ANT+ FE-C over BLE (`6e40fec1-...`) binary protocol codec.
//!
//! Complete 1:1 parity with `runtime/src/cyclestop_cyclekit_runtime/devices/fec.py`:
//! - All 9 FE-C pages:
//!   - Decoders: Page `0x10` (General FE Data), `0x19` (Specific Trainer Data),
//!     `0x36` (FE Capabilities), `0x47` (Command Status)
//!   - Encoders: Page `0x30` (Basic Resistance), `0x31` (Target Power),
//!     `0x32` (Wind Resistance), `0x33` (Track Resistance), `0x46` (Request Data Page)
//! - ANT+ serial framing (`0xA4`, length, msg id, channel, 8-byte page, XOR checksum)
//! - Stateless notification slicing (`iter_fec_pages`) and stateful chunk reassembly
//!   (`FecStreamFramer`) with corrupt-frame / bad-checksum rejection
//! - Exact Python `round()` semantics via `f64::round_ties_even()` (Plan §2.3)

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::domain::{CapabilitySummary, DeviceProtocol, PowerRange};
use crate::error::CycleKitCoreError;

/// ANT+ FE-C over BLE primary service UUID.
pub const FEC_SERVICE_UUID: &str = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e";
/// ANT+ FE-C over BLE TX notify characteristic UUID (trainer -> host).
pub const FEC_TX_UUID: &str = "6e40fec2-b5a3-f393-e0a9-e50e24dcca9e";
/// ANT+ FE-C over BLE RX write characteristic UUID (host -> trainer).
pub const FEC_RX_UUID: &str = "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e";

/// ANT+ frame sync byte.
pub const FEC_SYNC_BYTE: u8 = 0xA4;
/// ANT+ Broadcast Data message ID (`0x4E`, trainer -> host).
pub const FEC_MSG_BROADCAST_DATA: u8 = 0x4E;
/// ANT+ Acknowledged Data message ID (`0x4F`, host -> trainer).
pub const FEC_MSG_ACKNOWLEDGED_DATA: u8 = 0x4F;
/// Standard FE-C BLE UART channel number.
pub const FEC_DEFAULT_CHANNEL: u8 = 0x05;

/// Page `0x10` (16): General FE Data (speed).
pub const FEC_PAGE_GENERAL_FE_DATA: u8 = 0x10;
/// Page `0x19` (25): Specific Trainer/Stationary Bike Data (power, cadence).
pub const FEC_PAGE_SPECIFIC_TRAINER_DATA: u8 = 0x19;
/// Page `0x30` (48): Basic Resistance (0..=200 in 0.5% increments).
pub const FEC_PAGE_BASIC_RESISTANCE: u8 = 0x30;
/// Page `0x31` (49): Target Power (0..=4000W in 0.25W increments).
pub const FEC_PAGE_TARGET_POWER: u8 = 0x31;
/// Page `0x32` (50): Wind Resistance.
pub const FEC_PAGE_WIND_RESISTANCE: u8 = 0x32;
/// Page `0x33` (51): Track Resistance (grade + rolling resistance).
pub const FEC_PAGE_TRACK_RESISTANCE: u8 = 0x33;
/// Page `0x36` (54): FE Capabilities.
pub const FEC_PAGE_FE_CAPABILITIES: u8 = 0x36;
/// Page `0x46` (70): Request Data Page.
pub const FEC_PAGE_REQUEST_DATA_PAGE: u8 = 0x46;
/// Page `0x47` (71): Command Status.
pub const FEC_PAGE_COMMAND_STATUS: u8 = 0x47;

/// FE-C post-write ACK grace window in milliseconds (`ble.py:50` `FEC_ACK_GRACE_SECONDS = 0.05`).
pub const FEC_ACK_GRACE_MS: u64 = 50;

/// Default FE-C supported power range (`ble.py:49`).
pub const FEC_POWER_RANGE: PowerRange = PowerRange {
    minimum: 0.0,
    maximum: 2000.0,
    increment: 1.0,
};

/// Decoded Page `0x10` General FE Data.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecGeneralData {
    /// Speed in km/h (`0.001 m/s * 3.6`, or `None` when raw value is `0xFFFF`).
    pub speed_kmh: Option<f64>,
}

/// Decoded Page `0x19` Specific Trainer Data.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecTrainerData {
    /// Instantaneous power in watts (`12-bit`, or `None` when raw value is `0xFFF`).
    pub instant_power: Option<f64>,
    /// Instantaneous cadence in rpm (`8-bit`, or `None` when raw value is `0xFF`).
    pub instant_cadence: Option<f64>,
}

/// Decoded Page `0x36` FE Capabilities.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecCapabilities {
    pub basic_resistance: bool,
    pub target_power: bool,
    pub simulation: bool,
    /// Maximum resistance in Newtons, or `None` when raw value is `0xFFFF`.
    pub max_resistance_n: Option<u16>,
}

/// Decoded Page `0x47` Command Status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecCommandStatus {
    pub last_command_id: u8,
    pub sequence: u8,
    pub status_code: u8,
    pub status_name: String,
}

/// Quantized wind-resistance byte triplet used for deduplicating Page `0x32` writes (`ble.py:528-533`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecWindKey {
    pub cw_byte: u8,
    pub wind_byte: u8,
    pub drafting_byte: u8,
}

impl FecWindKey {
    pub fn as_tuple(self) -> (u8, u8, u8) {
        (self.cw_byte, self.wind_byte, self.drafting_byte)
    }
}

/// Encoded Page `0x32` Wind Resistance frame plus deduplication key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FecWindResistanceEncoded {
    pub frame: Vec<u8>,
    pub wind_key: FecWindKey,
}

/// Tagged union returned by [`parse_fec_page`] for incoming trainer data pages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FecDecodedPage {
    GeneralFeData { data: FecGeneralData },
    SpecificTrainerData { data: FecTrainerData },
    FeCapabilities { capabilities: FecCapabilities },
    CommandStatus { status: FecCommandStatus },
    Unknown { page_id: u8, page: Vec<u8> },
}

/// Computes the ANT+ XOR checksum over `data`.
pub fn xor_checksum(data: &[u8]) -> u8 {
    data.iter().fold(0u8, |acc, &b| acc ^ b)
}

/// Maps an ANT+ FE-C Page `0x47` status byte to its canonical Python Oracle status name.
pub fn fec_command_status_name(status_code: u8) -> &'static str {
    match status_code {
        0 => "SUCCESS",
        1 => "OPERATION_FAILED",
        2 => "NOT_SUPPORTED",
        3 => "INVALID_PARAMETER",
        4 => "PENDING",
        255 => "UNINITIALIZED",
        _ => "UNCONFIRMED",
    }
}

/// Wraps an 8-byte FE-C data page in a 13-byte ANT+ Acknowledged Data frame (`msg_id = 0x4F`, `channel = 0x05`).
pub fn build_fec_frame(page: &[u8]) -> Result<Vec<u8>, CycleKitCoreError> {
    build_fec_frame_with_header(page, FEC_MSG_ACKNOWLEDGED_DATA, FEC_DEFAULT_CHANNEL)
}

/// Wraps an 8-byte FE-C data page in a 13-byte ANT+ frame with explicit `msg_id` and `channel`.
pub fn build_fec_frame_with_header(
    page: &[u8],
    msg_id: u8,
    channel: u8,
) -> Result<Vec<u8>, CycleKitCoreError> {
    if page.len() != 8 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FE-C data page must be 8 bytes, got {}", page.len()),
        });
    }
    let mut frame = Vec::with_capacity(13);
    frame.push(FEC_SYNC_BYTE);
    frame.push(0x09);
    frame.push(msg_id);
    frame.push(channel);
    frame.extend_from_slice(page);
    let checksum = xor_checksum(&frame);
    frame.push(checksum);
    Ok(frame)
}

/// Extracts all checksum-validated 8-byte FE-C data pages from a BLE UART notification payload.
///
/// Exact 1:1 parity with `fec.py:iter_fec_pages`: skips leading noise, invalid lengths (`< 9`),
/// truncated trailing bytes, and corrupted XOR checksums while recovering subsequent valid frames.
pub fn iter_fec_pages(raw: &[u8]) -> Vec<[u8; 8]> {
    let mut pages = Vec::new();
    let mut index = 0usize;
    let total = raw.len();
    while index + 4 <= total {
        if raw[index] != FEC_SYNC_BYTE {
            index += 1;
            continue;
        }
        let msg_len = usize::from(raw[index + 1]);
        let frame_len = msg_len + 4;
        if msg_len < 9 || index + frame_len > total {
            index += 1;
            continue;
        }
        let frame = &raw[index..index + frame_len];
        if xor_checksum(&frame[..frame_len - 1]) != frame[frame_len - 1] {
            index += 1;
            continue;
        }
        let mut page = [0u8; 8];
        page.copy_from_slice(&frame[4..12]);
        pages.push(page);
        index += frame_len;
    }
    pages
}

/// Stateful stream reassembler for FE-C frames split across multiple BLE UART notifications.
///
/// Retains only incomplete trailing sync fragments between calls while discarding leading junk,
/// invalid lengths, and corrupted checksums.
#[derive(Debug, Clone, Default)]
pub struct FecStreamFramer {
    buffer: Vec<u8>,
}

impl FecStreamFramer {
    const MAX_BUFFER_BYTES: usize = 512;

    pub fn new() -> Self {
        Self { buffer: Vec::new() }
    }

    pub fn clear(&mut self) {
        self.buffer.clear();
    }

    pub fn buffered_len(&self) -> usize {
        self.buffer.len()
    }

    /// Appends a new BLE chunk and returns all complete checksum-verified 8-byte FE-C pages.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<[u8; 8]> {
        if !chunk.is_empty() {
            self.buffer.extend_from_slice(chunk);
        }
        if self.buffer.len() > Self::MAX_BUFFER_BYTES {
            let drain_to = self.buffer.len() - Self::MAX_BUFFER_BYTES;
            self.buffer.drain(..drain_to);
        }

        let mut pages = Vec::new();
        let mut index = 0usize;

        while index < self.buffer.len() {
            if self.buffer[index] != FEC_SYNC_BYTE {
                index += 1;
                continue;
            }
            if index + 2 > self.buffer.len() {
                // Need length byte from next chunk.
                break;
            }
            let msg_len = usize::from(self.buffer[index + 1]);
            if !(9..=32).contains(&msg_len) {
                // Invalid FE-C data message length; treat sync byte as false positive.
                index += 1;
                continue;
            }
            let frame_len = msg_len + 4;
            if index + frame_len > self.buffer.len() {
                // Incomplete frame at tail. Before stalling on a noisy `0xA4 <len>` prefix,
                // check if a complete checksum-verified frame already starts later in the buffer.
                let mut found_later_valid = false;
                let mut probe = index + 1;
                while probe + 2 <= self.buffer.len() {
                    if self.buffer[probe] == FEC_SYNC_BYTE {
                        let probe_len = usize::from(self.buffer[probe + 1]);
                        let probe_frame_len = probe_len + 4;
                        if (9..=32).contains(&probe_len)
                            && probe + probe_frame_len <= self.buffer.len()
                        {
                            let candidate = &self.buffer[probe..probe + probe_frame_len];
                            if xor_checksum(&candidate[..probe_frame_len - 1])
                                == candidate[probe_frame_len - 1]
                            {
                                found_later_valid = true;
                                break;
                            }
                        }
                    }
                    probe += 1;
                }
                if found_later_valid {
                    index += 1;
                    continue;
                }
                break;
            }
            let frame = &self.buffer[index..index + frame_len];
            if xor_checksum(&frame[..frame_len - 1]) != frame[frame_len - 1] {
                index += 1;
                continue;
            }
            let mut page = [0u8; 8];
            page.copy_from_slice(&frame[4..12]);
            pages.push(page);
            index += frame_len;
        }

        if index > 0 {
            self.buffer.drain(..index);
        }
        pages
    }
}

/// Parses Page `0x10` (16) General FE Data.
pub fn parse_general_fe_data(page: &[u8]) -> Result<FecGeneralData, CycleKitCoreError> {
    validate_page(page, FEC_PAGE_GENERAL_FE_DATA)?;
    let speed_raw = u16::from_le_bytes([page[4], page[5]]);
    let speed_kmh = if speed_raw == 0xFFFF {
        None
    } else {
        Some(f64::from(speed_raw) * 0.0036)
    };
    Ok(FecGeneralData { speed_kmh })
}

/// Parses Page `0x19` (25) Specific Trainer Data.
pub fn parse_specific_trainer_data(page: &[u8]) -> Result<FecTrainerData, CycleKitCoreError> {
    validate_page(page, FEC_PAGE_SPECIFIC_TRAINER_DATA)?;
    let cadence_raw = page[2];
    let instant_cadence = if cadence_raw == 0xFF {
        None
    } else {
        Some(f64::from(cadence_raw))
    };
    let power_raw = u16::from(page[5]) | (u16::from(page[6] & 0x0F) << 8);
    let instant_power = if power_raw == 0x0FFF {
        None
    } else {
        Some(f64::from(power_raw))
    };
    Ok(FecTrainerData {
        instant_power,
        instant_cadence,
    })
}

/// Parses Page `0x36` (54) FE Capabilities.
pub fn parse_fe_capabilities(page: &[u8]) -> Result<FecCapabilities, CycleKitCoreError> {
    validate_page(page, FEC_PAGE_FE_CAPABILITIES)?;
    let max_raw = u16::from_le_bytes([page[5], page[6]]);
    let max_resistance_n = if max_raw == 0xFFFF {
        None
    } else {
        Some(max_raw)
    };
    let bits = page[7];
    Ok(FecCapabilities {
        basic_resistance: (bits & 0x01) != 0,
        target_power: (bits & 0x02) != 0,
        simulation: (bits & 0x04) != 0,
        max_resistance_n,
    })
}

/// Parses Page `0x47` (71) Command Status.
pub fn parse_command_status(page: &[u8]) -> Result<FecCommandStatus, CycleKitCoreError> {
    validate_page(page, FEC_PAGE_COMMAND_STATUS)?;
    let status_code = page[3];
    Ok(FecCommandStatus {
        last_command_id: page[1],
        sequence: page[2],
        status_code,
        status_name: fec_command_status_name(status_code).to_string(),
    })
}

/// Dispatches an 8-byte FE-C page to its typed decoder.
pub fn parse_fec_page(page: &[u8]) -> Result<FecDecodedPage, CycleKitCoreError> {
    if page.len() != 8 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FE-C data page must be 8 bytes, got {}", page.len()),
        });
    }
    match page[0] {
        FEC_PAGE_GENERAL_FE_DATA => Ok(FecDecodedPage::GeneralFeData {
            data: parse_general_fe_data(page)?,
        }),
        FEC_PAGE_SPECIFIC_TRAINER_DATA => Ok(FecDecodedPage::SpecificTrainerData {
            data: parse_specific_trainer_data(page)?,
        }),
        FEC_PAGE_FE_CAPABILITIES => Ok(FecDecodedPage::FeCapabilities {
            capabilities: parse_fe_capabilities(page)?,
        }),
        FEC_PAGE_COMMAND_STATUS => Ok(FecDecodedPage::CommandStatus {
            status: parse_command_status(page)?,
        }),
        page_id => Ok(FecDecodedPage::Unknown {
            page_id,
            page: page.to_vec(),
        }),
    }
}

/// Encodes Page `0x46` (70) Request Data Page frame.
pub fn encode_request_data_page(page_number: u8) -> Vec<u8> {
    let page = [
        FEC_PAGE_REQUEST_DATA_PAGE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0x01,
        page_number,
        0x01,
    ];
    build_fec_frame(&page).expect("8-byte page is always valid")
}

/// Encodes Page `0x30` (48) Basic Resistance frame (`level` in `0..=200`, 0.5% per unit).
pub fn encode_basic_resistance(level: i32) -> Result<Vec<u8>, CycleKitCoreError> {
    if !(0..=200).contains(&level) {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FE-C basic resistance level must be between 0 and 200 (0.0%..100.0%)"
                .to_string(),
        });
    }
    let page = [
        FEC_PAGE_BASIC_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        level as u8,
    ];
    build_fec_frame(&page)
}

/// Encodes Page `0x31` (49) Target Power frame (`watts` in `0..=4000`, 0.25W per unit).
pub fn encode_target_power(watts: i32) -> Result<Vec<u8>, CycleKitCoreError> {
    if !(0..=4000).contains(&watts) {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FE-C target power must be between 0 and 4000 watts".to_string(),
        });
    }
    let raw = (watts * 4) as u16;
    let raw_le = raw.to_le_bytes();
    let page = [
        FEC_PAGE_TARGET_POWER,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        raw_le[0],
        raw_le[1],
    ];
    build_fec_frame(&page)
}

/// Encodes Page `0x32` (50) Wind Resistance frame plus quantized deduplication key.
///
/// Exact clamping and ties-to-even rounding parity with `fec.py:165-175`.
pub fn encode_wind_resistance(
    wind_mps: f64,
    cw: f64,
    drafting_factor: f64,
) -> Result<FecWindResistanceEncoded, CycleKitCoreError> {
    if !wind_mps.is_finite() || !cw.is_finite() || !drafting_factor.is_finite() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FE-C wind resistance parameters must be finite numbers".to_string(),
        });
    }
    let cw_clamped = cw.clamp(0.0, 1.86);
    let wind_kmh_clamped = (wind_mps * 3.6).clamp(-127.0, 127.0);
    let drafting_clamped = drafting_factor.clamp(0.0, 1.0);

    let cw_byte = (cw_clamped / 0.01).round_ties_even() as u8;
    let wind_byte = (wind_kmh_clamped + 127.0).round_ties_even() as u8;
    let drafting_byte = (drafting_clamped / 0.01).round_ties_even() as u8;

    let page = [
        FEC_PAGE_WIND_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        cw_byte,
        wind_byte,
        drafting_byte,
    ];
    let frame = build_fec_frame(&page)?;
    Ok(FecWindResistanceEncoded {
        frame,
        wind_key: FecWindKey {
            cw_byte,
            wind_byte,
            drafting_byte,
        },
    })
}

/// Encodes Page `0x33` (51) Track Resistance frame (`grade_percent` clamped to `-200..=200`, `crr` clamped to `0..=0.0127`).
///
/// Exact clamping and ties-to-even rounding parity with `fec.py:178-187`.
pub fn encode_track_resistance(grade_percent: f64, crr: f64) -> Result<Vec<u8>, CycleKitCoreError> {
    if !grade_percent.is_finite() || !crr.is_finite() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "FE-C track resistance parameters must be finite numbers".to_string(),
        });
    }
    let grade_clamped = grade_percent.clamp(-200.0, 200.0);
    let crr_clamped = crr.clamp(0.0, 0.0127);

    let grade_raw = ((grade_clamped + 200.0) / 0.01).round_ties_even() as u16;
    let crr_byte = (crr_clamped / 5e-5).round_ties_even() as u8;

    let grade_le = grade_raw.to_le_bytes();
    let page = [
        FEC_PAGE_TRACK_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        grade_le[0],
        grade_le[1],
        crr_byte,
    ];
    build_fec_frame(&page)
}

/// Builds a `CapabilitySummary` from optional FE-C Page `0x36` capabilities (`ble.py:243-262`).
pub fn fec_capability_summary(caps: Option<&FecCapabilities>) -> CapabilitySummary {
    let erg = caps.is_none_or(|c| c.target_power);
    let sim = caps.is_none_or(|c| c.simulation);
    let manual = caps.is_none_or(|c| c.basic_resistance);
    let mut unsupported_reasons = HashMap::new();
    if !manual {
        unsupported_reasons.insert(
            "manual".to_string(),
            "trainer does not advertise basic resistance support".to_string(),
        );
    }
    CapabilitySummary {
        erg,
        free_ride: true,
        sim,
        supports_simulation: sim,
        manual,
        protocol: Some(DeviceProtocol::Fec),
        power_range: Some(FEC_POWER_RANGE),
        resistance_range: None,
        unsupported_reasons,
    }
}

fn validate_page(page: &[u8], expected_page_id: u8) -> Result<(), CycleKitCoreError> {
    if page.len() != 8 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!("FE-C data page must be 8 bytes, got {}", page.len()),
        });
    }
    if page[0] != expected_page_id {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "expected FE-C page 0x{expected_page_id:02x}, got 0x{:02x}",
                page[0]
            ),
        });
    }
    Ok(())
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
    fn stream_framer_reassembles_split_thinkrider_frames_and_rejects_noise() {
        let p16 = decode_hex("a4094e05101941000000ff1445");
        let p25 = decode_hex("a4094e051900000000000010ef");
        let mut corrupt = encode_target_power(200).unwrap();
        *corrupt.last_mut().unwrap() ^= 0xFF;

        let mut stream = Vec::new();
        stream.extend_from_slice(&[0x00, 0x11, 0x22]);
        stream.extend_from_slice(&p16);
        stream.extend_from_slice(&corrupt);
        stream.extend_from_slice(&p25);

        let mut framer = FecStreamFramer::new();
        let mut pages = Vec::new();
        for chunk in stream.chunks(5) {
            pages.extend(framer.push(chunk));
        }
        assert_eq!(pages.len(), 2);
        assert_eq!(encode_hex(&pages[0]), "101941000000ff14");
        assert_eq!(encode_hex(&pages[1]), "1900000000000010");
        assert_eq!(framer.buffered_len(), 0);
    }

    #[test]
    fn fec_capability_summary_defaults_and_non_finite_guards() {
        let default_caps = fec_capability_summary(None);
        assert!(default_caps.erg);
        assert!(default_caps.sim);
        assert!(default_caps.manual);
        assert_eq!(default_caps.protocol, Some(DeviceProtocol::Fec));
        assert_eq!(default_caps.power_range, Some(FEC_POWER_RANGE));

        let no_basic = FecCapabilities {
            basic_resistance: false,
            target_power: true,
            simulation: true,
            max_resistance_n: Some(1500),
        };
        let caps = fec_capability_summary(Some(&no_basic));
        assert!(!caps.manual);
        assert_eq!(
            caps.unsupported_reasons.get("manual").map(String::as_str),
            Some("trainer does not advertise basic resistance support")
        );

        assert!(build_fec_frame(&[0u8; 7]).is_err());
        assert!(encode_wind_resistance(f64::NAN, 0.51, 1.0).is_err());
        assert!(encode_track_resistance(f64::INFINITY, 0.004).is_err());
    }

    #[test]
    fn fec_stream_framer_recovers_from_noisy_sync_byte_with_large_length() {
        let valid_page = [0x19, 0x00, 0x5A, 0x00, 0x00, 0xC8, 0x00, 0x10];
        let valid_frame =
            build_fec_frame_with_header(&valid_page, FEC_MSG_BROADCAST_DATA, FEC_DEFAULT_CHANNEL)
                .unwrap();
        // Prepend noisy `0xA4 0x1E` (claims 34-byte frame!) directly before a valid 13-byte frame.
        let mut noisy = vec![FEC_SYNC_BYTE, 0x1E, 0xFF];
        noisy.extend_from_slice(&valid_frame);

        let mut framer = FecStreamFramer::new();
        let pages = framer.push(&noisy);
        assert_eq!(pages, vec![valid_page]);
        assert_eq!(framer.buffered_len(), 0);
    }
}
