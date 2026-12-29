//! Bluetooth SIG 16-bit and 128-bit GATT UUID constants and normalization helpers.

/// Bluetooth SIG Base UUID suffix (`-0000-1000-8000-00805f9b34fb`).
pub const BT_SIG_BASE_UUID_SUFFIX: &str = "-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Fitness Machine Service (FTMS, 0x1826)
// ---------------------------------------------------------------------------

pub const FTMS_SERVICE_U16: u16 = 0x1826;
pub const FTMS_SERVICE_SHORT: &str = "1826";
pub const FTMS_SERVICE_UUID: &str = "00001826-0000-1000-8000-00805f9b34fb";

pub const FTMS_FEATURE_U16: u16 = 0x2ACC;
pub const FTMS_FEATURE_SHORT: &str = "2ACC";
pub const FTMS_FEATURE_UUID: &str = "00002acc-0000-1000-8000-00805f9b34fb";

pub const FTMS_INDOOR_BIKE_DATA_U16: u16 = 0x2AD2;
pub const FTMS_INDOOR_BIKE_DATA_SHORT: &str = "2AD2";
pub const FTMS_INDOOR_BIKE_DATA_UUID: &str = "00002ad2-0000-1000-8000-00805f9b34fb";

pub const FTMS_TRAINING_STATUS_U16: u16 = 0x2AD3;
pub const FTMS_TRAINING_STATUS_SHORT: &str = "2AD3";
pub const FTMS_TRAINING_STATUS_UUID: &str = "00002ad3-0000-1000-8000-00805f9b34fb";

pub const FTMS_SUPPORTED_RESISTANCE_RANGE_U16: u16 = 0x2AD6;
pub const FTMS_SUPPORTED_RESISTANCE_RANGE_SHORT: &str = "2AD6";
pub const FTMS_SUPPORTED_RESISTANCE_RANGE_UUID: &str = "00002ad6-0000-1000-8000-00805f9b34fb";

pub const FTMS_SUPPORTED_POWER_RANGE_U16: u16 = 0x2AD8;
pub const FTMS_SUPPORTED_POWER_RANGE_SHORT: &str = "2AD8";
pub const FTMS_SUPPORTED_POWER_RANGE_UUID: &str = "00002ad8-0000-1000-8000-00805f9b34fb";

pub const FTMS_CONTROL_POINT_U16: u16 = 0x2AD9;
pub const FTMS_CONTROL_POINT_SHORT: &str = "2AD9";
pub const FTMS_CONTROL_POINT_UUID: &str = "00002ad9-0000-1000-8000-00805f9b34fb";

pub const FTMS_STATUS_U16: u16 = 0x2ADA;
pub const FTMS_STATUS_SHORT: &str = "2ADA";
pub const FTMS_STATUS_UUID: &str = "00002ada-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Heart Rate Service (HRS, 0x180D)
// ---------------------------------------------------------------------------

pub const HRS_SERVICE_U16: u16 = 0x180D;
pub const HRS_SERVICE_SHORT: &str = "180D";
pub const HRS_SERVICE_UUID: &str = "0000180d-0000-1000-8000-00805f9b34fb";

pub const HR_MEASUREMENT_U16: u16 = 0x2A37;
pub const HR_MEASUREMENT_SHORT: &str = "2A37";
pub const HR_MEASUREMENT_UUID: &str = "00002a37-0000-1000-8000-00805f9b34fb";

pub const BODY_SENSOR_LOCATION_U16: u16 = 0x2A38;
pub const BODY_SENSOR_LOCATION_SHORT: &str = "2A38";
pub const BODY_SENSOR_LOCATION_UUID: &str = "00002a38-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Device Information Service (DIS, 0x180A)
// ---------------------------------------------------------------------------

pub const DIS_SERVICE_U16: u16 = 0x180A;
pub const DIS_SERVICE_SHORT: &str = "180A";
pub const DIS_SERVICE_UUID: &str = "0000180a-0000-1000-8000-00805f9b34fb";

