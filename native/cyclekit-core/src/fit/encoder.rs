//! Pure-Rust FIT v2.0 Activity binary encoder and strict structural verifier.
//!
//! Produces single-chained, Summary-Last FIT v2.0 Activity binaries using full
//! 32-bit timestamps (never compressed `0x80` record headers, never `developer_data`)
//! with 100% byte-for-byte SHA-256 parity against `runtime/src/cyclestop_cyclekit_runtime/fit_encoder.py`.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::py_round_half_up;
use crate::error::CycleKitCoreError;

/// FIT epoch: `1989-12-31T00:00:00Z`.
pub const FIT_EPOCH_UNIX: i64 = 631_065_600;
pub const FIT_HEADER_SIZE: u8 = 14;
pub const FIT_PROTOCOL_VERSION_2_0: u8 = 0x20;
/// Protocol 2.0 Profile 21.195 (`major * 1000 + minor`).
pub const FIT_PROFILE_VERSION: u16 = 21_195;
pub const FIT_SIGNATURE: &[u8; 4] = b".FIT";

// FIT Base Types (Protocol Table 7)
pub const BASE_ENUM: u8 = 0x00;
pub const BASE_SINT8: u8 = 0x01;
pub const BASE_UINT8: u8 = 0x02;
pub const BASE_STRING: u8 = 0x07;
pub const BASE_BYTE: u8 = 0x0D;
pub const BASE_SINT16: u8 = 0x83;
pub const BASE_UINT16: u8 = 0x84;
pub const BASE_SINT32: u8 = 0x85;
pub const BASE_UINT32: u8 = 0x86;
pub const BASE_UINT32Z: u8 = 0x8C;

// FIT Invalid Sentinels
pub const INVALID_ENUM: u8 = 0xFF;
pub const INVALID_SINT8: i8 = 0x7F;
pub const INVALID_UINT8: u8 = 0xFF;
pub const INVALID_SINT16: i16 = 0x7FFF;
pub const INVALID_SINT32: i32 = 0x7FFF_FFFF;
pub const INVALID_UINT16: u16 = 0xFFFF;
pub const INVALID_UINT32: u32 = 0xFFFF_FFFF;
pub const INVALID_UINT32Z: u32 = 0x0000_0000;

/// FIT `message_index` has 12 index bits (independent of the 16 local message definitions).
pub const MAX_FIT_LAPS: usize = 4096;

/// Stable 16-byte CycleStop Developer Application UUID for FIT Developer Data Fields.
pub const CYCLESTOP_FIT_DEVELOPER_APP_ID: [u8; 16] = [
    0x43, 0x53, 0x50, 0x46, 0x49, 0x54, 0x32, 0x30,
    0x32, 0x36, 0x31, 0x32, 0x32, 0x35, 0x06, 0x35,
];

/// Developer Field definition numbers (within CycleStop Developer Data Index 0).
pub const DEV_FIELD_NUM_POWER2: u8 = 0;
pub const DEV_FIELD_NUM_TARGET_POWER: u8 = 1;

// Global Message Numbers (Garmin FIT Profile)
pub const MESG_FILE_ID: u16 = 0;
pub const MESG_SESSION: u16 = 18;
pub const MESG_LAP: u16 = 19;
pub const MESG_RECORD: u16 = 20;
pub const MESG_EVENT: u16 = 21;
pub const MESG_DEVICE_INFO: u16 = 23;
pub const MESG_ACTIVITY: u16 = 34;
pub const MESG_FILE_CREATOR: u16 = 49;
pub const MESG_HRV: u16 = 78;
pub const MESG_FIELD_DESCRIPTION: u16 = 206;
pub const MESG_DEVELOPER_DATA_ID: u16 = 207;

// Local Message Numbers (0..15)
pub const LOCAL_FILE_ID: u8 = 0;
pub const LOCAL_FILE_CREATOR: u8 = 1;
pub const LOCAL_DEVICE_INFO: u8 = 2;
pub const LOCAL_EVENT: u8 = 3;
pub const LOCAL_RECORD: u8 = 4;
pub const LOCAL_LAP: u8 = 5;
pub const LOCAL_SESSION: u8 = 6;
pub const LOCAL_ACTIVITY: u8 = 7;
pub const LOCAL_DEV_DATA_ID: u8 = 8;
pub const LOCAL_FIELD_DESC: u8 = 9;
pub const LOCAL_HRV: u8 = 10;
pub const LOCAL_PERIPHERAL_DEVICE_INFO: u8 = 11;

// Standard FIT Enums
pub const FILE_TYPE_ACTIVITY: u8 = 4;
pub const MANUFACTURER_DEVELOPMENT: u16 = 255;
pub const DEFAULT_PRODUCT_ID: u16 = 1;
pub const DEFAULT_PRODUCT_NAME: &str = "CycleStop";
/// `0.40` when scaled by 100 in `device_info`.
pub const DEFAULT_SOFTWARE_VERSION: u16 = 40;
pub const DEVICE_INDEX_CREATOR: u8 = 0;
pub const SOURCE_TYPE_BLUETOOTH_LOW_ENERGY: u8 = 3;
pub const SOURCE_TYPE_LOCAL: u8 = 5;

// FIT `ble_device_type` enum values (Garmin FIT Profile, used when `source_type = 3`)
pub const BLE_DEVICE_TYPE_HEART_RATE: u8 = 1;
pub const BLE_DEVICE_TYPE_BIKE_POWER: u8 = 2;
pub const BLE_DEVICE_TYPE_BIKE_SPEED_CADENCE: u8 = 3;
pub const BLE_DEVICE_TYPE_BIKE_TRAINER: u8 = 7;

pub const EVENT_TIMER: u8 = 0;
pub const EVENT_SESSION: u8 = 8;
pub const EVENT_LAP: u8 = 9;
pub const EVENT_ACTIVITY: u8 = 26;

pub const EVENT_TYPE_START: u8 = 0;
pub const EVENT_TYPE_STOP: u8 = 1;
pub const EVENT_TYPE_STOP_ALL: u8 = 4;

pub const LAP_TRIGGER_DISTANCE: u8 = 2;
pub const LAP_TRIGGER_POSITION_MARKED: u8 = 6;
pub const LAP_TRIGGER_SESSION_END: u8 = 7;
pub const SESSION_TRIGGER_ACTIVITY_END: u8 = 0;
pub const ACTIVITY_TYPE_MANUAL: u8 = 0;

pub const SPORT_CYCLING: u8 = 2;
pub const SUB_SPORT_INDOOR_CYCLING: u8 = 6;
pub const SUB_SPORT_VIRTUAL_ACTIVITY: u8 = 58;

/// Standard Garmin FIT nibble-wise CRC-16 lookup table.
const CRC_TABLE: [u16; 16] = [
    0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401,
    0x5000, 0x9C01, 0x8801, 0x4400,
];

/// Compute Garmin FIT 16-bit CRC.
pub fn fit_crc16(data: &[u8], crc: u16) -> u16 {
    let mut value = crc;
    for &byte in data {
        let tmp = CRC_TABLE[(value & 0x0F) as usize];
        value = (value >> 4) & 0x0FFF;
        value = value ^ tmp ^ CRC_TABLE[(byte & 0x0F) as usize];
        let tmp = CRC_TABLE[(value & 0x0F) as usize];
        value = (value >> 4) & 0x0FFF;
        value = value ^ tmp ^ CRC_TABLE[((byte >> 4) & 0x0F) as usize];
    }
    value
}

/// Convert integer UTC Unix timestamp to 32-bit FIT timestamp.
pub fn unix_to_fit_timestamp(unix_seconds: i64) -> Result<u32, CycleKitCoreError> {
    let fit_ts = unix_seconds
        .checked_sub(FIT_EPOCH_UNIX)
        .ok_or_else(|| fit_err(format!("timestamp out of 32-bit FIT range: {unix_seconds}")))?;
    if !(0..INVALID_UINT32 as i64).contains(&fit_ts) {
        return Err(fit_err(format!(
            "timestamp out of 32-bit FIT range: {unix_seconds}"
        )));
    }
    Ok(fit_ts as u32)
}

/// Convert 32-bit FIT timestamp to UTC ISO-8601 string (`+00:00` offset, matching Python `isoformat()`).
pub fn fit_timestamp_to_iso(fit_ts: u32) -> Result<String, CycleKitCoreError> {
    let unix_secs = (fit_ts as i64) + FIT_EPOCH_UNIX;
    let dt: DateTime<Utc> = DateTime::from_timestamp(unix_secs, 0)
        .ok_or_else(|| fit_err(format!("FIT timestamp out of UTC range: {fit_ts}")))?;
    Ok(dt.to_rfc3339_opts(SecondsFormat::Secs, false))
}

/// Deterministically derive a non-zero `uint32z` serial number from an instance ID.
pub fn derive_serial_number(instance_id: &str) -> Result<u32, CycleKitCoreError> {
    if instance_id.trim().is_empty() {
        return Err(fit_err("instance_id must be a non-empty string"));
    }
    let digest = Sha256::digest(instance_id.as_bytes());
    let value = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]);
    Ok(if value != 0 { value } else { 1 })
}

/// Parse FIT `sub_sport` wire identifier from canonical string names.
pub fn sub_sport_from_str(name: &str) -> Result<u8, CycleKitCoreError> {
    match name {
        "indoor_cycling" => Ok(SUB_SPORT_INDOOR_CYCLING),
        "virtual_activity" => Ok(SUB_SPORT_VIRTUAL_ACTIVITY),
        other => Err(fit_err(format!("unsupported sub_sport: {other}"))),
    }
}

fn fit_err(message: impl Into<String>) -> CycleKitCoreError {
    CycleKitCoreError::FitEncoding {
        message: message.into(),
    }
}

fn round_half_up_f64(value: f64) -> Result<i64, CycleKitCoreError> {
    if !value.is_finite() {
        return Err(fit_err(format!(
            "metric value must be finite number, got {value}"
        )));
    }
    // Guard extreme underflow so 17-digit scientific floats (~1e-13, scale 29)
    // never fail rust_decimal's 28-digit maximum scale.
    if value.abs() < 1e-12 {
        return Ok(0);
    }
    py_round_half_up(value).map_err(|err| fit_err(err.to_string()))
}

fn validate_optional_non_negative(value: Option<f64>, name: &str) -> Result<(), CycleKitCoreError> {
    if let Some(v) = value {
        if !v.is_finite() {
            return Err(fit_err(format!("{name} must be a finite number or None")));
        }
        if v < 0.0 {
            return Err(fit_err(format!("{name} must be non-negative, got {v}")));
        }
    }
    Ok(())
}

fn validate_optional_finite(value: Option<f64>, name: &str) -> Result<(), CycleKitCoreError> {
    if let Some(v) = value
        && !v.is_finite()
    {
        return Err(fit_err(format!("{name} must be finite")));
    }
    Ok(())
}

fn check_timestamp_ms(seconds: i64, milliseconds: Option<i64>) -> Result<(), CycleKitCoreError> {
    if let Some(ms) = milliseconds
        && ms.div_euclid(1000) != seconds
    {
        return Err(fit_err("timestamp_ms must agree with timestamp"));
    }
    Ok(())
}

fn encode_scaled_uint(
    value: Option<f64>,
    scale: f64,
    max_valid: u32,
    invalid: u32,
    name: &str,
) -> Result<u32, CycleKitCoreError> {
    let Some(v) = value else {
        return Ok(invalid);
    };
    let scaled = round_half_up_f64(v * scale)?;
    if !(0..=max_valid as i64).contains(&scaled) {
        return Err(fit_err(format!("{name} out of FIT wire range: {scaled}")));
    }
    Ok(scaled as u32)
}

/// Signed scaling using Python built-in `round(x)` (Round Half to Even / `round_ties_even`).
fn encode_signed(value: Option<f64>, scale: f64, invalid: i64) -> i64 {
    let Some(v) = value else {
        return invalid;
    };
    let rounded = (v * scale).round_ties_even();
    let min_val = (-invalid - 1) as f64;
    let max_val = (invalid - 1) as f64;
    rounded.clamp(min_val, max_val) as i64
}

