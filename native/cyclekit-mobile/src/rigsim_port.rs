//! Zero-Tokio, zero-OS-dependency in-process [`MobileBleIoPort`] backed by the real
//! Sans-I/O `tools/rigsim/core::PeripheralEngine`.
//!
//! Activated exclusively when `CycleKitMobileSession::start` / `start_with_limits` receives
//! top-level `"adapter": "rigsim"` in `config_json`, without modifying any UniFFI FFI
//! signature. Completely ignores any external sentinel `MobileBleIoPort` (0 OS BLE calls).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use cyclekit_core::domain::{DeviceKind, DeviceProtocol, DiscoveredDevice};
use rigsim_core::protocols::ftms::encode_indoor_bike_data;
use rigsim_core::protocols::hr::encode_heart_rate_measurement;
use rigsim_core::{
    DeviceRole, EngineConfig, PeripheralEffect, PeripheralEngine, ReadOutcome, SimCommand,
    SimProfile,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::ble_orchestrator::{BleOrchestratorInput, GattInboundEvent};
use crate::uniffi_api::{MobileBleIoError, MobileBleIoPort, MobileDiscoveredCharacteristic};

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

const FTMS_SERVICE_UUID: &str = "00001826-0000-1000-8000-00805f9b34fb";
const HR_SERVICE_UUID: &str = "0000180d-0000-1000-8000-00805f9b34fb";
const FTMS_INDOOR_BIKE_DATA_UUID: &str = "00002ad2-0000-1000-8000-00805f9b34fb";
const HR_MEASUREMENT_UUID: &str = "00002a37-0000-1000-8000-00805f9b34fb";

const CENTRAL_ID: &str = "inproc-mobile-central-01";
const TICK_STEP_CAP_MS: u32 = 250;

/// Returns `true` if `device_id` belongs to the reserved `rigsim:` virtual namespace.
pub fn is_rigsim_device_id(device_id: &str) -> bool {
    device_id
        .trim()
        .to_ascii_lowercase()
        .starts_with(RIGSIM_ID_PREFIX)
}

/// Optional deterministic configuration accepted under top-level `"rigsim"` in `config_json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RigSimMobileOptions {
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

impl Default for RigSimMobileOptions {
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

struct MobilePeripheralSlot {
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

impl MobilePeripheralSlot {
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

    fn discovered_device(&self) -> DiscoveredDevice {
        DiscoveredDevice {
            id: self.device_id.clone(),
            kind: self.kind,
            label: self.label.clone(),
            protocol: Some(self.protocol),
        }
    }

    fn discovered_characteristics(&self) -> Vec<MobileDiscoveredCharacteristic> {
        let spec = self.engine.gatt_spec();
        let mut out = Vec::new();
        for svc in spec.services {
            for ch in svc.characteristics {
                out.push(MobileDiscoveredCharacteristic {
                    service_uuid: svc.uuid.clone(),
                    characteristic_uuid: ch.uuid,
                    can_read: ch.properties.read,
                    can_write: ch.properties.write,
                    can_write_without_response: ch.properties.write_without_response,
                    can_notify: ch.properties.notify,
                    can_indicate: ch.properties.indicate,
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

struct RigSimMobileState {
    seed: u64,
    clock_scale: f64,
    tick_interval_ms: u64,
    virtual_clock_offset_ms: u64,
    scanning: bool,
    trainer: MobilePeripheralSlot,
    hr: MobilePeripheralSlot,
    ble_tx: Option<mpsc::Sender<BleOrchestratorInput>>,
}

impl RigSimMobileState {
    fn slot_mut(&mut self, device_id: &str) -> Option<&mut MobilePeripheralSlot> {
        if self.trainer.device_id == device_id {
            Some(&mut self.trainer)
        } else if self.hr.device_id == device_id {
            Some(&mut self.hr)
        } else {
            None
        }
    }

    fn send_gatt(&self, ev: GattInboundEvent) {
        if let Some(ref tx) = self.ble_tx {
            let _ = tx.send(BleOrchestratorInput::Gatt(ev));
        }
    }

    fn emit_effects(&self, device_id: &str, effects: Vec<PeripheralEffect>) {
        for effect in effects {
            match effect {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid, payload, ..
                } => {
                    self.send_gatt(GattInboundEvent::CharacteristicChanged {
                        device_id: device_id.to_string(),
                        characteristic_uuid: char_uuid,
                        value: payload,
                    });
                }
                PeripheralEffect::DisconnectAll { .. } => {
                    self.send_gatt(GattInboundEvent::Disconnected {
                        device_id: device_id.to_string(),
                        status_code: 8,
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
            if self.trainer.connected {
                let id = self.trainer.device_id.clone();
                let effects = self.trainer.engine.on_tick(step);
                self.emit_effects(&id, effects);
            }
            if self.hr.connected {
                let id = self.hr.device_id.clone();
                let effects = self.hr.engine.on_tick(step);
                self.emit_effects(&id, effects);
            }
        }
    }
}

/// Pure-Rust in-process [`MobileBleIoPort`] driving real `tools/rigsim/core` peripherals.
pub struct RigSimMobileBleIoPort {
    state: Arc<Mutex<RigSimMobileState>>,
    stopped: Arc<AtomicBool>,
    stop_tx: Mutex<Option<mpsc::Sender<()>>>,
    ticker_handle: Mutex<Option<JoinHandle<()>>>,
}

impl RigSimMobileBleIoPort {
    pub fn new(options: RigSimMobileOptions) -> Self {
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

        let state = Arc::new(Mutex::new(RigSimMobileState {
            seed: options.seed,
            clock_scale,
            tick_interval_ms,
            virtual_clock_offset_ms: 0,
            scanning: false,
            trainer: MobilePeripheralSlot {
                device_id: RIGSIM_TRAINER_DEVICE_ID.to_string(),
                label: RIGSIM_TRAINER_LABEL.to_string(),
                kind: DeviceKind::Trainer,
                protocol: DeviceProtocol::Ftms,
                primary_service_uuid: FTMS_SERVICE_UUID.to_string(),
                primary_service_short: "1826".to_string(),
                engine: trainer_engine,
                connected: false,
                connection_generation: 0,
                block_connect: false,
                release_fail: false,
            },
            hr: MobilePeripheralSlot {
                device_id: RIGSIM_HR_DEVICE_ID.to_string(),
                label: RIGSIM_HR_LABEL.to_string(),
                kind: DeviceKind::HeartRate,
                protocol: DeviceProtocol::HeartRate,
                primary_service_uuid: HR_SERVICE_UUID.to_string(),
                primary_service_short: "180d".to_string(),
                engine: hr_engine,
                connected: false,
                connection_generation: 0,
                block_connect: false,
                release_fail: false,
            },
            ble_tx: None,
        }));

        Self {
            state,
            stopped: Arc::new(AtomicBool::new(false)),
            stop_tx: Mutex::new(None),
            ticker_handle: Mutex::new(None),
        }
    }

    pub fn attach_ble_tx(&self, ble_tx: mpsc::Sender<BleOrchestratorInput>) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.ble_tx = Some(ble_tx);
    }

    pub fn start_ticker_thread(&self) {
        let mut handle_guard = self.ticker_handle.lock().unwrap_or_else(|e| e.into_inner());
        if handle_guard.is_some() {
            return;
        }
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        *self.stop_tx.lock().unwrap_or_else(|e| e.into_inner()) = Some(stop_tx);
        let state_bg = Arc::clone(&self.state);
        let stopped_bg = Arc::clone(&self.stopped);
        let tick_ms = {
            let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.tick_interval_ms
        };
        if let Ok(handle) = thread::Builder::new()
            .name("cyclekit-mobile-rigsim".to_string())
            .spawn(move || {
                let wait = Duration::from_millis(tick_ms);
                loop {
                    match stop_rx.recv_timeout(wait) {
                        Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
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
            })
        {
            *handle_guard = Some(handle);
        }
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        if let Some(tx) = self.stop_tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self
            .ticker_handle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }
    }

    pub fn discovered_devices(&self) -> Vec<DiscoveredDevice> {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        vec![
            guard.trainer.discovered_device(),
            guard.hr.discovered_device(),
        ]
    }

    pub fn status_json(&self) -> Value {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        json!({
            "adapter": "rigsim",
            "seed": guard.seed,
            "clock_scale": guard.clock_scale,
            "virtual_clock_offset_ms": guard.virtual_clock_offset_ms,
            "scanning": guard.scanning,
            "devices": [
                guard.trainer.discovered_device(),
                guard.hr.discovered_device(),
            ],
            "trainer": guard.trainer.status_json(),
            "heart_rate": guard.hr.status_json(),
        })
    }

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

    pub fn set_rider(&self, params: &Value) -> Result<Value, String> {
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
                return Err(format!("invalid cadence_rpm: {rpm}"));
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
                return Err(format!("invalid base_power_watts: {watts}"));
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
                return Err(format!("invalid heart_rate_bpm: {bpm_f}"));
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

    pub fn inject_fault(&self, params: &Value) -> Result<Value, String> {
        let target = params
            .get("device")
            .and_then(Value::as_str)
            .unwrap_or("trainer")
            .trim()
            .to_ascii_lowercase();
        let apply_trainer = matches!(target.as_str(), "trainer" | "all");
        let apply_hr = matches!(target.as_str(), "heart_rate" | "hr" | "all");
        if !apply_trainer && !apply_hr {
            return Err(format!("unsupported rigsim fault device target: {target}"));
        }

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());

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
                    let op = parse_u8_key(raw_op)
                        .ok_or_else(|| format!("invalid opcode key: {raw_op}"))?;
                    let res_code = if raw_res.is_null() {
                        None
                    } else {
                        let n = raw_res
                            .as_u64()
                            .ok_or_else(|| format!("invalid opcode result for {raw_op}"))?;
                        if n > 255 {
                            return Err(format!("opcode result out of u8 range: {n}"));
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
                let id = guard.trainer.device_id.clone();
                guard.send_gatt(GattInboundEvent::Disconnected {
                    device_id: id,
                    status_code: 8,
                });
            }
            if apply_hr && guard.hr.connected {
                guard.hr.engine.on_central_disconnected(CENTRAL_ID);
                guard.hr.connected = false;
                let id = guard.hr.device_id.clone();
                guard.send_gatt(GattInboundEvent::Disconnected {
                    device_id: id,
                    status_code: 8,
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
                let id = guard.trainer.device_id.clone();
                guard.send_gatt(GattInboundEvent::CharacteristicChanged {
                    device_id: id,
                    characteristic_uuid: FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
                    value: payload,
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
                let id = guard.hr.device_id.clone();
                guard.send_gatt(GattInboundEvent::CharacteristicChanged {
                    device_id: id,
                    characteristic_uuid: HR_MEASUREMENT_UUID.to_string(),
                    value: payload,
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

impl Drop for RigSimMobileBleIoPort {
    fn drop(&mut self) {
        self.stop();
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

impl MobileBleIoPort for RigSimMobileBleIoPort {
    fn start_scan(&self, service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.scanning = true;
        let mut results = Vec::new();
        if guard.trainer.matches_service_filter(&service_uuids) {
            results.push((
                guard.trainer.device_id.clone(),
                guard.trainer.label.clone(),
                vec![guard.trainer.primary_service_uuid.clone()],
            ));
        }
        if guard.hr.matches_service_filter(&service_uuids) {
            results.push((
                guard.hr.device_id.clone(),
                guard.hr.label.clone(),
                vec![guard.hr.primary_service_uuid.clone()],
            ));
        }
        for (device_id, name, uuids) in results {
            guard.send_gatt(GattInboundEvent::ScanResult {
                device_id,
                name: Some(name),
                rssi: -45,
                service_uuids: uuids,
            });
        }
        Ok(())
    }

    fn stop_scan(&self) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.scanning = false;
        Ok(())
    }

    fn connect(&self, device_id: String) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let slot = guard
            .slot_mut(&device_id)
            .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                device_id: device_id.clone(),
            })?;
        if slot.block_connect {
            return Err(MobileBleIoError::GattFailed {
                status_code: 133,
                detail: format!("rigsim connect blocked by fault injection for {device_id}"),
            });
        }
        slot.connected = true;
        slot.connection_generation = slot.connection_generation.saturating_add(1);
        guard.send_gatt(GattInboundEvent::Connected { device_id });
        Ok(())
    }

    fn request_mtu(&self, device_id: String, mtu: u32) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let slot = guard
            .slot_mut(&device_id)
            .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                device_id: device_id.clone(),
            })?;
        if !slot.connected {
            return Err(MobileBleIoError::GattFailed {
                status_code: 133,
                detail: format!("rigsim device {device_id} is not connected"),
            });
        }
        guard.send_gatt(GattInboundEvent::MtuChanged {
            device_id,
            mtu: mtu.min(247),
            ok: true,
        });
        Ok(())
    }

    fn discover_services(&self, device_id: String) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let chars = {
            let slot = guard
                .slot_mut(&device_id)
                .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                    device_id: device_id.clone(),
                })?;
            if !slot.connected {
                return Err(MobileBleIoError::GattFailed {
                    status_code: 133,
                    detail: format!("rigsim device {device_id} is not connected"),
                });
            }
            slot.discovered_characteristics()
        };
        guard.send_gatt(GattInboundEvent::ServicesDiscovered {
            device_id,
            characteristics: chars,
        });
        Ok(())
    }

    fn read_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let outcome = {
            let slot = guard
                .slot_mut(&device_id)
                .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                    device_id: device_id.clone(),
                })?;
            if !slot.connected {
                return Err(MobileBleIoError::GattFailed {
                    status_code: 133,
                    detail: format!("rigsim device {device_id} is not connected"),
                });
            }
            slot.engine.on_read_request(&characteristic_uuid)
        };
        match outcome {
            ReadOutcome::Value { data } => {
                guard.send_gatt(GattInboundEvent::CharacteristicRead {
                    device_id,
                    characteristic_uuid,
                    value: data,
                    ok: true,
                    error: None,
                });
            }
            ReadOutcome::AttError { code, reason } => {
                guard.send_gatt(GattInboundEvent::CharacteristicRead {
                    device_id,
                    characteristic_uuid,
                    value: Vec::new(),
                    ok: false,
                    error: Some(format!("ATT 0x{code:02x}: {reason}")),
                });
            }
        }
        Ok(())
    }

    fn write_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
        payload: Vec<u8>,
        _with_response: bool,
    ) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let effects = {
            let slot = guard
                .slot_mut(&device_id)
                .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                    device_id: device_id.clone(),
                })?;
            if !slot.connected {
                return Err(MobileBleIoError::GattFailed {
                    status_code: 133,
                    detail: format!("rigsim device {device_id} is not connected"),
                });
            }
            if !slot.has_characteristic(&characteristic_uuid) {
                return Err(MobileBleIoError::GattFailed {
                    status_code: 10,
                    detail: format!("characteristic {characteristic_uuid} not found on {device_id}"),
                });
            }
            slot.engine
                .on_write_request(CENTRAL_ID, &characteristic_uuid, &payload)
        };
        guard.send_gatt(GattInboundEvent::CharacteristicWrite {
            device_id: device_id.clone(),
            characteristic_uuid,
            ok: true,
            error: None,
        });
        guard.emit_effects(&device_id, effects);
        Ok(())
    }

    fn subscribe_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
        _use_indication: bool,
    ) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let ok = {
            let slot = guard
                .slot_mut(&device_id)
                .ok_or_else(|| MobileBleIoError::DeviceNotFound {
                    device_id: device_id.clone(),
                })?;
            if !slot.connected {
                return Err(MobileBleIoError::GattFailed {
                    status_code: 133,
                    detail: format!("rigsim device {device_id} is not connected"),
                });
            }
            if slot.has_characteristic(&characteristic_uuid) {
                slot.engine
                    .on_subscription_changed(CENTRAL_ID, &characteristic_uuid, true);
                true
            } else {
                false
            }
        };
        guard.send_gatt(GattInboundEvent::SubscribeResult {
            device_id,
            characteristic_uuid: characteristic_uuid.clone(),
            ok,
            error: if ok {
                None
            } else {
                Some(format!("characteristic {characteristic_uuid} not found"))
            },
        });
        Ok(())
    }

    fn unsubscribe_characteristic(
        &self,
        device_id: String,
        characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = guard.slot_mut(&device_id) {
            slot.engine
                .on_subscription_changed(CENTRAL_ID, &characteristic_uuid, false);
        }
        Ok(())
    }

    fn disconnect(&self, device_id: String) -> Result<(), MobileBleIoError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let was_connected = {
            let Some(slot) = guard.slot_mut(&device_id) else {
                return Ok(());
            };
            let prev = slot.connected;
            slot.engine.on_central_disconnected(CENTRAL_ID);
            slot.connected = false;
            prev
        };
        if was_connected {
            guard.send_gatt(GattInboundEvent::Disconnected {
                device_id,
                status_code: 0,
            });
        }
        Ok(())
    }
}
