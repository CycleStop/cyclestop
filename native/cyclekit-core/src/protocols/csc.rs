//! Pure-Rust Bluetooth SIG Cycling Speed and Cadence (`0x1816` / `0x2A5B`) codec (`WP-M2-04`).
//!
//! Zero OS, zero async-runtime, UniFFI-safe binary codec and stateful tracker:
//! - `0x2A5C` CSC Feature bitfield parser
//! - `0x2A5B` CSC Measurement notification parser (wheel revolution data + crank revolution data)
//! - [`CscTracker`] computing cadence RPM (16-bit crank rollover) and strictly isolated
//!   `raw_wheel_speed_mps` (32-bit wheel revs + 16-bit 1/1024s event-time rollover), with
//!   duplicate event-time coast-to-zero decay and spike clamping.
//!
//! **Phase 2A / M2 Isolation Invariant**: `raw_wheel_speed_mps` is strictly isolated as raw
//! sensor wheel speed and NEVER feeds virtual kinematics speed or pedaling-motion detection.

use serde::{Deserialize, Serialize};

use crate::error::CycleKitCoreError;

/// Cycling Speed and Cadence Service UUID (`0x1816`).
pub const CSC_SERVICE_UUID: &str = "00001816-0000-1000-8000-00805f9b34fb";
/// CSC Measurement characteristic UUID (`0x2A5B`).
pub const CSC_MEASUREMENT_UUID: &str = "00002a5b-0000-1000-8000-00805f9b34fb";
/// CSC Feature characteristic UUID (`0x2A5C`).
pub const CSC_FEATURE_UUID: &str = "00002a5c-0000-1000-8000-00805f9b34fb";

/// Event timestamp resolution per Bluetooth SIG CSC specification (`1/1024 s`).
pub const CSC_TIME_TICKS_PER_SECOND: f64 = 1024.0;
/// Standard 700x23c/25c road wheel circumference in meters.
pub const DEFAULT_WHEEL_CIRCUMFERENCE_METERS: f64 = 2.096;
/// Default stale threshold (ms) after which duplicate/unchanged CSC events coast to `0.0`.
pub const DEFAULT_CSC_STALE_COAST_THRESHOLD_MS: u64 = 2_500;
/// Default upper bound for cadence RPM spike clamping.
pub const DEFAULT_CSC_MAX_CADENCE_RPM: f64 = 250.0;
/// Default upper bound for raw wheel speed m/s spike clamping (`40.0 m/s` = `144 km/h`).
pub const DEFAULT_CSC_MAX_WHEEL_SPEED_MPS: f64 = 40.0;

// Bluetooth SIG CSC Measurement (0x2A5B) flag bits.
const FLAG_WHEEL_REVOLUTION_DATA_PRESENT: u8 = 1 << 0;
const FLAG_CRANK_REVOLUTION_DATA_PRESENT: u8 = 1 << 1;

/// Parsed `0x2A5C` CSC Feature bitfield (`uint16` LE).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscFeatures {
    pub raw_bits: u16,
    pub wheel_revolution_data_supported: bool,
    pub crank_revolution_data_supported: bool,
    pub multiple_sensor_locations_supported: bool,
}

/// Optional wheel revolution data inside a `0x2A5B` CSC Measurement packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscWheelRevolutionData {
    /// Cumulative wheel revolutions (`uint32` LE).
    pub cumulative_wheel_revolutions: u32,
    /// Last wheel event time in `1/1024 s` ticks (`uint16` LE).
    pub last_wheel_event_time_1024: u16,
}

/// Optional crank revolution data inside a `0x2A5B` CSC Measurement packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscCrankRevolutionData {
    /// Cumulative crank revolutions (`uint16` LE).
    pub cumulative_crank_revolutions: u16,
    /// Last crank event time in `1/1024 s` ticks (`uint16` LE).
    pub last_crank_event_time_1024: u16,
}

/// Parsed Bluetooth SIG CSC Measurement (`0x2A5B`) payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscMeasurement {
    /// Raw 8-bit flags byte.
    pub flags: u8,
    /// Wheel revolution data (flag bit 0).
    pub wheel_revolution_data: Option<CscWheelRevolutionData>,
    /// Crank revolution data (flag bit 1).
    pub crank_revolution_data: Option<CscCrankRevolutionData>,
}

