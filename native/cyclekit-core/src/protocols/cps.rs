//! Pure-Rust Bluetooth SIG Cycling Power Service (`0x1818` / `0x2A63`) codec (`WP-M2-04`).
//!
//! Zero OS, zero async-runtime, UniFFI-safe binary codec and stateful crank-cadence tracker:
//! - `0x2A65` Cycling Power Feature bitfield parser
//! - `0x2A63` Cycling Power Measurement notification parser (flags, instantaneous power,
//!   pedal power balance, accumulated torque, wheel revolution data at 1/2048s,
//!   crank revolution data at 1/1024s, and optional trailing BT SIG fields)
//! - [`CpsCadenceTracker`] computing cadence RPM across 16-bit crank/time wraparound
//!   with configurable coast-to-zero threshold and spike clamping

use serde::{Deserialize, Serialize};

use crate::error::CycleKitCoreError;

/// Cycling Power Service UUID (`0x1818`).
pub const CPS_SERVICE_UUID: &str = "00001818-0000-1000-8000-00805f9b34fb";
/// Cycling Power Measurement characteristic UUID (`0x2A63`).
pub const CPS_MEASUREMENT_UUID: &str = "00002a63-0000-1000-8000-00805f9b34fb";
/// Cycling Power Feature characteristic UUID (`0x2A65`).
pub const CPS_FEATURE_UUID: &str = "00002a65-0000-1000-8000-00805f9b34fb";

/// Crank event timestamp resolution per Bluetooth SIG CPS specification (`1/1024 s`).
pub const CPS_CRANK_TIME_TICKS_PER_SECOND: f64 = 1024.0;
/// Wheel event timestamp resolution per Bluetooth SIG CPS specification (`1/2048 s`).
pub const CPS_WHEEL_TIME_TICKS_PER_SECOND: f64 = 2048.0;

/// Default stale threshold (ms) after which unchanged crank events coast cadence to `0.0` RPM.
pub const DEFAULT_CPS_STALE_COAST_THRESHOLD_MS: u64 = 2_500;
/// Default upper bound for cadence RPM spike clamping.
pub const DEFAULT_CPS_MAX_CADENCE_RPM: f64 = 250.0;

// Bluetooth SIG Cycling Power Measurement (0x2A63) flag bits.
const FLAG_PEDAL_POWER_BALANCE_PRESENT: u16 = 1 << 0;
const FLAG_PEDAL_POWER_BALANCE_REFERENCE: u16 = 1 << 1;
const FLAG_ACCUMULATED_TORQUE_PRESENT: u16 = 1 << 2;
const FLAG_ACCUMULATED_TORQUE_SOURCE: u16 = 1 << 3;
const FLAG_WHEEL_REVOLUTION_DATA_PRESENT: u16 = 1 << 4;
const FLAG_CRANK_REVOLUTION_DATA_PRESENT: u16 = 1 << 5;
const FLAG_EXTREME_FORCE_MAGNITUDES_PRESENT: u16 = 1 << 6;
const FLAG_EXTREME_TORQUE_MAGNITUDES_PRESENT: u16 = 1 << 7;
const FLAG_EXTREME_ANGLES_PRESENT: u16 = 1 << 8;
const FLAG_TOP_DEAD_SPOT_ANGLE_PRESENT: u16 = 1 << 9;
const FLAG_BOTTOM_DEAD_SPOT_ANGLE_PRESENT: u16 = 1 << 10;
const FLAG_ACCUMULATED_ENERGY_PRESENT: u16 = 1 << 11;
const FLAG_OFFSET_COMPENSATION_INDICATOR: u16 = 1 << 12;

/// Pedal power balance reference bit (`0x2A63` flag bit 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum PedalPowerBalanceReference {
    Unknown,
    Left,
}

/// Accumulated torque source bit (`0x2A63` flag bit 3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
pub enum AccumulatedTorqueSource {
    WheelBased,
    CrankBased,
}

/// Optional wheel revolution data inside a `0x2A63` Cycling Power Measurement packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CpsWheelRevolutionData {
    /// Cumulative wheel revolutions (`uint32` LE).
    pub cumulative_wheel_revolutions: u32,
    /// Last wheel event time in `1/2048 s` ticks (`uint16` LE).
    pub last_wheel_event_time_2048: u16,
}

