//! ANT+ FE-C over BLE (`6e40fec1` / `6e40fec2` TX / `6e40fec3` RX) peripheral codec.
//!
//! Implements 13-byte ANT+ framing (`0xA4, 0x09, msg_id, channel=0x05, page[8], xor_checksum`),
//! TX encoders for Pages `0x10`, `0x19`, `0x36`, `0x47`, and stateful RX frame extraction +
//! decoding for Pages `0x30`, `0x31`, `0x32`, `0x33`, `0x46`.

/// ANT+ frame sync byte.
pub const FEC_SYNC_BYTE: u8 = 0xA4;
/// ANT+ standard data payload length (channel byte + 8-byte data page = 9).
pub const FEC_DATA_MSG_LEN: u8 = 0x09;
/// ANT+ Broadcast Data message ID (`0x4E`, peripheral -> central).
pub const FEC_MSG_BROADCAST_DATA: u8 = 0x4E;
/// ANT+ Acknowledged Data message ID (`0x4F`, central -> peripheral).
pub const FEC_MSG_ACKNOWLEDGED_DATA: u8 = 0x4F;
/// Standard FE-C over BLE UART channel number.
pub const FEC_DEFAULT_CHANNEL: u8 = 0x05;

/// Page `0x10` (16): General FE Data (speed).
pub const FEC_PAGE_GENERAL_FE_DATA: u8 = 0x10;
/// Page `0x19` (25): Specific Trainer Data (cadence, 12-bit instant power).
pub const FEC_PAGE_SPECIFIC_TRAINER_DATA: u8 = 0x19;
/// Page `0x30` (48): Basic Resistance (`0..=200` in `0.5%`).
pub const FEC_PAGE_BASIC_RESISTANCE: u8 = 0x30;
/// Page `0x31` (49): Target Power (`0.25 W` units).
pub const FEC_PAGE_TARGET_POWER: u8 = 0x31;
/// Page `0x32` (50): Wind Resistance.
pub const FEC_PAGE_WIND_RESISTANCE: u8 = 0x32;
/// Page `0x33` (51): Track Resistance (grade + crr).
pub const FEC_PAGE_TRACK_RESISTANCE: u8 = 0x33;
/// Page `0x36` (54): FE Capabilities.
pub const FEC_PAGE_FE_CAPABILITIES: u8 = 0x36;
/// Page `0x46` (70): Request Data Page.
pub const FEC_PAGE_REQUEST_DATA_PAGE: u8 = 0x46;
/// Page `0x47` (71): Command Status.
pub const FEC_PAGE_COMMAND_STATUS: u8 = 0x47;

/// Page `0x47` Command Status codes.
pub const FEC_STATUS_SUCCESS: u8 = 0;
pub const FEC_STATUS_OPERATION_FAILED: u8 = 1;
pub const FEC_STATUS_NOT_SUPPORTED: u8 = 2;
pub const FEC_STATUS_INVALID_PARAMETER: u8 = 3;
pub const FEC_STATUS_PENDING: u8 = 4;

/// Computes the ANT+ XOR checksum over `bytes`.
pub fn xor_checksum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |acc, &b| acc ^ b)
}

/// Wraps an 8-byte FE-C data page into a 13-byte ANT+ frame with explicit `msg_id` and `channel`.
pub fn wrap_fec_frame(page: &[u8; 8], msg_id: u8, channel: u8) -> [u8; 13] {
    let mut frame = [0u8; 13];
    frame[0] = FEC_SYNC_BYTE;
    frame[1] = FEC_DATA_MSG_LEN;
    frame[2] = msg_id;
    frame[3] = channel;
    frame[4..12].copy_from_slice(page);
    frame[12] = xor_checksum(&frame[..12]);
    frame
}

