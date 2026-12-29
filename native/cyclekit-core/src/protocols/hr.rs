//! Pure-Rust Bluetooth SIG Heart Rate Measurement (`0x180D` / `0x2A37`) parser.
//!
//! Matches `runtime/src/cyclestop_cyclekit_runtime/devices/ble.py:814-823` and
//! `fixtures/golden/protocols/hr_packets.json`.

use serde::{Deserialize, Serialize};

/// Heart Rate Service UUID (`0x180D`).
pub const HR_SERVICE_UUID: &str = "0000180d-0000-1000-8000-00805f9b34fb";
/// Heart Rate Measurement characteristic UUID (`0x2A37`).
pub const HR_MEASUREMENT_UUID: &str = "00002a37-0000-1000-8000-00805f9b34fb";

/// Parsed Heart Rate Measurement (`0x2A37`) notification payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct HeartRateMeasurement {
    /// Heart rate in beats per minute (`u16` supporting both 8-bit and 16-bit formats).
    pub bpm: u16,
    /// Heart rate as `f64` for direct ingestion into `TelemetryStore`.
    pub bpm_f64: f64,
    /// True when the packet advertised and contained a 16-bit HR value (`flags & 0x01` and `len >= 3`).
    pub is_16_bit: bool,
    /// True when the sensor reports contact detection support (`flags & 0x04`).
    pub sensor_contact_supported: bool,
    /// Contact state when `sensor_contact_supported` is true (`flags & 0x02`).
    pub sensor_contact_detected: Option<bool>,
    /// Optional Energy Expended field in kilojoules (`flags & 0x08`).
    pub energy_expended_kj: Option<u16>,
    /// Optional RR-Interval values in `1/1024 s` units (`flags & 0x10`).
    pub rr_intervals_1024: Vec<u16>,
}

/// Parses a `0x2A37` Heart Rate Measurement notification into BPM (`f64`).
///
/// Exact parity with `ble.py:814-818`:
/// - Payloads shorter than 2 bytes are rejected (`None`).
/// - If bit 0 (`0x01`) is set and at least 3 bytes are present, parses `uint16` LE from `raw[1..3]`.
/// - Otherwise (including the defensive 2-byte fallback when bit 0 is set), parses `uint8` from `raw[1]`.
pub fn parse_heart_rate_bpm(raw: &[u8]) -> Option<f64> {
    parse_heart_rate_measurement(raw).map(|m| m.bpm_f64)
}

/// Parses a `0x2A37` Heart Rate Measurement notification into a full [`HeartRateMeasurement`].
///
/// Returns `None` when `raw.len() < 2`.
pub fn parse_heart_rate_measurement(raw: &[u8]) -> Option<HeartRateMeasurement> {
    if raw.len() < 2 {
        return None;
    }
    let flags = raw[0];
    let has_16_bit_flag = (flags & 0x01) != 0;
    let is_16_bit = has_16_bit_flag && raw.len() >= 3;
    let (bpm, mut offset) = if is_16_bit {
        (u16::from_le_bytes([raw[1], raw[2]]), 3usize)
    } else {
        (u16::from(raw[1]), 2usize)
    };

    let sensor_contact_supported = (flags & 0x04) != 0;
    let sensor_contact_detected = if sensor_contact_supported {
        Some((flags & 0x02) != 0)
    } else {
        None
    };

    let energy_expended_kj = if (flags & 0x08) != 0 && offset + 2 <= raw.len() {
        let val = u16::from_le_bytes([raw[offset], raw[offset + 1]]);
        offset += 2;
        Some(val)
    } else {
        None
    };

    let mut rr_intervals_1024 = Vec::new();
    if (flags & 0x10) != 0 {
        while offset + 2 <= raw.len() {
            rr_intervals_1024.push(u16::from_le_bytes([raw[offset], raw[offset + 1]]));
            offset += 2;
        }
    }

    Some(HeartRateMeasurement {
        bpm,
        bpm_f64: f64::from(bpm),
        is_16_bit,
        sensor_contact_supported,
        sensor_contact_detected,
        energy_expended_kj,
        rr_intervals_1024,
    })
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


    #[test]
    fn extracts_optional_contact_energy_and_rr_intervals() {
        // flags = 0x16 (8-bit HR, contact supported+detected, RR present)
        let m = parse_heart_rate_measurement(&decode_hex("169e80017001")).unwrap();
        assert_eq!(m.bpm, 158);
        assert!(!m.is_16_bit);
        assert!(m.sensor_contact_supported);
        assert_eq!(m.sensor_contact_detected, Some(true));
        assert_eq!(m.energy_expended_kj, None);
        assert_eq!(m.rr_intervals_1024, vec![0x0180, 0x0170]);

        // flags = 0x09 (16-bit HR + energy expended)
        let m2 = parse_heart_rate_measurement(&[0x09, 0xB4, 0x00, 0xE8, 0x03]).unwrap();
        assert_eq!(m2.bpm, 180);
        assert!(m2.is_16_bit);
        assert!(!m2.sensor_contact_supported);
        assert_eq!(m2.sensor_contact_detected, None);
        assert_eq!(m2.energy_expended_kj, Some(1000));
        assert!(m2.rr_intervals_1024.is_empty());

        // Defensive 2-byte fallback when 16-bit flag is set
        let fallback = parse_heart_rate_measurement(&[0x01, 0x82]).unwrap();
        assert_eq!(fallback.bpm, 130);
        assert!(!fallback.is_16_bit);
    }
}
