//! Deterministic Sans-I/O `FakeTransport` / `FakeDeviceAdapter` (`WP-M1-05`).
//!
//! Compiled ONLY when `feature = "fake-adapter"` is enabled (stripped from production
//! `--no-default-features` builds). Preserves `FakeAdapterConfig` compatibility with
//! `cyclekit-napi/src/env_fake.rs` while implementing full deterministic parity with
//! `runtime/src/cyclestop_cyclekit_runtime/devices/fake.py`.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::domain::{
    CapabilitySummary, ConnectionState, DeviceKind, DeviceProtocol, DiscoveredDevice, PowerRange,
    TelemetryMetric,
};
use crate::error::CycleKitCoreError;

/// Release simulation mode matching `FakeDeviceAdapter(release_modes=...)` (`fake.py:175-184`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FakeReleaseMode {
    #[default]
    Full,
    Shallow,
    Failed,
}

/// Physical resistance release confirmation level (`devices/base.py:17-21`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FakeReleaseConfirmation {
    Confirmed,
    ShallowStop,
    Unconfirmed,
}

impl FakeReleaseConfirmation {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Confirmed => "confirmed",
            Self::ShallowStop => "shallow_stop",
            Self::Unconfirmed => "unconfirmed",
        }
    }
}

/// Individual step recorded during a 3-step resistance release (`fake.py:172-179`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FakeReleaseStep {
    pub phase: String,
    pub opcode: u8,
    pub response_code: String,
}

/// Evaluates `release_confirmation(steps)` identically to `devices/base.py:17-21`.
pub fn release_confirmation(steps: &[FakeReleaseStep]) -> FakeReleaseConfirmation {
    let successful: BTreeSet<&str> = steps
        .iter()
        .filter(|step| step.response_code == "SUCCESS")
        .map(|step| step.phase.as_str())
        .collect();
    if successful.contains("neutral") && successful.contains("stop") && successful.contains("reset")
    {
        FakeReleaseConfirmation::Confirmed
    } else if successful.contains("stop") {
        FakeReleaseConfirmation::ShallowStop
    } else {
        FakeReleaseConfirmation::Unconfirmed
    }
}

/// Deterministic fake-adapter injection knobs matching Python `__main__.py:29-30`
/// (`CYCLESTOP_FAKE_FAILURES` and `CYCLESTOP_FAKE_DELAYS`) plus test overrides.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FakeAdapterConfig {
    pub failures: BTreeMap<String, String>,
    pub delays_seconds: BTreeMap<String, f64>,
    pub emit_speed: bool,
    #[serde(default)]
    pub results: BTreeMap<String, String>,
    #[serde(default)]
    pub release_modes: BTreeMap<String, FakeReleaseMode>,
    #[serde(default)]
    pub default_delay_seconds: f64,
    #[serde(default)]
    pub auto_emit_telemetry: bool,
}

impl FakeAdapterConfig {
    pub fn from_json_maps(
        failures_json: Option<&str>,
        delays_json: Option<&str>,
    ) -> Result<Self, CycleKitCoreError> {
        let failures = match failures_json {
            Some(raw) if !raw.trim().is_empty() => {
                serde_json::from_str(raw).map_err(|err| CycleKitCoreError::InvalidInput {
                    message: format!("invalid fake failures JSON: {err}"),
                })?
            }
            _ => BTreeMap::new(),
        };
        let delays_seconds = match delays_json {
            Some(raw) if !raw.trim().is_empty() => {
                serde_json::from_str(raw).map_err(|err| CycleKitCoreError::InvalidInput {
                    message: format!("invalid fake delays JSON: {err}"),
                })?
            }
            _ => BTreeMap::new(),
        };
        Ok(Self {
            failures,
            delays_seconds,
            emit_speed: false,
            results: BTreeMap::new(),
            release_modes: BTreeMap::new(),
            default_delay_seconds: 0.0,
            auto_emit_telemetry: true,
        })
    }
}

/// Recorded command issued to `FakeTransport` (for deterministic test assertions).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FakeCommandRecord {
    pub operation: String,
    pub payload: serde_json::Value,
    pub delay_seconds: f64,
}