/// Wraps an 8-byte FE-C page into a 13-byte TX Broadcast Data frame (`0x4E`, channel `0x05`).
pub fn wrap_fec_tx_frame(page: &[u8; 8]) -> [u8; 13] {
    wrap_fec_frame(page, FEC_MSG_BROADCAST_DATA, FEC_DEFAULT_CHANNEL)
}

/// Encodes TX Page `0x10` General FE Data (speed in `0.001 m/s`) as a 13-byte ANT+ frame.
pub fn encode_general_fe_data(
    speed_kmh: f64,
    elapsed_quarter_secs: u8,
    distance_meters_mod256: u8,
) -> [u8; 13] {
    let speed_raw: u16 = if speed_kmh.is_finite() && speed_kmh >= 0.0 {
        ((speed_kmh / 3.6) * 1000.0).round().clamp(0.0, 65_534.0) as u16
    } else {
        0xFFFF
    };
    let speed_le = speed_raw.to_le_bytes();
    let page = [
        FEC_PAGE_GENERAL_FE_DATA,
        0x19, // Equipment Type: Trainer / Stationary Bike
        elapsed_quarter_secs,
        distance_meters_mod256,
        speed_le[0],
        speed_le[1],
        0xFF, // Heart rate invalid / not reported on trainer page
        0x34, // Capabilities: distance enabled + FE state = IN_USE
    ];
    wrap_fec_tx_frame(&page)
}

/// Encodes TX Page `0x19` Specific Trainer Data (cadence `u8`, 12-bit instant power) as a 13-byte ANT+ frame.
pub fn encode_specific_trainer_data(
    update_event_count: u8,
    cadence_rpm: f64,
    instant_power_watts: i16,
    accumulated_power_watts: u16,
) -> [u8; 13] {
    let cadence_byte = if cadence_rpm.is_finite() && cadence_rpm >= 0.0 {
        cadence_rpm.round().clamp(0.0, 254.0) as u8
    } else {
        0xFF
    };
    let power_u16 = instant_power_watts.clamp(0, 4094) as u16;
    let accum_le = accumulated_power_watts.to_le_bytes();
    let page = [
        FEC_PAGE_SPECIFIC_TRAINER_DATA,
        update_event_count,
        cadence_byte,
        accum_le[0],
        accum_le[1],
        (power_u16 & 0xFF) as u8,
        ((power_u16 >> 8) & 0x0F) as u8,
        0x30, // FE state = IN_USE
    ];
    wrap_fec_tx_frame(&page)
}

/// Encodes TX Page `0x36` FE Capabilities (`basic_resistance | target_power | simulation`) as a 13-byte ANT+ frame.
pub fn encode_fe_capabilities(
    basic_resistance: bool,
    target_power: bool,
    simulation: bool,
    max_resistance_n: Option<u16>,
) -> [u8; 13] {
    let max_le = max_resistance_n.unwrap_or(0xFFFF).to_le_bytes();
    let mut caps_bits = 0u8;
    if basic_resistance {
        caps_bits |= 0x01;
    }
    if target_power {
        caps_bits |= 0x02;
    }
    if simulation {
        caps_bits |= 0x04;
    }
    let page = [
        FEC_PAGE_FE_CAPABILITIES,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        max_le[0],
        max_le[1],
        caps_bits,
    ];
    wrap_fec_tx_frame(&page)
}

/// Encodes TX Page `0x47` Command Status (`last_command_id`, `sequence`, `status_code`) as a 13-byte ANT+ frame.
pub fn encode_command_status(last_command_id: u8, sequence: u8, status_code: u8) -> [u8; 13] {
    let page = [
        FEC_PAGE_COMMAND_STATUS,
        last_command_id,
        sequence,
        status_code,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ];
    wrap_fec_tx_frame(&page)
}

/// Human-readable label for a FE-C Page `0x47` status code.
pub fn fec_status_name(status_code: u8) -> &'static str {
    match status_code {
        FEC_STATUS_SUCCESS => "SUCCESS",
        FEC_STATUS_OPERATION_FAILED => "OPERATION_FAILED",
        FEC_STATUS_NOT_SUPPORTED => "NOT_SUPPORTED",
        FEC_STATUS_INVALID_PARAMETER => "INVALID_PARAMETER",
        FEC_STATUS_PENDING => "PENDING",
        _ => "UNKNOWN",
    }
}