/// Optional crank revolution data inside a `0x2A63` Cycling Power Measurement packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CpsCrankRevolutionData {
    /// Cumulative crank revolutions (`uint16` LE).
    pub cumulative_crank_revolutions: u16,
    /// Last crank event time in `1/1024 s` ticks (`uint16` LE).
    pub last_crank_event_time_1024: u16,
}

/// Parsed `0x2A65` Cycling Power Feature bitfield (`uint32` LE).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CpsFeatures {
    pub raw_bits: u32,
    pub pedal_power_balance_supported: bool,
    pub accumulated_torque_supported: bool,
    pub wheel_revolution_data_supported: bool,
    pub crank_revolution_data_supported: bool,
    pub extreme_magnitudes_supported: bool,
    pub extreme_angles_supported: bool,
    pub top_and_bottom_dead_spot_angles_supported: bool,
    pub accumulated_energy_supported: bool,
    pub offset_compensation_indicator_supported: bool,
    pub offset_compensation_supported: bool,
}

/// Parsed Bluetooth SIG Cycling Power Measurement (`0x2A63`) payload.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CpsMeasurement {
    /// Raw 16-bit flags field (`uint16` LE).
    pub flags: u16,
    /// Raw signed instantaneous power in watts (`sint16` LE).
    pub raw_instantaneous_power_watts: i16,
    /// Non-negative instantaneous power in watts (`f64`, negative drift clamped to `0.0`).
    pub instantaneous_power_watts: f64,
    /// Optional pedal power balance in percent (`0.5%` resolution, flag bit 0).
    pub pedal_power_balance_percent: Option<f64>,
    /// Pedal balance reference when pedal power balance is present (flag bit 1).
    pub pedal_power_balance_reference: Option<PedalPowerBalanceReference>,
    /// Optional accumulated torque in N·m (`1/32 N·m` resolution, flag bit 2).
    pub accumulated_torque_nm: Option<f64>,
    /// Accumulated torque source when accumulated torque is present (flag bit 3).
    pub accumulated_torque_source: Option<AccumulatedTorqueSource>,
    /// Optional cumulative wheel revolution data (flag bit 4, `1/2048 s` event time).
    pub wheel_revolution_data: Option<CpsWheelRevolutionData>,
    /// Optional cumulative crank revolution data (flag bit 5, `1/1024 s` event time).
    pub crank_revolution_data: Option<CpsCrankRevolutionData>,
    /// Optional accumulated energy in kilojoules (`uint16` LE, flag bit 11).
    pub accumulated_energy_kj: Option<u16>,
    /// True when the sensor signals an offset compensation indicator (flag bit 12).
    pub offset_compensation_indicator: bool,
}

/// Parses a `0x2A65` Cycling Power Feature characteristic value (4 bytes LE).
pub fn parse_cps_features(raw: &[u8]) -> Result<CpsFeatures, CycleKitCoreError> {
    if raw.len() < 4 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CPS feature payload too short: expected >= 4 bytes, got {}",
                raw.len()
            ),
        });
    }
    let bits = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
    Ok(CpsFeatures {
        raw_bits: bits,
        pedal_power_balance_supported: (bits & (1 << 0)) != 0,
        accumulated_torque_supported: (bits & (1 << 1)) != 0,
        wheel_revolution_data_supported: (bits & (1 << 2)) != 0,
        crank_revolution_data_supported: (bits & (1 << 3)) != 0,
        extreme_magnitudes_supported: (bits & (1 << 4)) != 0,
        extreme_angles_supported: (bits & (1 << 5)) != 0,
        top_and_bottom_dead_spot_angles_supported: (bits & (1 << 6)) != 0,
        accumulated_energy_supported: (bits & (1 << 7)) != 0,
        offset_compensation_indicator_supported: (bits & (1 << 8)) != 0,
        offset_compensation_supported: (bits & (1 << 9)) != 0,
    })
}