/// Decoded stateful CSC telemetry output.
///
/// `raw_wheel_speed_mps` is strictly isolated raw wheel speed and NEVER feeds virtual speed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscSample {
    pub cadence_rpm: Option<f64>,
    pub raw_wheel_speed_mps: Option<f64>,
}

/// Parses a `0x2A5C` CSC Feature characteristic value (2 bytes LE).
pub fn parse_csc_features(raw: &[u8]) -> Result<CscFeatures, CycleKitCoreError> {
    if raw.len() < 2 {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CSC feature payload too short: expected >= 2 bytes, got {}",
                raw.len()
            ),
        });
    }
    let bits = u16::from_le_bytes([raw[0], raw[1]]);
    Ok(CscFeatures {
        raw_bits: bits,
        wheel_revolution_data_supported: (bits & (1 << 0)) != 0,
        crank_revolution_data_supported: (bits & (1 << 1)) != 0,
        multiple_sensor_locations_supported: (bits & (1 << 2)) != 0,
    })
}

/// Parses a Bluetooth SIG `0x2A5B` CSC Measurement notification payload.
///
/// Rejects empty, zero-flag, or truncated payloads cleanly without panicking.
pub fn parse_csc_measurement(raw: &[u8]) -> Result<CscMeasurement, CycleKitCoreError> {
    if raw.is_empty() {
        return Err(CycleKitCoreError::InvalidInput {
            message: "CSC measurement payload is empty".to_string(),
        });
    }

    let flags = raw[0];
    let has_wheel = (flags & FLAG_WHEEL_REVOLUTION_DATA_PRESENT) != 0;
    let has_crank = (flags & FLAG_CRANK_REVOLUTION_DATA_PRESENT) != 0;

    if !has_wheel && !has_crank {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CSC measurement flags (0x{flags:02x}) advertise neither wheel nor crank data"
            ),
        });
    }

    let expected_len = 1 + if has_wheel { 6 } else { 0 } + if has_crank { 4 } else { 0 };
    if raw.len() < expected_len {
        return Err(CycleKitCoreError::InvalidInput {
            message: format!(
                "CSC measurement payload too short for flags 0x{flags:02x}: expected >= {expected_len} bytes, got {}",
                raw.len()
            ),
        });
    }

    let mut offset = 1usize;
    let wheel_revolution_data = if has_wheel {
        let cumulative_wheel_revolutions = u32::from_le_bytes([
            raw[offset],
            raw[offset + 1],
            raw[offset + 2],
            raw[offset + 3],
        ]);
        let last_wheel_event_time_1024 = u16::from_le_bytes([raw[offset + 4], raw[offset + 5]]);
        offset += 6;
        Some(CscWheelRevolutionData {
            cumulative_wheel_revolutions,
            last_wheel_event_time_1024,
        })
    } else {
        None
    };

    let crank_revolution_data = if has_crank {
        let cumulative_crank_revolutions = u16::from_le_bytes([raw[offset], raw[offset + 1]]);
        let last_crank_event_time_1024 = u16::from_le_bytes([raw[offset + 2], raw[offset + 3]]);
        Some(CscCrankRevolutionData {
            cumulative_crank_revolutions,
            last_crank_event_time_1024,
        })
    } else {
        None
    };

    Ok(CscMeasurement {
        flags,
        wheel_revolution_data,
        crank_revolution_data,
    })
}

/// Configuration for [`CscTracker`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct CscTrackerConfig {
    /// Wheel circumference in meters used ONLY to compute isolated `raw_wheel_speed_mps`.
    pub wheel_circumference_meters: f64,
    /// Duration (ms) without a new event after which cadence / raw wheel speed coast to `0.0`.
    pub stale_coast_threshold_ms: u64,
    /// Optional consecutive duplicate event-time packet limit for coast-to-zero decay.
    pub max_duplicate_events: Option<u32>,
    /// Upper clamp for cadence RPM spike suppression.
    pub max_cadence_rpm: f64,
    /// Upper clamp for isolated raw wheel speed m/s spike suppression.
    pub max_wheel_speed_mps: f64,
}