/// Encodes FIT Record `left_right_balance` (Field 30, `uint8`).
///
/// Per Garmin FIT Protocol & CycleStop FIT field conventions:
/// - When `known_ref == true`: bit7 (`0x80`) = Right reference, bits0..6 = `round(100 - left_pct)` (`0..=100`).
/// - When `known_ref == false`: bit7 = `0`, bits0..6 = `round(left_pct)` (`0..=100`).
pub fn encode_lr_balance_8(left_pct: Option<f64>, known_ref: bool) -> u8 {
    let Some(pct) = left_pct else {
        return INVALID_UINT8;
    };
    if !pct.is_finite() || !(0.0..=100.0).contains(&pct) {
        return INVALID_UINT8;
    }
    if known_ref {
        let right_pct = (100.0 - pct).round().clamp(0.0, 100.0) as u8;
        0x80 | right_pct
    } else {
        pct.round().clamp(0.0, 100.0) as u8
    }
}

/// Encodes FIT Session/Lap `left_right_balance` (`leftRightBalance100`, `uint16`).
///
/// Per Garmin FIT Protocol & CycleStop FIT field conventions:
/// - When `known_ref == true`: bit15 (`0x8000`) = Right reference, bits0..14 = `round((100 - left_pct) * 100)` (`0..=10000`).
/// - When `known_ref == false`: bit15 = `0`, bits0..14 = `round(left_pct * 100)` (`0..=10000`).
pub fn encode_lr_balance_100(left_pct: Option<f64>, known_ref: bool) -> u16 {
    let Some(pct) = left_pct else {
        return INVALID_UINT16;
    };
    if !pct.is_finite() || !(0.0..=100.0).contains(&pct) {
        return INVALID_UINT16;
    }
    if known_ref {
        let right_scaled = ((100.0 - pct) * 100.0).round().clamp(0.0, 10_000.0) as u16;
        0x8000 | right_scaled
    } else {
        (pct * 100.0).round().clamp(0.0, 10_000.0) as u16
    }
}

fn encode_fixed_string(text: Option<&str>, fixed_len: usize) -> Vec<u8> {
    let mut out = vec![0u8; fixed_len];
    let Some(raw) = text else {
        return out;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || fixed_len <= 1 {
        return out;
    }
    // Truncate cleanly on a UTF-8 character boundary leaving at least 1 trailing NUL byte.
    let max_bytes = fixed_len - 1;
    let mut copy_len = 0usize;
    for ch in trimmed.chars() {
        if ch == '\0' {
            break;
        }
        let ch_len = ch.len_utf8();
        if copy_len + ch_len > max_bytes {
            break;
        }
        copy_len += ch_len;
    }
    out[..copy_len].copy_from_slice(&trimmed.as_bytes()[..copy_len]);
    out
}

/// Coggan Normalized Power (30-second rolling average, 4th-power root) over 1 Hz power samples.
fn compute_standard_power_watts(power_samples: &[f64]) -> Option<f64> {
    const WINDOW: usize = 30;
    if power_samples.len() < WINDOW {
        return None;
    }
    let mut window_sum: f64 = power_samples[..WINDOW].iter().copied().sum();
    let first_avg = (window_sum / WINDOW as f64).max(0.0);
    let mut sum_pow4 = first_avg.powi(4);
    let mut count = 1usize;
    for i in WINDOW..power_samples.len() {
        window_sum += power_samples[i] - power_samples[i - WINDOW];
        let avg = (window_sum / WINDOW as f64).max(0.0);
        sum_pow4 += avg.powi(4);
        count += 1;
    }
    let np = (sum_pow4 / count as f64).powf(0.25);
    np.is_finite().then_some(np)
}

/// Integrates mechanical work (Joules) over running-state power samples within `[window_start_ms, window_end_ms]`.
fn compute_total_work_joules(
    samples: &[&FitRecordSample],
    running_spans: &[(i64, i64)],
    window_end_ms: i64,
) -> Option<u32> {
    if !samples.iter().any(|s| s.power_watts.is_some()) {
        return None;
    }
    let mut total_j = 0.0_f64;
    for (idx, sample) in samples.iter().enumerate() {
        let Some(p) = sample.power_watts else {
            continue;
        };
        let ts_ms = sample.exact_timestamp_ms();
        let span_stop = running_spans
            .iter()
            .find(|&&(a, b)| ts_ms >= a && ts_ms <= b)
            .map_or(window_end_ms, |&(_, b)| b.min(window_end_ms));
        let next_ms = if idx + 1 < samples.len() {
            let candidate = samples[idx + 1].exact_timestamp_ms();
            if candidate <= span_stop {
                candidate
            } else {
                span_stop
            }
        } else {
            span_stop
        };
        let mut dt_ms = (next_ms - ts_ms).clamp(0, 5_000);
        if samples.len() == 1 && dt_ms == 0 {
            dt_ms = 1_000;
        }
        total_j += p * (dt_ms as f64 / 1000.0);
    }
    if !total_j.is_finite() || total_j < 0.0 {
        return None;
    }
    Some(total_j.round().clamp(0.0, (INVALID_UINT32 - 1) as f64) as u32)
}

/// Deduplicates connected peripheral `DeviceInfo(23)` entries preserving first-seen order
/// and merging latest non-None metadata (e.g. end-of-session battery level).
fn deduplicate_peripheral_devices(devices: &[FitDeviceInfo]) -> Vec<FitDeviceInfo> {
    let mut out: Vec<FitDeviceInfo> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    for dev in devices {
        if dev.is_empty() {
            continue;
        }
        let key = dev.dedup_key();
        if let Some(&idx) = index_by_key.get(&key) {
            let prev = &mut out[idx];
            if dev.product_name.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                prev.product_name = dev.product_name.clone();
            }
            if dev.manufacturer.is_some() {
                prev.manufacturer = dev.manufacturer;
            }
            if dev.product.is_some() {
                prev.product = dev.product;
            }
            if dev.serial_number.is_some_and(|s| s > 0) {
                prev.serial_number = dev.serial_number;
            }
            if dev.software_version.is_some() {
                prev.software_version = dev.software_version;
            }
            if dev.hardware_version.is_some() {
                prev.hardware_version = dev.hardware_version;
            }
            if dev.battery_level.is_some_and(|b| b <= 100) {
                prev.battery_level = dev.battery_level;
            }
            if dev.battery_status.is_some() {
                prev.battery_status = dev.battery_status;
            }
        } else if out.len() < 64 {
            index_by_key.insert(key, out.len());
            out.push(dev.clone());
        }
    }
    out
}

/// Altitude hysteresis ascent/descent accumulator matching `fit_encoder.py:459-475`.
fn altitude_changes(heights: &[f64]) -> (u16, u16) {
    let Some(&first) = heights.first() else {
        return (0, 0);
    };
    let mut extreme = first;
    let mut direction: i32 = 0;
    let mut ascent = 0.0_f64;
    let mut descent = 0.0_f64;
    for &height in &heights[1..] {
        let delta = height - extreme;
        if (direction == 0 || delta * (direction as f64) < 0.0) && delta.abs() < 1.5 {
            continue;
        }
        if delta > 0.0 {
            ascent += delta;
            direction = 1;
        } else if delta < 0.0 {
            descent -= delta;
            direction = -1;
        }
        extreme = height;
    }
    let ascent_u16 = ascent.round_ties_even().clamp(0.0, 65_534.0) as u16;
    let descent_u16 = descent.round_ties_even().clamp(0.0, 65_534.0) as u16;
    (ascent_u16, descent_u16)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FitTimerEventKind {
    Start,
    Stop,
}

impl FitTimerEventKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, CycleKitCoreError> {
        match raw {
            "start" => Ok(Self::Start),
            "stop" => Ok(Self::Stop),
            other => Err(fit_err(format!("unsupported timer event kind: {other}"))),
        }
    }
}

/// Confirmed timer transition event (UTC Unix integer seconds + optional millisecond timestamp).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitTimerEvent {
    pub timestamp: i64,
    pub kind: FitTimerEventKind,
    pub timestamp_ms: Option<i64>,
}

impl FitTimerEvent {
    pub fn new(
        timestamp: i64,
        kind: FitTimerEventKind,
        timestamp_ms: Option<i64>,
    ) -> Result<Self, CycleKitCoreError> {
        let ev = Self {
            timestamp,
            kind,
            timestamp_ms,
        };
        ev.validate()?;
        Ok(ev)
    }

    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        check_timestamp_ms(self.timestamp, self.timestamp_ms)
    }

    pub fn exact_timestamp_ms(&self) -> i64 {
        self.timestamp_ms.unwrap_or(self.timestamp * 1000)
    }
}

/// Merged positive-duration running interval `[start, stop]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitTimerInterval {
    pub start: i64,
    pub stop: i64,
}

impl FitTimerInterval {
    pub fn duration_seconds(&self) -> i64 {
        self.stop - self.start
    }
}

/// Pause interval `[start, end]` in UTC Unix seconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitPauseInterval {
    pub start: i64,
    pub end: i64,
}

/// Connected BLE peripheral metadata emitted as deduplicated `DeviceInfo(23)` messages
/// at session start and end (never per-second).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitDeviceInfo {
    /// FIT `source_type` enum (`3` = `bluetoothLowEnergy`, `5` = `local`).
    pub source_type: u8,
    /// FIT `ble_device_type` enum (`1`=HR, `2`=BikePower, `3`=BikeSpeedCadence, `7`=BikeTrainer).
    pub device_type: Option<u8>,
    /// FIT `manufacturer` ID (or `None` -> invalid).
    pub manufacturer: Option<u16>,
    /// Optional FIT `product` ID.
    pub product: Option<u16>,
    /// Optional non-zero `uint32z` serial number.
    pub serial_number: Option<u32>,
    /// Optional software version scaled by 100 (e.g. `410` = `4.10`).
    pub software_version: Option<u16>,
    /// Optional hardware version (`0..=254`).
    pub hardware_version: Option<u8>,
    /// Optional battery level percentage (`0..=100`).
    pub battery_level: Option<u8>,
    /// Optional FIT `battery_status` enum (`1`=new .. `7`=unknown).
    pub battery_status: Option<u8>,
    /// Optional human-readable peripheral name (NUL-terminated 32-byte wire field).
    pub product_name: Option<String>,
}

impl Default for FitDeviceInfo {
    fn default() -> Self {
        Self {
            source_type: SOURCE_TYPE_BLUETOOTH_LOW_ENERGY,
            device_type: None,
            manufacturer: None,
            product: None,
            serial_number: None,
            software_version: None,
            hardware_version: None,
            battery_level: None,
            battery_status: None,
            product_name: None,
        }
    }
}

impl FitDeviceInfo {
    pub fn ble_peripheral(
        device_type: u8,
        product_name: Option<String>,
        manufacturer: Option<u16>,
        battery_level: Option<u8>,
    ) -> Self {
        Self {
            source_type: SOURCE_TYPE_BLUETOOTH_LOW_ENERGY,
            device_type: Some(device_type),
            manufacturer,
            battery_level: battery_level.filter(|&b| b <= 100),
            product_name: product_name.filter(|s| !s.trim().is_empty()),
            ..Self::default()
        }
    }

    pub fn is_empty(&self) -> bool {
        self.device_type.is_none()
            && self.manufacturer.is_none()
            && self.product.is_none()
            && self.serial_number.is_none_or(|s| s == 0)
            && self.product_name.as_deref().is_none_or(|s| s.trim().is_empty())
    }

    fn dedup_key(&self) -> String {
        let name = self
            .product_name
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .to_ascii_lowercase();
        format!(
            "{}|{}|{}|{}|{}|{}",
            self.source_type,
            self.device_type.map_or(String::new(), |v| v.to_string()),
            self.manufacturer.map_or(String::new(), |v| v.to_string()),
            self.product.map_or(String::new(), |v| v.to_string()),
            self.serial_number
                .filter(|&s| s > 0)
                .map_or(String::new(), |v| v.to_string()),
            name,
        )
    }
}

