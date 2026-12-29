//! Bluetooth SIG Cycling Power Service (`0x1818` / `0x2A63` / `0x2A65`) peripheral encoder
//! and cumulative revolution accumulator.

/// Standard 700x23c/25c road wheel circumference in meters.
pub const DEFAULT_WHEEL_CIRCUMFERENCE_METERS: f64 = 2.096;
/// CPS crank event timestamp ticks per second (`1/1024 s`).
pub const CPS_CRANK_TICKS_PER_SECOND: f64 = 1024.0;
/// CPS wheel event timestamp ticks per second (`1/2048 s`).
pub const CPS_WHEEL_TICKS_PER_SECOND: f64 = 2048.0;

/// Rollover test seed for revolution counters (`u16` wraps 6 revolutions later).
pub const CPS_ROLLOVER_SEED_REVS: u16 = 65_530;
/// Rollover test seed for 16-bit event time counters (`512` ticks before wrap).
pub const CPS_ROLLOVER_SEED_TICKS: u16 = 65_024;

// Bluetooth SIG CPS Measurement (`0x2A63`) flag bits.
const FLAG_PEDAL_POWER_BALANCE_PRESENT: u16 = 1 << 0;
const FLAG_PEDAL_POWER_BALANCE_REFERENCE_LEFT: u16 = 1 << 1;
const FLAG_WHEEL_REVOLUTION_DATA_PRESENT: u16 = 1 << 4;
const FLAG_CRANK_REVOLUTION_DATA_PRESENT: u16 = 1 << 5;

/// CPS Feature (`0x2A65`) bitfield: pedal power balance (bit 0) + wheel rev (bit 2) + crank rev (bit 3).
pub const CPS_FEATURE_BITS: u32 = (1 << 0) | (1 << 2) | (1 << 3); // 0x0000_000D

/// Encodes `0x2A65` Cycling Power Feature (4 bytes LE: `0x0000_000D`).
pub fn encode_cps_features() -> [u8; 4] {
    CPS_FEATURE_BITS.to_le_bytes()
}

/// Encodes `0x2A63` Cycling Power Measurement notification payload.
///
/// Field layout follows Bluetooth SIG Cycling Power Service 1.1:
/// - `flags`: `uint16` LE
/// - `instantaneous_power`: `sint16` LE (watts; negative values permitted for drift tests)
/// - optional `pedal_power_balance`: `uint8` (`0.5%` resolution, Left reference bit set)
/// - optional `wheel_revs`: `uint32` LE revolutions + `uint16` LE `1/2048 s` event time
/// - optional `crank_revs`: `uint16` LE revolutions + `uint16` LE `1/1024 s` event time
pub fn encode_cps_measurement(
    watts: i16,
    pedal_balance_percent: Option<f64>,
    wheel_revs: Option<(u32, u16)>,
    crank_revs: Option<(u16, u16)>,
) -> Vec<u8> {
    let mut flags: u16 = 0;
    if pedal_balance_percent.is_some() {
        flags |= FLAG_PEDAL_POWER_BALANCE_PRESENT | FLAG_PEDAL_POWER_BALANCE_REFERENCE_LEFT;
    }
    if wheel_revs.is_some() {
        flags |= FLAG_WHEEL_REVOLUTION_DATA_PRESENT;
    }
    if crank_revs.is_some() {
        flags |= FLAG_CRANK_REVOLUTION_DATA_PRESENT;
    }

    let mut buf = Vec::with_capacity(15);
    buf.extend_from_slice(&flags.to_le_bytes());
    buf.extend_from_slice(&watts.to_le_bytes());

    if let Some(pct) = pedal_balance_percent {
        let clamped = if pct.is_finite() {
            pct.clamp(0.0, 100.0)
        } else {
            50.0
        };
        let encoded = (clamped * 2.0).round().clamp(0.0, 200.0) as u8;
        buf.push(encoded);
    }

    if let Some((revs, event_time_2048)) = wheel_revs {
        buf.extend_from_slice(&revs.to_le_bytes());
        buf.extend_from_slice(&event_time_2048.to_le_bytes());
    }

    if let Some((revs, event_time_1024)) = crank_revs {
        buf.extend_from_slice(&revs.to_le_bytes());
        buf.extend_from_slice(&event_time_1024.to_le_bytes());
    }

    buf
}

/// Deterministic CPS cumulative wheel & crank revolution accumulator.
///
/// Tracks fractional revolutions and computes exact `1/1024 s` crank event timestamps and
/// `1/2048 s` wheel event timestamps. Holds revolution counts and event timestamps unchanged
/// while coasting (`cadence == 0` / `speed == 0`).
#[derive(Debug, Clone)]
pub struct CpsAccumulator {
    wheel_circumference_meters: f64,
    crank_revs: u16,
    crank_frac: f64,
    last_crank_event_time_1024: u16,
    crank_clock_ticks_1024: f64,
    wheel_revs: u32,
    wheel_frac: f64,
    last_wheel_event_time_2048: u16,
    wheel_clock_ticks_2048: f64,
}

impl Default for CpsAccumulator {
    fn default() -> Self {
        Self::new(DEFAULT_WHEEL_CIRCUMFERENCE_METERS)
    }
}

impl CpsAccumulator {
    pub fn new(wheel_circumference_meters: f64) -> Self {
        let circ = if wheel_circumference_meters.is_finite() && wheel_circumference_meters > 0.1 {
            wheel_circumference_meters
        } else {
            DEFAULT_WHEEL_CIRCUMFERENCE_METERS
        };
        Self {
            wheel_circumference_meters: circ,
            crank_revs: 0,
            crank_frac: 0.0,
            last_crank_event_time_1024: 0,
            crank_clock_ticks_1024: 0.0,
            wheel_revs: 0,
            wheel_frac: 0.0,
            last_wheel_event_time_2048: 0,
            wheel_clock_ticks_2048: 0.0,
        }
    }