fn take_bytes<'a>(
    raw: &'a [u8],
    offset: &mut usize,
    len: usize,
    field: &str,
) -> Result<&'a [u8], CycleKitCoreError> {
    let end = offset
        .checked_add(len)
        .ok_or_else(|| CycleKitCoreError::InvalidInput {
            message: format!("CPS measurement offset overflow while reading {field}"),
        })?;
    if end > raw.len() {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CPS measurement truncated while reading {field}: need {end} bytes, got {}",
                raw.len()
            ),
        });
    }
    let slice = &raw[*offset..end];
    *offset = end;
    Ok(slice)
}

/// Parses a Bluetooth SIG `0x2A63` Cycling Power Measurement notification payload.
///
/// Rejects truncated or malformed payloads without panicking.
pub fn parse_cps_measurement(raw: &[u8]) -> Result<CpsMeasurement, CycleKitCoreError> {
    if raw.len() < 4 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CPS measurement payload too short: expected >= 4 bytes, got {}",
                raw.len()
            ),
        });
    }

    let mut offset = 0usize;
    let flags_bytes = take_bytes(raw, &mut offset, 2, "flags")?;
    let flags = u16::from_le_bytes([flags_bytes[0], flags_bytes[1]]);

    let power_bytes = take_bytes(raw, &mut offset, 2, "instantaneous_power")?;
    let raw_instantaneous_power_watts = i16::from_le_bytes([power_bytes[0], power_bytes[1]]);
    let instantaneous_power_watts = f64::from(raw_instantaneous_power_watts.max(0));

    let (pedal_power_balance_percent, pedal_power_balance_reference) =
        if (flags & FLAG_PEDAL_POWER_BALANCE_PRESENT) != 0 {
            let b = take_bytes(raw, &mut offset, 1, "pedal_power_balance")?[0];
            let reference = if (flags & FLAG_PEDAL_POWER_BALANCE_REFERENCE) != 0 {
                PedalPowerBalanceReference::Left
            } else {
                PedalPowerBalanceReference::Unknown
            };
            (Some(f64::from(b) * 0.5), Some(reference))
        } else {
            (None, None)
        };

    let (accumulated_torque_nm, accumulated_torque_source) =
        if (flags & FLAG_ACCUMULATED_TORQUE_PRESENT) != 0 {
            let b = take_bytes(raw, &mut offset, 2, "accumulated_torque")?;
            let raw_torque = u16::from_le_bytes([b[0], b[1]]);
            let source = if (flags & FLAG_ACCUMULATED_TORQUE_SOURCE) != 0 {
                AccumulatedTorqueSource::CrankBased
            } else {
                AccumulatedTorqueSource::WheelBased
            };
            (Some(f64::from(raw_torque) / 32.0), Some(source))
        } else {
            (None, None)
        };

    let wheel_revolution_data = if (flags & FLAG_WHEEL_REVOLUTION_DATA_PRESENT) != 0 {
        let b = take_bytes(raw, &mut offset, 6, "wheel_revolution_data")?;
        let cumulative_wheel_revolutions = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        let last_wheel_event_time_2048 = u16::from_le_bytes([b[4], b[5]]);
        Some(CpsWheelRevolutionData {
            cumulative_wheel_revolutions,
            last_wheel_event_time_2048,
        })
    } else {
        None
    };

    let crank_revolution_data = if (flags & FLAG_CRANK_REVOLUTION_DATA_PRESENT) != 0 {
        let b = take_bytes(raw, &mut offset, 4, "crank_revolution_data")?;
        let cumulative_crank_revolutions = u16::from_le_bytes([b[0], b[1]]);
        let last_crank_event_time_1024 = u16::from_le_bytes([b[2], b[3]]);
        Some(CpsCrankRevolutionData {
            cumulative_crank_revolutions,
            last_crank_event_time_1024,
        })
    } else {
        None
    };

    if (flags & FLAG_EXTREME_FORCE_MAGNITUDES_PRESENT) != 0 {
        let _ = take_bytes(raw, &mut offset, 4, "extreme_force_magnitudes")?;
    }
    if (flags & FLAG_EXTREME_TORQUE_MAGNITUDES_PRESENT) != 0 {
        let _ = take_bytes(raw, &mut offset, 4, "extreme_torque_magnitudes")?;
    }
    if (flags & FLAG_EXTREME_ANGLES_PRESENT) != 0 {
        let _ = take_bytes(raw, &mut offset, 3, "extreme_angles")?;
    }
    if (flags & FLAG_TOP_DEAD_SPOT_ANGLE_PRESENT) != 0 {
        let _ = take_bytes(raw, &mut offset, 2, "top_dead_spot_angle")?;
    }
    if (flags & FLAG_BOTTOM_DEAD_SPOT_ANGLE_PRESENT) != 0 {
        let _ = take_bytes(raw, &mut offset, 2, "bottom_dead_spot_angle")?;
    }

    let accumulated_energy_kj = if (flags & FLAG_ACCUMULATED_ENERGY_PRESENT) != 0 {
        let b = take_bytes(raw, &mut offset, 2, "accumulated_energy")?;
        Some(u16::from_le_bytes([b[0], b[1]]))
    } else {
        None
    };

    let offset_compensation_indicator = (flags & FLAG_OFFSET_COMPENSATION_INDICATOR) != 0;

    Ok(CpsMeasurement {
        flags,
        raw_instantaneous_power_watts,
        instantaneous_power_watts,
        pedal_power_balance_percent,
        pedal_power_balance_reference,
        accumulated_torque_nm,
        accumulated_torque_source,
        wheel_revolution_data,
        crank_revolution_data,
        accumulated_energy_kj,
        offset_compensation_indicator,
    })
}