/// 1 Hz running-state telemetry sample.
///
/// `speed_kmh` matches `TelemetryStore` (km/h); the encoder converts valid speeds via `/ 3.6`
/// into FIT `enhanced_speed` (m/s) and active distance (m). Real `0.0` values are preserved;
/// `None` encodes as FIT invalid sentinel.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitRecordSample {
    pub timestamp: i64,
    pub power_watts: Option<f64>,
    pub cadence_rpm: Option<f64>,
    pub heart_rate_bpm: Option<f64>,
    pub speed_kmh: Option<f64>,
    pub distance_m: Option<f64>,
    pub altitude_m: Option<f64>,
    pub grade_pct: Option<f64>,
    pub position_lat_deg: Option<f64>,
    pub position_long_deg: Option<f64>,
    pub timestamp_ms: Option<i64>,
    /// Optional FTMS trainer resistance level (Record Field 10, `uint8`, `0..=254`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resistance: Option<u8>,
    /// Optional cumulative calories in kcal (Record Field 33, `uint16`, `0..=65534`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calories_kcal: Option<u16>,
    /// Optional CPS left/right power balance percentage (`0.0..=100.0`, left% when `known_ref != Some(false)`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_right_balance_left_pct: Option<f64>,
    /// Optional reference bit flag (`true` -> FIT bit7 `0x80` right reference; `false` -> unknown reference).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_right_balance_known_ref: Option<bool>,
    /// Optional secondary power source in watts (Developer Data Field `power2`, `uint16`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power2_watts: Option<f64>,
    /// Optional ERG workout target power in watts (Developer Data Field `target_power`, `uint16`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_power_watts: Option<f64>,
    /// Optional virtual route vertical speed in m/s (Record Field 32, `sint16`, scale 1000).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical_speed_mps: Option<f64>,
}

impl FitRecordSample {
    pub fn timestamp_only(timestamp: i64) -> Self {
        Self {
            timestamp,
            ..Self::default()
        }
    }

    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        validate_optional_non_negative(self.power_watts, "power_watts")?;
        validate_optional_non_negative(self.cadence_rpm, "cadence_rpm")?;
        validate_optional_non_negative(self.heart_rate_bpm, "heart_rate_bpm")?;
        validate_optional_non_negative(self.speed_kmh, "speed_kmh")?;
        check_timestamp_ms(self.timestamp, self.timestamp_ms)?;
        validate_optional_non_negative(self.distance_m, "distance_m")?;
        validate_optional_finite(self.altitude_m, "altitude_m")?;
        validate_optional_finite(self.grade_pct, "grade_pct")?;
        validate_optional_finite(self.position_lat_deg, "position_lat_deg")?;
        validate_optional_finite(self.position_long_deg, "position_long_deg")?;
        if self.resistance == Some(INVALID_UINT8) {
            return Err(fit_err("resistance out of FIT wire range (0..=254)"));
        }
        if self.calories_kcal == Some(INVALID_UINT16) {
            return Err(fit_err("calories_kcal out of FIT wire range (0..=65534)"));
        }
        if let Some(pct) = self.left_right_balance_left_pct {
            if !pct.is_finite() || !(0.0..=100.0).contains(&pct) {
                return Err(fit_err(format!(
                    "left_right_balance_left_pct must be in 0..=100, got {pct}"
                )));
            }
        }
        validate_optional_non_negative(self.power2_watts, "power2_watts")?;
        validate_optional_non_negative(self.target_power_watts, "target_power_watts")?;
        validate_optional_finite(self.vertical_speed_mps, "vertical_speed_mps")?;
        Ok(())
    }

    pub fn exact_timestamp_ms(&self) -> i64 {
        self.timestamp_ms.unwrap_or(self.timestamp * 1000)
    }

    pub fn has_extended_fields(&self) -> bool {
        self.altitude_m.is_some()
            || self.grade_pct.is_some()
            || self.position_lat_deg.is_some()
            || self.position_long_deg.is_some()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum FitLapTrigger {
    #[default]
    Distance,
    PositionMarked,
}

impl FitLapTrigger {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Distance => "distance",
            Self::PositionMarked => "position_marked",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, CycleKitCoreError> {
        match raw {
            "distance" => Ok(Self::Distance),
            "position_marked" => Ok(Self::PositionMarked),
            _ => Err(fit_err("invalid FIT lap boundary")),
        }
    }
}

/// Lap boundary gate recorded during segment or multi-lap rides.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitLapBoundary {
    pub timestamp_ms: i64,
    pub trigger: FitLapTrigger,
    pub distance_m: Option<f64>,
    pub altitude_m: Option<f64>,
    pub avg_power_watts: Option<f64>,
    pub max_power_watts: Option<f64>,
}

impl FitLapBoundary {
    pub fn new(
        timestamp_ms: i64,
        trigger: FitLapTrigger,
        distance_m: Option<f64>,
        altitude_m: Option<f64>,
        avg_power_watts: Option<f64>,
        max_power_watts: Option<f64>,
    ) -> Result<Self, CycleKitCoreError> {
        let boundary = Self {
            timestamp_ms,
            trigger,
            distance_m,
            altitude_m,
            avg_power_watts,
            max_power_watts,
        };
        boundary.validate()?;
        Ok(boundary)
    }

    pub fn validate(&self) -> Result<(), CycleKitCoreError> {
        validate_optional_non_negative(self.distance_m, "distance_m")?;
        validate_optional_non_negative(self.avg_power_watts, "avg_power_watts")?;
        validate_optional_non_negative(self.max_power_watts, "max_power_watts")?;
        validate_optional_finite(self.altitude_m, "altitude_m")?;
        Ok(())
    }
}

/// Normalized input for encoding a single-session, multi-lap FIT v2.0 Activity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitActivityInput {
    pub timer_events: Vec<FitTimerEvent>,
    pub records: Vec<FitRecordSample>,
    pub ended_at: i64,
    pub serial_number: u32,
    pub utc_offset_seconds: i32,
    pub manufacturer: u16,
    pub product: u16,
    pub product_name: String,
    pub software_version: u16,
    pub sport: u8,
    pub sub_sport: u8,
    pub lap_boundaries: Vec<FitLapBoundary>,
    pub ended_at_ms: Option<i64>,
    /// Deduplicated connected BLE peripherals written as `DeviceInfo(23)` at session start/end.
    #[serde(default)]
    pub connected_devices: Vec<FitDeviceInfo>,
    /// Asynchronous HRV R-R intervals in milliseconds (`1..=65534`), written as `HRV(78)` messages.
    #[serde(default)]
    pub hrv_rr_ms: Vec<u16>,
    /// Rider FTP in watts written as Session Field 45 (`threshold_power`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold_power_watts: Option<u16>,
    /// Enables Stage 2B full cycling `Session(18)` & `Lap(19)` summary fields (`total_work`,
    /// `standard_power`, `total_calories`, `avg_grade`, `left_right_balance`, `threshold_power`).
    /// Automatically implied when any Stage 2B record/HRV/device/FTP field is present; kept `false`
    /// in `with_defaults()` so legacy v1 Golden fixtures preserve 100% SHA-256 parity.
    #[serde(default)]
    pub extended_cycling_summary: bool,
}

impl FitActivityInput {
    pub fn with_defaults(
        timer_events: Vec<FitTimerEvent>,
        records: Vec<FitRecordSample>,
        ended_at: i64,
        serial_number: u32,
    ) -> Self {
        Self {
            timer_events,
            records,
            ended_at,
            serial_number,
            utc_offset_seconds: 0,
            manufacturer: MANUFACTURER_DEVELOPMENT,
            product: DEFAULT_PRODUCT_ID,
            product_name: DEFAULT_PRODUCT_NAME.to_string(),
            software_version: DEFAULT_SOFTWARE_VERSION,
            sport: SPORT_CYCLING,
            sub_sport: SUB_SPORT_INDOOR_CYCLING,
            lap_boundaries: Vec::new(),
            ended_at_ms: None,
            connected_devices: Vec::new(),
            hrv_rr_ms: Vec::new(),
            threshold_power_watts: None,
            extended_cycling_summary: false,
        }
    }
}

/// Deterministic summary metadata produced alongside the encoded FIT binary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitEncodeSummary {
    pub sport: String,
    pub sub_sport: String,
    pub manufacturer: u16,
    pub product: u16,
    pub product_name: String,
    pub serial_number: u32,
    pub software_version: u16,
    pub avg_power_watts: Option<u16>,
    pub max_power_watts: Option<u16>,
    pub avg_cadence_rpm: Option<u8>,
    pub max_cadence_rpm: Option<u8>,
    pub avg_heart_rate_bpm: Option<u8>,
    pub max_heart_rate_bpm: Option<u8>,
    pub enhanced_avg_speed_mps: Option<f64>,
    pub enhanced_max_speed_mps: Option<f64>,
    pub total_distance_m: Option<f64>,
    pub power_sample_count: u32,
    pub cadence_sample_count: u32,
    pub heart_rate_sample_count: u32,
    pub speed_sample_count: u32,
    pub zero_power_sample_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_work_joules: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standard_power_watts: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_calories_kcal: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_grade_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_right_balance_left_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold_power_watts: Option<u16>,
}

/// Encoded FIT binary plus deterministic summary metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitEncodeResult {
    pub data: Vec<u8>,
    pub sha256: String,
    pub start_unix: i64,
    pub end_unix: i64,
    pub utc_offset_seconds: i32,
    pub total_elapsed_seconds: i64,
    pub total_timer_seconds: i64,
    pub running_intervals: Vec<FitTimerInterval>,
    pub pause_intervals: Vec<FitPauseInterval>,
    pub record_count: u32,
    pub summary: FitEncodeSummary,
}

/// Read-back structural verification metadata matching `fit_encoder.py:verify_fit_binary`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FitVerifyInfo {
    pub sha256: String,
    pub size_bytes: u64,
    pub profile_version: u16,
    pub record_count: u32,
    pub event_count: u32,
    pub lap_count: u32,
}

/// Convert raw timer start/stop events into merged positive running intervals.
///
/// Exact 1:1 parity with `fit_encoder.py:normalize_timer_intervals`:
/// - Timestamps must be non-decreasing; `ended_at` must be `>=` last event timestamp.
/// - Same-timestamp start+stop (0s running) is dropped and recorded in the collapsed set.
/// - Same-timestamp stop+start (0s pause) merges adjacent running intervals.
/// - If ended while running (last event is start), closes at `ended_at` (dropped if 0s).
/// - If ended while paused (`ended_at > last_stop`), does NOT fabricate extra intervals/stops.
pub fn normalize_timer_intervals(
    events: &[FitTimerEvent],
    ended_at: i64,
) -> Result<(Vec<FitTimerInterval>, BTreeSet<i64>), CycleKitCoreError> {
    if events.is_empty() {
        return Err(fit_err("activity has no confirmed start event"));
    }

    let mut raw_intervals: Vec<(i64, i64)> = Vec::new();
    let mut collapsed_timestamps: BTreeSet<i64> = BTreeSet::new();
    let mut active_start: Option<i64> = None;
    let mut last_ts: Option<i64> = None;

    for event in events {
        if let Some(prev) = last_ts
            && event.timestamp < prev
        {
            return Err(fit_err("timer events must have non-decreasing timestamps"));
        }
        last_ts = Some(event.timestamp);
        match event.kind {
            FitTimerEventKind::Start => {
                if active_start.is_some() {
                    return Err(fit_err("duplicate timer start while already running"));
                }
                active_start = Some(event.timestamp);
            }
            FitTimerEventKind::Stop => {
                let Some(start) = active_start.take() else {
                    return Err(fit_err("timer stop without matching start"));
                };
                if event.timestamp == start {
                    collapsed_timestamps.insert(event.timestamp);
                } else {
                    raw_intervals.push((start, event.timestamp));
                }
            }
        }
    }

    let final_ts = last_ts.ok_or_else(|| fit_err("activity has no confirmed start event"))?;
    if ended_at < final_ts {
        return Err(fit_err("ended_at cannot precede the final timer event"));
    }

    if let Some(start) = active_start {
        if ended_at == start {
            collapsed_timestamps.insert(start);
        } else {
            raw_intervals.push((start, ended_at));
        }
    }

    // Merge adjacent intervals separated by a 0-unit pause (`prev_stop == next_start`).
    let mut merged: Vec<FitTimerInterval> = Vec::with_capacity(raw_intervals.len());
    for (start, stop) in raw_intervals {
        if let Some(last) = merged.last_mut()
            && last.stop == start
        {
            last.stop = stop;
        } else {
            merged.push(FitTimerInterval { start, stop });
        }
    }

    Ok((merged, collapsed_timestamps))
}