    /// Seeds both crank and wheel counters right before 16-bit rollover (`65530` revs / `65024` ticks).
    pub fn seed_near_rollover(&mut self) {
        self.crank_revs = CPS_ROLLOVER_SEED_REVS;
        self.crank_frac = 0.0;
        self.last_crank_event_time_1024 = CPS_ROLLOVER_SEED_TICKS;
        self.crank_clock_ticks_1024 = f64::from(CPS_ROLLOVER_SEED_TICKS);

        self.wheel_revs = u32::from(CPS_ROLLOVER_SEED_REVS);
        self.wheel_frac = 0.0;
        self.last_wheel_event_time_2048 = CPS_ROLLOVER_SEED_TICKS;
        self.wheel_clock_ticks_2048 = f64::from(CPS_ROLLOVER_SEED_TICKS);
    }

    /// Advances cumulative crank and wheel revolutions by `dt_sec` seconds.
    pub fn advance(&mut self, dt_sec: f64, cadence_rpm: f64, speed_kmh: f64) {
        if dt_sec <= 0.0 || !dt_sec.is_finite() {
            return;
        }

        // Crank revolutions (1/1024 s event time)
        let crank_start = self.crank_clock_ticks_1024;
        let crank_end = crank_start + dt_sec * CPS_CRANK_TICKS_PER_SECOND;
        self.crank_clock_ticks_1024 = crank_end.rem_euclid(65_536.0);

        if cadence_rpm.is_finite() && cadence_rpm > 0.0 {
            let rps = cadence_rpm / 60.0;
            let total = self.crank_frac + rps * dt_sec;
            let whole = total.floor() as u32;
            if whole > 0 {
                let rem_frac = total - f64::from(whole);
                let time_since_last_rev_sec = rem_frac / rps;
                let event_tick = crank_end - time_since_last_rev_sec * CPS_CRANK_TICKS_PER_SECOND;
                self.crank_revs = self.crank_revs.wrapping_add(whole as u16);
                self.last_crank_event_time_1024 = event_tick.round().rem_euclid(65_536.0) as u16;
                self.crank_frac = rem_frac;
            } else {
                self.crank_frac = total;
            }
        } else {
            self.crank_frac = 0.0;
        }

        // Wheel revolutions (1/2048 s event time)
        let wheel_start = self.wheel_clock_ticks_2048;
        let wheel_end = wheel_start + dt_sec * CPS_WHEEL_TICKS_PER_SECOND;
        self.wheel_clock_ticks_2048 = wheel_end.rem_euclid(65_536.0);

        if speed_kmh.is_finite() && speed_kmh > 0.0 {
            let wheel_rps = (speed_kmh / 3.6) / self.wheel_circumference_meters;
            let total = self.wheel_frac + wheel_rps * dt_sec;
            let whole = total.floor() as u32;
            if whole > 0 {
                let rem_frac = total - f64::from(whole);
                let time_since_last_rev_sec = rem_frac / wheel_rps;
                let event_tick = wheel_end - time_since_last_rev_sec * CPS_WHEEL_TICKS_PER_SECOND;
                self.wheel_revs = self.wheel_revs.wrapping_add(whole);
                self.last_wheel_event_time_2048 = event_tick.round().rem_euclid(65_536.0) as u16;
                self.wheel_frac = rem_frac;
            } else {
                self.wheel_frac = total;
            }
        } else {
            self.wheel_frac = 0.0;
        }
    }

    pub fn crank_revs(&self) -> u16 {
        self.crank_revs
    }

    pub fn crank_data(&self) -> (u16, u16) {
        (self.crank_revs, self.last_crank_event_time_1024)
    }

    pub fn wheel_revs(&self) -> u32 {
        self.wheel_revs
    }

    pub fn wheel_data(&self) -> (u32, u16) {
        (self.wheel_revs, self.last_wheel_event_time_2048)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_features_and_measurement_bytes() {
        assert_eq!(encode_cps_features(), [0x0D, 0x00, 0x00, 0x00]);

        let pkt = encode_cps_measurement(250, Some(51.5), Some((120, 4096)), Some((45, 2048)));
        // flags = bit0 | bit1 | bit4 | bit5 = 0x0033
        assert_eq!(&pkt[0..2], &0x0033u16.to_le_bytes());
        assert_eq!(&pkt[2..4], &250i16.to_le_bytes());
        assert_eq!(pkt[4], 103); // 51.5 * 2
        assert_eq!(&pkt[5..9], &120u32.to_le_bytes());
        assert_eq!(&pkt[9..11], &4096u16.to_le_bytes());
        assert_eq!(&pkt[11..13], &45u16.to_le_bytes());
        assert_eq!(&pkt[13..15], &2048u16.to_le_bytes());
    }

    #[test]
    fn accumulator_tracks_rollover_and_holds_on_coast() {
        let mut acc = CpsAccumulator::default();
        acc.seed_near_rollover();
        assert_eq!(acc.crank_data(), (65_530, 65_024));

        // 5 seconds at 90 RPM (1.5 rev/s) -> +7 revs (wraps 65530 + 7 = 1)
        for _ in 0..50 {
            acc.advance(0.1, 90.0, 30.0);
        }
        assert_eq!(acc.crank_revs(), 1);
        let frozen_crank = acc.crank_data();
        let frozen_wheel = acc.wheel_data();

        // Coasting holds both crank and wheel counters/timestamps unchanged
        for _ in 0..30 {
            acc.advance(0.1, 0.0, 0.0);
        }
        assert_eq!(acc.crank_data(), frozen_crank);
        assert_eq!(acc.wheel_data(), frozen_wheel);
    }
}