/// Configuration for [`CpsCadenceTracker`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CpsCadenceTrackerConfig {
    /// Duration (ms) without a new crank revolution after which cadence coasts to `0.0` RPM.
    pub stale_coast_threshold_ms: u64,
    /// Upper clamp for cadence RPM to suppress single-tick glitches.
    pub max_cadence_rpm: f64,
}

impl Default for CpsCadenceTrackerConfig {
    fn default() -> Self {
        Self {
            stale_coast_threshold_ms: DEFAULT_CPS_STALE_COAST_THRESHOLD_MS,
            max_cadence_rpm: DEFAULT_CPS_MAX_CADENCE_RPM,
        }
    }
}

/// Stateful cadence RPM tracker driven by CPS `0x2A63` crank revolution data.
///
/// Handles 16-bit cumulative crank revolution and `1/1024 s` event-time rollover via
/// `wrapping_sub`, holds cadence briefly between slow pedal strokes, and coasts to `0.0` RPM
/// once no new crank revolution arrives within `stale_coast_threshold_ms`.
#[derive(Debug, Clone)]
pub struct CpsCadenceTracker {
    config: CpsCadenceTrackerConfig,
    last_crank: Option<CpsCrankRevolutionData>,
    last_event_mono_ms: Option<u64>,
    last_cadence_rpm: Option<f64>,
}

impl Default for CpsCadenceTracker {
    fn default() -> Self {
        Self::with_config(CpsCadenceTrackerConfig::default())
    }
}

impl CpsCadenceTracker {
    pub fn new(stale_coast_threshold_ms: u64) -> Self {
        Self::with_config(CpsCadenceTrackerConfig {
            stale_coast_threshold_ms,
            ..CpsCadenceTrackerConfig::default()
        })
    }

    pub fn with_config(config: CpsCadenceTrackerConfig) -> Self {
        let max_cadence_rpm = if config.max_cadence_rpm.is_finite() && config.max_cadence_rpm > 0.0
        {
            config.max_cadence_rpm
        } else {
            DEFAULT_CPS_MAX_CADENCE_RPM
        };
        Self {
            config: CpsCadenceTrackerConfig {
                stale_coast_threshold_ms: config.stale_coast_threshold_ms,
                max_cadence_rpm,
            },
            last_crank: None,
            last_event_mono_ms: None,
            last_cadence_rpm: None,
        }
    }

    pub fn config(&self) -> CpsCadenceTrackerConfig {
        self.config
    }

    pub fn last_cadence_rpm(&self) -> Option<f64> {
        self.last_cadence_rpm
    }

    pub fn reset(&mut self) {
        self.last_crank = None;
        self.last_event_mono_ms = None;
        self.last_cadence_rpm = None;
    }