/// Human-readable label for an FE-C control page ID.
pub fn fec_page_name(page_id: u8) -> String {
    match page_id {
        FEC_PAGE_GENERAL_FE_DATA => "PAGE_0x10_GENERAL_FE".to_string(),
        FEC_PAGE_SPECIFIC_TRAINER_DATA => "PAGE_0x19_TRAINER_DATA".to_string(),
        FEC_PAGE_BASIC_RESISTANCE => "PAGE_0x30_BASIC_RESISTANCE".to_string(),
        FEC_PAGE_TARGET_POWER => "PAGE_0x31_TARGET_POWER".to_string(),
        FEC_PAGE_WIND_RESISTANCE => "PAGE_0x32_WIND_RESISTANCE".to_string(),
        FEC_PAGE_TRACK_RESISTANCE => "PAGE_0x33_TRACK_RESISTANCE".to_string(),
        FEC_PAGE_FE_CAPABILITIES => "PAGE_0x36_CAPABILITIES".to_string(),
        FEC_PAGE_REQUEST_DATA_PAGE => "PAGE_0x46_REQUEST_PAGE".to_string(),
        FEC_PAGE_COMMAND_STATUS => "PAGE_0x47_COMMAND_STATUS".to_string(),
        other => format!("PAGE_0x{other:02X}"),
    }
}

/// Parsed inbound FE-C RX (`6e40fec3`) control request page.
#[derive(Debug, Clone, PartialEq)]
pub enum FecControlRequest {
    BasicResistance {
        level: u8,
    },
    TargetPower {
        raw_quarter_watts: u16,
        watts: i16,
    },
    WindResistance {
        cw_kg_per_m: f64,
        wind_mps: f64,
        drafting_factor: f64,
    },
    TrackResistance {
        grade_percent: f64,
        crr: f64,
    },
    RequestDataPage {
        requested_page: u8,
    },
    Unsupported {
        page_id: u8,
    },
}

impl FecControlRequest {
    pub fn page_id(&self) -> u8 {
        match *self {
            Self::BasicResistance { .. } => FEC_PAGE_BASIC_RESISTANCE,
            Self::TargetPower { .. } => FEC_PAGE_TARGET_POWER,
            Self::WindResistance { .. } => FEC_PAGE_WIND_RESISTANCE,
            Self::TrackResistance { .. } => FEC_PAGE_TRACK_RESISTANCE,
            Self::RequestDataPage { .. } => FEC_PAGE_REQUEST_DATA_PAGE,
            Self::Unsupported { page_id } => page_id,
        }
    }

    pub fn describe(&self) -> String {
        match *self {
            Self::BasicResistance { level } => {
                format!(
                    "FE-C BASIC_RESISTANCE(level={level}, {:.1}%)",
                    f64::from(level) * 0.5
                )
            }
            Self::TargetPower {
                raw_quarter_watts,
                watts,
            } => format!(
                "FE-C TARGET_POWER({watts}W, raw={:.2}W)",
                f64::from(raw_quarter_watts) * 0.25
            ),
            Self::WindResistance {
                cw_kg_per_m,
                wind_mps,
                drafting_factor,
            } => format!(
                "FE-C WIND_RESISTANCE(cw={cw_kg_per_m:.2}, wind={wind_mps:.2}m/s, draft={drafting_factor:.2})"
            ),
            Self::TrackResistance { grade_percent, crr } => {
                format!("FE-C TRACK_RESISTANCE(grade={grade_percent:.2}%, crr={crr:.5})")
            }
            Self::RequestDataPage { requested_page } => {
                format!("FE-C REQUEST_DATA_PAGE(0x{requested_page:02X})")
            }
            Self::Unsupported { page_id } => format!("FE-C UNSUPPORTED_PAGE(0x{page_id:02X})"),
        }
    }
}

