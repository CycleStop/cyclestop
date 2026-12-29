//! Bluetooth SIG Device Information Service (`0x180A`) and Battery Service (`0x180F`) encoders.

/// Encodes a DIS UTF-8 string characteristic (`0x2A29`, `0x2A24`, `0x2A26`).
pub fn encode_dis_string(value: &str) -> Vec<u8> {
    value.as_bytes().to_vec()
}

/// Encodes `0x2A19` Battery Level as a single percentage byte clamped to `0..=100`.
pub fn encode_battery_level(percent: u8) -> Vec<u8> {
    vec![percent.min(100)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_dis_and_clamped_battery() {
        assert_eq!(encode_dis_string("Magene"), b"Magene".to_vec());
        assert_eq!(encode_battery_level(85), vec![85]);
        assert_eq!(encode_battery_level(140), vec![100]);
    }
}