pub const DIS_MANUFACTURER_NAME_U16: u16 = 0x2A29;
pub const DIS_MANUFACTURER_NAME_SHORT: &str = "2A29";
pub const DIS_MANUFACTURER_NAME_UUID: &str = "00002a29-0000-1000-8000-00805f9b34fb";

pub const DIS_MODEL_NUMBER_U16: u16 = 0x2A24;
pub const DIS_MODEL_NUMBER_SHORT: &str = "2A24";
pub const DIS_MODEL_NUMBER_UUID: &str = "00002a24-0000-1000-8000-00805f9b34fb";

pub const DIS_FIRMWARE_REVISION_U16: u16 = 0x2A26;
pub const DIS_FIRMWARE_REVISION_SHORT: &str = "2A26";
pub const DIS_FIRMWARE_REVISION_UUID: &str = "00002a26-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Battery Service (BAS, 0x180F)
// ---------------------------------------------------------------------------

pub const BAS_SERVICE_U16: u16 = 0x180F;
pub const BAS_SERVICE_SHORT: &str = "180F";
pub const BAS_SERVICE_UUID: &str = "0000180f-0000-1000-8000-00805f9b34fb";

pub const BAS_BATTERY_LEVEL_U16: u16 = 0x2A19;
pub const BAS_BATTERY_LEVEL_SHORT: &str = "2A19";
pub const BAS_BATTERY_LEVEL_UUID: &str = "00002a19-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Cycling Power Service (CPS, 0x1818)
// ---------------------------------------------------------------------------

pub const CPS_SERVICE_U16: u16 = 0x1818;
pub const CPS_SERVICE_SHORT: &str = "1818";
pub const CPS_SERVICE_UUID: &str = "00001818-0000-1000-8000-00805f9b34fb";

pub const CPS_MEASUREMENT_U16: u16 = 0x2A63;
pub const CPS_MEASUREMENT_SHORT: &str = "2A63";
pub const CPS_MEASUREMENT_UUID: &str = "00002a63-0000-1000-8000-00805f9b34fb";

pub const CPS_FEATURE_U16: u16 = 0x2A65;
pub const CPS_FEATURE_SHORT: &str = "2A65";
pub const CPS_FEATURE_UUID: &str = "00002a65-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// Cycling Speed and Cadence Service (CSC, 0x1816)
// ---------------------------------------------------------------------------

pub const CSC_SERVICE_U16: u16 = 0x1816;
pub const CSC_SERVICE_SHORT: &str = "1816";
pub const CSC_SERVICE_UUID: &str = "00001816-0000-1000-8000-00805f9b34fb";

pub const CSC_MEASUREMENT_U16: u16 = 0x2A5B;
pub const CSC_MEASUREMENT_SHORT: &str = "2A5B";
pub const CSC_MEASUREMENT_UUID: &str = "00002a5b-0000-1000-8000-00805f9b34fb";

pub const CSC_FEATURE_U16: u16 = 0x2A5C;
pub const CSC_FEATURE_SHORT: &str = "2A5C";
pub const CSC_FEATURE_UUID: &str = "00002a5c-0000-1000-8000-00805f9b34fb";

// ---------------------------------------------------------------------------
// ANT+ FE-C over BLE (128-bit Vendor Service, 6e40fec1-...)
// ---------------------------------------------------------------------------

pub const FEC_SERVICE_UUID: &str = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e";
pub const FEC_SERVICE_SHORT: &str = "6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E";

pub const FEC_TX_UUID: &str = "6e40fec2-b5a3-f393-e0a9-e50e24dcca9e";
pub const FEC_TX_SHORT: &str = "6E40FEC2-B5A3-F393-E0A9-E50E24DCCA9E";

pub const FEC_RX_UUID: &str = "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e";
pub const FEC_RX_SHORT: &str = "6E40FEC3-B5A3-F393-E0A9-E50E24DCCA9E";