impl Default for CscTrackerConfig {
    fn default() -> Self {
        Self {
            wheel_circumference_meters: DEFAULT_WHEEL_CIRCUMFERENCE_METERS,
            stale_coast_threshold_ms: DEFAULT_CSC_STALE_COAST_THRESHOLD_MS,
            max_duplicate_events: None,
            max_cadence_rpm: DEFAULT_CSC_MAX_CADENCE_RPM,
            max_wheel_speed_mps: DEFAULT_CSC_MAX_WHEEL_SPEED_MPS,
        }
    }
}

/// Stateful CSC cadence and isolated raw wheel speed tracker.
#[derive(Debug, Clone)]
pub struct CscTracker {
    config: CscTrackerConfig,
    last_crank: Option<CscCrankRevolutionData>,
    last_crank_mono_ms: Option<u64>,
    crank_duplicate_count: u32,
    last_cadence_rpm: Option<f64>,

    last_wheel: Option<CscWheelRevolutionData>,
    last_wheel_mono_ms: Option<u64>,
    wheel_duplicate_count: u32,
    last_raw_wheel_speed_mps: Option<f64>,
}

impl Default for CscTracker {
    fn default() -> Self {
        Self::with_config(CscTrackerConfig::default())
    }
}

impl CscTracker {
    pub fn new(wheel_circumference_meters: f64, stale_coast_threshold_ms: u64) -> Self {
        Self::with_config(CscTrackerConfig {
            wheel_circumference_meters,
            stale_coast_threshold_ms,
            ..CscTrackerConfig::default()
        })
    }

    pub fn with_config(config: CscTrackerConfig) -> Self {
        let wheel_circumference_meters = if config.wheel_circumference_meters.is_finite()
            && config.wheel_circumference_meters > 0.0
        {
            config.wheel_circumference_meters
        } else {
            DEFAULT_WHEEL_CIRCUMFERENCE_METERS
        };
        let max_cadence_rpm = if config.max_cadence_rpm.is_finite() && config.max_cadence_rpm > 0.0
        {
            config.max_cadence_rpm
        } else {
            DEFAULT_CSC_MAX_CADENCE_RPM
        };
        let max_wheel_speed_mps =
            if config.max_wheel_speed_mps.is_finite() && config.max_wheel_speed_mps > 0.0 {
                config.max_wheel_speed_mps
            } else {
                DEFAULT_CSC_MAX_WHEEL_SPEED_MPS
            };
        Self {
            config: CscTrackerConfig {
                wheel_circumference_meters,
                stale_coast_threshold_ms: config.stale_coast_threshold_ms,
                max_duplicate_events: config.max_duplicate_events,
                max_cadence_rpm,
                max_wheel_speed_mps,
            },
            last_crank: None,
            last_crank_mono_ms: None,
            crank_duplicate_count: 0,
            last_cadence_rpm: None,
            last_wheel: None,
            last_wheel_mono_ms: None,
            wheel_duplicate_count: 0,
            last_raw_wheel_speed_mps: None,
        }
    }

    pub fn config(&self) -> CscTrackerConfig {
        self.config
    }

    pub fn reset(&mut self) {
        self.last_crank = None;
        self.last_crank_mono_ms = None;
        self.crank_duplicate_count = 0;
        self.last_cadence_rpm = None;
        self.last_wheel = None;
        self.last_wheel_mono_ms = None;
        self.wheel_duplicate_count = 0;
        self.last_raw_wheel_speed_mps = None;
    }

    /// Updates cadence and isolated raw wheel speed from a parsed [`CscMeasurement`].
    pub fn update(&mut self, measurement: &CscMeasurement, now_mono_ms: u64) -> CscSample {
        let cadence_rpm = match measurement.crank_revolution_data {
            Some(crank) => self.update_crank(crank, now_mono_ms),
            None => self.poll_crank_coast(now_mono_ms),
        };
        let raw_wheel_speed_mps = match measurement.wheel_revolution_data {
            Some(wheel) => self.update_wheel(wheel, now_mono_ms),
            None => self.poll_wheel_coast(now_mono_ms),
        };
        CscSample {
            cadence_rpm,
            raw_wheel_speed_mps,
        }
    }

    /// Evaluates coast-to-zero decay when no new CSC notifications arrive.
    pub fn poll_coast_to_zero(&mut self, now_mono_ms: u64) -> CscSample {
        CscSample {
            cadence_rpm: self.poll_crank_coast(now_mono_ms),
            raw_wheel_speed_mps: self.poll_wheel_coast(now_mono_ms),
        }
    }

