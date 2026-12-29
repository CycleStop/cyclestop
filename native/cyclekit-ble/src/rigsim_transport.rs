//! In-process `BleTransport` backed by the real Sans-I/O `tools/rigsim/core::PeripheralEngine`.
//!
//! Exposes deterministic FTMS smart trainer (`rigsim:ftms-trainer-01`) and HR strap
//! (`rigsim:hr-strap-01`) virtual peripherals with zero OS Bluetooth / TCC / WinRT calls
//! and zero fallback to physical BLE hardware.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cyclekit_core::domain::{DeviceKind, DeviceProtocol};
use rigsim_core::protocols::ftms::encode_indoor_bike_data;
use rigsim_core::protocols::hr::encode_heart_rate_measurement;
use rigsim_core::{
    DeviceRole, EngineConfig, PeripheralEffect, PeripheralEngine, ReadOutcome, SimCommand,
    SimProfile,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::btleplug_backend::validate_characteristic_subscribe_properties;
use crate::transport::{
    BleAdapterState, BleDeviceInfo, BleError, BleTransport, BoxFuture,
    GattCharacteristicInfo, GattCharacteristicProperties, GattWriteMode, TransportEvent, uuids,
};

/// Exclusive device ID prefix reserved for in-process RigSim virtual peripherals.
pub const RIGSIM_ID_PREFIX: &str = "rigsim:";

/// Canonical virtual FTMS smart trainer device ID (shared across Desktop/Android/iOS).
pub const RIGSIM_TRAINER_DEVICE_ID: &str = "rigsim:ftms-trainer-01";
pub const RIGSIM_TRAINER_LABEL: &str = "CycleStop RigSim Trainer";
pub const RIGSIM_TRAINER_ADV_NAME: &str = "CS-RigSim-FTMS";

/// Canonical virtual HRS heart-rate strap device ID (shared across Desktop/Android/iOS).
pub const RIGSIM_HR_DEVICE_ID: &str = "rigsim:hr-strap-01";
pub const RIGSIM_HR_LABEL: &str = "CycleStop RigSim HR";
pub const RIGSIM_HR_ADV_NAME: &str = "CS-RigSim-HR";

const CENTRAL_ID: &str = "inproc-central-01";
const TICK_STEP_CAP_MS: u32 = 250;

/// Returns `true` if `device_id` belongs to the reserved `rigsim:` virtual namespace.
pub fn is_rigsim_device_id(device_id: &str) -> bool {
    device_id
        .trim()
        .to_ascii_lowercase()
        .starts_with(RIGSIM_ID_PREFIX)
}

/// Optional deterministic configuration for the in-process RigSim transport.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RigSimTransportOptions {
    #[serde(default, alias = "auto_connect")]
    pub auto_connect: bool,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default = "default_clock_scale", alias = "clock_scale")]
    pub clock_scale: f64,
    #[serde(default = "default_tick_interval_ms", alias = "tick_interval_ms")]
    pub tick_interval_ms: u64,
    #[serde(default = "default_is_pedaling", alias = "is_pedaling")]
    pub is_pedaling: bool,
    #[serde(default = "default_cadence_rpm", alias = "cadence_rpm")]
    pub cadence_rpm: f64,
    #[serde(default = "default_base_power_watts", alias = "base_power_watts")]
    pub base_power_watts: f64,
    #[serde(default = "default_heart_rate_bpm", alias = "heart_rate_bpm")]
    pub heart_rate_bpm: f64,
}

fn default_seed() -> u64 {
    1
}
fn default_clock_scale() -> f64 {
    1.0
}
fn default_tick_interval_ms() -> u64 {
    100
}
fn default_is_pedaling() -> bool {
    true
}
fn default_cadence_rpm() -> f64 {
    85.0
}
fn default_base_power_watts() -> f64 {
    185.0
}
fn default_heart_rate_bpm() -> f64 {
    132.0
}

impl Default for RigSimTransportOptions {
    fn default() -> Self {
        Self {
            auto_connect: false,
            seed: default_seed(),
            clock_scale: default_clock_scale(),
            tick_interval_ms: default_tick_interval_ms(),
            is_pedaling: default_is_pedaling(),
            cadence_rpm: default_cadence_rpm(),
            base_power_watts: default_base_power_watts(),
            heart_rate_bpm: default_heart_rate_bpm(),
        }
    }
}

struct RigSimPeripheralSlot {
    device_id: String,
    label: String,
    kind: DeviceKind,
    protocol: DeviceProtocol,
    primary_service_uuid: String,
    primary_service_short: String,
    engine: PeripheralEngine,
    connected: bool,
    connection_generation: u64,
    block_connect: bool,
    release_fail: bool,
}

