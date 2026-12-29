//! Bluetooth SIG Cycling Speed and Cadence Service (`0x1816` / `0x2A5B` / `0x2A5C`)
//! peripheral encoder and cumulative revolution accumulator.

/// Standard 700x23c/25c road wheel circumference in meters.
pub const DEFAULT_WHEEL_CIRCUMFERENCE_METERS: f64 = 2.096;
/// CSC wheel and crank event timestamp ticks per second (`1/1024 s`).
pub const CSC_TICKS_PER_SECOND: f64 = 1024.0;

/// Rollover test seed for revolution counters (`u16` wraps 6 revolutions later).
pub const CSC_ROLLOVER_SEED_REVS: u16 = 65_530;
/// Rollover test seed for 16-bit event time counters (`512` ticks before wrap).
pub const CSC_ROLLOVER_SEED_TICKS: u16 = 65_024;

// Bluetooth SIG CSC Measurement (`0x2A5B`) flag bits.
const FLAG_WHEEL_REVOLUTION_DATA_PRESENT: u8 = 1 << 0;
const FLAG_CRANK_REVOLUTION_DATA_PRESENT: u8 = 1 << 1;

/// CSC Feature (`0x2A5C`) bitfield: wheel (bit 0) + crank (bit 1) supported = `0x0003`.
pub const CSC_FEATURE_BITS: u16 = (1 << 0) | (1 << 1);

/// Encodes `0x2A5C` CSC Feature (2 bytes LE: `0x0003`).
pub fn encode_csc_features() -> [u8; 2] {
    CSC_FEATURE_BITS.to_le_bytes()
}

/// Encodes `0x2A5B` CSC Measurement notification payload.
///
/// Field layout follows Bluetooth SIG Cycling Speed and Cadence Service 1.0:
/// - `flags`: `uint8` (bit 0 = wheel present, bit 1 = crank present)
/// - optional `wheel`: `uint32` LE revolutions + `uint16` LE `1/1024 s` event time
/// - optional `crank`: `uint16` LE revolutions + `uint16` LE `1/1024 s` event time
pub fn encode_csc_measurement(wheel: Option<(u32, u16)>, crank: Option<(u16, u16)>) -> Vec<u8> {
    let mut flags: u8 = 0;
    if wheel.is_some() {
        flags |= FLAG_WHEEL_REVOLUTION_DATA_PRESENT;
    }
    if crank.is_some() {
        flags |= FLAG_CRANK_REVOLUTION_DATA_PRESENT;
    }

    let mut buf = Vec::with_capacity(11);
    buf.push(flags);

    if let Some((revs, event_time_1024)) = wheel {
        buf.extend_from_slice(&revs.to_le_bytes());
        buf.extend_from_slice(&event_time_1024.to_le_bytes());
    }

    if let Some((revs, event_time_1024)) = crank {
        buf.extend_from_slice(&revs.to_le_bytes());
        buf.extend_from_slice(&event_time_1024.to_le_bytes());
    }

    buf
}

/// Deterministic CSC cumulative wheel (`2.096 m`, `1/1024 s`) and crank (`1/1024 s`) accumulator.
///
/// Holds counts and timestamps unchanged while coasting (`speed == 0` / `cadence == 0`).
#[derive(Debug, Clone)]
pub struct CscAccumulator {
    wheel_circumference_meters: f64,
    wheel_revs: u32,
    wheel_frac: f64,
    last_wheel_event_time_1024: u16,
    wheel_clock_ticks_1024: f64,
    crank_revs: u16,
    crank_frac: f64,
    last_crank_event_time_1024: u16,
    crank_clock_ticks_1024: f64,
}

impl Default for CscAccumulator {
    fn default() -> Self {
        Self::new(DEFAULT_WHEEL_CIRCUMFERENCE_METERS)
    }
}

impl CscAccumulator {
    pub fn new(wheel_circumference_meters: f64) -> Self {
        let circ = if wheel_circumference_meters.is_finite() && wheel_circumference_meters > 0.1 {
            wheel_circumference_meters
        } else {
            DEFAULT_WHEEL_CIRCUMFERENCE_METERS
        };
        Self {
            wheel_circumference_meters: circ,
            wheel_revs: 0,
            wheel_frac: 0.0,
            last_wheel_event_time_1024: 0,
            wheel_clock_ticks_1024: 0.0,
            crank_revs: 0,
            crank_frac: 0.0,
            last_crank_event_time_1024: 0,
            crank_clock_ticks_1024: 0.0,
        }
    }

    /// Seeds wheel & crank counters near 16-bit rollover (`65530` revs / `65024` ticks).
    pub fn seed_near_rollover(&mut self) {
        self.wheel_revs = u32::from(CSC_ROLLOVER_SEED_REVS);
        self.wheel_frac = 0.0;
        self.last_wheel_event_time_1024 = CSC_ROLLOVER_SEED_TICKS;
        self.wheel_clock_ticks_1024 = f64::from(CSC_ROLLOVER_SEED_TICKS);

        self.crank_revs = CSC_ROLLOVER_SEED_REVS;
        self.crank_frac = 0.0;
        self.last_crank_event_time_1024 = CSC_ROLLOVER_SEED_TICKS;
        self.crank_clock_ticks_1024 = f64::from(CSC_ROLLOVER_SEED_TICKS);
    }