/// Parses an 8-byte FE-C RX data page into a [`FecControlRequest`].
pub fn parse_fec_rx_page(page: &[u8; 8]) -> FecControlRequest {
    match page[0] {
        FEC_PAGE_BASIC_RESISTANCE => FecControlRequest::BasicResistance { level: page[7] },
        FEC_PAGE_TARGET_POWER => {
            let raw_quarter_watts = u16::from_le_bytes([page[6], page[7]]);
            let watts = (f64::from(raw_quarter_watts) * 0.25)
                .round()
                .clamp(0.0, f64::from(i16::MAX)) as i16;
            FecControlRequest::TargetPower {
                raw_quarter_watts,
                watts,
            }
        }
        FEC_PAGE_WIND_RESISTANCE => {
            let cw_kg_per_m = if page[5] == 0xFF {
                0.51
            } else {
                f64::from(page[5]) * 0.01
            };
            let wind_mps = if page[6] == 0xFF {
                0.0
            } else {
                (f64::from(page[6]) - 127.0) / 3.6
            };
            let drafting_factor = if page[7] == 0xFF {
                1.0
            } else {
                f64::from(page[7]) * 0.01
            };
            FecControlRequest::WindResistance {
                cw_kg_per_m,
                wind_mps,
                drafting_factor,
            }
        }
        FEC_PAGE_TRACK_RESISTANCE => {
            let grade_raw = u16::from_le_bytes([page[5], page[6]]);
            let grade_percent = if grade_raw == 0xFFFF {
                0.0
            } else {
                f64::from(grade_raw) * 0.01 - 200.0
            };
            let crr = if page[7] == 0xFF {
                0.004
            } else {
                f64::from(page[7]) * 5e-5
            };
            FecControlRequest::TrackResistance { grade_percent, crr }
        }
        FEC_PAGE_REQUEST_DATA_PAGE => FecControlRequest::RequestDataPage {
            requested_page: page[6],
        },
        other => FecControlRequest::Unsupported { page_id: other },
    }
}

/// Stateful ANT+ RX stream framer for `6e40fec3` Write chunks.
///
/// Extracts checksum-validated 8-byte data pages from 13-byte ANT+ frames (`0x4F` Acknowledged
/// or `0x4E` Broadcast Data), handling split writes and leading noise safely.
#[derive(Debug, Clone, Default)]
pub struct FecRxFramer {
    buffer: Vec<u8>,
}

impl FecRxFramer {
    const MAX_BUFFER_BYTES: usize = 512;

    pub fn new() -> Self {
        Self { buffer: Vec::new() }
    }

    pub fn clear(&mut self) {
        self.buffer.clear();
    }

    /// Appends an inbound BLE write chunk and returns all valid extracted 8-byte FE-C pages.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<[u8; 8]> {
        if !chunk.is_empty() {
            self.buffer.extend_from_slice(chunk);
        }
        if self.buffer.len() > Self::MAX_BUFFER_BYTES {
            let drain_to = self.buffer.len() - Self::MAX_BUFFER_BYTES;
            self.buffer.drain(..drain_to);
        }

        let mut pages = Vec::new();
        let mut idx = 0usize;

        while idx < self.buffer.len() {
            if self.buffer[idx] != FEC_SYNC_BYTE {
                idx += 1;
                continue;
            }
            if idx + 2 > self.buffer.len() {
                break;
            }
            let msg_len = usize::from(self.buffer[idx + 1]);
            if !(9..=32).contains(&msg_len) {
                idx += 1;
                continue;
            }
            let frame_len = msg_len + 4;
            if idx + frame_len > self.buffer.len() {
                break;
            }
            let frame = &self.buffer[idx..idx + frame_len];
            let msg_id = frame[2];
            let valid_msg_id =
                msg_id == FEC_MSG_ACKNOWLEDGED_DATA || msg_id == FEC_MSG_BROADCAST_DATA;
            if !valid_msg_id || xor_checksum(&frame[..frame_len - 1]) != frame[frame_len - 1] {
                idx += 1;
                continue;
            }
            let mut page = [0u8; 8];
            page.copy_from_slice(&frame[4..12]);
            pages.push(page);
            idx += frame_len;
        }