impl RigSimPeripheralSlot {
    fn ble_device_info(&self) -> BleDeviceInfo {
        BleDeviceInfo {
            id: self.device_id.clone(),
            kind: self.kind,
            label: self.label.clone(),
            protocol: Some(self.protocol),
            already_connected: self.connected,
        }
    }

    fn matches_service_filter(&self, service_uuids: &[String]) -> bool {
        if service_uuids.is_empty() {
            return true;
        }
        service_uuids.iter().any(|raw| {
            let norm = raw.trim().to_ascii_lowercase();
            let norm_stripped = norm.strip_prefix("0x").unwrap_or(&norm);
            norm == self.primary_service_uuid
                || norm_stripped == self.primary_service_short.to_ascii_lowercase()
        })
    }

    fn discovered_characteristics(&self) -> Vec<GattCharacteristicInfo> {
        let spec = self.engine.gatt_spec();
        let mut out = Vec::new();
        for svc in spec.services {
            for ch in svc.characteristics {
                out.push(GattCharacteristicInfo {
                    service_uuid: svc.uuid.clone(),
                    characteristic_uuid: ch.uuid,
                    properties: GattCharacteristicProperties {
                        read: ch.properties.read,
                        write: ch.properties.write,
                        write_without_response: ch.properties.write_without_response,
                        notify: ch.properties.notify,
                        indicate: ch.properties.indicate,
                    },
                });
            }
        }
        out
    }

    fn has_characteristic(&self, char_uuid: &str) -> bool {
        let short = rigsim_core::uuids::short_uuid(char_uuid);
        let spec = self.engine.gatt_spec();
        spec.services.iter().any(|svc| {
            svc.characteristics.iter().any(|ch| {
                ch.uuid.eq_ignore_ascii_case(char_uuid)
                    || ch.short_uuid.eq_ignore_ascii_case(&short)
            })
        })
    }

    fn status_json(&self) -> Value {
        let snap = self.engine.snapshot();
        let protocol_str = match self.protocol {
            DeviceProtocol::Ftms => "ftms",
            DeviceProtocol::Fec => "fec",
            DeviceProtocol::HeartRate => "heart_rate",
            DeviceProtocol::Cps => "cps",
            DeviceProtocol::Csc => "csc",
            DeviceProtocol::AntPlus => "ant_plus",
        };
        json!({
            "device_id": self.device_id,
            "label": self.label,
            "kind": self.kind.as_str(),
            "protocol": protocol_str,
            "connected": self.connected,
            "connection_generation": self.connection_generation,
            "block_connect": self.block_connect,
            "release_fail": self.release_fail,
            "control_point_indicate": snap.control_point_indicate,
            "has_control": snap.has_control,
            "is_running": snap.is_running,
            "is_pedaling": snap.is_pedaling,
            "control_mode": snap.control_mode_label,
            "instant_power_watts": snap.instant_power_watts,
            "instant_cadence_rpm": snap.instant_cadence_rpm,
            "instant_speed_kmh": snap.instant_speed_kmh,
            "heart_rate_bpm": snap.heart_rate_bpm,
            "faults": snap.active_faults,
        })
    }
}

struct RigSimSharedState {
    seed: u64,
    clock_scale: f64,
    tick_interval_ms: u64,
    boot_instant: Instant,
    virtual_clock_offset_ms: u64,
    scanning: bool,
    trainer: RigSimPeripheralSlot,
    hr: RigSimPeripheralSlot,
    event_tx: mpsc::Sender<TransportEvent>,
}

impl RigSimSharedState {
    fn now_mono_ms(&self) -> u64 {
        // Must stay on wall-clock monotonic time so BleRuntimeHost's TrainerControlSession
        // timeout deadline matches received_mono_ms even after virtual clock acceleration.
        self.boot_instant
            .elapsed()
            .as_millis()
            .min(u128::from(u64::MAX)) as u64
    }

    fn slot_mut(&mut self, device_id: &str) -> Option<&mut RigSimPeripheralSlot> {
        if self.trainer.device_id == device_id {
            Some(&mut self.trainer)
        } else if self.hr.device_id == device_id {
            Some(&mut self.hr)
        } else {
            None
        }
    }