    /// Advances cumulative wheel and crank revolutions by `dt_sec` seconds.
    pub fn advance(&mut self, dt_sec: f64, cadence_rpm: f64, speed_kmh: f64) {
        if dt_sec <= 0.0 || !dt_sec.is_finite() {
            return;
        }

        // Wheel revolutions (1/1024 s event time)
        let wheel_start = self.wheel_clock_ticks_1024;
        let wheel_end = wheel_start + dt_sec * CSC_TICKS_PER_SECOND;
        self.wheel_clock_ticks_1024 = wheel_end.rem_euclid(65_536.0);

        if speed_kmh.is_finite() && speed_kmh > 0.0 {
            let wheel_rps = (speed_kmh / 3.6) / self.wheel_circumference_meters;
            let total = self.wheel_frac + wheel_rps * dt_sec;
            let whole = total.floor() as u32;
            if whole > 0 {
                let rem_frac = total - f64::from(whole);
                let time_since_last_rev_sec = rem_frac / wheel_rps;
                let event_tick = wheel_end - time_since_last_rev_sec * CSC_TICKS_PER_SECOND;
                self.wheel_revs = self.wheel_revs.wrapping_add(whole);
                self.last_wheel_event_time_1024 = event_tick.round().rem_euclid(65_536.0) as u16;
                self.wheel_frac = rem_frac;
            } else {
                self.wheel_frac = total;
            }
        } else {
            self.wheel_frac = 0.0;
        }

        // Crank revolutions (1/1024 s event time)
        let crank_start = self.crank_clock_ticks_1024;
        let crank_end = crank_start + dt_sec * CSC_TICKS_PER_SECOND;
        self.crank_clock_ticks_1024 = crank_end.rem_euclid(65_536.0);

        if cadence_rpm.is_finite() && cadence_rpm > 0.0 {
            let crank_rps = cadence_rpm / 60.0;
            let total = self.crank_frac + crank_rps * dt_sec;
            let whole = total.floor() as u32;
            if whole > 0 {
                let rem_frac = total - f64::from(whole);
                let time_since_last_rev_sec = rem_frac / crank_rps;
                let event_tick = crank_end - time_since_last_rev_sec * CSC_TICKS_PER_SECOND;
                self.crank_revs = self.crank_revs.wrapping_add(whole as u16);
                self.last_crank_event_time_1024 = event_tick.round().rem_euclid(65_536.0) as u16;
                self.crank_frac = rem_frac;
            } else {
                self.crank_frac = total;
            }
        } else {
            self.crank_frac = 0.0;
        }
    }

    pub fn wheel_revs(&self) -> u32 {
        self.wheel_revs
    }

    pub fn wheel_data(&self) -> (u32, u16) {
        (self.wheel_revs, self.last_wheel_event_time_1024)
    }

    pub fn crank_revs(&self) -> u16 {
        self.crank_revs
    }

    pub fn crank_data(&self) -> (u16, u16) {
        (self.crank_revs, self.last_crank_event_time_1024)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_features_and_measurement_bytes() {
        assert_eq!(encode_csc_features(), [0x03, 0x00]);

        let pkt = encode_csc_measurement(Some((500, 2048)), Some((40, 1024)));
        assert_eq!(pkt.len(), 11);
        assert_eq!(pkt[0], 0x03);
        assert_eq!(&pkt[1..5], &500u32.to_le_bytes());
        assert_eq!(&pkt[5..7], &2048u16.to_le_bytes());
        assert_eq!(&pkt[7..9], &40u16.to_le_bytes());
        assert_eq!(&pkt[9..11], &1024u16.to_le_bytes());
    }

    #[test]
    fn accumulator_rolls_over_and_holds_on_coast() {
        let mut acc = CscAccumulator::default();
        acc.seed_near_rollover();
        assert_eq!(acc.crank_data(), (65_530, 65_024));
        assert_eq!(acc.wheel_data(), (65_530, 65_024));

        // 5 seconds at 90 RPM & 30.1824 km/h (8.384 m/s => 4.0 wheel rev/s)
        for _ in 0..50 {
            acc.advance(0.1, 90.0, 30.1824);
        }
        assert_eq!(acc.crank_revs(), 1);
        assert_eq!(acc.wheel_revs(), 65_550);

        let frozen_wheel = acc.wheel_data();
        let frozen_crank = acc.crank_data();
        for _ in 0..30 {
            acc.advance(0.1, 0.0, 0.0);
        }
        assert_eq!(acc.wheel_data(), frozen_wheel);
        assert_eq!(acc.crank_data(), frozen_crank);
    }
}