    fn update_crank(&mut self, crank: CscCrankRevolutionData, now_mono_ms: u64) -> Option<f64> {
        let Some(prev) = self.last_crank else {
            self.last_crank = Some(crank);
            self.last_crank_mono_ms = Some(now_mono_ms);
            self.crank_duplicate_count = 0;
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
                .last_crank_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            let dt_seconds = f64::from(delta_ticks) / CSC_TIME_TICKS_PER_SECOND;
            // Guard against 16-bit 1/1024s (64s) rollover aliasing after a long coasting pause.
            if host_elapsed_ms >= 60_000 || ((host_elapsed_ms as f64 / 1000.0) - dt_seconds) >= 32.0
            {
                self.last_crank = Some(crank);
                self.last_crank_mono_ms = Some(now_mono_ms);
                self.crank_duplicate_count = 0;
                return self.last_cadence_rpm;
            }
            let raw_rpm = (f64::from(delta_revs) * 60.0) / dt_seconds;
            let clamped = raw_rpm.clamp(0.0, self.config.max_cadence_rpm);
            self.last_crank = Some(crank);
            self.last_crank_mono_ms = Some(now_mono_ms);
            self.crank_duplicate_count = 0;
            self.last_cadence_rpm = Some(clamped);
            return Some(clamped);
        }

        if delta_revs == 0 {
            self.crank_duplicate_count = self.crank_duplicate_count.saturating_add(1);
            let elapsed_ms = self
                .last_crank_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            let dup_limit_hit = self
                .config
                .max_duplicate_events
                .is_some_and(|limit| self.crank_duplicate_count >= limit);
            if elapsed_ms >= self.config.stale_coast_threshold_ms || dup_limit_hit {
                self.last_crank = Some(crank);
                self.last_cadence_rpm = Some(0.0);
                return Some(0.0);
            }
            return self.last_cadence_rpm;
        }

        // delta_revs > 0 && delta_ticks == 0: resync baseline without dividing by zero.
        self.last_crank = Some(crank);
        self.last_crank_mono_ms = Some(now_mono_ms);
        self.crank_duplicate_count = 0;
        self.last_cadence_rpm
    }

    fn update_wheel(&mut self, wheel: CscWheelRevolutionData, now_mono_ms: u64) -> Option<f64> {
        let Some(prev) = self.last_wheel else {
            self.last_wheel = Some(wheel);
            self.last_wheel_mono_ms = Some(now_mono_ms);
            self.wheel_duplicate_count = 0;
            return None;
        };

        let delta_revs = wheel
            .cumulative_wheel_revolutions
            .wrapping_sub(prev.cumulative_wheel_revolutions);
        let delta_ticks = wheel
            .last_wheel_event_time_1024
            .wrapping_sub(prev.last_wheel_event_time_1024);

        if delta_revs > 0 && delta_ticks > 0 {
            let host_elapsed_ms = self
                .last_wheel_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            let dt_seconds = f64::from(delta_ticks) / CSC_TIME_TICKS_PER_SECOND;
            // Guard against 16-bit 1/1024s (64s) rollover aliasing after a long coasting pause.
            if host_elapsed_ms >= 60_000 || ((host_elapsed_ms as f64 / 1000.0) - dt_seconds) >= 32.0
            {
                self.last_wheel = Some(wheel);
                self.last_wheel_mono_ms = Some(now_mono_ms);
                self.wheel_duplicate_count = 0;
                return self.last_raw_wheel_speed_mps;
            }
            let raw_mps =
                (f64::from(delta_revs) * self.config.wheel_circumference_meters) / dt_seconds;
            let clamped = raw_mps.clamp(0.0, self.config.max_wheel_speed_mps);
            self.last_wheel = Some(wheel);
            self.last_wheel_mono_ms = Some(now_mono_ms);
            self.wheel_duplicate_count = 0;
            self.last_raw_wheel_speed_mps = Some(clamped);
            return Some(clamped);
        }

        if delta_revs == 0 {
            self.wheel_duplicate_count = self.wheel_duplicate_count.saturating_add(1);
            let elapsed_ms = self
                .last_wheel_mono_ms
                .map_or(0, |t| now_mono_ms.saturating_sub(t));
            let dup_limit_hit = self
                .config
                .max_duplicate_events
                .is_some_and(|limit| self.wheel_duplicate_count >= limit);
            if elapsed_ms >= self.config.stale_coast_threshold_ms || dup_limit_hit {
                self.last_wheel = Some(wheel);
                self.last_raw_wheel_speed_mps = Some(0.0);
                return Some(0.0);
            }
            return self.last_raw_wheel_speed_mps;
        }

        // delta_revs > 0 && delta_ticks == 0: resync baseline without dividing by zero.
        self.last_wheel = Some(wheel);
        self.last_wheel_mono_ms = Some(now_mono_ms);
        self.wheel_duplicate_count = 0;
        self.last_raw_wheel_speed_mps
    }