    fn emit_effects(&self, device_id: &str, effects: Vec<PeripheralEffect>, mono_ms: u64) {
        for effect in effects {
            match effect {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid, payload, ..
                } => {
                    let _ = self.event_tx.try_send(TransportEvent::CharacteristicValue {
                        device_id: device_id.to_string(),
                        characteristic_uuid: char_uuid,
                        payload,
                        received_mono_ms: mono_ms,
                    });
                }
                PeripheralEffect::DisconnectAll { reason, .. } => {
                    let _ = self.event_tx.try_send(TransportEvent::Disconnected {
                        device_id: device_id.to_string(),
                        reason,
                    });
                }
                PeripheralEffect::RebuildGattAndAdvertise { .. } => {}
            }
        }
    }

    fn tick_peripherals(&mut self, mut remaining_ms: u64) {
        if remaining_ms == 0 {
            return;
        }
        while remaining_ms > 0 {
            let step = remaining_ms.min(u64::from(TICK_STEP_CAP_MS)) as u32;
            remaining_ms -= u64::from(step);
            let mono_ms = self.now_mono_ms();

            if self.trainer.connected {
                let id = self.trainer.device_id.clone();
                let effects = self.trainer.engine.on_tick(step);
                self.emit_effects(&id, effects, mono_ms);
            }
            if self.hr.connected {
                let id = self.hr.device_id.clone();
                let effects = self.hr.engine.on_tick(step);
                self.emit_effects(&id, effects, mono_ms);
            }
        }
    }
}

/// Real in-process [`BleTransport`] powered by `tools/rigsim/core::PeripheralEngine`.
#[derive(Clone)]
pub struct RigSimBleTransport {
    state: Arc<Mutex<RigSimSharedState>>,
    stopped: Arc<AtomicBool>,
}

impl Drop for RigSimBleTransport {
    fn drop(&mut self) {
        // Stop background ticker once only the ticker + this handle remain.
        if Arc::strong_count(&self.stopped) <= 2 {
            self.stopped.store(true, Ordering::Release);
        }
    }
}