/// Outbound deterministic events produced by `FakeTransport` for the host/engine to consume.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum FakeEvent {
    Discovered {
        device: DiscoveredDevice,
    },
    Telemetry {
        metric: TelemetryMetric,
        value: f64,
        source: String,
        generation: Option<u64>,
    },
    Disconnected {
        kind: DeviceKind,
        source: String,
    },
    LateControlResponse {
        opcode: String,
        result: String,
    },
}

/// Result of executing a fake trainer control command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FakeCommandOutcome {
    pub response_code: String,
    pub delay_seconds: f64,
    pub release_steps: Vec<FakeReleaseStep>,
    pub release_confirmation: Option<FakeReleaseConfirmation>,
}

/// Deterministic Sans-I/O fake device transport matching `devices/fake.py`.
///
/// Never touches BLE, timers, or OS clocks: simulated delays are returned in outcomes
/// so callers (sync tests or async N-API/Tokio hosts) can advance clocks or sleep deterministically.
#[derive(Debug, Clone)]
pub struct FakeTransport {
    config: FakeAdapterConfig,
    capabilities: CapabilitySummary,
    connected: bool,
    hr_connected: bool,
    control_acquired: bool,
    acquire_uncertain: bool,
    latched_erg_watts: Option<i32>,
    target_watts: Option<i32>,
    telemetry_tick: u64,
    connection_generations: HashMap<DeviceKind, Option<u64>>,
    connected_ids: HashMap<DeviceKind, Option<String>>,
    disconnect_state: HashMap<DeviceKind, ConnectionState>,
    commands: Vec<FakeCommandRecord>,
    release_steps: Vec<FakeReleaseStep>,
    events: Vec<FakeEvent>,
}

/// Alias matching Python's `FakeDeviceAdapter` naming.
pub type FakeDeviceAdapter = FakeTransport;

impl Default for FakeTransport {
    fn default() -> Self {
        Self::new(FakeAdapterConfig {
            auto_emit_telemetry: true,
            ..FakeAdapterConfig::default()
        })
    }
}

impl FakeTransport {
    pub fn new(config: FakeAdapterConfig) -> Self {
        let mut unsupported_reasons = HashMap::new();
        unsupported_reasons.insert(
            "manual".to_string(),
            "fake adapter does not implement manual resistance".to_string(),
        );
        let capabilities = CapabilitySummary {
            erg: true,
            free_ride: true,
            sim: true,
            supports_simulation: true,
            manual: false,
            protocol: Some(DeviceProtocol::Ftms),
            power_range: Some(PowerRange::default()),
            resistance_range: None,
            unsupported_reasons,
        };
        let mut connection_generations = HashMap::new();
        let mut connected_ids = HashMap::new();
        let mut disconnect_state = HashMap::new();
        for kind in [DeviceKind::Trainer, DeviceKind::HeartRate] {
            connection_generations.insert(kind, None);
            connected_ids.insert(kind, None);
            disconnect_state.insert(kind, ConnectionState::Disconnected);
        }
        Self {
            config,
            capabilities,
            connected: false,
            hr_connected: false,
            control_acquired: false,
            acquire_uncertain: false,
            latched_erg_watts: None,
            target_watts: None,
            telemetry_tick: 0,
            connection_generations,
            connected_ids,
            disconnect_state,
            commands: Vec::new(),
            release_steps: Vec::new(),
            events: Vec::new(),
        }
    }

    pub fn config(&self) -> &FakeAdapterConfig {
        &self.config
    }

    pub fn config_mut(&mut self) -> &mut FakeAdapterConfig {
        &mut self.config
    }

    pub fn capabilities(&self) -> &CapabilitySummary {
        &self.capabilities
    }

    pub fn capabilities_mut(&mut self) -> &mut CapabilitySummary {
        &mut self.capabilities
    }

    pub fn is_trainer_connected(&self) -> bool {
        self.connected
    }

    pub fn is_hr_connected(&self) -> bool {
        self.hr_connected
    }