        if idx > 0 {
            self.buffer.drain(..idx);
        }
        pages
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_tx_frames_with_valid_ant_checksums() {
        let p10 = encode_general_fe_data(36.0, 4, 10);
        assert_eq!(p10[0], FEC_SYNC_BYTE);
        assert_eq!(p10[1], 0x09);
        assert_eq!(p10[2], FEC_MSG_BROADCAST_DATA);
        assert_eq!(p10[3], FEC_DEFAULT_CHANNEL);
        assert_eq!(p10[4], FEC_PAGE_GENERAL_FE_DATA);
        assert_eq!(u16::from_le_bytes([p10[8], p10[9]]), 10_000);
        assert_eq!(xor_checksum(&p10[..12]), p10[12]);

        let p19 = encode_specific_trainer_data(7, 90.0, 245, 1000);
        assert_eq!(p19[4], FEC_PAGE_SPECIFIC_TRAINER_DATA);
        assert_eq!(p19[6], 90);
        assert_eq!(u16::from(p19[9]) | (u16::from(p19[10] & 0x0F) << 8), 245);
        assert_eq!(xor_checksum(&p19[..12]), p19[12]);

        let p36 = encode_fe_capabilities(true, true, true, Some(1000));
        assert_eq!(p36[4], FEC_PAGE_FE_CAPABILITIES);
        assert_eq!(p36[11], 0x07);
        assert_eq!(xor_checksum(&p36[..12]), p36[12]);

        let p47 = encode_command_status(FEC_PAGE_TARGET_POWER, 3, FEC_STATUS_SUCCESS);
        assert_eq!(p47[4], FEC_PAGE_COMMAND_STATUS);
        assert_eq!(p47[5], FEC_PAGE_TARGET_POWER);
        assert_eq!(p47[6], 3);
        assert_eq!(p47[7], 0);
        assert_eq!(xor_checksum(&p47[..12]), p47[12]);
    }

    #[test]
    fn rx_framer_reassembles_split_frames_and_parses_control_pages() {
        let target_power_page = [
            FEC_PAGE_TARGET_POWER,
            0xFF,
            0xFF,
            0xFF,
            0xFF,
            0xFF,
            0xC0,
            0x03,
        ]; // 960 * 0.25 = 240W
        let frame = wrap_fec_frame(
            &target_power_page,
            FEC_MSG_ACKNOWLEDGED_DATA,
            FEC_DEFAULT_CHANNEL,
        );
        let mut framer = FecRxFramer::new();
        assert!(framer.push(&frame[..5]).is_empty());
        let pages = framer.push(&frame[5..]);
        assert_eq!(pages.len(), 1);
        assert_eq!(
            parse_fec_rx_page(&pages[0]),
            FecControlRequest::TargetPower {
                raw_quarter_watts: 960,
                watts: 240,
            }
        );

        let track_page = [
            FEC_PAGE_TRACK_RESISTANCE,
            0xFF,
            0xFF,
            0xFF,
            0xFF,
            0xF4,
            0x50,
            0x50,
        ]; // 20724 -> +7.24%, crr=0.004
        let parsed_track = parse_fec_rx_page(&track_page);
        match parsed_track {
            FecControlRequest::TrackResistance { grade_percent, crr } => {
                assert!((grade_percent - 7.24).abs() < 1e-6);
                assert!((crr - 0.004).abs() < 1e-9);
            }
            other => panic!("unexpected track page: {other:?}"),
        }
    }
}