#[derive(Debug, Clone, Copy)]
struct FieldDef {
    field_def_num: u8,
    size: u8,
    base_type: u8,
}

impl FieldDef {
    const fn fixed(field_def_num: u8, base_type: u8) -> Self {
        let size = match base_type {
            BASE_ENUM | BASE_SINT8 | BASE_UINT8 | BASE_BYTE => 1,
            BASE_SINT16 | BASE_UINT16 => 2,
            BASE_SINT32 | BASE_UINT32 | BASE_UINT32Z => 4,
            _ => 0,
        };
        Self {
            field_def_num,
            size,
            base_type,
        }
    }

    const fn sized(field_def_num: u8, size: u8, base_type: u8) -> Self {
        Self {
            field_def_num,
            size,
            base_type,
        }
    }

    const fn string(field_def_num: u8, size: u8) -> Self {
        Self {
            field_def_num,
            size,
            base_type: BASE_STRING,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct DevFieldDef {
    field_def_num: u8,
    size: u8,
    dev_data_index: u8,
}

struct FitMessageWriter {
    buf: Vec<u8>,
}

impl FitMessageWriter {
    fn new() -> Self {
        Self {
            buf: Vec::with_capacity(2048),
        }
    }

    fn define(&mut self, local_num: u8, global_num: u16, fields: &[FieldDef]) {
        self.define_with_dev_fields(local_num, global_num, fields, &[]);
    }

    fn define_with_dev_fields(
        &mut self,
        local_num: u8,
        global_num: u16,
        fields: &[FieldDef],
        dev_fields: &[DevFieldDef],
    ) {
        debug_assert!(local_num <= 15);
        debug_assert!(!fields.is_empty() && fields.len() <= 255);
        let has_dev = !dev_fields.is_empty();
        // Normal Definition Header: bit6=1 (definition), bit5=has_dev (developer data flag)
        self.buf
            .push((if has_dev { 0x60 } else { 0x40 }) | (local_num & 0x0F));
        // reserved=0, architecture=0 (little-endian), global_mesg_num, num_fields
        self.buf.push(0);
        self.buf.push(0);
        self.buf.extend_from_slice(&global_num.to_le_bytes());
        self.buf.push(fields.len() as u8);
        for field in fields {
            self.buf.push(field.field_def_num);
            self.buf.push(field.size);
            self.buf.push(field.base_type);
        }
        if has_dev {
            self.buf.push(dev_fields.len() as u8);
            for df in dev_fields {
                self.buf.push(df.field_def_num);
                self.buf.push(df.size);
                self.buf.push(df.dev_data_index);
            }
        }
    }

    fn begin_data(&mut self, local_num: u8) {
        // Normal Data Header: bit7=0 (never 0x80 compressed), bit6=0 (data)
        self.buf.push(local_num & 0x0F);
    }

    fn push_u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    fn push_i8(&mut self, v: i8) {
        self.buf.push(v as u8);
    }

    fn push_u16(&mut self, v: u16) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_i16(&mut self, v: i16) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_u32(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_i32(&mut self, v: i32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_bytes(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    fn finish(self, profile_version: u16) -> Result<Vec<u8>, CycleKitCoreError> {
        let data_size = u32::try_from(self.buf.len())
            .map_err(|_| fit_err("FIT payload exceeds uint32 size limit"))?;
        let mut header_body = [0u8; 12];
        header_body[0] = FIT_HEADER_SIZE;
        header_body[1] = FIT_PROTOCOL_VERSION_2_0;
        header_body[2..4].copy_from_slice(&profile_version.to_le_bytes());
        header_body[4..8].copy_from_slice(&data_size.to_le_bytes());
        header_body[8..12].copy_from_slice(FIT_SIGNATURE);

        let header_crc = fit_crc16(&header_body, 0);
        let mut header = [0u8; 14];
        header[..12].copy_from_slice(&header_body);
        header[12..14].copy_from_slice(&header_crc.to_le_bytes());

        // CRC over header + data equals CRC over data when header_crc is valid.
        let file_crc = fit_crc16(&self.buf, fit_crc16(&header, 0));

        let mut out = Vec::with_capacity(14 + self.buf.len() + 2);
        out.extend_from_slice(&header);
        out.extend_from_slice(&self.buf);
        out.extend_from_slice(&file_crc.to_le_bytes());
        Ok(out)
    }
}

fn overlap_ms(start: i64, stop: i64, spans: &[(i64, i64)]) -> i64 {
    let mut total = 0i64;
    for &(a, b) in spans {
        let lo = start.max(a);
        let hi = stop.min(b);
        if hi > lo {
            total += hi - lo;
        }
    }
    total
}

fn mean_opt(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        None
    } else {
        Some(values.iter().copied().sum::<f64>() / (values.len() as f64))
    }
}

fn max_opt(values: &[f64]) -> Option<f64> {
    values.iter().copied().reduce(f64::max)
}

fn distance_at(distance_points: &[(i64, f64)], timestamp: i64) -> f64 {
    let index = distance_points.partition_point(|&(ts, _)| ts <= timestamp);
    if index == 0 {
        return 0.0;
    }
    let (a, d0) = distance_points[index - 1];
    if index == distance_points.len() || timestamp == a {
        return d0;
    }
    let (b, d1) = distance_points[index];
    d0 + (d1 - d0) * ((timestamp - a) as f64) / ((b - a) as f64)
}

/// Encode a CycleStop training activity into a standard FIT v2.0 binary.
pub fn encode_activity_fit(activity: &FitActivityInput) -> Result<FitEncodeResult, CycleKitCoreError> {
    if activity.serial_number == 0 {
        return Err(fit_err(
            "serial_number must be a non-zero uint32z (1..4294967295)",
        ));
    }
    if !(-43_200..=50_400).contains(&activity.utc_offset_seconds) {
        return Err(fit_err(
            "utc_offset_seconds must be an integer in [-43200, 50400]",
        ));
    }
    if activity.manufacturer == INVALID_UINT16 {
        return Err(fit_err("manufacturer out of uint16 range"));
    }
    if activity.product == INVALID_UINT16 {
        return Err(fit_err("product out of uint16 range"));
    }
    if activity.software_version == INVALID_UINT16 {
        return Err(fit_err("software_version out of uint16 range"));
    }
    if activity.product_name.trim().is_empty() || activity.product_name.contains('\0') {
        return Err(fit_err(
            "product_name must be a non-empty UTF-8 string without NUL bytes",
        ));
    }
    let mut product_name_wire = activity.product_name.as_bytes().to_vec();
    product_name_wire.push(0);
    if product_name_wire.len() > 255 {
        return Err(fit_err(
            "product_name exceeds FIT 255-byte string field limit",
        ));
    }

    for event in &activity.timer_events {
        event.validate()?;
    }
    for sample in &activity.records {
        sample.validate()?;
    }
    for boundary in &activity.lap_boundaries {
        boundary.validate()?;
    }
    check_timestamp_ms(activity.ended_at, activity.ended_at_ms)?;

    let end_ms = activity.ended_at_ms.unwrap_or(activity.ended_at * 1000);
    let ms_events: Vec<FitTimerEvent> = activity
        .timer_events
        .iter()
        .map(|ev| FitTimerEvent {
            timestamp: ev.exact_timestamp_ms(),
            kind: ev.kind,
            timestamp_ms: None,
        })
        .collect();
    let (intervals, collapsed_timestamps) = normalize_timer_intervals(&ms_events, end_ms)?;
    if intervals.is_empty() {
        return Err(fit_err("activity has zero positive running duration"));
    }

    let start_ms = intervals[0].start;
    let start_unix = start_ms.div_euclid(1000);
    let end_unix = end_ms.div_euclid(1000);
    let elapsed_ms = end_ms - start_ms;
    let timer_ms: i64 = intervals
        .iter()
        .map(FitTimerInterval::duration_seconds)
        .sum();
    if elapsed_ms < 0
        || elapsed_ms >= INVALID_UINT32 as i64
        || timer_ms < 0
        || timer_ms >= INVALID_UINT32 as i64
    {
        return Err(fit_err(
            "activity duration exceeds FIT uint32 millisecond limit",
        ));
    }

    let start_fit_ts = unix_to_fit_timestamp(start_unix)?;
    let end_fit_ts = unix_to_fit_timestamp(end_unix)?;
    let local_end_fit_ts_i64 = (end_fit_ts as i64) + (activity.utc_offset_seconds as i64);
    if !(0..INVALID_UINT32 as i64).contains(&local_end_fit_ts_i64) {
        return Err(fit_err("local_timestamp out of 32-bit FIT range"));
    }
    let local_end_fit_ts = local_end_fit_ts_i64 as u32;
    let sub_sport = activity.sub_sport;

    let mut boundaries: BTreeMap<i64, FitLapBoundary> = BTreeMap::new();
    for &boundary in &activity.lap_boundaries {
        if boundary.timestamp_ms > start_ms && boundary.timestamp_ms <= end_ms {
            boundaries.entry(boundary.timestamp_ms).or_insert(boundary);
        }
    }
    let mut lap_points: Vec<i64> = Vec::with_capacity(boundaries.len() + 2);
    lap_points.push(start_ms);
    for &ts in boundaries.keys() {
        if ts < end_ms {
            lap_points.push(ts);
        }
    }
    lap_points.push(end_ms);
    if lap_points.len() - 1 > MAX_FIT_LAPS {
        return Err(fit_err(format!(
            "FIT activity cannot exceed {MAX_FIT_LAPS} laps"
        )));
    }

    let mut interval_records: Vec<Vec<&FitRecordSample>> = vec![Vec::new(); intervals.len()];
    let mut last_record_ts: Option<i64> = None;
    let mut interval_idx = 0usize;
    for sample in &activity.records {
        if let Some(prev) = last_record_ts
            && sample.timestamp <= prev
        {
            return Err(fit_err("records must have strictly increasing timestamps"));
        }
        last_record_ts = Some(sample.timestamp);
        let ts = sample.exact_timestamp_ms();
        while interval_idx < intervals.len() && ts > intervals[interval_idx].stop {
            interval_idx += 1;
        }
        if interval_idx < intervals.len()
            && ts >= intervals[interval_idx].start
            && ts <= intervals[interval_idx].stop
        {
            interval_records[interval_idx].push(sample);
        } else if !collapsed_timestamps.contains(&ts) {
            return Err(fit_err(format!(
                "record timestamp {} falls outside active running intervals",
                sample.timestamp
            )));
        }
    }

    let records: Vec<&FitRecordSample> = interval_records
        .iter()
        .flat_map(|bucket| bucket.iter().copied())
        .collect();
    if records.is_empty() {
        return Err(fit_err("activity must contain at least one running record"));
    }

    let mut pause_intervals: Vec<FitPauseInterval> = Vec::new();
    for pair in intervals.windows(2) {
        pause_intervals.push(FitPauseInterval {
            start: pair[0].stop.div_euclid(1000),
            end: pair[1].start.div_euclid(1000),
        });
    }
    if let Some(last_iv) = intervals.last()
        && end_ms > last_iv.stop
    {
        pause_intervals.push(FitPauseInterval {
            start: last_iv.stop.div_euclid(1000),
            end: end_unix,
        });
    }

    let mut writer = FitMessageWriter::new();

    let deduped_devices = deduplicate_peripheral_devices(&activity.connected_devices);
    let valid_hrv_rr_ms: Vec<u16> = activity
        .hrv_rr_ms
        .iter()
        .copied()
        .filter(|&ms| (1..=65_534).contains(&ms))
        .collect();
    if activity.threshold_power_watts == Some(INVALID_UINT16) {
        return Err(fit_err("threshold_power_watts out of FIT uint16 range"));
    }

    let has_fractional_cadence = records.iter().any(|sample| {
        sample
            .cadence_rpm
            .is_some_and(|c| (c - c.floor()).abs() > 1e-4)
    });
    let has_resistance = records.iter().any(|sample| sample.resistance.is_some());
    let has_calories = records.iter().any(|sample| sample.calories_kcal.is_some());
    let has_lr_balance = records
        .iter()
        .any(|sample| sample.left_right_balance_left_pct.is_some());
    let has_vertical_speed = records
        .iter()
        .any(|sample| sample.vertical_speed_mps.is_some());
    let has_power2 = records.iter().any(|sample| sample.power2_watts.is_some());
    let has_target_power = records
        .iter()
        .any(|sample| sample.target_power_watts.is_some());

    let has_v2_extensions = activity.extended_cycling_summary
        || has_fractional_cadence
        || has_resistance
        || has_calories
        || has_lr_balance
        || has_vertical_speed
        || has_power2
        || has_target_power
        || !deduped_devices.is_empty()
        || !valid_hrv_rr_ms.is_empty()
        || activity.threshold_power_watts.is_some();

    // 1. file_id (mesg 0) — must be first message
    writer.define(
        LOCAL_FILE_ID,
        MESG_FILE_ID,
        &[
            FieldDef::fixed(0, BASE_ENUM),
            FieldDef::fixed(1, BASE_UINT16),
            FieldDef::fixed(2, BASE_UINT16),
            FieldDef::fixed(3, BASE_UINT32Z),
            FieldDef::fixed(4, BASE_UINT32),
        ],
    );
    writer.begin_data(LOCAL_FILE_ID);
    writer.push_u8(FILE_TYPE_ACTIVITY);
    writer.push_u16(activity.manufacturer);
    writer.push_u16(activity.product);
    writer.push_u32(activity.serial_number);
    writer.push_u32(start_fit_ts);

    // 2. file_creator (mesg 49)
    writer.define(
        LOCAL_FILE_CREATOR,
        MESG_FILE_CREATOR,
        &[FieldDef::fixed(0, BASE_UINT16)],
    );
    writer.begin_data(LOCAL_FILE_CREATOR);
    writer.push_u16(activity.software_version);

    // 2b. developer_data_id (207) + field_description (206) when power2 / target_power are active
    let mut record_dev_fields: Vec<DevFieldDef> = Vec::new();
    if has_power2 {
        record_dev_fields.push(DevFieldDef {
            field_def_num: DEV_FIELD_NUM_POWER2,
            size: 2,
            dev_data_index: 0,
        });
    }
    if has_target_power {
        record_dev_fields.push(DevFieldDef {
            field_def_num: DEV_FIELD_NUM_TARGET_POWER,
            size: 2,
            dev_data_index: 0,
        });
    }
    if !record_dev_fields.is_empty() {
        writer.define(
            LOCAL_DEV_DATA_ID,
            MESG_DEVELOPER_DATA_ID,
            &[
                FieldDef::sized(1, 16, BASE_BYTE),
                FieldDef::fixed(2, BASE_UINT16),
                FieldDef::fixed(3, BASE_UINT8),
                FieldDef::fixed(4, BASE_UINT32),
            ],
        );
        writer.begin_data(LOCAL_DEV_DATA_ID);
        writer.push_bytes(&CYCLESTOP_FIT_DEVELOPER_APP_ID);
        writer.push_u16(MANUFACTURER_DEVELOPMENT);
        writer.push_u8(0);
        writer.push_u32(u32::from(activity.software_version));

        writer.define(
            LOCAL_FIELD_DESC,
            MESG_FIELD_DESCRIPTION,
            &[
                FieldDef::fixed(0, BASE_UINT8),
                FieldDef::fixed(1, BASE_UINT8),
                FieldDef::fixed(2, BASE_UINT8),
                FieldDef::string(3, 16),
                FieldDef::fixed(6, BASE_UINT8),
                FieldDef::fixed(7, BASE_SINT8),
                FieldDef::string(8, 8),
                FieldDef::fixed(14, BASE_UINT16),
            ],
        );
        for df in &record_dev_fields {
            let name = if df.field_def_num == DEV_FIELD_NUM_POWER2 {
                "power2"
            } else {
                "target_power"
            };
            writer.begin_data(LOCAL_FIELD_DESC);
            writer.push_u8(df.dev_data_index);
            writer.push_u8(df.field_def_num);
            writer.push_u8(BASE_UINT16);
            writer.push_bytes(&encode_fixed_string(Some(name), 16));
            writer.push_u8(1); // scale = 1
            writer.push_i8(0); // offset = 0
            writer.push_bytes(&encode_fixed_string(Some("watts"), 8));
            writer.push_u16(MESG_RECORD);
        }
    }

    // 3. device_info (mesg 23) — creator (index 0)
    writer.define(
        LOCAL_DEVICE_INFO,
        MESG_DEVICE_INFO,
        &[
            FieldDef::fixed(253, BASE_UINT32),
            FieldDef::fixed(0, BASE_UINT8),
            FieldDef::fixed(2, BASE_UINT16),
            FieldDef::fixed(3, BASE_UINT32Z),
            FieldDef::fixed(4, BASE_UINT16),
            FieldDef::fixed(5, BASE_UINT16),
            FieldDef::fixed(25, BASE_ENUM),
            FieldDef::string(27, product_name_wire.len() as u8),
        ],
    );
    writer.begin_data(LOCAL_DEVICE_INFO);
    writer.push_u32(start_fit_ts);
    writer.push_u8(DEVICE_INDEX_CREATOR);
    writer.push_u16(activity.manufacturer);
    writer.push_u32(activity.serial_number);
    writer.push_u16(activity.product);
    writer.push_u16(activity.software_version);
    writer.push_u8(SOURCE_TYPE_LOCAL);
    writer.push_bytes(&product_name_wire);

    // 3b. Connected BLE peripherals device_info (mesg 23) at session start (index 1..N)
    let write_peripheral_devices = |writer: &mut FitMessageWriter, ts: u32| {
        for (idx, dev) in deduped_devices.iter().enumerate() {
            let dev_index = (idx + 1).min(254) as u8;
            writer.begin_data(LOCAL_PERIPHERAL_DEVICE_INFO);
            writer.push_u32(ts);
            writer.push_u8(dev_index);
            writer.push_u8(dev.device_type.unwrap_or(INVALID_UINT8));
            writer.push_u16(dev.manufacturer.unwrap_or(INVALID_UINT16));
            writer.push_u32(dev.serial_number.filter(|&s| s > 0).unwrap_or(INVALID_UINT32Z));
            writer.push_u16(dev.product.unwrap_or(INVALID_UINT16));
            writer.push_u16(dev.software_version.unwrap_or(INVALID_UINT16));
            writer.push_u8(dev.hardware_version.unwrap_or(INVALID_UINT8));
            writer.push_u8(dev.battery_status.unwrap_or(INVALID_UINT8));
            writer.push_u8(dev.source_type);
            writer.push_bytes(&encode_fixed_string(dev.product_name.as_deref(), 32));
            writer.push_u8(
                dev.battery_level
                    .filter(|&b| b <= 100)
                    .unwrap_or(INVALID_UINT8),
            );
        }
    };
    if !deduped_devices.is_empty() {
        writer.define(
            LOCAL_PERIPHERAL_DEVICE_INFO,
            MESG_DEVICE_INFO,
            &[
                FieldDef::fixed(253, BASE_UINT32),
                FieldDef::fixed(0, BASE_UINT8),
                FieldDef::fixed(1, BASE_UINT8),
                FieldDef::fixed(2, BASE_UINT16),
                FieldDef::fixed(3, BASE_UINT32Z),
                FieldDef::fixed(4, BASE_UINT16),
                FieldDef::fixed(5, BASE_UINT16),
                FieldDef::fixed(6, BASE_UINT8),
                FieldDef::fixed(11, BASE_UINT8),
                FieldDef::fixed(25, BASE_ENUM),
                FieldDef::string(27, 32),
                FieldDef::fixed(32, BASE_UINT8),
            ],
        );
        write_peripheral_devices(&mut writer, start_fit_ts);
    }

    // 4. Define event (mesg 21) and record (mesg 20)
    writer.define(
        LOCAL_EVENT,
        MESG_EVENT,
        &[
            FieldDef::fixed(253, BASE_UINT32),
            FieldDef::fixed(0, BASE_ENUM),
            FieldDef::fixed(1, BASE_ENUM),
            FieldDef::fixed(4, BASE_UINT8),
        ],
    );

    let extended = sub_sport == SUB_SPORT_VIRTUAL_ACTIVITY
        || records.iter().any(|sample| sample.has_extended_fields());
    let mut record_fields = vec![
        FieldDef::fixed(253, BASE_UINT32),
        FieldDef::fixed(3, BASE_UINT8),
        FieldDef::fixed(4, BASE_UINT8),
        FieldDef::fixed(5, BASE_UINT32),
        FieldDef::fixed(7, BASE_UINT16),
        FieldDef::fixed(73, BASE_UINT32),
    ];
    if extended {
        record_fields.extend_from_slice(&[
            FieldDef::fixed(78, BASE_UINT32),
            FieldDef::fixed(9, BASE_SINT16),
            FieldDef::fixed(0, BASE_SINT32),
            FieldDef::fixed(1, BASE_SINT32),
        ]);
    }
    if has_fractional_cadence {
        record_fields.push(FieldDef::fixed(53, BASE_UINT8));
    }
    if has_resistance {
        record_fields.push(FieldDef::fixed(10, BASE_UINT8));
    }
    if has_lr_balance {
        record_fields.push(FieldDef::fixed(30, BASE_UINT8));
    }
    if has_vertical_speed {
        record_fields.push(FieldDef::fixed(32, BASE_SINT16));
    }
    if has_calories {
        record_fields.push(FieldDef::fixed(33, BASE_UINT16));
    }
    writer.define_with_dev_fields(
        LOCAL_RECORD,
        MESG_RECORD,
        &record_fields,
        &record_dev_fields,
    );

    let mut power_values: Vec<f64> = Vec::new();
    let mut cadence_values: Vec<f64> = Vec::new();
    let mut hr_values: Vec<f64> = Vec::new();
    let mut speed_mps_values: Vec<f64> = Vec::new();
    let mut grade_values: Vec<f64> = Vec::new();
    let mut lr_balance_values: Vec<(f64, bool)> = Vec::new();
    let mut max_calories_kcal: Option<u16> = None;
    let mut cumulative_distance_m = 0.0_f64;
    let mut distances: BTreeMap<i64, f64> = BTreeMap::new();
    let mut moving_intervals: Vec<(i64, i64)> = Vec::new();
    let semicircles_scale = ((1u64 << 31) as f64) / 180.0;

    // Interleave timer start/stop_all events and running-state 1 Hz records.
    for (interval, samples) in intervals.iter().zip(interval_records.iter()) {
        writer.begin_data(LOCAL_EVENT);
        writer.push_u32(unix_to_fit_timestamp(interval.start.div_euclid(1000))?);
        writer.push_u8(EVENT_TIMER);
        writer.push_u8(EVENT_TYPE_START);
        writer.push_u8(0);

        let mut prev_sample_ts: Option<i64> = None;
        for (index, sample) in samples.iter().enumerate() {
            let sample_ms = sample.exact_timestamp_ms();
            let rec_ts = unix_to_fit_timestamp(sample.timestamp)?;
            let hr_wire = encode_scaled_uint(
                sample.heart_rate_bpm,
                1.0,
                254,
                INVALID_UINT8 as u32,
                "heart_rate",
            )? as u8;
            let (cadence_wire, frac_cadence_wire) = if has_fractional_cadence {
                match sample.cadence_rpm {
                    None => (INVALID_UINT8, INVALID_UINT8),
                    Some(c) => {
                        let floor_c = c.floor();
                        let mut cad_int = floor_c as i64;
                        let mut frac_raw = ((c - floor_c) * 128.0).round() as i64;
                        if frac_raw >= 128 {
                            cad_int += 1;
                            frac_raw = 0;
                        }
                        if !(0..=254).contains(&cad_int) {
                            return Err(fit_err(format!(
                                "cadence out of FIT wire range: {cad_int}"
                            )));
                        }
                        (cad_int as u8, frac_raw.clamp(0, 127) as u8)
                    }
                }
            } else {
                (
                    encode_scaled_uint(
                        sample.cadence_rpm,
                        1.0,
                        254,
                        INVALID_UINT8 as u32,
                        "cadence",
                    )? as u8,
                    INVALID_UINT8,
                )
            };
            let power_wire = encode_scaled_uint(
                sample.power_watts,
                1.0,
                65_534,
                INVALID_UINT16 as u32,
                "power",
            )? as u16;

            if let Some(p) = sample.power_watts {
                power_values.push(p);
            }
            if let Some(c) = sample.cadence_rpm {
                cadence_values.push(c);
            }
            if let Some(h) = sample.heart_rate_bpm {
                hr_values.push(h);
            }
            if let Some(g) = sample.grade_pct {
                grade_values.push(g);
            }
            if let Some(pct) = sample.left_right_balance_left_pct {
                lr_balance_values.push((pct, sample.left_right_balance_known_ref.unwrap_or(true)));
            }
            if let Some(cal) = sample.calories_kcal {
                max_calories_kcal = Some(max_calories_kcal.map_or(cal, |m| m.max(cal)));
            }

            let speed_wire = if let Some(speed_kmh) = sample.speed_kmh {
                let speed_mps = speed_kmh / 3.6;
                if let Some(prev) = prev_sample_ts
                    && sample.distance_m.is_none()
                {
                    cumulative_distance_m += speed_mps * ((sample_ms - prev) as f64) / 1000.0;
                }
                if speed_mps >= 0.5 {
                    let next_ms = if index + 1 < samples.len() {
                        samples[index + 1].exact_timestamp_ms()
                    } else {
                        interval.stop
                    };
                    moving_intervals.push((sample_ms, (sample_ms + 1000).min(next_ms)));
                }
                speed_mps_values.push(speed_mps);
                encode_scaled_uint(
                    Some(speed_mps),
                    1000.0,
                    INVALID_UINT32 - 1,
                    INVALID_UINT32,
                    "enhanced_speed",
                )?
            } else {
                INVALID_UINT32
            };

            if let Some(dist) = sample.distance_m {
                cumulative_distance_m = dist;
            }
            let distance_wire = if sample.distance_m.is_some() || sample.speed_kmh.is_some() {
                distances.insert(sample_ms, cumulative_distance_m);
                encode_scaled_uint(
                    Some(cumulative_distance_m),
                    100.0,
                    INVALID_UINT32 - 1,
                    INVALID_UINT32,
                    "distance",
                )?
            } else {
                INVALID_UINT32
            };

            writer.begin_data(LOCAL_RECORD);
            writer.push_u32(rec_ts);
            writer.push_u8(hr_wire);
            writer.push_u8(cadence_wire);
            writer.push_u32(distance_wire);
            writer.push_u16(power_wire);
            writer.push_u32(speed_wire);
            if extended {
                let altitude = sample.altitude_m.map(|a| (a + 500.0).max(0.0));
                let alt_wire = encode_scaled_uint(
                    altitude,
                    5.0,
                    INVALID_UINT32 - 1,
                    INVALID_UINT32,
                    "enhanced_altitude",
                )?;
                let grade_wire =
                    encode_signed(sample.grade_pct, 100.0, INVALID_SINT16 as i64) as i16;
                let lat_wire = encode_signed(
                    sample.position_lat_deg,
                    semicircles_scale,
                    INVALID_SINT32 as i64,
                ) as i32;
                let lon_wire = encode_signed(
                    sample.position_long_deg,
                    semicircles_scale,
                    INVALID_SINT32 as i64,
                ) as i32;
                writer.push_u32(alt_wire);
                writer.push_i16(grade_wire);
                writer.push_i32(lat_wire);
                writer.push_i32(lon_wire);
            }
            if has_fractional_cadence {
                writer.push_u8(frac_cadence_wire);
            }
            if has_resistance {
                writer.push_u8(sample.resistance.unwrap_or(INVALID_UINT8));
            }
            if has_lr_balance {
                let lrb_wire = encode_lr_balance_8(
                    sample.left_right_balance_left_pct,
                    sample.left_right_balance_known_ref.unwrap_or(true),
                );
                writer.push_u8(lrb_wire);
            }
            if has_vertical_speed {
                let vs_wire = encode_signed(
                    sample.vertical_speed_mps,
                    1000.0,
                    INVALID_SINT16 as i64,
                ) as i16;
                writer.push_i16(vs_wire);
            }
            if has_calories {
                writer.push_u16(sample.calories_kcal.unwrap_or(INVALID_UINT16));
            }
            if has_power2 {
                let p2_wire = encode_scaled_uint(
                    sample.power2_watts,
                    1.0,
                    65_534,
                    INVALID_UINT16 as u32,
                    "power2",
                )? as u16;
                writer.push_u16(p2_wire);
            }
            if has_target_power {
                let tp_wire = encode_scaled_uint(
                    sample.target_power_watts,
                    1.0,
                    65_534,
                    INVALID_UINT16 as u32,
                    "target_power",
                )? as u16;
                writer.push_u16(tp_wire);
            }
            prev_sample_ts = Some(sample_ms);
        }

        writer.begin_data(LOCAL_EVENT);
        writer.push_u32(unix_to_fit_timestamp(interval.stop.div_euclid(1000))?);
        writer.push_u8(EVENT_TIMER);
        writer.push_u8(EVENT_TYPE_STOP_ALL);
        writer.push_u8(0);
    }

    // 4b. Asynchronous HRV (mesg 78): chunks of 5 uint16 R-R intervals (scale 1000 => wire ms)
    if !valid_hrv_rr_ms.is_empty() {
        writer.define(
            LOCAL_HRV,
            MESG_HRV,
            &[FieldDef::sized(0, 10, BASE_UINT16)],
        );
        for chunk in valid_hrv_rr_ms.chunks(5) {
            writer.begin_data(LOCAL_HRV);
            for slot in 0..5 {
                writer.push_u16(chunk.get(slot).copied().unwrap_or(INVALID_UINT16));
            }
        }
    }

    // 4c. Connected BLE peripherals closing device_info (mesg 23) at session end (start/end only)
    if !deduped_devices.is_empty() && end_fit_ts > start_fit_ts {
        write_peripheral_devices(&mut writer, end_fit_ts);
    }

    // Compute session summary fields.
    let avg_hr_val = mean_opt(&hr_values);
    let max_hr_val = max_opt(&hr_values);
    let avg_cad_val = mean_opt(&cadence_values);
    let max_cad_val = max_opt(&cadence_values);
    let avg_pwr_val = mean_opt(&power_values);
    let max_pwr_val = max_opt(&power_values);
    let avg_spd_val = mean_opt(&speed_mps_values);
    let max_spd_val = max_opt(&speed_mps_values);

    let has_gate_distance = boundaries.values().any(|g| g.distance_m.is_some());
    let total_dist_val = if !distances.is_empty() || has_gate_distance {
        let mut best = cumulative_distance_m;
        for gate in boundaries.values() {
            if let Some(d) = gate.distance_m
                && d > best
            {
                best = d;
            }
        }
        Some(best)
    } else {
        None
    };

    let avg_hr_wire =
        encode_scaled_uint(avg_hr_val, 1.0, 254, INVALID_UINT8 as u32, "avg_heart_rate")? as u8;
    let max_hr_wire =
        encode_scaled_uint(max_hr_val, 1.0, 254, INVALID_UINT8 as u32, "max_heart_rate")? as u8;
    let avg_cad_wire =
        encode_scaled_uint(avg_cad_val, 1.0, 254, INVALID_UINT8 as u32, "avg_cadence")? as u8;
    let max_cad_wire =
        encode_scaled_uint(max_cad_val, 1.0, 254, INVALID_UINT8 as u32, "max_cadence")? as u8;
    let avg_pwr_wire =
        encode_scaled_uint(avg_pwr_val, 1.0, 65_534, INVALID_UINT16 as u32, "avg_power")? as u16;
    let max_pwr_wire =
        encode_scaled_uint(max_pwr_val, 1.0, 65_534, INVALID_UINT16 as u32, "max_power")? as u16;
    let avg_spd_wire = encode_scaled_uint(
        avg_spd_val,
        1000.0,
        INVALID_UINT32 - 1,
        INVALID_UINT32,
        "enhanced_avg_speed",
    )?;
    let max_spd_wire = encode_scaled_uint(
        max_spd_val,
        1000.0,
        INVALID_UINT32 - 1,
        INVALID_UINT32,
        "enhanced_max_speed",
    )?;
    let total_dist_wire = encode_scaled_uint(
        total_dist_val,
        100.0,
        INVALID_UINT32 - 1,
        INVALID_UINT32,
        "total_distance",
    )?;

    let running_spans: Vec<(i64, i64)> = intervals.iter().map(|iv| (iv.start, iv.stop)).collect();
    let heights: Vec<f64> = records.iter().filter_map(|r| r.altitude_m).collect();
    let (session_ascent, session_descent) = altitude_changes(&heights);
    let has_altitude = !heights.is_empty();

    let mut merged_distances = distances;
    for (&ts, gate) in &boundaries {
        if let Some(d) = gate.distance_m {
            merged_distances.insert(ts, d);
        }
    }
    let distance_points: Vec<(i64, f64)> = merged_distances.into_iter().collect();

    // 5. Summary Last: continuous half-open laps, except the final closed endpoint.
    let session_total_work_j = compute_total_work_joules(&records, &running_spans, end_ms);
    let session_np_val = compute_standard_power_watts(&power_values);
    let session_np_wire = encode_scaled_uint(
        session_np_val,
        1.0,
        65_534,
        INVALID_UINT16 as u32,
        "standard_power",
    )? as u16;
    let session_avg_grade_val = mean_opt(&grade_values);
    let session_max_pos_grade_val = grade_values
        .iter()
        .copied()
        .filter(|&g| g > 0.0)
        .reduce(f64::max);
    let session_max_neg_grade_val = grade_values
        .iter()
        .copied()
        .filter(|&g| g < 0.0)
        .reduce(f64::min);
    let session_lr_pct = if lr_balance_values.is_empty() {
        None
    } else {
        Some(
            lr_balance_values.iter().map(|&(pct, _)| pct).sum::<f64>()
                / (lr_balance_values.len() as f64),
        )
    };
    let session_lr_known_ref = lr_balance_values.iter().any(|&(_, known)| known);
    let session_lr_wire = encode_lr_balance_100(session_lr_pct, session_lr_known_ref);
    let session_calories_wire = max_calories_kcal.unwrap_or(INVALID_UINT16);
    let session_threshold_wire = activity.threshold_power_watts.unwrap_or(INVALID_UINT16);

    let mut lap_fields = vec![
        FieldDef::fixed(254, BASE_UINT16),
        FieldDef::fixed(253, BASE_UINT32),
        FieldDef::fixed(0, BASE_ENUM),
        FieldDef::fixed(1, BASE_ENUM),
        FieldDef::fixed(2, BASE_UINT32),
        FieldDef::fixed(7, BASE_UINT32),
        FieldDef::fixed(8, BASE_UINT32),
        FieldDef::fixed(9, BASE_UINT32),
        FieldDef::fixed(15, BASE_UINT8),
        FieldDef::fixed(16, BASE_UINT8),
        FieldDef::fixed(17, BASE_UINT8),
        FieldDef::fixed(18, BASE_UINT8),
        FieldDef::fixed(19, BASE_UINT16),
        FieldDef::fixed(20, BASE_UINT16),
        FieldDef::fixed(24, BASE_ENUM),
        FieldDef::fixed(25, BASE_ENUM),
        FieldDef::fixed(39, BASE_ENUM),
        FieldDef::fixed(110, BASE_UINT32),
        FieldDef::fixed(111, BASE_UINT32),
        FieldDef::fixed(52, BASE_UINT32),
        FieldDef::fixed(21, BASE_UINT16),
        FieldDef::fixed(22, BASE_UINT16),
        FieldDef::fixed(3, BASE_SINT32),
        FieldDef::fixed(4, BASE_SINT32),
        FieldDef::fixed(5, BASE_SINT32),
        FieldDef::fixed(6, BASE_SINT32),
    ];
    if has_v2_extensions {
        lap_fields.extend_from_slice(&[
            FieldDef::fixed(11, BASE_UINT16), // total_calories
            FieldDef::fixed(33, BASE_UINT16), // standard_power
            FieldDef::fixed(34, BASE_UINT16), // left_right_balance (100)
            FieldDef::fixed(41, BASE_UINT32), // total_work (J)
            FieldDef::fixed(45, BASE_SINT16), // avg_grade (scale 100)
        ]);
    }
    writer.define(LOCAL_LAP, MESG_LAP, &lap_fields);

    let record_times: Vec<i64> = records.iter().map(|s| s.exact_timestamp_ms()).collect();
    let mut prev_lap_end_cal: Option<u16> = None;
    for (index, window) in lap_points.windows(2).enumerate() {
        let lap_start = window[0];
        let lap_end = window[1];
        let start_gate = boundaries.get(&lap_start);
        let end_gate = boundaries.get(&lap_end);
        let final_lap = lap_end == end_ms;

        let first = record_times.partition_point(|&t| t < lap_start);
        let last = if final_lap {
            record_times.partition_point(|&t| t <= lap_end)
        } else {
            record_times.partition_point(|&t| t < lap_end)
        };
        let samples = &records[first..last];

        let lap_hrs: Vec<f64> = samples.iter().filter_map(|s| s.heart_rate_bpm).collect();
        let lap_cads: Vec<f64> = samples.iter().filter_map(|s| s.cadence_rpm).collect();
        let lap_pwrs: Vec<f64> = samples.iter().filter_map(|s| s.power_watts).collect();
        let lap_spds: Vec<f64> = samples
            .iter()
            .filter_map(|s| s.speed_kmh.map(|k| k / 3.6))
            .collect();
        let lap_grades: Vec<f64> = samples.iter().filter_map(|s| s.grade_pct).collect();
        let lap_lrs: Vec<(f64, bool)> = samples
            .iter()
            .filter_map(|s| {
                s.left_right_balance_left_pct
                    .map(|pct| (pct, s.left_right_balance_known_ref.unwrap_or(true)))
            })
            .collect();
        let lap_calories_wire = if let Some(end_cal) =
            samples.iter().rev().find_map(|s| s.calories_kcal)
        {
            let delta = match prev_lap_end_cal {
                Some(prev) if end_cal >= prev => end_cal - prev,
                _ => end_cal,
            };
            prev_lap_end_cal = Some(end_cal);
            delta.min(65_534)
        } else {
            INVALID_UINT16
        };
        let lap_np_wire = encode_scaled_uint(
            compute_standard_power_watts(&lap_pwrs),
            1.0,
            65_534,
            INVALID_UINT16 as u32,
            "lap_standard_power",
        )? as u16;
        let lap_lr_pct = if lap_lrs.is_empty() {
            None
        } else {
            Some(lap_lrs.iter().map(|&(pct, _)| pct).sum::<f64>() / (lap_lrs.len() as f64))
        };
        let lap_lr_known = lap_lrs.iter().any(|&(_, known)| known);
        let lap_lr_wire = encode_lr_balance_100(lap_lr_pct, lap_lr_known);
        let lap_work_wire =
            compute_total_work_joules(samples, &running_spans, lap_end).unwrap_or(INVALID_UINT32);
        let lap_avg_grade_wire =
            encode_signed(mean_opt(&lap_grades), 100.0, INVALID_SINT16 as i64) as i16;

        let lap_avg_hr = encode_scaled_uint(
            mean_opt(&lap_hrs),
            1.0,
            254,
            INVALID_UINT8 as u32,
            "heart_rate_bpm",
        )? as u8;
        let lap_max_hr = encode_scaled_uint(
            max_opt(&lap_hrs),
            1.0,
            254,
            INVALID_UINT8 as u32,
            "heart_rate_bpm",
        )? as u8;
        let lap_avg_cad = encode_scaled_uint(
            mean_opt(&lap_cads),
            1.0,
            254,
            INVALID_UINT8 as u32,
            "cadence_rpm",
        )? as u8;
        let lap_max_cad = encode_scaled_uint(
            max_opt(&lap_cads),
            1.0,
            254,
            INVALID_UINT8 as u32,
            "cadence_rpm",
        )? as u8;
        let mut lap_avg_pwr = encode_scaled_uint(
            mean_opt(&lap_pwrs),
            1.0,
            65_534,
            INVALID_UINT16 as u32,
            "power_watts",
        )? as u16;
        let mut lap_max_pwr = encode_scaled_uint(
            max_opt(&lap_pwrs),
            1.0,
            65_534,
            INVALID_UINT16 as u32,
            "power_watts",
        )? as u16;
        let lap_avg_spd = encode_scaled_uint(
            mean_opt(&lap_spds),
            1000.0,
            INVALID_UINT32 - 1,
            INVALID_UINT32,
            "speed_kmh",
        )?;
        let lap_max_spd = encode_scaled_uint(
            max_opt(&lap_spds),
            1000.0,
            INVALID_UINT32 - 1,
            INVALID_UINT32,
            "speed_kmh",
        )?;

        if let Some(gate) = end_gate {
            if let Some(p) = gate.avg_power_watts {
                lap_avg_pwr =
                    encode_scaled_uint(Some(p), 1.0, 65_534, INVALID_UINT16 as u32, "lap_power")?
                        as u16;
            }
            if let Some(p) = gate.max_power_watts {
                lap_max_pwr =
                    encode_scaled_uint(Some(p), 1.0, 65_534, INVALID_UINT16 as u32, "lap_power")?
                        as u16;
            }
        }

        let lap_distance = if distance_points.is_empty() {
            None
        } else if lap_points.len() == 2 {
            total_dist_val
        } else {
            Some(
                (distance_at(&distance_points, lap_end) - distance_at(&distance_points, lap_start))
                    .max(0.0),
            )
        };
        let lap_distance_wire = encode_scaled_uint(
            lap_distance,
            100.0,
            INVALID_UINT32 - 1,
            INVALID_UINT32,
            "lap_distance",
        )?;

        let mut lap_heights: Vec<f64> = Vec::with_capacity(samples.len() + 2);
        if let Some(alt) = start_gate.and_then(|g| g.altitude_m) {
            lap_heights.push(alt);
        }
        lap_heights.extend(samples.iter().filter_map(|r| r.altitude_m));
        if let Some(alt) = end_gate.and_then(|g| g.altitude_m) {
            lap_heights.push(alt);
        }
        let (lap_ascent, lap_descent) = altitude_changes(&lap_heights);
        let lap_ascent_wire = if lap_heights.is_empty() {
            INVALID_UINT16
        } else {
            lap_ascent
        };
        let lap_descent_wire = if lap_heights.is_empty() {
            INVALID_UINT16
        } else {
            lap_descent
        };

        let (start_lat, start_lon, end_lat, end_lon) =
            if let (Some(first_s), Some(last_s)) = (samples.first(), samples.last()) {
                (
                    encode_signed(
                        first_s.position_lat_deg,
                        semicircles_scale,
                        INVALID_SINT32 as i64,
                    ) as i32,
                    encode_signed(
                        first_s.position_long_deg,
                        semicircles_scale,
                        INVALID_SINT32 as i64,
                    ) as i32,
                    encode_signed(
                        last_s.position_lat_deg,
                        semicircles_scale,
                        INVALID_SINT32 as i64,
                    ) as i32,
                    encode_signed(
                        last_s.position_long_deg,
                        semicircles_scale,
                        INVALID_SINT32 as i64,
                    ) as i32,
                )
            } else {
                (
                    INVALID_SINT32,
                    INVALID_SINT32,
                    INVALID_SINT32,
                    INVALID_SINT32,
                )
            };

        let trigger = if final_lap {
            LAP_TRIGGER_SESSION_END
        } else if let Some(gate) = end_gate {
            match gate.trigger {
                FitLapTrigger::Distance => LAP_TRIGGER_DISTANCE,
                FitLapTrigger::PositionMarked => LAP_TRIGGER_POSITION_MARKED,
            }
        } else {
            LAP_TRIGGER_DISTANCE
        };

        writer.begin_data(LOCAL_LAP);
        writer.push_u16(index as u16);
        writer.push_u32(unix_to_fit_timestamp(lap_end.div_euclid(1000))?);
        writer.push_u8(EVENT_LAP);
        writer.push_u8(EVENT_TYPE_STOP);
        writer.push_u32(unix_to_fit_timestamp(lap_start.div_euclid(1000))?);
        writer.push_u32((lap_end - lap_start) as u32);
        writer.push_u32(overlap_ms(lap_start, lap_end, &running_spans) as u32);
        writer.push_u32(lap_distance_wire);
        writer.push_u8(lap_avg_hr);
        writer.push_u8(lap_max_hr);
        writer.push_u8(lap_avg_cad);
        writer.push_u8(lap_max_cad);
        writer.push_u16(lap_avg_pwr);
        writer.push_u16(lap_max_pwr);
        writer.push_u8(trigger);
        writer.push_u8(activity.sport);
        writer.push_u8(sub_sport);
        writer.push_u32(lap_avg_spd);
        writer.push_u32(lap_max_spd);
        writer.push_u32(overlap_ms(lap_start, lap_end, &moving_intervals) as u32);
        writer.push_u16(lap_ascent_wire);
        writer.push_u16(lap_descent_wire);
        writer.push_i32(start_lat);
        writer.push_i32(start_lon);
        writer.push_i32(end_lat);
        writer.push_i32(end_lon);
        if has_v2_extensions {
            writer.push_u16(lap_calories_wire);
            writer.push_u16(lap_np_wire);
            writer.push_u16(lap_lr_wire);
            writer.push_u32(lap_work_wire);
            writer.push_i16(lap_avg_grade_wire);
        }
    }

    // 6. Summary Last: single session (mesg 18)
    let mut session_fields = vec![
        FieldDef::fixed(254, BASE_UINT16),
        FieldDef::fixed(253, BASE_UINT32),
        FieldDef::fixed(0, BASE_ENUM),
        FieldDef::fixed(1, BASE_ENUM),
        FieldDef::fixed(2, BASE_UINT32),
        FieldDef::fixed(5, BASE_ENUM),
        FieldDef::fixed(6, BASE_ENUM),
        FieldDef::fixed(7, BASE_UINT32),
        FieldDef::fixed(8, BASE_UINT32),
        FieldDef::fixed(9, BASE_UINT32),
        FieldDef::fixed(16, BASE_UINT8),
        FieldDef::fixed(17, BASE_UINT8),
        FieldDef::fixed(18, BASE_UINT8),
        FieldDef::fixed(19, BASE_UINT8),
        FieldDef::fixed(20, BASE_UINT16),
        FieldDef::fixed(21, BASE_UINT16),
        FieldDef::fixed(25, BASE_UINT16),
        FieldDef::fixed(26, BASE_UINT16),
        FieldDef::fixed(28, BASE_ENUM),
        FieldDef::fixed(124, BASE_UINT32),
        FieldDef::fixed(125, BASE_UINT32),
        FieldDef::fixed(22, BASE_UINT16),
        FieldDef::fixed(23, BASE_UINT16),
        FieldDef::fixed(59, BASE_UINT32),
    ];
    if has_v2_extensions {
        session_fields.extend_from_slice(&[
            FieldDef::fixed(11, BASE_UINT16), // total_calories
            FieldDef::fixed(34, BASE_UINT16), // standard_power
            FieldDef::fixed(37, BASE_UINT16), // left_right_balance (100)
            FieldDef::fixed(45, BASE_UINT16), // threshold_power (FTP W)
            FieldDef::fixed(48, BASE_UINT32), // total_work (J)
            FieldDef::fixed(52, BASE_SINT16), // avg_grade (scale 100)
            FieldDef::fixed(55, BASE_SINT16), // max_pos_grade (scale 100)
            FieldDef::fixed(56, BASE_SINT16), // max_neg_grade (scale 100)
        ]);
    }
    writer.define(LOCAL_SESSION, MESG_SESSION, &session_fields);
    writer.begin_data(LOCAL_SESSION);
    writer.push_u16(0);
    writer.push_u32(end_fit_ts);
    writer.push_u8(EVENT_SESSION);
    writer.push_u8(EVENT_TYPE_STOP);
    writer.push_u32(start_fit_ts);
    writer.push_u8(activity.sport);
    writer.push_u8(sub_sport);
    writer.push_u32(elapsed_ms as u32);
    writer.push_u32(timer_ms as u32);
    writer.push_u32(total_dist_wire);
    writer.push_u8(avg_hr_wire);
    writer.push_u8(max_hr_wire);
    writer.push_u8(avg_cad_wire);
    writer.push_u8(max_cad_wire);
    writer.push_u16(avg_pwr_wire);
    writer.push_u16(max_pwr_wire);
    writer.push_u16(0);
    writer.push_u16((lap_points.len() - 1) as u16);
    writer.push_u8(SESSION_TRIGGER_ACTIVITY_END);
    writer.push_u32(avg_spd_wire);
    writer.push_u32(max_spd_wire);
    writer.push_u16(if has_altitude {
        session_ascent
    } else {
        INVALID_UINT16
    });
    writer.push_u16(if has_altitude {
        session_descent
    } else {
        INVALID_UINT16
    });
    writer.push_u32(overlap_ms(start_ms, end_ms, &moving_intervals) as u32);
    if has_v2_extensions {
        writer.push_u16(session_calories_wire);
        writer.push_u16(session_np_wire);
        writer.push_u16(session_lr_wire);
        writer.push_u16(session_threshold_wire);
        writer.push_u32(session_total_work_j.unwrap_or(INVALID_UINT32));
        writer.push_i16(encode_signed(session_avg_grade_val, 100.0, INVALID_SINT16 as i64) as i16);
        writer.push_i16(
            encode_signed(session_max_pos_grade_val, 100.0, INVALID_SINT16 as i64) as i16,
        );
        writer.push_i16(
            encode_signed(session_max_neg_grade_val, 100.0, INVALID_SINT16 as i64) as i16,
        );
    }

    // 7. Summary Last: activity (mesg 34)
    writer.define(
        LOCAL_ACTIVITY,
        MESG_ACTIVITY,
        &[
            FieldDef::fixed(253, BASE_UINT32),
            FieldDef::fixed(0, BASE_UINT32),
            FieldDef::fixed(1, BASE_UINT16),
            FieldDef::fixed(2, BASE_ENUM),
            FieldDef::fixed(3, BASE_ENUM),
            FieldDef::fixed(4, BASE_ENUM),
            FieldDef::fixed(5, BASE_UINT32),
        ],
    );
    writer.begin_data(LOCAL_ACTIVITY);
    writer.push_u32(end_fit_ts);
    writer.push_u32(timer_ms as u32);
    writer.push_u16(1);
    writer.push_u8(ACTIVITY_TYPE_MANUAL);
    writer.push_u8(EVENT_ACTIVITY);
    writer.push_u8(EVENT_TYPE_STOP);
    writer.push_u32(local_end_fit_ts);

    let data = writer.finish(FIT_PROFILE_VERSION)?;
    let sha256 = sha256_hex(&data);

    let summary = FitEncodeSummary {
        sport: "cycling".to_string(),
        sub_sport: if sub_sport == SUB_SPORT_VIRTUAL_ACTIVITY {
            "virtual_activity".to_string()
        } else {
            "indoor_cycling".to_string()
        },
        manufacturer: activity.manufacturer,
        product: activity.product,
        product_name: activity.product_name.clone(),
        serial_number: activity.serial_number,
        software_version: activity.software_version,
        avg_power_watts: (avg_pwr_wire != INVALID_UINT16).then_some(avg_pwr_wire),
        max_power_watts: (max_pwr_wire != INVALID_UINT16).then_some(max_pwr_wire),
        avg_cadence_rpm: (avg_cad_wire != INVALID_UINT8).then_some(avg_cad_wire),
        max_cadence_rpm: (max_cad_wire != INVALID_UINT8).then_some(max_cad_wire),
        avg_heart_rate_bpm: (avg_hr_wire != INVALID_UINT8).then_some(avg_hr_wire),
        max_heart_rate_bpm: (max_hr_wire != INVALID_UINT8).then_some(max_hr_wire),
        enhanced_avg_speed_mps: (avg_spd_wire != INVALID_UINT32)
            .then_some((avg_spd_wire as f64) / 1000.0),
        enhanced_max_speed_mps: (max_spd_wire != INVALID_UINT32)
            .then_some((max_spd_wire as f64) / 1000.0),
        total_distance_m: (total_dist_wire != INVALID_UINT32)
            .then_some((total_dist_wire as f64) / 100.0),
        power_sample_count: power_values.len() as u32,
        cadence_sample_count: cadence_values.len() as u32,
        heart_rate_sample_count: hr_values.len() as u32,
        speed_sample_count: speed_mps_values.len() as u32,
        zero_power_sample_count: power_values.iter().filter(|&&v| v == 0.0).count() as u32,
        total_work_joules: has_v2_extensions.then_some(session_total_work_j).flatten(),
        standard_power_watts: (has_v2_extensions && session_np_wire != INVALID_UINT16)
            .then_some(session_np_wire),
        total_calories_kcal: (has_v2_extensions && session_calories_wire != INVALID_UINT16)
            .then_some(session_calories_wire),
        avg_grade_pct: has_v2_extensions.then_some(session_avg_grade_val).flatten(),
        left_right_balance_left_pct: has_v2_extensions.then_some(session_lr_pct).flatten(),
        threshold_power_watts: (has_v2_extensions && session_threshold_wire != INVALID_UINT16)
            .then_some(session_threshold_wire),
    };

    Ok(FitEncodeResult {
        data,
        sha256,
        start_unix,
        end_unix,
        utc_offset_seconds: activity.utc_offset_seconds,
        total_elapsed_seconds: elapsed_ms.div_euclid(1000),
        total_timer_seconds: timer_ms.div_euclid(1000),
        running_intervals: intervals
            .into_iter()
            .map(|iv| FitTimerInterval {
                start: iv.start.div_euclid(1000),
                stop: iv.stop.div_euclid(1000),
            })
            .collect(),
        pause_intervals,
        record_count: records.len() as u32,
        summary,
    })
}

/// Read-back structural & CRC-16 integrity verification for a single-chain FIT v2.0 Activity.
///
/// Exact 1:1 parity with `fit_encoder.py:verify_fit_binary`.
pub fn verify_fit_binary(data: &[u8]) -> Result<FitVerifyInfo, CycleKitCoreError> {
    if data.len() < (FIT_HEADER_SIZE as usize) + 2 {
        return Err(fit_err("FIT binary truncated before header/CRC"));
    }
    let header_size = data[0];
    let proto_ver = data[1];
    let profile_ver = u16::from_le_bytes([data[2], data[3]]);
    let data_size = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let sig = &data[8..12];
    let header_crc = u16::from_le_bytes([data[12], data[13]]);

    if header_size != FIT_HEADER_SIZE {
        return Err(fit_err(format!(
            "unexpected FIT header size: {header_size}"
        )));
    }
    if proto_ver != FIT_PROTOCOL_VERSION_2_0 {
        return Err(fit_err(format!(
            "unexpected FIT protocol version: {proto_ver:#x}"
        )));
    }
    if sig != FIT_SIGNATURE {
        return Err(fit_err("invalid FIT signature"));
    }
    if header_crc != fit_crc16(&data[..12], 0) {
        return Err(fit_err("FIT header CRC mismatch"));
    }
    let expected_len = (header_size as usize)
        .checked_add(data_size)
        .and_then(|v| v.checked_add(2))
        .ok_or_else(|| fit_err("FIT file size does not match single-chain data_size"))?;
    if data.len() != expected_len {
        return Err(fit_err(
            "FIT file size does not match single-chain data_size",
        ));
    }

    let payload = &data[(header_size as usize)..(header_size as usize) + data_size];
    let crc_off = (header_size as usize) + data_size;
    let file_crc = u16::from_le_bytes([data[crc_off], data[crc_off + 1]]);
    if file_crc != fit_crc16(payload, 0) {
        return Err(fit_err("FIT file CRC mismatch"));
    }

    // local_num -> (global_num, record_size, session num_laps field offset)
    let mut defs: HashMap<u8, (u16, usize, Option<usize>)> = HashMap::new();
    let mut session_num_laps: Option<u16> = None;
    let mut mesg_counts: HashMap<u16, u32> = HashMap::new();
    let mut first_mesg: Option<u16> = None;
    let mut last_mesg: Option<u16> = None;
    let mut pos = 0usize;

    while pos < data_size {
        let rec_header = payload[pos];
        pos += 1;
        if (rec_header & 0x80) != 0 {
            return Err(fit_err("compressed timestamp header 0x80 is unsupported"));
        }
        let local_num = rec_header & 0x0F;
        if (rec_header & 0x40) != 0 {
            let has_dev_fields = (rec_header & 0x20) != 0;
            if pos + 5 > data_size {
                return Err(fit_err("truncated FIT definition header"));
            }
            let reserved = payload[pos];
            let arch = payload[pos + 1];
            let global_num = u16::from_le_bytes([payload[pos + 2], payload[pos + 3]]);
            let num_fields = payload[pos + 4] as usize;
            pos += 5;
            if reserved != 0 || arch != 0 || num_fields == 0 {
                return Err(fit_err("invalid FIT definition metadata"));
            }
            if pos + num_fields * 3 > data_size {
                return Err(fit_err("truncated FIT field definitions"));
            }
            let mut record_size = 0usize;
            let mut num_laps_offset: Option<usize> = None;
            for _ in 0..num_fields {
                let fnum = payload[pos];
                let fsize = payload[pos + 1] as usize;
                let btype = payload[pos + 2];
                pos += 3;
                if fsize == 0 {
                    return Err(fit_err("zero-length FIT field definition"));
                }
                if global_num == MESG_SESSION && fnum == 26 {
                    if fsize != 2 || btype != BASE_UINT16 || num_laps_offset.is_some() {
                        return Err(fit_err("invalid session num_laps definition"));
                    }
                    num_laps_offset = Some(record_size);
                }
                record_size += fsize;
            }
            if has_dev_fields {
                if pos >= data_size {
                    return Err(fit_err("truncated FIT developer field count"));
                }
                let num_dev_fields = payload[pos] as usize;
                pos += 1;
                if pos + num_dev_fields * 3 > data_size {
                    return Err(fit_err("truncated FIT developer field definitions"));
                }
                for _ in 0..num_dev_fields {
                    let dfsize = payload[pos + 1] as usize;
                    pos += 3;
                    if dfsize == 0 {
                        return Err(fit_err("zero-length FIT developer field definition"));
                    }
                    record_size += dfsize;
                }
            }
            defs.insert(local_num, (global_num, record_size, num_laps_offset));
        } else {
            if (rec_header & 0x30) != 0 {
                return Err(fit_err("invalid FIT data message header flags"));
            }
            let Some(&(global_num, record_size, num_laps_offset)) = defs.get(&local_num) else {
                return Err(fit_err(format!(
                    "data message references undefined local_num {local_num}"
                )));
            };
            if pos + record_size > data_size {
                return Err(fit_err("truncated FIT data message"));
            }
            if let Some(off) = num_laps_offset {
                session_num_laps = Some(u16::from_le_bytes([
                    payload[pos + off],
                    payload[pos + off + 1],
                ]));
            }
            pos += record_size;
            if first_mesg.is_none() {
                first_mesg = Some(global_num);
            }
            last_mesg = Some(global_num);
            *mesg_counts.entry(global_num).or_insert(0) += 1;
        }
    }

    if pos != data_size {
        return Err(fit_err(
            "FIT data stream did not align to exact data_size boundary",
        ));
    }
    if first_mesg != Some(MESG_FILE_ID) {
        return Err(fit_err("first FIT message must be file_id"));
    }
    if last_mesg != Some(MESG_ACTIVITY) {
        return Err(fit_err("last FIT message must be activity (Summary Last)"));
    }
    let record_count = mesg_counts.get(&MESG_RECORD).copied().unwrap_or(0);
    if record_count < 1 {
        return Err(fit_err("FIT activity must contain at least one record"));
    }
    let lap_count = mesg_counts.get(&MESG_LAP).copied().unwrap_or(0);
    let session_count = mesg_counts.get(&MESG_SESSION).copied().unwrap_or(0);
    if !(1..=MAX_FIT_LAPS as u32).contains(&lap_count)
        || session_count != 1
        || session_num_laps != Some(lap_count as u16)
    {
        return Err(fit_err(
            "FIT activity must contain one session with a matching lap count",
        ));
    }

    Ok(FitVerifyInfo {
        sha256: sha256_hex(data),
        size_bytes: data.len() as u64,
        profile_version: profile_ver,
        record_count,
        event_count: mesg_counts.get(&MESG_EVENT).copied().unwrap_or(0),
        lap_count,
    })
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}