    pub fn is_control_acquired(&self) -> bool {
        self.control_acquired
    }

    pub fn is_acquire_uncertain(&self) -> bool {
        self.acquire_uncertain
    }

    pub fn latched_erg_watts(&self) -> Option<i32> {
        self.latched_erg_watts
    }

    pub fn connection_generation(&self, kind: DeviceKind) -> Option<u64> {
        self.connection_generations.get(&kind).copied().flatten()
    }

    pub fn connected_id(&self, kind: DeviceKind) -> Option<&str> {
        self.connected_ids.get(&kind).and_then(|v| v.as_deref())
    }

    pub fn connection_state(&self, kind: DeviceKind) -> ConnectionState {
        self.disconnect_state
            .get(&kind)
            .copied()
            .unwrap_or(ConnectionState::Disconnected)
    }

    pub fn commands(&self) -> &[FakeCommandRecord] {
        &self.commands
    }

    pub fn release_steps(&self) -> &[FakeReleaseStep] {
        &self.release_steps
    }

    /// Drains all queued outbound events (telemetry, discoveries, disconnects, late responses).
    pub fn drain_events(&mut self) -> Vec<FakeEvent> {
        std::mem::take(&mut self.events)
    }

    /// Simulates BLE discovery (`fake.py:88-103`).
    pub fn discover(
        &mut self,
        timeout_seconds: f64,
    ) -> Result<(Vec<DiscoveredDevice>, f64), CycleKitCoreError> {
        let (_, delay) = self.execute_scripted(
            "discover",
            serde_json::json!({ "timeout": timeout_seconds }),
        )?;
        let devices = vec![
            DiscoveredDevice {
                id: "fake-trainer".to_string(),
                kind: DeviceKind::Trainer,
                label: "Fake FTMS Trainer".to_string(),
                protocol: Some(DeviceProtocol::Ftms),
            },
            DiscoveredDevice {
                id: "fake-heart-rate".to_string(),
                kind: DeviceKind::HeartRate,
                label: "Fake Heart Rate".to_string(),
                protocol: Some(DeviceProtocol::HeartRate),
            },
        ];
        for device in &devices {
            self.events.push(FakeEvent::Discovered {
                device: device.clone(),
            });
        }
        Ok((devices, delay))
    }

