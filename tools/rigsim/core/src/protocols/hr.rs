//! Bluetooth SIG Heart Rate Service (`0x180D`) binary encoders.
//!
//! Clean-room MIT / Apache-2.0 implementation of `0x2A37` Heart Rate Measurement
//! and `0x2A38` Body Sensor Location.

/// Bluetooth SIG Body Sensor Location (`0x2A38`) enumeration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum BodySensorLocation {
    Other = 0x00,
    Chest = 0x01,
    Wrist = 0x02,
    Finger = 0x03,
    Hand = 0x04,
    EarLobe = 0x05,
    Foot = 0x06,
}

/// Encodes `0x2A37` Heart Rate Measurement notification bytes.
///
/// - Bit 0 (`0x01`): 16-bit HR value format (also enabled automatically if `bpm > 255`).
/// - Bit 1 (`0x02`): Sensor Contact Detected (only set when `contact_supported && contact_detected`).
/// - Bit 2 (`0x04`): Sensor Contact Supported.
/// - Bit 4 (`0x10`): RR-Interval values present (`1/1024 s` units, little-endian `u16`).
pub fn encode_heart_rate_measurement(
    bpm: u16,
    is_16bit: bool,
    contact_supported: bool,
    contact_detected: bool,
    rr_intervals_1024: &[u16],
) -> Vec<u8> {
    let use_16bit = is_16bit || bpm > u16::from(u8::MAX);
    let mut flags = 0u8;
    if use_16bit {
        flags |= 0x01;
    }
    if contact_supported {
        flags |= 0x04;
        if contact_detected {
            flags |= 0x02;
        }
    }
    if !rr_intervals_1024.is_empty() {
        flags |= 0x10;
    }

    let capacity = 1 + if use_16bit { 2 } else { 1 } + rr_intervals_1024.len() * 2;
    let mut out = Vec::with_capacity(capacity);
    out.push(flags);
    if use_16bit {
        out.extend_from_slice(&bpm.to_le_bytes());
    } else {
        out.push(bpm as u8);
    }
    for &rr in rr_intervals_1024 {
        out.extend_from_slice(&rr.to_le_bytes());
    }
    out
}

/// Encodes `0x2A38` Body Sensor Location (1 byte).
pub fn encode_body_sensor_location(location: BodySensorLocation) -> Vec<u8> {
    vec![location as u8]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_8bit_16bit_contact_and_rr_measurements() {
        assert_eq!(
            encode_heart_rate_measurement(135, false, false, false, &[]),
            vec![0x00, 135]
        );
        assert_eq!(
            encode_heart_rate_measurement(158, false, true, true, &[0x0180, 0x0170]),
            vec![0x16, 158, 0x80, 0x01, 0x70, 0x01]
        );
        assert_eq!(
            encode_heart_rate_measurement(180, true, true, false, &[]),
            vec![0x05, 0xB4, 0x00]
        );
        assert_eq!(
            encode_body_sensor_location(BodySensorLocation::Chest),
            vec![0x01]
        );
    }
}