    /// Updates cadence state from a [`CpsCrankRevolutionData`] sample received at `now_mono_ms`.
    pub fn update(&mut self, crank: CpsCrankRevolutionData, now_mono_ms: u64) -> Option<f64> {
        let Some(prev) = self.last_crank else {
            self.last_crank = Some(crank);
            self.last_event_mono_ms = Some(now_mono_ms);
            return None;
        };

        let delta_revs = crank
            .cumulative_crank_revolutions
            .wrapping_sub(prev.cumulative_crank_revolutions);
        let delta_ticks = crank
            .last_crank_event_time_1024
            .wrapping_sub(prev.last_crank_event_time_1024);

        if delta_revs > 0 && delta_ticks > 0 {
            let host_elapsed_ms = self
                .last_event_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            let dt_seconds = f64::from(delta_ticks) / CPS_CRANK_TIME_TICKS_PER_SECOND;
            // 16-bit 1/1024s crank event timer wraps every 64.0s (64,000ms). After a long
            // coasting pause (>= 60s, or host elapsed exceeds sensor dt by >= 32s), resync
            // baseline cleanly so 16-bit rollover aliasing cannot emit a 250 RPM spike.
            if host_elapsed_ms >= 60_000 || ((host_elapsed_ms as f64 / 1000.0) - dt_seconds) >= 32.0
            {
                self.last_crank = Some(crank);
                self.last_event_mono_ms = Some(now_mono_ms);
                return self.last_cadence_rpm;
            }
            let raw_rpm = (f64::from(delta_revs) * 60.0) / dt_seconds;
            let clamped = raw_rpm.clamp(0.0, self.config.max_cadence_rpm);
            self.last_crank = Some(crank);
            self.last_event_mono_ms = Some(now_mono_ms);
            self.last_cadence_rpm = Some(clamped);
            return Some(clamped);
        }

        if delta_revs == 0 {
            let elapsed_ms = self
                .last_event_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            if elapsed_ms >= self.config.stale_coast_threshold_ms {
                self.last_crank = Some(crank);
                self.last_cadence_rpm = Some(0.0);
                return Some(0.0);
            }
            return self.last_cadence_rpm;
        }

        // delta_revs > 0 && delta_ticks == 0: degenerate zero-dt event; resync baseline safely.
        self.last_crank = Some(crank);
        self.last_event_mono_ms = Some(now_mono_ms);
        self.last_cadence_rpm
    }

    /// Convenience adapter accepting a full [`CpsMeasurement`].
    pub fn update_from_measurement(
        &mut self,
        measurement: &CpsMeasurement,
        now_mono_ms: u64,
    ) -> Option<f64> {
        match measurement.crank_revolution_data {
            Some(crank) => self.update(crank, now_mono_ms),
            None => self.poll_coast_to_zero(now_mono_ms),
        }
    }