    /// Connects a fake trainer or heart-rate monitor (`fake.py:105-134`).
    pub fn connect_device(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        generation: u64,
    ) -> Result<(Option<CapabilitySummary>, f64), CycleKitCoreError> {
        if !matches!(kind, DeviceKind::Trainer | DeviceKind::HeartRate) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("unsupported device kind: {}", kind.as_str()),
            });
        }
        let specific = format!("connect_{}", kind.as_str());
        let operation = if self.has_override(&specific) {
            specific
        } else {
            "connect".to_string()
        };
        let (_, delay) = self.execute_scripted(
            &operation,
            serde_json::json!({
                "kind": kind.as_str(),
                "device_id": device_id,
                "generation": generation,
            }),
        )?;

        self.connected_ids.insert(kind, Some(device_id.to_string()));
        self.connection_generations.insert(kind, Some(generation));
        self.disconnect_state
            .insert(kind, ConnectionState::Connected);

        match kind {
            DeviceKind::Trainer => {
                self.connected = true;
                self.acquire_uncertain = false;
                if self.config.auto_emit_telemetry {
                    self.emit_periodic_telemetry_tick();
                }
                Ok((Some(self.capabilities.clone()), delay))
            }
            DeviceKind::HeartRate => {
                self.hr_connected = true;
                if self.config.auto_emit_telemetry {
                    self.emit_initial_heart_rate();
                }
                Ok((None, delay))
            }
            _ => unreachable!(),
        }
    }

    /// Disconnects a fake device (`fake.py:199-224`).
    pub fn disconnect_device(&mut self, kind: DeviceKind) -> Result<f64, CycleKitCoreError> {
        if !matches!(kind, DeviceKind::Trainer | DeviceKind::HeartRate) {
            return Err(CycleKitCoreError::InvalidInput {
                message: format!("unsupported device kind: {}", kind.as_str()),
            });
        }
        let specific = format!("disconnect_{}", kind.as_str());
        let operation = if self.has_override(&specific) {
            specific
        } else {
            "disconnect".to_string()
        };
        let (_, delay) =
            self.execute_scripted(&operation, serde_json::json!({ "kind": kind.as_str() }))?;

        self.disconnect_state
            .insert(kind, ConnectionState::Disconnected);
        self.connected_ids.insert(kind, None);
        self.connection_generations.insert(kind, None);
        match kind {
            DeviceKind::Trainer => {
                self.connected = false;
                self.control_acquired = false;
                self.target_watts = None;
            }
            DeviceKind::HeartRate => {
                self.hr_connected = false;
            }
            _ => unreachable!(),
        }
        Ok(delay)
    }

    /// Requests trainer control (`fake.py:142-149`).
    pub fn acquire_control(&mut self) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        let (code, delay) = match self.execute_scripted("acquire_control", serde_json::json!({})) {
            Ok(res) => res,
            Err(err) => {
                self.acquire_uncertain = true;
                return Err(err);
            }
        };
        self.control_acquired = code == "SUCCESS";
        Ok(FakeCommandOutcome {
            response_code: code,
            delay_seconds: delay,
            release_steps: Vec::new(),
            release_confirmation: None,
        })
    }

    /// Applies an ERG target power (`fake.py:151-159`).
    pub fn set_erg(&mut self, watts: i32) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        if !self.control_acquired {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "CONTROL_NOT_ACQUIRED".to_string(),
                message: "control not acquired".to_string(),
            });
        }
        let (code, delay) = self.execute_scripted("erg", serde_json::json!({ "watts": watts }))?;
        if code == "SUCCESS" {
            self.target_watts = Some(watts);
            self.latched_erg_watts = Some(watts);
            if self.config.auto_emit_telemetry {
                self.emit_periodic_telemetry_tick();
            }
        }
        Ok(FakeCommandOutcome {
            response_code: code,
            delay_seconds: delay,
            release_steps: Vec::new(),
            release_confirmation: None,
        })
    }

    /// Switches trainer to Free Ride via 3-step release simulation (`fake.py:161-162`).
    pub fn set_free_ride(&mut self) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        self.simulate_release("free_ride")
    }

    /// Applies SIM parameters (`fake.py:186-187`).
    pub fn set_sim(
        &mut self,
        wind_mps: f64,
        grade_percent: f64,
        crr: f64,
        cw: f64,
    ) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        let (code, delay) = self.execute_scripted(
            "sim",
            serde_json::json!({
                "wind_mps": wind_mps,
                "grade_percent": grade_percent,
                "crr": crr,
                "cw": cw,
            }),
        )?;
        Ok(FakeCommandOutcome {
            response_code: code,
            delay_seconds: delay,
            release_steps: Vec::new(),
            release_confirmation: None,
        })
    }

    /// Applies manual resistance level (`fake.py:189-192`).
    pub fn set_manual(&mut self, level: i32) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        if !self.capabilities.manual {
            return Err(CycleKitCoreError::Unsupported {
                code: "MANUAL_NOT_SUPPORTED".to_string(),
                message: "manual is not supported".to_string(),
            });
        }
        let (code, delay) =
            self.execute_scripted("manual", serde_json::json!({ "level": level }))?;
        Ok(FakeCommandOutcome {
            response_code: code,
            delay_seconds: delay,
            release_steps: Vec::new(),
            release_confirmation: None,
        })
    }

    /// Executes 3-step resistance release at end/shutdown (`fake.py:194-197`).
    pub fn release(&mut self) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        if !self.connected {
            return Err(CycleKitCoreError::ControlBlocked {
                code: "RELEASE_NOT_ATTEMPTED".to_string(),
                message: "release not attempted: no active connection".to_string(),
            });
        }
        self.simulate_release("release")
    }

    /// Injects a single deterministic telemetry event (`fake.py:235-241`).
    pub fn emit(&mut self, metric: TelemetryMetric, value: f64, source: &str) {
        let generation = match source {
            "trainer" => self.connection_generation(DeviceKind::Trainer),
            "heart_rate" => self.connection_generation(DeviceKind::HeartRate),
            _ => None,
        };
        self.events.push(FakeEvent::Telemetry {
            metric,
            value,
            source: source.to_string(),
            generation,
        });
    }

    /// Injects a late control-point response event (`fake.py:68-69`).
    pub fn emit_late_response(&mut self, opcode: impl Into<String>, result: impl Into<String>) {
        self.events.push(FakeEvent::LateControlResponse {
            opcode: opcode.into(),
            result: result.into(),
        });
    }

    /// Simulates an unexpected BLE link drop (`fake.py:243-254`).
    pub fn simulate_disconnect(&mut self, kind: DeviceKind) {
        match kind {
            DeviceKind::Trainer => {
                self.connected = false;
                self.control_acquired = false;
                self.disconnect_state
                    .insert(DeviceKind::Trainer, ConnectionState::Disconnected);
            }
            DeviceKind::HeartRate => {
                self.hr_connected = false;
                self.disconnect_state
                    .insert(DeviceKind::HeartRate, ConnectionState::Disconnected);
            }
            _ => {}
        }
        self.events.push(FakeEvent::Disconnected {
            kind,
            source: kind.as_str().to_string(),
        });
    }

    /// Emits one deterministic periodic telemetry sample matching `fake.py:264-280`.
    pub fn emit_periodic_telemetry_tick(&mut self) {
        let tick = self.telemetry_tick;
        if self.connected {
            let power = self
                .target_watts
                .map(f64::from)
                .unwrap_or_else(|| (120 + (tick % 5)) as f64);
            let generation = self.connection_generation(DeviceKind::Trainer);
            self.events.push(FakeEvent::Telemetry {
                metric: TelemetryMetric::Power,
                value: power,
                source: "trainer".to_string(),
                generation,
            });
            self.events.push(FakeEvent::Telemetry {
                metric: TelemetryMetric::Cadence,
                value: (88 + (tick % 3)) as f64,
                source: "trainer".to_string(),
                generation,
            });
            if self.config.emit_speed {
                self.events.push(FakeEvent::Telemetry {
                    metric: TelemetryMetric::Speed,
                    value: 30.0 + ((tick % 5) as f64) * 0.25,
                    source: "trainer".to_string(),
                    generation,
                });
            }
        }
        if self.hr_connected {
            self.events.push(FakeEvent::Telemetry {
                metric: TelemetryMetric::HeartRate,
                value: (132 + (tick % 4)) as f64,
                source: "heart_rate".to_string(),
                generation: self.connection_generation(DeviceKind::HeartRate),
            });
        }
        self.telemetry_tick += 1;
    }

    fn emit_initial_heart_rate(&mut self) {
        if !self.hr_connected {
            return;
        }
        let tick = self.telemetry_tick.saturating_sub(1);
        self.events.push(FakeEvent::Telemetry {
            metric: TelemetryMetric::HeartRate,
            value: (132 + (tick % 4)) as f64,
            source: "heart_rate".to_string(),
            generation: self.connection_generation(DeviceKind::HeartRate),
        });
    }

    fn simulate_release(&mut self, operation: &str) -> Result<FakeCommandOutcome, CycleKitCoreError> {
        self.release_steps.clear();
        let (result, mut total_delay) = self.execute_scripted(operation, serde_json::json!({}))?;
        if result != "SUCCESS" {
            return Ok(FakeCommandOutcome {
                response_code: result,
                delay_seconds: total_delay,
                release_steps: Vec::new(),
                release_confirmation: Some(FakeReleaseConfirmation::Unconfirmed),
            });
        }

        if operation == "release" && !self.control_acquired {
            let acq_code = if self.acquire_uncertain {
                "CONTROL_NOT_PERMITTED".to_string()
            } else {
                let acq = self.acquire_control()?;
                total_delay += acq.delay_seconds;
                acq.response_code
            };
            self.release_steps.push(FakeReleaseStep {
                phase: "acquire".to_string(),
                opcode: 0,
                response_code: acq_code.clone(),
            });
            if acq_code != "SUCCESS" {
                let conf = release_confirmation(&self.release_steps);
                return Ok(FakeCommandOutcome {
                    response_code: acq_code,
                    delay_seconds: total_delay,
                    release_steps: self.release_steps.clone(),
                    release_confirmation: Some(conf),
                });
            }
        }

        let mode = self
            .config
            .release_modes
            .get(operation)
            .copied()
            .unwrap_or(FakeReleaseMode::Full);

        for (phase, opcode) in [("neutral", 17u8), ("stop", 8u8), ("reset", 1u8)] {
            let code = match mode {
                FakeReleaseMode::Full => "SUCCESS",
                FakeReleaseMode::Shallow => {
                    if phase == "stop" {
                        "SUCCESS"
                    } else {
                        "OP_CODE_NOT_SUPPORTED"
                    }
                }
                FakeReleaseMode::Failed => "OPERATION_FAILED",
            };
            self.release_steps.push(FakeReleaseStep {
                phase: phase.to_string(),
                opcode,
                response_code: code.to_string(),
            });
        }

        if mode == FakeReleaseMode::Full {
            self.latched_erg_watts = None;
            self.target_watts = None;
        }
        if mode != FakeReleaseMode::Failed {
            self.control_acquired = false;
        }

        // Matches `fake.py:184`: returns the `stop` step's response code (`release_steps[-2]`).
        let stop_code = self
            .release_steps
            .get(self.release_steps.len().saturating_sub(2))
            .map(|s| s.response_code.clone())
            .unwrap_or_else(|| "OPERATION_FAILED".to_string());
        let conf = release_confirmation(&self.release_steps);
        Ok(FakeCommandOutcome {
            response_code: stop_code,
            delay_seconds: total_delay,
            release_steps: self.release_steps.clone(),
            release_confirmation: Some(conf),
        })
    }

    fn has_override(&self, op: &str) -> bool {
        self.config.delays_seconds.contains_key(op)
            || self.config.failures.contains_key(op)
            || self.config.results.contains_key(op)
    }

    fn execute_scripted(
        &mut self,
        operation: &str,
        payload: serde_json::Value,
    ) -> Result<(String, f64), CycleKitCoreError> {
        let delay = self
            .config
            .delays_seconds
            .get(operation)
            .copied()
            .unwrap_or(self.config.default_delay_seconds);
        self.commands.push(FakeCommandRecord {
            operation: operation.to_string(),
            payload,
            delay_seconds: delay,
        });
        if let Some(failure) = self.config.failures.get(operation) {
            if failure == "timeout" {
                return Err(CycleKitCoreError::ControlBlocked {
                    code: "COMMAND_TIMEOUT".to_string(),
                    message: "timeout".to_string(),
                });
            }
            return Err(CycleKitCoreError::ControlBlocked {
                code: failure.clone(),
                message: failure.clone(),
            });
        }
        let result = self
            .config
            .results
            .get(operation)
            .cloned()
            .unwrap_or_else(|| "SUCCESS".to_string());
        Ok((result, delay))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_from_json_maps_preserves_napi_compatibility() {
        let cfg = FakeAdapterConfig::from_json_maps(
            Some(r#"{"erg":"timeout"}"#),
            Some(r#"{"release":0.2}"#),
        )
        .unwrap();
        assert_eq!(cfg.failures.get("erg").map(String::as_str), Some("timeout"));
        assert_eq!(cfg.delays_seconds.get("release"), Some(&0.2));
        assert!(!cfg.emit_speed);
    }

    #[test]
    fn release_modes_full_shallow_and_failed_match_python() {
        // 1. Full release
        let mut full = FakeTransport::default();
        full.connect_device(DeviceKind::Trainer, "fake-trainer", 1)
            .unwrap();
        full.acquire_control().unwrap();
        full.set_erg(200).unwrap();
        assert_eq!(full.latched_erg_watts(), Some(200));

        let free_out = full.set_free_ride().unwrap();
        assert_eq!(free_out.response_code, "SUCCESS");
        assert_eq!(
            free_out.release_confirmation,
            Some(FakeReleaseConfirmation::Confirmed)
        );
        assert_eq!(full.latched_erg_watts(), None);
        assert!(!full.is_control_acquired());

        // 2. Shallow free_ride followed by full release (must re-acquire first!)
        let mut cfg = FakeAdapterConfig::default();
        cfg.release_modes
            .insert("free_ride".to_string(), FakeReleaseMode::Shallow);
        cfg.release_modes
            .insert("release".to_string(), FakeReleaseMode::Full);
        let mut shallow = FakeTransport::new(cfg);
        shallow
            .connect_device(DeviceKind::Trainer, "fake-trainer", 1)
            .unwrap();
        shallow.acquire_control().unwrap();
        shallow.set_erg(210).unwrap();

        let free_shallow = shallow.set_free_ride().unwrap();
        assert_eq!(free_shallow.response_code, "SUCCESS");
        assert_eq!(
            free_shallow.release_confirmation,
            Some(FakeReleaseConfirmation::ShallowStop)
        );
        assert_eq!(shallow.latched_erg_watts(), Some(210));
        assert!(!shallow.is_control_acquired());

        let end_release = shallow.release().unwrap();
        assert_eq!(
            end_release.release_confirmation,
            Some(FakeReleaseConfirmation::Confirmed)
        );
        let phases: Vec<&str> = end_release
            .release_steps
            .iter()
            .map(|s| s.phase.as_str())
            .collect();
        assert_eq!(phases, vec!["acquire", "neutral", "stop", "reset"]);
        assert_eq!(shallow.latched_erg_watts(), None);

        // 3. Failed release leaves latched ERG watts and unconfirmed
        let mut fail_cfg = FakeAdapterConfig::default();
        fail_cfg
            .release_modes
            .insert("release".to_string(), FakeReleaseMode::Failed);
        let mut failed = FakeTransport::new(fail_cfg);
        failed
            .connect_device(DeviceKind::Trainer, "fake-trainer", 1)
            .unwrap();
        failed.acquire_control().unwrap();
        failed.set_erg(180).unwrap();
        let out = failed.release().unwrap();
        assert_eq!(out.response_code, "OPERATION_FAILED");
        assert_eq!(
            out.release_confirmation,
            Some(FakeReleaseConfirmation::Unconfirmed)
        );
        assert_eq!(failed.latched_erg_watts(), Some(180));
        assert!(failed.is_control_acquired());
    }

    #[test]
    fn emit_speed_and_late_response_and_disconnect_work_deterministically() {
        let mut cfg = FakeAdapterConfig {
            emit_speed: true,
            auto_emit_telemetry: true,
            ..FakeAdapterConfig::default()
        };
        cfg.failures
            .insert("erg".to_string(), "timeout".to_string());
        let mut transport = FakeTransport::new(cfg);

        let (devices, _) = transport.discover(5.0).unwrap();
        assert_eq!(devices.len(), 2);
        let _ = transport.drain_events();

        transport
            .connect_device(DeviceKind::Trainer, "fake-trainer", 3)
            .unwrap();
        let events = transport.drain_events();
        assert!(events.iter().any(|e| matches!(
            e,
            FakeEvent::Telemetry {
                metric: TelemetryMetric::Speed,
                value,
                source,
                generation: Some(3),
            } if *value == 30.0 && source == "trainer"
        )));

        transport.acquire_control().unwrap();
        let err = transport.set_erg(200).expect_err("scripted timeout");
        assert_eq!(err.code(), "COMMAND_TIMEOUT");

        transport.emit_late_response("erg", "SUCCESS");
        transport.simulate_disconnect(DeviceKind::Trainer);
        let tail = transport.drain_events();
        assert!(matches!(
            &tail[0],
            FakeEvent::LateControlResponse { opcode, result }
                if opcode == "erg" && result == "SUCCESS"
        ));
        assert!(matches!(
            &tail[1],
            FakeEvent::Disconnected {
                kind: DeviceKind::Trainer,
                ..
            }
        ));
        assert!(!transport.is_trainer_connected());
    }
}
