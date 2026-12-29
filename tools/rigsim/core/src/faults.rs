//! Runtime fault-injection configuration for FTMS and HRS peripheral testing.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// Mutable runtime fault switches layered on top of the active [`crate::profiles::SimProfile`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct FaultConfig {
    /// Silently drop `0x2AD9` Control Point indications so centrals hit command timeout.
    pub timeout: bool,
    /// Keep the BLE link alive while suppressing `0x2AD2` and `0x2A37` telemetry updates.
    pub zombie_silent: bool,
    /// Strip `PROPERTY_INDICATE` from `0x2AD9` (Notify-only) to test Guard #4 rejection.
    pub guard4_notify_only: bool,
    /// Artificial delay (milliseconds) before emitting `0x2AD9` indication + `0x2ADA` status.
    pub response_delay_ms: u32,
    /// Per-opcode forced result code overrides (`opcode -> FTMS result_code`, e.g. `0x01 -> 0x02`).
    pub opcode_overrides: HashMap<u8, u8>,
    /// Optional forced power spike/drift value (watts, may be negative) injected into `0x2AD2`.
    pub power_spike_watts: Option<i16>,
    /// Simulates strap removed from skin (`Sensor Contact Detected = false`).
    pub hr_contact_lost: bool,
    /// Forces 16-bit heart-rate measurement encoding (`flags & 0x01`).
    pub hr_16bit_format: bool,
    /// Forces inclusion of `1/1024 s` RR-Interval values (`flags & 0x10`) in `0x2A37`.
    pub hr_include_rr: bool,
    /// Seeds CPS & CSC revolution/event-time accumulators near `u16::MAX` (`65530` / `65024`)
    /// so 16-bit counter rollover happens within seconds.
    pub counter_rollover_test: bool,
    /// Optional negative power drift (watts, e.g. `-8`) emitted on CPS `0x2A63` when coasting/idle.
    pub negative_power_drift_watts: Option<i16>,
}

impl FaultConfig {
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn is_any_active(&self) -> bool {
        self.timeout
            || self.zombie_silent
            || self.guard4_notify_only
            || self.response_delay_ms > 0
            || !self.opcode_overrides.is_empty()
            || self.power_spike_watts.is_some()
            || self.hr_contact_lost
            || self.hr_16bit_format
            || self.hr_include_rr
            || self.counter_rollover_test
            || self.negative_power_drift_watts.is_some()
    }

    pub fn summary_tags(&self) -> Vec<String> {
        let mut tags = Vec::new();
        if self.timeout {
            tags.push("timeout".to_string());
        }
        if self.zombie_silent {
            tags.push("zombie".to_string());
        }
        if self.guard4_notify_only {
            tags.push("guard4".to_string());
        }
        if self.response_delay_ms > 0 {
            tags.push(format!("delay={}ms", self.response_delay_ms));
        }
        if !self.opcode_overrides.is_empty() {
            let mut pairs: Vec<(u8, u8)> = self
                .opcode_overrides
                .iter()
                .map(|(&k, &v)| (k, v))
                .collect();
            pairs.sort_by_key(|(k, _)| *k);
            for (op, res) in pairs {
                tags.push(format!("op(0x{op:02x}->0x{res:02x})"));
            }
        }
        if let Some(w) = self.power_spike_watts {
            tags.push(format!("spike={w}W"));
        }
        if self.hr_contact_lost {
            tags.push("hr-contact-lost".to_string());
        }
        if self.hr_16bit_format {
            tags.push("hr-16bit".to_string());
        }
        if self.hr_include_rr {
            tags.push("hr-rr".to_string());
        }
        if self.counter_rollover_test {
            tags.push("rollover".to_string());
        }
        if let Some(w) = self.negative_power_drift_watts {
            tags.push(format!("neg-drift={w}W"));
        }
        tags
    }
}