    fn poll_crank_coast(&mut self, now_mono_ms: u64) -> Option<f64> {
        let last_ts = self.last_crank_mono_ms?;
        if now_mono_ms.saturating_sub(last_ts) >= self.config.stale_coast_threshold_ms {
            self.last_cadence_rpm = Some(0.0);
        }
        self.last_cadence_rpm
    }

    fn poll_wheel_coast(&mut self, now_mono_ms: u64) -> Option<f64> {
        let last_ts = self.last_wheel_mono_ms?;
        if now_mono_ms.saturating_sub(last_ts) >= self.config.stale_coast_threshold_ms {
            self.last_raw_wheel_speed_mps = Some(0.0);
        }
        self.last_raw_wheel_speed_mps
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_csc_crank_only(revs: u16, time_1024: u16) -> Vec<u8> {
        let mut pkt = vec![FLAG_CRANK_REVOLUTION_DATA_PRESENT];
        pkt.extend_from_slice(&revs.to_le_bytes());
        pkt.extend_from_slice(&time_1024.to_le_bytes());
        pkt
    }

    fn encode_csc_wheel_only(revs: u32, time_1024: u16) -> Vec<u8> {
        let mut pkt = vec![FLAG_WHEEL_REVOLUTION_DATA_PRESENT];
        pkt.extend_from_slice(&revs.to_le_bytes());
        pkt.extend_from_slice(&time_1024.to_le_bytes());
        pkt
    }

    fn encode_csc_combined(
        wheel_revs: u32,
        wheel_time: u16,
        crank_revs: u16,
        crank_time: u16,
    ) -> Vec<u8> {
        let mut pkt = vec![FLAG_WHEEL_REVOLUTION_DATA_PRESENT | FLAG_CRANK_REVOLUTION_DATA_PRESENT];
        pkt.extend_from_slice(&wheel_revs.to_le_bytes());
        pkt.extend_from_slice(&wheel_time.to_le_bytes());
        pkt.extend_from_slice(&crank_revs.to_le_bytes());
        pkt.extend_from_slice(&crank_time.to_le_bytes());
        pkt
    }

    #[test]
    fn parses_crank_only_wheel_only_and_combined_packets() {
        let crank = parse_csc_measurement(&encode_csc_crank_only(120, 2048)).unwrap();
        assert_eq!(crank.wheel_revolution_data, None);
        assert_eq!(
            crank.crank_revolution_data,
            Some(CscCrankRevolutionData {
                cumulative_crank_revolutions: 120,
                last_crank_event_time_1024: 2048,
            })
        );

        let wheel = parse_csc_measurement(&encode_csc_wheel_only(50_000, 4096)).unwrap();
        assert_eq!(
            wheel.wheel_revolution_data,
            Some(CscWheelRevolutionData {
                cumulative_wheel_revolutions: 50_000,
                last_wheel_event_time_1024: 4096,
            })
        );
        assert_eq!(wheel.crank_revolution_data, None);

        let combined = parse_csc_measurement(&encode_csc_combined(1_000, 1024, 50, 512)).unwrap();
        assert_eq!(
            combined.wheel_revolution_data,
            Some(CscWheelRevolutionData {
                cumulative_wheel_revolutions: 1_000,
                last_wheel_event_time_1024: 1024,
            })
        );
        assert_eq!(
            combined.crank_revolution_data,
            Some(CscCrankRevolutionData {
                cumulative_crank_revolutions: 50,
                last_crank_event_time_1024: 512,
            })
        );
    }

    #[test]
    fn handles_16bit_rollover_for_crank_revs_and_event_time() {
        let mut tracker = CscTracker::default();

        // Start near u16 rollover: revs = 65530, time = 65000.
        let p1 = parse_csc_measurement(&encode_csc_crank_only(65_530, 65_000)).unwrap();
        assert_eq!(tracker.update(&p1, 1_000).cadence_rpm, None);

        // Rollover: 65530 -> 5 => delta_revs = 11; 65000 -> 500 => delta_ticks = 1036.
        // Wait: 11 revs in (1036 / 1024)s is huge (~652 RPM -> clamped). Let's test exact
        // rollover arithmetic with 65530 -> 5 (11 revs) across 65000 -> 6800 (7336 ticks = 7.1640625s)
        // and ALSO test 65000 -> 500 ticks (delta = 1036 ticks) with realistic delta_revs = 1..2!
        let mut exact_tracker = CscTracker::default();
        let start = parse_csc_measurement(&encode_csc_crank_only(65_530, 65_000)).unwrap();
        exact_tracker.update(&start, 1_000);
        // 65530 -> 65532 (+2 revs), 65000 -> 500 (+1036 ticks = 1.01171875 s)
        // Expected RPM = 2 * 60 / (1036 / 1024) = 118.6100386...
        let next = parse_csc_measurement(&encode_csc_crank_only(65_532, 500)).unwrap();
        let rpm = exact_tracker.update(&next, 2_012).cadence_rpm.unwrap();
        let expected = (2.0 * 60.0) / (1036.0 / 1024.0);
        assert!(
            (rpm - expected).abs() < 1e-6,
            "expected {expected}, got {rpm}"
        );

        // Full revs rollover 65530 -> 5 (+11 revs) over +7168 ticks (7.0s) => 94.285714... RPM.
        let mut rev_rollover_tracker = CscTracker::default();
        let r1 = parse_csc_measurement(&encode_csc_crank_only(65_530, 60_000)).unwrap();
        rev_rollover_tracker.update(&r1, 1_000);
        let r2 = parse_csc_measurement(&encode_csc_crank_only(5, 1_632)).unwrap(); // 60000 + 7168 - 65536 = 1632
        let r_rpm = rev_rollover_tracker.update(&r2, 8_000).cadence_rpm.unwrap();
        let expected_rev_rpm = (11.0 * 60.0) / 7.0;
        assert!(
            (r_rpm - expected_rev_rpm).abs() < 1e-6,
            "expected {expected_rev_rpm}, got {r_rpm}"
        );

        // Verify spike clamping on the first tracker (11 revs in 1036 ticks -> clamped to 250 RPM).
        let p2 = parse_csc_measurement(&encode_csc_crank_only(5, 500)).unwrap();
        assert_eq!(
            tracker.update(&p2, 2_012).cadence_rpm,
            Some(DEFAULT_CSC_MAX_CADENCE_RPM)
        );
    }

    #[test]
    fn computes_isolated_raw_wheel_speed_and_coasts_to_zero() {
        let mut tracker = CscTracker::with_config(CscTrackerConfig {
            wheel_circumference_meters: 2.1,
            stale_coast_threshold_ms: 2_500,
            max_duplicate_events: Some(3),
            max_cadence_rpm: 250.0,
            max_wheel_speed_mps: 35.0,
        });

        let p1 = parse_csc_measurement(&encode_csc_combined(100, 1_000, 20, 1_000)).unwrap();
        let s1 = tracker.update(&p1, 1_000);
        assert_eq!(s1.cadence_rpm, None);
        assert_eq!(s1.raw_wheel_speed_mps, None);

        // +5 wheel revs * 2.1m / 1.0s (1024 ticks) = 10.5 m/s; +1.5 -> +3 crank revs / 2.0s (2048 ticks) = 90 RPM.
        let p2 = parse_csc_measurement(&encode_csc_combined(105, 2_024, 23, 3_048)).unwrap();
        let s2 = tracker.update(&p2, 2_000);
        assert!((s2.raw_wheel_speed_mps.unwrap() - 10.5).abs() < 1e-6);
        assert!((s2.cadence_rpm.unwrap() - 90.0).abs() < 1e-6);

        // Duplicate event packets hold value until duplicate limit or stale threshold hits.
        let dup1 = tracker.update(&p2, 2_500);
        assert!((dup1.cadence_rpm.unwrap() - 90.0).abs() < 1e-6);
        assert!((dup1.raw_wheel_speed_mps.unwrap() - 10.5).abs() < 1e-6);

        let dup2 = tracker.update(&p2, 3_000);
        assert!((dup2.cadence_rpm.unwrap() - 90.0).abs() < 1e-6);

        // 3rd duplicate packet decays cleanly to 0.0 for both cadence and raw wheel speed.
        let dup3 = tracker.update(&p2, 3_500);
        assert_eq!(dup3.cadence_rpm, Some(0.0));
        assert_eq!(dup3.raw_wheel_speed_mps, Some(0.0));

        // Wheel speed spike clamping (e.g., 100 wheel revs in 1024 ticks = 210 m/s -> clamped to 35.0 m/s).
        let spike = parse_csc_measurement(&encode_csc_wheel_only(205, 3_048)).unwrap();
        let s_spike = tracker.update(&spike, 4_500);
        assert_eq!(s_spike.raw_wheel_speed_mps, Some(35.0));
    }

    #[test]
    fn rejects_malformed_and_truncated_packets() {
        assert!(parse_csc_measurement(&[]).is_err());
        assert!(parse_csc_measurement(&[0x00]).is_err());
        // Wheel flag set, needs 7 bytes total
        assert!(parse_csc_measurement(&[0x01, 1, 2, 3, 4, 5]).is_err());
        // Crank flag set, needs 5 bytes total
        assert!(parse_csc_measurement(&[0x02, 1, 2, 3]).is_err());
        // Both flags set, needs 11 bytes total
        assert!(parse_csc_measurement(&[0x03, 1, 2, 3, 4, 5, 6, 7, 8, 9]).is_err());
        // Feature payload too short
        assert!(parse_csc_features(&[0x01]).is_err());
    }

    #[test]
    fn parses_csc_features_bitfield() {
        let features = parse_csc_features(&0x0007u16.to_le_bytes()).unwrap();
        assert!(features.wheel_revolution_data_supported);
        assert!(features.crank_revolution_data_supported);
        assert!(features.multiple_sensor_locations_supported);
    }

    #[test]
    fn tracker_ignores_64s_rollover_aliasing_spike_on_crank_and_wheel() {
        let mut tracker = CscTracker::default();
        let p1 = parse_csc_measurement(&encode_csc_combined(500, 10_000, 50, 10_000)).unwrap();
        tracker.update(&p1, 1_000);
        let p2 = parse_csc_measurement(&encode_csc_combined(505, 11_024, 51, 11_024)).unwrap();
        let s2 = tracker.update(&p2, 2_000);
        assert!(s2.cadence_rpm.unwrap() > 55.0);
        assert!(s2.raw_wheel_speed_mps.unwrap() > 9.0);

        // Coast to zero
        let coasted = tracker.poll_coast_to_zero(6_000);
        assert_eq!(coasted.cadence_rpm, Some(0.0));
        assert_eq!(coasted.raw_wheel_speed_mps, Some(0.0));

        // 64.1s after last real rev (t = 66_100 ms): 16-bit timer aliases to +102 ticks (~0.1s).
        // MUST resync cleanly without 250 RPM or 40 m/s spike!
        let p_alias = parse_csc_measurement(&encode_csc_combined(506, 11_126, 52, 11_126)).unwrap();
        let s_alias = tracker.update(&p_alias, 66_100);
        assert_eq!(s_alias.cadence_rpm, Some(0.0));
        assert_eq!(s_alias.raw_wheel_speed_mps, Some(0.0));

        // Next real packet 1.0s later (+5 wheel revs, +1 crank rev) resumes cleanly.
        let p_ok = parse_csc_measurement(&encode_csc_combined(511, 12_150, 53, 12_150)).unwrap();
        let s_ok = tracker.update(&p_ok, 67_100);
        assert!((s_ok.cadence_rpm.unwrap() - 60.0).abs() < 0.2);
        assert!((s_ok.raw_wheel_speed_mps.unwrap() - 10.48).abs() < 0.2);
    }
}