    /// Evaluates coast-to-zero decay when no new crank notifications arrive.
    pub fn poll_coast_to_zero(&mut self, now_mono_ms: u64) -> Option<f64> {
        let last_ts = self.last_event_mono_ms?;
        if now_mono_ms.saturating_sub(last_ts) >= self.config.stale_coast_threshold_ms {
            self.last_cadence_rpm = Some(0.0);
        }
        self.last_cadence_rpm
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_power_only_and_clamps_negative_drift() {
        // flags = 0x0000, power = 245 W (0x00F5 LE)
        let m = parse_cps_measurement(&[0x00, 0x00, 0xF5, 0x00]).unwrap();
        assert_eq!(m.flags, 0x0000);
        assert_eq!(m.raw_instantaneous_power_watts, 245);
        assert_eq!(m.instantaneous_power_watts, 245.0);
        assert_eq!(m.pedal_power_balance_percent, None);
        assert_eq!(m.accumulated_torque_nm, None);
        assert_eq!(m.wheel_revolution_data, None);
        assert_eq!(m.crank_revolution_data, None);
        assert_eq!(m.accumulated_energy_kj, None);
        assert!(!m.offset_compensation_indicator);

        // Negative zero-offset drift (-5 W = 0xFFFB LE) clamps cleanly to 0.0 W.
        let neg = parse_cps_measurement(&[0x00, 0x00, 0xFB, 0xFF]).unwrap();
        assert_eq!(neg.raw_instantaneous_power_watts, -5);
        assert_eq!(neg.instantaneous_power_watts, 0.0);
    }

    #[test]
    fn parses_balance_torque_wheel_and_crank_flags() {
        // flags = bit0 (balance) | bit1 (left ref) | bit2 (torque) | bit3 (crank source)
        //       | bit4 (wheel) | bit5 (crank) | bit11 (energy) | bit12 (offset indicator)
        //       = 0x183F
        let flags: u16 = 0x183F;
        let mut pkt = Vec::new();
        pkt.extend_from_slice(&flags.to_le_bytes());
        pkt.extend_from_slice(&312i16.to_le_bytes()); // instantaneous power = 312 W
        pkt.push(104); // pedal balance = 52.0%
        pkt.extend_from_slice(&640u16.to_le_bytes()); // accumulated torque = 20.0 N·m
        pkt.extend_from_slice(&123_456u32.to_le_bytes()); // wheel revs
        pkt.extend_from_slice(&4096u16.to_le_bytes()); // wheel time (2.0s @ 1/2048s)
        pkt.extend_from_slice(&789u16.to_le_bytes()); // crank revs
        pkt.extend_from_slice(&2048u16.to_le_bytes()); // crank time (2.0s @ 1/1024s)
        pkt.extend_from_slice(&42u16.to_le_bytes()); // accumulated energy = 42 kJ

        let m = parse_cps_measurement(&pkt).unwrap();
        assert_eq!(m.flags, flags);
        assert_eq!(m.instantaneous_power_watts, 312.0);
        assert_eq!(m.pedal_power_balance_percent, Some(52.0));
        assert_eq!(
            m.pedal_power_balance_reference,
            Some(PedalPowerBalanceReference::Left)
        );
        assert_eq!(m.accumulated_torque_nm, Some(20.0));
        assert_eq!(
            m.accumulated_torque_source,
            Some(AccumulatedTorqueSource::CrankBased)
        );
        assert_eq!(
            m.wheel_revolution_data,
            Some(CpsWheelRevolutionData {
                cumulative_wheel_revolutions: 123_456,
                last_wheel_event_time_2048: 4096,
            })
        );
        assert_eq!(
            m.crank_revolution_data,
            Some(CpsCrankRevolutionData {
                cumulative_crank_revolutions: 789,
                last_crank_event_time_1024: 2048,
            })
        );
        assert_eq!(m.accumulated_energy_kj, Some(42));
        assert!(m.offset_compensation_indicator);
    }

    #[test]
    fn rejects_truncated_and_malformed_packets_without_panicking() {
        assert!(parse_cps_measurement(&[]).is_err());
        assert!(parse_cps_measurement(&[0x00, 0x00, 0x10]).is_err());
        // Balance flag set (bit 0), missing 1 byte
        assert!(parse_cps_measurement(&[0x01, 0x00, 0x64, 0x00]).is_err());
        // Torque flag set (bit 2), missing 2 bytes
        assert!(parse_cps_measurement(&[0x04, 0x00, 0x64, 0x00, 0x01]).is_err());
        // Wheel flag set (bit 4), only 5 of 6 bytes present
        assert!(parse_cps_measurement(&[0x10, 0x00, 0x64, 0x00, 1, 2, 3, 4, 5]).is_err());
        // Crank flag set (bit 5), only 3 of 4 bytes present
        assert!(parse_cps_measurement(&[0x20, 0x00, 0x64, 0x00, 1, 2, 3]).is_err());
        // Feature payload too short
        assert!(parse_cps_features(&[0x01, 0x02, 0x03]).is_err());
    }

    #[test]
    fn cadence_tracker_handles_16bit_rollover_and_coast_to_zero() {
        let mut tracker = CpsCadenceTracker::new(2_500);

        // Baseline sample near u16::MAX for both revolutions and event time.
        let baseline = CpsCrankRevolutionData {
            cumulative_crank_revolutions: 65_533,
            last_crank_event_time_1024: 65_024,
        };
        assert_eq!(tracker.update(baseline, 1_000), None);

        // Rollover: +6 revolutions over +4096 ticks (4.0 seconds) => 90.0 RPM.
        // 65533 + 6 = 65539 -> wraps to 3; 65024 + 4096 = 69120 -> wraps to 3584.
        let rolled = CpsCrankRevolutionData {
            cumulative_crank_revolutions: 3,
            last_crank_event_time_1024: 3_584,
        };
        let rpm = tracker.update(rolled, 5_000).unwrap();
        assert!((rpm - 90.0).abs() < 1e-6, "expected 90.0 rpm, got {rpm}");

        // Zero-delta duplicate within threshold holds prior cadence (90.0 RPM).
        let held = tracker.update(rolled, 6_500).unwrap();
        assert!((held - 90.0).abs() < 1e-6);

        // Zero-delta once elapsed >= 2500ms coasts cleanly to 0.0 RPM.
        let coasted = tracker.update(rolled, 7_500).unwrap();
        assert_eq!(coasted, 0.0);
    }

    #[test]
    fn cadence_tracker_handles_zero_dt_and_clamps_spikes() {
        let mut tracker = CpsCadenceTracker::with_config(CpsCadenceTrackerConfig {
            stale_coast_threshold_ms: 2_000,
            max_cadence_rpm: 240.0,
        });
        assert_eq!(
            tracker.update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 10,
                    last_crank_event_time_1024: 1000,
                },
                1_000,
            ),
            None
        );
        // Zero delta ticks with delta revs > 0 must not panic or divide by zero.
        assert_eq!(
            tracker.update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 11,
                    last_crank_event_time_1024: 1000,
                },
                1_500,
            ),
            None
        );
        // Extreme 1-tick spike (+5 revs in 1/1024s) is clamped to max_cadence_rpm.
        let spiked = tracker
            .update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 16,
                    last_crank_event_time_1024: 1001,
                },
                2_000,
            )
            .unwrap();
        assert_eq!(spiked, 240.0);
    }

    #[test]
    fn parses_cps_features_bitfield() {
        let bits: u32 = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 8);
        let features = parse_cps_features(&bits.to_le_bytes()).unwrap();
        assert!(features.pedal_power_balance_supported);
        assert!(features.accumulated_torque_supported);
        assert!(!features.wheel_revolution_data_supported);
        assert!(features.crank_revolution_data_supported);
        assert!(features.offset_compensation_indicator_supported);
    }

    #[test]
    fn cadence_tracker_ignores_64s_rollover_aliasing_spike_after_long_coast() {
        let mut tracker = CpsCadenceTracker::new(2_500);
        // Baseline at t = 1_000 ms, ticks = 10_000, revs = 100
        assert_eq!(
            tracker.update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 100,
                    last_crank_event_time_1024: 10_000,
                },
                1_000,
            ),
            None
        );
        // Normal stroke 1s later -> 60 RPM
        let rpm1 = tracker
            .update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 101,
                    last_crank_event_time_1024: 11_024,
                },
                2_000,
            )
            .unwrap();
        assert!((rpm1 - 60.0).abs() < 1e-6);

        // Coast to 0.0 RPM after 3s
        assert_eq!(
            tracker.update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 101,
                    last_crank_event_time_1024: 11_024,
                },
                5_000,
            ),
            Some(0.0)
        );

        // Resume pedaling 64.1s after last rev (t = 66_100 ms): 16-bit timer wrapped and aliases to +102 ticks (~0.1s).
        // MUST resync without emitting a 250 RPM spike!
        let after_pause = tracker.update(
            CpsCrankRevolutionData {
                cumulative_crank_revolutions: 102,
                last_crank_event_time_1024: 11_126,
            },
            66_100,
        );
        assert_eq!(after_pause, Some(0.0));

        // Next genuine stroke 0.6667s later (+683 ticks, +1 rev) reports normal ~90 RPM immediately.
        let resumed = tracker
            .update(
                CpsCrankRevolutionData {
                    cumulative_crank_revolutions: 103,
                    last_crank_event_time_1024: 11_809,
                },
                66_767,
            )
            .unwrap();
        assert!((resumed - 90.0).abs() < 0.2, "got {resumed}");
    }
}