impl RigSimBleTransport {
    /// Creates a new in-process RigSim transport and its bounded `TransportEvent` receiver.
    ///
    /// Never initializes OS Bluetooth adapters or requests platform Bluetooth permissions.
    pub fn new(options: RigSimTransportOptions) -> (Self, mpsc::Receiver<TransportEvent>) {
        let (event_tx, event_rx) = mpsc::channel::<TransportEvent>(1024);
        let clock_scale = if options.clock_scale.is_finite() {
            options.clock_scale.clamp(0.1, 100.0)
        } else {
            1.0
        };
        let tick_interval_ms = options.tick_interval_ms.clamp(10, 1_000);
        let hr_bpm = options.heart_rate_bpm.round().clamp(40.0, 220.0) as u16;

        let trainer_engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Standard,
            advertising_name: Some(RIGSIM_TRAINER_ADV_NAME.to_string()),
            is_pedaling: options.is_pedaling,
            cadence_rpm: options.cadence_rpm.clamp(0.0, 200.0),
            base_power_watts: options.base_power_watts.clamp(0.0, 2000.0),
            heart_rate_bpm: hr_bpm,
            battery_level: 95,
            include_dis: true,
            include_bas: true,
        });

        let hr_engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::HrOnly,
            profile: SimProfile::Standard,
            advertising_name: Some(RIGSIM_HR_ADV_NAME.to_string()),
            is_pedaling: options.is_pedaling,
            cadence_rpm: options.cadence_rpm.clamp(0.0, 200.0),
            base_power_watts: options.base_power_watts.clamp(0.0, 2000.0),
            heart_rate_bpm: hr_bpm,
            battery_level: 90,
            include_dis: true,
            include_bas: true,
        });

        let state = Arc::new(Mutex::new(RigSimSharedState {
            seed: options.seed,
            clock_scale,
            tick_interval_ms,
            boot_instant: Instant::now(),
            virtual_clock_offset_ms: 0,
            scanning: false,
            trainer: RigSimPeripheralSlot {
                device_id: RIGSIM_TRAINER_DEVICE_ID.to_string(),
                label: RIGSIM_TRAINER_LABEL.to_string(),
                kind: DeviceKind::Trainer,
                protocol: DeviceProtocol::Ftms,
                primary_service_uuid: uuids::FTMS_SERVICE.to_string(),
                primary_service_short: "1826".to_string(),
                engine: trainer_engine,
                connected: false,
                connection_generation: 0,
                block_connect: false,
                release_fail: false,
            },
            hr: RigSimPeripheralSlot {
                device_id: RIGSIM_HR_DEVICE_ID.to_string(),
                label: RIGSIM_HR_LABEL.to_string(),
                kind: DeviceKind::HeartRate,
                protocol: DeviceProtocol::HeartRate,
                primary_service_uuid: uuids::HR_SERVICE.to_string(),
                primary_service_short: "180d".to_string(),
                engine: hr_engine,
                connected: false,
                connection_generation: 0,
                block_connect: false,
                release_fail: false,
            },
            event_tx,
        }));

        let stopped = Arc::new(AtomicBool::new(false));
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let state_bg = Arc::clone(&state);
            let stopped_bg = Arc::clone(&stopped);
            handle.spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_millis(tick_interval_ms));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                // Consume initial immediate tick so intervals advance deterministically.
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    if stopped_bg.load(Ordering::Acquire) {
                        break;
                    }
                    let Ok(mut guard) = state_bg.lock() else {
                        break;
                    };
                    let dt = ((guard.tick_interval_ms as f64) * guard.clock_scale)
                        .round()
                        .clamp(1.0, 10_000.0) as u64;
                    guard.tick_peripherals(dt);
                }
            });
        }

        (Self { state, stopped }, event_rx)
    }

    /// Stops the background peripheral ticker cleanly.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
    }

    /// Returns a structured status snapshot of both virtual peripherals and active faults.
    pub fn status_json(&self) -> Value {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        json!({
            "adapter": "rigsim",
            "seed": guard.seed,
            "clock_scale": guard.clock_scale,
            "virtual_clock_offset_ms": guard.virtual_clock_offset_ms,
            "scanning": guard.scanning,
            "devices": [
                guard.trainer.ble_device_info(),
                guard.hr.ble_device_info(),
            ],
            "trainer": guard.trainer.status_json(),
            "heart_rate": guard.hr.status_json(),
        })
    }

    /// Advances the virtual peripheral clock deterministically and emits all resulting BLE frames.
    pub fn advance_clock_ms(&self, delta_ms: u64) -> Value {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let bounded = delta_ms.min(600_000);
        guard.virtual_clock_offset_ms = guard.virtual_clock_offset_ms.saturating_add(bounded);
        guard.tick_peripherals(bounded);
        json!({
            "advanced_ms": bounded,
            "virtual_clock_offset_ms": guard.virtual_clock_offset_ms,
            "trainer": guard.trainer.status_json(),
            "heart_rate": guard.hr.status_json(),
        })
    }

    /// Adjusts simulated rider pedaling, cadence, baseline power, or heart rate.
    pub fn set_rider(&self, params: &Value) -> Result<Value, BleError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(enabled) = params
            .get("is_pedaling")
            .or_else(|| params.get("isPedaling"))
            .and_then(Value::as_bool)
        {
            let _ = guard
                .trainer
                .engine
                .apply_command(SimCommand::SetPedaling { enabled });
        }
        if let Some(rpm) = params
            .get("cadence_rpm")
            .or_else(|| params.get("cadenceRpm"))
            .and_then(Value::as_f64)
        {
            if !rpm.is_finite() || !(0.0..=200.0).contains(&rpm) {
                return Err(BleError::GattFailed {
                    message: format!("invalid cadence_rpm: {rpm}"),
                });
            }
            let _ = guard
                .trainer
                .engine
                .apply_command(SimCommand::SetCadence { rpm });
        }
        if let Some(watts) = params
            .get("base_power_watts")
            .or_else(|| params.get("basePowerWatts"))
            .and_then(Value::as_f64)
        {
            if !watts.is_finite() || !(0.0..=2000.0).contains(&watts) {
                return Err(BleError::GattFailed {
                    message: format!("invalid base_power_watts: {watts}"),
                });
            }
            let _ = guard
                .trainer
                .engine
                .apply_command(SimCommand::SetBasePower { watts });
        }
        if let Some(bpm_f) = params
            .get("heart_rate_bpm")
            .or_else(|| params.get("heartRateBpm"))
            .and_then(Value::as_f64)
        {
            if !bpm_f.is_finite() || !(30.0..=240.0).contains(&bpm_f) {
                return Err(BleError::GattFailed {
                    message: format!("invalid heart_rate_bpm: {bpm_f}"),
                });
            }
            let bpm = bpm_f.round() as u16;
            let _ = guard
                .hr
                .engine
                .apply_command(SimCommand::SetHeartRateManual { bpm });
            let _ = guard
                .trainer
                .engine
                .apply_command(SimCommand::SetHeartRateManual { bpm });
        }
        Ok(json!({
            "ok": true,
            "trainer": guard.trainer.status_json(),
            "heart_rate": guard.hr.status_json(),
        }))
    }

    /// Applies controlled fault injection (disconnect, timeout, opcode rejections, Guard #4,
    /// zombie silent, response delay, release failure, stale late frame, or clear).
    pub fn inject_fault(&self, params: &Value) -> Result<Value, BleError> {
        let target = params
            .get("device")
            .and_then(Value::as_str)
            .unwrap_or("trainer")
            .trim()
            .to_ascii_lowercase();
        let apply_trainer = matches!(target.as_str(), "trainer" | "all");
        let apply_hr = matches!(target.as_str(), "heart_rate" | "hr" | "all");
        if !apply_trainer && !apply_hr {
            return Err(BleError::GattFailed {
                message: format!("unsupported rigsim fault device target: {target}"),
            });
        }

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mono_ms = guard.now_mono_ms();

        if params
            .get("clear_faults")
            .or_else(|| params.get("clearFaults"))
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            if apply_trainer {
                guard.trainer.block_connect = false;
                guard.trainer.release_fail = false;
                let _ = guard.trainer.engine.apply_command(SimCommand::ClearFaults);
            }
            if apply_hr {
                guard.hr.block_connect = false;
                guard.hr.release_fail = false;
                let _ = guard.hr.engine.apply_command(SimCommand::ClearFaults);
            }
        }

        if let Some(block) = params
            .get("block_connect")
            .or_else(|| params.get("blockConnect"))
            .and_then(Value::as_bool)
        {
            if apply_trainer {
                guard.trainer.block_connect = block;
            }
            if apply_hr {
                guard.hr.block_connect = block;
            }
        }

        if let Some(enabled) = params.get("timeout").and_then(Value::as_bool) {
            if apply_trainer {
                let _ = guard
                    .trainer
                    .engine
                    .apply_command(SimCommand::SetFaultTimeout { enabled });
            }
        }

        if let Some(enabled) = params
            .get("guard4_notify_only")
            .or_else(|| params.get("guard4NotifyOnly"))
            .and_then(Value::as_bool)
        {
            if apply_trainer {
                let _ = guard
                    .trainer
                    .engine
                    .apply_command(SimCommand::SetFaultGuard4 { enabled });
            }
        }

        if let Some(enabled) = params
            .get("zombie_silent")
            .or_else(|| params.get("zombieSilent"))
            .and_then(Value::as_bool)
        {
            if apply_trainer {
                let _ = guard
                    .trainer
                    .engine
                    .apply_command(SimCommand::SetFaultZombie { enabled });
            }
            if apply_hr {
                let _ = guard
                    .hr
                    .engine
                    .apply_command(SimCommand::SetFaultZombie { enabled });
            }
        }

        if let Some(delay_ms) = params
            .get("response_delay_ms")
            .or_else(|| params.get("responseDelayMs"))
            .and_then(Value::as_u64)
        {
            let delay_u32 = delay_ms.min(u64::from(u32::MAX)) as u32;
            if apply_trainer {
                let _ = guard
                    .trainer
                    .engine
                    .apply_command(SimCommand::SetFaultResponseDelayMs {
                        delay_ms: delay_u32,
                    });
            }
        }

        if let Some(release_fail) = params
            .get("release_fail")
            .or_else(|| params.get("releaseFail"))
            .and_then(Value::as_bool)
        {
            if apply_trainer {
                guard.trainer.release_fail = release_fail;
                let code = if release_fail { Some(0x04) } else { None };
                for opcode in [0x01u8, 0x05u8, 0x08u8, 0x11u8] {
                    let _ = guard
                        .trainer
                        .engine
                        .apply_command(SimCommand::SetFaultOpcodeOverride {
                            opcode,
                            result_code: code,
                        });
                }
            }
        }

        if let Some(map) = params
            .get("opcode_overrides")
            .or_else(|| params.get("opcodeOverrides"))
            .and_then(Value::as_object)
        {
            if apply_trainer {
                for (raw_op, raw_res) in map {
                    let op = parse_u8_key(raw_op).ok_or_else(|| BleError::GattFailed {
                        message: format!("invalid opcode key: {raw_op}"),
                    })?;
                    let res_code = if raw_res.is_null() {
                        None
                    } else {
                        let n = raw_res.as_u64().ok_or_else(|| BleError::GattFailed {
                            message: format!("invalid opcode override result for {raw_op}"),
                        })?;
                        if n > 255 {
                            return Err(BleError::GattFailed {
                                message: format!("opcode result out of u8 range: {n}"),
                            });
                        }
                        Some(n as u8)
                    };
                    let _ = guard
                        .trainer
                        .engine
                        .apply_command(SimCommand::SetFaultOpcodeOverride {
                            opcode: op,
                            result_code: res_code,
                        });
                }
            }
        }

        if params
            .get("disconnect")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            if apply_trainer && guard.trainer.connected {
                guard.trainer.engine.on_central_disconnected(CENTRAL_ID);
                guard.trainer.connected = false;
                let _ = guard.event_tx.try_send(TransportEvent::Disconnected {
                    device_id: guard.trainer.device_id.clone(),
                    reason: "rigsim_fault_disconnect".to_string(),
                });
            }
            if apply_hr && guard.hr.connected {
                guard.hr.engine.on_central_disconnected(CENTRAL_ID);
                guard.hr.connected = false;
                let _ = guard.event_tx.try_send(TransportEvent::Disconnected {
                    device_id: guard.hr.device_id.clone(),
                    reason: "rigsim_fault_disconnect".to_string(),
                });
            }
        }

        if let Some(stale) = params
            .get("stale_frame")
            .or_else(|| params.get("staleFrame"))
            .and_then(Value::as_object)
        {
            if apply_trainer {
                let power = stale
                    .get("power_watts")
                    .or_else(|| stale.get("powerWatts"))
                    .and_then(Value::as_i64)
                    .unwrap_or(999)
                    .clamp(i64::from(i16::MIN), i64::from(i16::MAX)) as i16;
                let cadence = stale
                    .get("cadence_rpm")
                    .or_else(|| stale.get("cadenceRpm"))
                    .and_then(Value::as_f64)
                    .unwrap_or(120.0);
                let payload = encode_indoor_bike_data(45.0, cadence, 0, power).to_vec();
                let _ = guard
                    .event_tx
                    .try_send(TransportEvent::CharacteristicValue {
                        device_id: guard.trainer.device_id.clone(),
                        characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                        payload,
                        received_mono_ms: mono_ms,
                    });
            }
            if apply_hr {
                let bpm = stale
                    .get("heart_rate_bpm")
                    .or_else(|| stale.get("heartRateBpm"))
                    .and_then(Value::as_u64)
                    .unwrap_or(199)
                    .clamp(30, 240) as u16;
                let payload = encode_heart_rate_measurement(bpm, false, false, false, &[]);
                let _ = guard
                    .event_tx
                    .try_send(TransportEvent::CharacteristicValue {
                        device_id: guard.hr.device_id.clone(),
                        characteristic_uuid: uuids::HR_MEASUREMENT.to_string(),
                        payload,
                        received_mono_ms: mono_ms,
                    });
            }
        }

        Ok(json!({
            "ok": true,
            "device": target,
            "trainer": guard.trainer.status_json(),
            "heart_rate": guard.hr.status_json(),
        }))
    }
}