/// Parses a Bluetooth SIG 16-bit UUID (short `"2AD9"`, `"0x2ad9"`, or 128-bit
/// `"00002ad9-0000-1000-8000-00805f9b34fb"`) into its numeric `u16` value.
pub fn parse_short_uuid_u16(uuid: &str) -> Option<u16> {
    let trimmed = uuid.trim();
    let stripped = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);

    if stripped.len() == 4 && stripped.bytes().all(|b| b.is_ascii_hexdigit()) {
        return u16::from_str_radix(stripped, 16).ok();
    }

    let lower = stripped.to_ascii_lowercase();
    if lower.len() == 36 && lower.starts_with("0000") && lower.ends_with(BT_SIG_BASE_UUID_SUFFIX) {
        let short_hex = &lower[4..8];
        if short_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return u16::from_str_radix(short_hex, 16).ok();
        }
    }

    None
}

/// Normalizes a GATT UUID to its uppercase 4-character SIG short form (e.g. `"2AD9"`) when
/// it represents a Bluetooth SIG 16-bit UUID; otherwise returns the trimmed uppercase string.
pub fn short_uuid(uuid: &str) -> String {
    if let Some(code) = parse_short_uuid_u16(uuid) {
        format!("{code:04X}")
    } else {
        uuid.trim().to_ascii_uppercase()
    }
}

/// Normalizes a GATT UUID to its canonical lowercase 128-bit form
/// (e.g. `"00002ad9-0000-1000-8000-00805f9b34fb"`) when it represents a Bluetooth SIG 16-bit UUID;
/// otherwise returns the trimmed lowercase string.
pub fn canonical_uuid(uuid: &str) -> String {
    if let Some(code) = parse_short_uuid_u16(uuid) {
        format!("0000{code:04x}{BT_SIG_BASE_UUID_SUFFIX}")
    } else {
        uuid.trim().to_ascii_lowercase()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_short_and_canonical_uuids() {
        assert_eq!(short_uuid("2ad9"), "2AD9");
        assert_eq!(short_uuid("0x2ad9"), "2AD9");
        assert_eq!(short_uuid(FTMS_CONTROL_POINT_UUID), "2AD9");
        assert_eq!(short_uuid("00001826-0000-1000-8000-00805F9B34FB"), "1826");
        assert_eq!(canonical_uuid("2AD9"), FTMS_CONTROL_POINT_UUID);
        assert_eq!(canonical_uuid("0x180D"), HRS_SERVICE_UUID);
        assert_eq!(
            canonical_uuid("00002A37-0000-1000-8000-00805F9B34FB"),
            HR_MEASUREMENT_UUID
        );
        assert_eq!(parse_short_uuid_u16("2ACC"), Some(0x2ACC));
        assert_eq!(parse_short_uuid_u16(BAS_BATTERY_LEVEL_UUID), Some(0x2A19));
        assert_eq!(short_uuid(CPS_SERVICE_UUID), CPS_SERVICE_SHORT);
        assert_eq!(canonical_uuid(CPS_MEASUREMENT_SHORT), CPS_MEASUREMENT_UUID);
        assert_eq!(parse_short_uuid_u16(CPS_FEATURE_UUID), Some(0x2A65));
        assert_eq!(short_uuid(CSC_SERVICE_UUID), CSC_SERVICE_SHORT);
        assert_eq!(canonical_uuid(CSC_MEASUREMENT_SHORT), CSC_MEASUREMENT_UUID);
        assert_eq!(parse_short_uuid_u16(CSC_FEATURE_UUID), Some(0x2A5C));

        assert_eq!(parse_short_uuid_u16(FEC_SERVICE_UUID), None);
        assert_eq!(canonical_uuid(FEC_SERVICE_SHORT), FEC_SERVICE_UUID);
        assert_eq!(short_uuid(FEC_SERVICE_UUID), FEC_SERVICE_SHORT);
        assert_eq!(canonical_uuid(FEC_TX_SHORT), FEC_TX_UUID);
        assert_eq!(short_uuid(FEC_TX_UUID), FEC_TX_SHORT);
        assert_eq!(canonical_uuid(FEC_RX_SHORT), FEC_RX_UUID);
        assert_eq!(short_uuid(FEC_RX_UUID), FEC_RX_SHORT);
    }
}