fn parse_u8_key(raw: &str) -> Option<u8> {
    let trimmed = raw.trim();
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        u8::from_str_radix(hex, 16).ok()
    } else {
        trimmed.parse::<u8>().ok()
    }
}

impl BleTransport for RigSimBleTransport {
    fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
        Box::pin(async { Ok(BleAdapterState::PoweredOn) })
    }

    fn start_scan(
        &self,
        service_uuids: Vec<String>,
        _timeout_ms: u64,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.scanning = true;
            let mut discovered = Vec::new();
            if guard.trainer.matches_service_filter(&service_uuids) {
                discovered.push(guard.trainer.ble_device_info());
            }
            if guard.hr.matches_service_filter(&service_uuids) {
                discovered.push(guard.hr.ble_device_info());
            }
            for info in discovered {
                let _ = guard.event_tx.try_send(TransportEvent::DeviceDiscovered(info));
            }
            Ok(())
        })
    }

    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.scanning = false;
            Ok(())
        })
    }

    fn retrieve_connected(
        &self,
        service_uuids: Vec<String>,
    ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
        Box::pin(async move {
            let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = Vec::new();
            if guard.trainer.connected && guard.trainer.matches_service_filter(&service_uuids) {
                out.push(guard.trainer.ble_device_info());
            }
            if guard.hr.connected && guard.hr.matches_service_filter(&service_uuids) {
                out.push(guard.hr.ble_device_info());
            }
            Ok(out)
        })
    }

    fn connect(
        &self,
        device_id: &str,
        _timeout_ms: u64,
    ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
        let id = device_id.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let slot = guard
                .slot_mut(&id)
                .ok_or_else(|| BleError::DeviceNotFound { device_id: id.clone() })?;
            if slot.block_connect {
                return Err(BleError::GattFailed {
                    message: format!("rigsim connect blocked by fault injection for {id}"),
                });
            }
            slot.connected = true;
            slot.connection_generation = slot.connection_generation.saturating_add(1);
            Ok(slot.discovered_characteristics())
        })
    }

    fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let id = device_id.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let was_connected = {
                let Some(slot) = guard.slot_mut(&id) else {
                    return Ok(());
                };
                let prev = slot.connected;
                slot.engine.on_central_disconnected(CENTRAL_ID);
                slot.connected = false;
                prev
            };
            if was_connected {
                let _ = guard.event_tx.try_send(TransportEvent::Disconnected {
                    device_id: id,
                    reason: "disconnected".to_string(),
                });
            }
            Ok(())
        })
    }

    fn read_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
    ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
        let id = device_id.to_string();
        let uuid = char_uuid.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let slot = guard
                .slot_mut(&id)
                .ok_or_else(|| BleError::DeviceNotFound { device_id: id.clone() })?;
            if !slot.connected {
                return Err(BleError::GattFailed {
                    message: format!("rigsim device {id} is not connected"),
                });
            }
            match slot.engine.on_read_request(&uuid) {
                ReadOutcome::Value { data } => Ok(data),
                ReadOutcome::AttError { code, reason } => Err(BleError::GattFailed {
                    message: format!("ATT error 0x{code:02x}: {reason}"),
                }),
            }
        })
    }

    fn write_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
        data: Vec<u8>,
        _mode: GattWriteMode,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        let id = device_id.to_string();
        let uuid = char_uuid.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mono_ms = guard.now_mono_ms();
            let effects = {
                let slot = guard
                    .slot_mut(&id)
                    .ok_or_else(|| BleError::DeviceNotFound { device_id: id.clone() })?;
                if !slot.connected {
                    return Err(BleError::GattFailed {
                        message: format!("rigsim device {id} is not connected"),
                    });
                }
                if !slot.has_characteristic(&uuid) {
                    return Err(BleError::GattFailed {
                        message: format!("characteristic {uuid} not found on {id}"),
                    });
                }
                slot.engine.on_write_request(CENTRAL_ID, &uuid, &data)
            };
            guard.emit_effects(&id, effects, mono_ms);
            Ok(())
        })
    }

    fn subscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let id = device_id.to_string();
        let uuid = char_uuid.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let slot = guard
                .slot_mut(&id)
                .ok_or_else(|| BleError::DeviceNotFound { device_id: id.clone() })?;
            if !slot.connected {
                return Err(BleError::GattFailed {
                    message: format!("rigsim device {id} is not connected"),
                });
            }
            let short = rigsim_core::uuids::short_uuid(&uuid);
            let char_info = slot
                .discovered_characteristics()
                .into_iter()
                .find(|c| {
                    c.characteristic_uuid.eq_ignore_ascii_case(&uuid)
                        || rigsim_core::uuids::short_uuid(&c.characteristic_uuid)
                            .eq_ignore_ascii_case(&short)
                })
                .ok_or_else(|| BleError::GattFailed {
                    message: format!("characteristic {uuid} not found on {id}"),
                })?;
            // Guard #4 parity with BtleplugBackend: validate Indicate/Notify properties before subscribing!
            validate_characteristic_subscribe_properties(&char_info.characteristic_uuid, char_info.properties)?;
            slot.engine.on_subscription_changed(CENTRAL_ID, &uuid, true);
            Ok(())
        })
    }

    fn unsubscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let id = device_id.to_string();
        let uuid = char_uuid.to_string();
        Box::pin(async move {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(slot) = guard.slot_mut(&id) else {
                return Ok(());
            };
            slot.engine.on_subscription_changed(CENTRAL_ID, &uuid, false);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cyclekit_core::protocols::ftms::{
        FTMS_CONTROL_POINT_UUID, FTMS_INDOOR_BIKE_DATA_UUID, FtmsControlOpCode,
        FtmsControlResultCode, encode_request_control, encode_set_target_power,
        parse_control_point_response, parse_indoor_bike_data,
    };
    use cyclekit_core::protocols::hr::{HR_MEASUREMENT_UUID, parse_heart_rate_measurement};

    #[tokio::test]
    async fn rigsim_transport_discovers_connects_controls_and_streams_real_gatt_frames() {
        let (transport, mut rx) = RigSimBleTransport::new(RigSimTransportOptions {
            tick_interval_ms: 1_000,
            ..Default::default()
        });

        assert_eq!(
            transport.adapter_state().await.unwrap(),
            BleAdapterState::PoweredOn
        );

        transport.start_scan(vec![], 1_000).await.unwrap();
        let mut ids = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let TransportEvent::DeviceDiscovered(info) = ev {
                ids.push(info.id);
            }
        }
        assert!(ids.contains(&RIGSIM_TRAINER_DEVICE_ID.to_string()));
        assert!(ids.contains(&RIGSIM_HR_DEVICE_ID.to_string()));

        // Connect trainer & verify FTMS Control Point Indicate property (Guard #4).
        let chars = transport
            .connect(RIGSIM_TRAINER_DEVICE_ID, 1_000)
            .await
            .unwrap();
        let cp = chars
            .iter()
            .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID))
            .expect("FTMS control point characteristic");
        assert!(cp.properties.indicate);
        assert!(cp.properties.write);

        // Subscribe and send real FTMS Request Control + Set Target Power (240W).
        transport
            .subscribe(RIGSIM_TRAINER_DEVICE_ID, FTMS_CONTROL_POINT_UUID)
            .await
            .unwrap();
        transport
            .subscribe(RIGSIM_TRAINER_DEVICE_ID, FTMS_INDOOR_BIKE_DATA_UUID)
            .await
            .unwrap();
        transport
            .write_characteristic(
                RIGSIM_TRAINER_DEVICE_ID,
                FTMS_CONTROL_POINT_UUID,
                encode_request_control(),
                GattWriteMode::WithResponse,
            )
            .await
            .unwrap();
        transport
            .write_characteristic(
                RIGSIM_TRAINER_DEVICE_ID,
                FTMS_CONTROL_POINT_UUID,
                encode_set_target_power(240),
                GattWriteMode::WithResponse,
            )
            .await
            .unwrap();

        let mut acks = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let TransportEvent::CharacteristicValue {
                characteristic_uuid,
                payload,
                ..
            } = ev
                && characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID)
            {
                acks.push(parse_control_point_response(&payload).unwrap());
            }
        }
        assert_eq!(acks.len(), 2);
        assert_eq!(acks[0].request_opcode, Some(FtmsControlOpCode::RequestControl));
        assert_eq!(acks[0].result_code, FtmsControlResultCode::Success);
        assert_eq!(acks[1].request_opcode, Some(FtmsControlOpCode::SetTargetPower));
        assert_eq!(acks[1].result_code, FtmsControlResultCode::Success);

        // Connect HR, advance virtual clock, verify real 0x2AD2 + 0x2A37 frames arrive.
        let _ = transport
            .connect(RIGSIM_HR_DEVICE_ID, 1_000)
            .await
            .unwrap();
        transport
            .subscribe(RIGSIM_HR_DEVICE_ID, HR_MEASUREMENT_UUID)
            .await
            .unwrap();

        let _ = transport.advance_clock_ms(2_000);
        let mut last_power = None;
        let mut last_hr = None;
        while let Ok(ev) = rx.try_recv() {
            if let TransportEvent::CharacteristicValue {
                characteristic_uuid,
                payload,
                ..
            } = ev
            {
                if characteristic_uuid.eq_ignore_ascii_case(FTMS_INDOOR_BIKE_DATA_UUID) {
                    let ibd = parse_indoor_bike_data(&payload).unwrap();
                    last_power = ibd.instant_power;
                } else if characteristic_uuid.eq_ignore_ascii_case(HR_MEASUREMENT_UUID) {
                    let hr = parse_heart_rate_measurement(&payload).unwrap();
                    last_hr = Some(hr.bpm);
                }
            }
        }
        assert!(
            last_power.unwrap_or(0) >= 225,
            "expected ERG power to converge toward 240W, got {last_power:?}"
        );
        assert_eq!(last_hr, Some(132));

        // Guard #4 fault injection strips Indicate on next connect.
        let _ = transport
            .inject_fault(&json!({ "device": "trainer", "guard4_notify_only": true }))
            .unwrap();
        transport
            .disconnect(RIGSIM_TRAINER_DEVICE_ID)
            .await
            .unwrap();
        let chars_bad = transport
            .connect(RIGSIM_TRAINER_DEVICE_ID, 1_000)
            .await
            .unwrap();
        let cp_bad = chars_bad
            .iter()
            .find(|c| c.characteristic_uuid.eq_ignore_ascii_case(FTMS_CONTROL_POINT_UUID))
            .unwrap();
        assert!(!cp_bad.properties.indicate);

        transport.stop();
    }
}
