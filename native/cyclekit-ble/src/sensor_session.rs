//! Unified multi-sensor BLE subscription coordinator (`WP-M2-04`).
//!
//! Coordinates up to [`MAX_AUXILIARY_SENSORS`] (3) concurrent auxiliary sensor
//! subscriptions on the single `cyclekit-ble` central manager alongside an active
//! trainer without ever touching trainer control (`0x2AD9` / FE-C):
//! - **HR** (`0x180D` / `0x2A37`): Heart Rate Monitor (`DeviceKind::HeartRate`)
//! - **CPS** (`0x1818` / `0x2A63`): Independent Power Meter (`DeviceKind::PowerMeter`)
//! - **CSC** (`0x1816` / `0x2A5B`): Independent Cadence/Speed Sensor (`DeviceKind::CadenceSpeed`)
//!
//! Incoming GATT notifications are decoded via `cyclekit_core::protocols::{hr, cps, csc}`
//! into [`cyclekit_core::domain::Observation`] records tagged with canonical `DeviceKind::as_str()`
//! source names so [`cyclekit_core::telemetry::TelemetryStore`] enforces deterministic
//! priority arbitration (`power_meter` > `trainer`, `cadence_speed` > `power_meter` > `trainer`,
//! `heart_rate` > `trainer`) with smooth fallback when an auxiliary sensor disconnects.
//!
//! **Phase 2A / M2 Isolation Invariant**: CSC `raw_wheel_speed_mps` is surfaced only in
//! [`SensorSessionEvent::RawWheelSpeed`] and is NEVER fed into `TelemetryStore`'s virtual
//! speed or `TelemetryMetric::Speed`.

use std::collections::HashMap;

use cyclekit_core::domain::{DeviceKind, DeviceProtocol, Observation, TelemetryMetric};
use cyclekit_core::protocols::cps::{
    CPS_FEATURE_UUID, CPS_MEASUREMENT_UUID, CpsCadenceTracker, CpsCadenceTrackerConfig,
    CpsFeatures, PedalPowerBalanceReference, parse_cps_features, parse_cps_measurement,
};
use cyclekit_core::protocols::csc::{
    CSC_FEATURE_UUID, CSC_MEASUREMENT_UUID, CscFeatures, CscTracker, CscTrackerConfig,
    parse_csc_features, parse_csc_measurement,
};
use cyclekit_core::protocols::hr::{HR_MEASUREMENT_UUID, parse_heart_rate_measurement};
use cyclekit_core::telemetry::TelemetryStore;
use tracing::{debug, warn};

use crate::btleplug_backend::validate_characteristic_subscribe_properties;
use crate::transport::{BleError, BleTransport, GattCharacteristicInfo, TransportEvent};

/// Maximum concurrent auxiliary sensors managed alongside the trainer (HR + CPS + CSC).
pub const MAX_AUXILIARY_SENSORS: usize = 3;

/// Configuration for [`SensorSession`] protocol trackers.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SensorSessionConfig {
    pub cps_cadence: CpsCadenceTrackerConfig,
    pub csc: CscTrackerConfig,
}

/// Metadata for an actively connected and subscribed auxiliary sensor slot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectedSensorInfo {
    pub kind: DeviceKind,
    pub protocol: DeviceProtocol,
    pub device_id: String,
    pub measurement_char_uuid: String,
    pub connection_generation: u64,
    pub cps_features: Option<CpsFeatures>,
    pub csc_features: Option<CscFeatures>,
}

/// Events emitted by [`SensorSession`] in response to GATT notifications, disconnects, or coasting.
#[derive(Debug, Clone, PartialEq)]
pub enum SensorSessionEvent {
    /// Decoded telemetry observation ready for ingestion into [`TelemetryStore`].
    Observation {
        kind: DeviceKind,
        device_id: String,
        metric: TelemetryMetric,
        observation: Observation,
    },
    /// Strictly isolated raw wheel speed from a CSC sensor (`m/s`).
    ///
    /// NEVER feeds virtual kinematics speed or `TelemetryMetric::Speed`.
    RawWheelSpeed {
        kind: DeviceKind,
        device_id: String,
        raw_wheel_speed_mps: f64,
        received_mono_ms: u64,
    },
    /// Cumulative energy expended in kcal (converted from HRS `0x2A37` kJ via `/ 4.184`).
    CaloriesKcal {
        kind: DeviceKind,
        device_id: String,
        source: String,
        calories_kcal: f64,
        received_mono_ms: u64,
    },
    /// Raw R-R intervals in `1/1024 s` units from HRS `0x2A37` for FIT `HRV(78)` encoding.
    HrvRrIntervals1024 {
        kind: DeviceKind,
        device_id: String,
        source: String,
        rr_intervals_1024: Vec<u16>,
        received_mono_ms: u64,
    },
    /// Pedal power balance from CPS `0x2A63` (`left_pct` in `0..=100`, `known_ref = true` for Left reference).
    LeftRightBalance {
        kind: DeviceKind,
        device_id: String,
        source: String,
        left_pct: f64,
        known_ref: bool,
        received_mono_ms: u64,
    },
    /// Auxiliary sensor disconnected (explicitly or unexpectedly); callers should invalidate
    /// `source` in [`TelemetryStore`] so lower-priority sources (e.g. trainer) take over smoothly.
    SensorDisconnected {
        kind: DeviceKind,
        device_id: String,
        source: String,
        reason: String,
    },
    /// Malformed or truncated GATT notification payload rejected without crashing the session.
    MalformedPacket {
        kind: DeviceKind,
        device_id: String,
        characteristic_uuid: String,
        reason: String,
    },
}

impl SensorSessionEvent {
    /// Applies this event to a [`TelemetryStore`].
    ///
    /// - [`SensorSessionEvent::Observation`] is recorded with its canonical source name.
    /// - [`SensorSessionEvent::SensorDisconnected`] invalidates that source so lower-priority
    ///   sources (such as `trainer`) seamlessly take over without dropping continuity.
    /// - [`SensorSessionEvent::RawWheelSpeed`] is intentionally NOT written to `TelemetryStore`
    ///   to preserve strict virtual-speed isolation.
    pub fn apply_to_telemetry_store(&self, store: &mut TelemetryStore) {
        match self {
            Self::Observation {
                metric,
                observation,
                ..
            } => {
                if let (Some(value), Some(source), Some(mono_s)) = (
                    observation.value,
                    observation.source.as_deref(),
                    observation.received_monotonic,
                ) {
                    let _ = store.observe(
                        *metric,
                        value,
                        source,
                        mono_s,
                        observation.received_at.clone(),
                    );
                }
            }
            Self::CaloriesKcal {
                source,
                calories_kcal,
                received_mono_ms,
                ..
            } => {
                store.observe_calories_kcal(
                    *calories_kcal,
                    source,
                    None,
                    *received_mono_ms as f64 / 1000.0,
                    None,
                );
            }
            Self::HrvRrIntervals1024 {
                rr_intervals_1024, ..
            } => {
                store.push_hrv_rr_1024(rr_intervals_1024);
            }
            Self::LeftRightBalance {
                source,
                left_pct,
                known_ref,
                received_mono_ms,
                ..
            } => {
                store.observe_left_right_balance(
                    *left_pct,
                    *known_ref,
                    source,
                    None,
                    *received_mono_ms as f64 / 1000.0,
                    None,
                );
            }
            Self::SensorDisconnected { source, .. } => {
                store.invalidate_source(source);
            }
            Self::RawWheelSpeed { .. } | Self::MalformedPacket { .. } => {}
        }
    }
}

enum SensorTracker {
    HeartRate,
    Cps(CpsCadenceTracker),
    Csc {
        tracker: CscTracker,
        cadence_zero_emitted: bool,
        wheel_zero_emitted: bool,
    },
}

struct ActiveSensor {
    info: ConnectedSensorInfo,
    tracker: SensorTracker,
}

/// Unified multi-sensor BLE session coordinator managing concurrent HR, CPS, and CSC sensors
/// over [`BleTransport`].
pub struct SensorSession {
    config: SensorSessionConfig,
    slots: HashMap<DeviceKind, ActiveSensor>,
    next_generation: u64,
}

impl Default for SensorSession {
    fn default() -> Self {
        Self::new(SensorSessionConfig::default())
    }
}

impl SensorSession {
    pub fn new(config: SensorSessionConfig) -> Self {
        Self {
            config,
            slots: HashMap::with_capacity(MAX_AUXILIARY_SENSORS),
            next_generation: 1,
        }
    }

    /// Returns the number of currently active auxiliary sensors (`0..=3`).
    pub fn active_count(&self) -> usize {
        self.slots.len()
    }

    /// Returns metadata for an active sensor slot, if connected.
    pub fn connected_sensor(&self, kind: DeviceKind) -> Option<&ConnectedSensorInfo> {
        self.slots.get(&kind).map(|s| &s.info)
    }

    /// Returns metadata for all currently connected auxiliary sensors.
    pub fn connected_sensors(&self) -> Vec<ConnectedSensorInfo> {
        self.slots.values().map(|s| s.info.clone()).collect()
    }

    /// Returns `true` if `device_id` is currently managed by this auxiliary sensor session.
    pub fn manages_device(&self, device_id: &str) -> bool {
        self.slots.values().any(|s| s.info.device_id == device_id)
    }

    /// Connects and subscribes an auxiliary sensor (`HeartRate`, `PowerMeter`, or `CadenceSpeed`).
    ///
    /// Rejects `DeviceKind::Trainer` so trainer control remains strictly isolated.
    /// Validates characteristic `Notify`/`Indicate` properties before calling `subscribe()`.
    pub async fn connect_sensor(
        &mut self,
        transport: &dyn BleTransport,
        kind: DeviceKind,
        device_id: &str,
        timeout_ms: u64,
    ) -> Result<ConnectedSensorInfo, BleError> {
        let (protocol, measurement_uuid, optional_feature_uuid) = match kind {
            DeviceKind::HeartRate => (DeviceProtocol::HeartRate, HR_MEASUREMENT_UUID, None),
            DeviceKind::PowerMeter => (
                DeviceProtocol::Cps,
                CPS_MEASUREMENT_UUID,
                Some(CPS_FEATURE_UUID),
            ),
            DeviceKind::CadenceSpeed => (
                DeviceProtocol::Csc,
                CSC_MEASUREMENT_UUID,
                Some(CSC_FEATURE_UUID),
            ),
            DeviceKind::Trainer => {
                return Err(BleError::Unsupported {
                    message: "SensorSession manages auxiliary sensors only (HR/CPS/CSC); trainers are owned by TrainerControlSession".to_string(),
                });
            }
        };

        if self.slots.contains_key(&kind) {
            return Err(BleError::GattFailed {
                message: format!(
                    "auxiliary sensor slot '{}' is already connected; disconnect it before rebinding",
                    kind.as_str()
                ),
            });
        }
        if self.slots.len() >= MAX_AUXILIARY_SENSORS {
            return Err(BleError::GattFailed {
                message: format!(
                    "maximum auxiliary sensor limit ({MAX_AUXILIARY_SENSORS}) reached"
                ),
            });
        }

        let already_managed = self.manages_device(device_id);
        let characteristics = transport.connect(device_id, timeout_ms).await?;

        let Some(measurement_char) = find_characteristic(&characteristics, measurement_uuid) else {
            if !already_managed {
                let _ = transport.disconnect(device_id).await;
            }
            return Err(BleError::InvalidCharacteristicCapability {
                message: format!(
                    "device '{device_id}' ({}) is missing measurement characteristic {measurement_uuid}",
                    kind.as_str()
                ),
            });
        };

        if let Err(err) = validate_characteristic_subscribe_properties(
            measurement_uuid,
            measurement_char.properties,
        ) {
            if !already_managed {
                let _ = transport.disconnect(device_id).await;
            }
            return Err(err);
        }

        // Best-effort read of optional feature characteristic (0x2A65 / 0x2A5C) when readable.
        let mut cps_features = None;
        let mut csc_features = None;
        if let Some(feat_uuid) = optional_feature_uuid
            && let Some(feat_char) = find_characteristic(&characteristics, feat_uuid)
            && feat_char.properties.read
        {
            match transport.read_characteristic(device_id, feat_uuid).await {
                Ok(raw) => match kind {
                    DeviceKind::PowerMeter => match parse_cps_features(&raw) {
                        Ok(parsed) => cps_features = Some(parsed),
                        Err(err) => debug!(
                            device_id = %device_id,
                            error = %err,
                            "ignoring malformed optional CPS feature characteristic"
                        ),
                    },
                    DeviceKind::CadenceSpeed => match parse_csc_features(&raw) {
                        Ok(parsed) => csc_features = Some(parsed),
                        Err(err) => debug!(
                            device_id = %device_id,
                            error = %err,
                            "ignoring malformed optional CSC feature characteristic"
                        ),
                    },
                    _ => {}
                },
                Err(err) => debug!(
                    device_id = %device_id,
                    char_uuid = %feat_uuid,
                    error = %err,
                    "optional sensor feature read failed; continuing subscription"
                ),
            }
        }

        if let Err(err) = transport.subscribe(device_id, measurement_uuid).await {
            if !already_managed {
                let _ = transport.disconnect(device_id).await;
            }
            return Err(err);
        }

        let generation = self.next_generation;
        self.next_generation = self.next_generation.wrapping_add(1).max(1);

        let info = ConnectedSensorInfo {
            kind,
            protocol,
            device_id: device_id.to_string(),
            measurement_char_uuid: measurement_uuid.to_string(),
            connection_generation: generation,
            cps_features,
            csc_features,
        };

        let tracker = match kind {
            DeviceKind::HeartRate => SensorTracker::HeartRate,
            DeviceKind::PowerMeter => {
                SensorTracker::Cps(CpsCadenceTracker::with_config(self.config.cps_cadence))
            }
            DeviceKind::CadenceSpeed => SensorTracker::Csc {
                tracker: CscTracker::with_config(self.config.csc),
                cadence_zero_emitted: false,
                wheel_zero_emitted: false,
            },
            DeviceKind::Trainer => unreachable!(),
        };

        self.slots.insert(
            kind,
            ActiveSensor {
                info: info.clone(),
                tracker,
            },
        );
        Ok(info)
    }

    /// Synchronously installs an auxiliary sensor whose BLE connect + optional feature read +
    /// measurement characteristic subscribe ALREADY completed on a background task (e.g.
    /// off-tick-loop auto-reconnect). Performs ZERO BLE I/O and replaces any stale slot for `kind`.
    pub fn install_reconnected_sensor(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        cps_features: Option<CpsFeatures>,
        csc_features: Option<CscFeatures>,
    ) -> Result<ConnectedSensorInfo, BleError> {
        let (protocol, measurement_uuid) = match kind {
            DeviceKind::HeartRate => (DeviceProtocol::HeartRate, HR_MEASUREMENT_UUID),
            DeviceKind::PowerMeter => (DeviceProtocol::Cps, CPS_MEASUREMENT_UUID),
            DeviceKind::CadenceSpeed => (DeviceProtocol::Csc, CSC_MEASUREMENT_UUID),
            DeviceKind::Trainer => {
                return Err(BleError::Unsupported {
                    message: "SensorSession manages auxiliary sensors only (HR/CPS/CSC); trainers are owned by TrainerControlSession".to_string(),
                });
            }
        };

        let generation = self.next_generation;
        self.next_generation = self.next_generation.wrapping_add(1).max(1);

        let info = ConnectedSensorInfo {
            kind,
            protocol,
            device_id: device_id.to_string(),
            measurement_char_uuid: measurement_uuid.to_string(),
            connection_generation: generation,
            cps_features,
            csc_features,
        };

        let tracker = match kind {
            DeviceKind::HeartRate => SensorTracker::HeartRate,
            DeviceKind::PowerMeter => {
                SensorTracker::Cps(CpsCadenceTracker::with_config(self.config.cps_cadence))
            }
            DeviceKind::CadenceSpeed => SensorTracker::Csc {
                tracker: CscTracker::with_config(self.config.csc),
                cadence_zero_emitted: false,
                wheel_zero_emitted: false,
            },
            DeviceKind::Trainer => unreachable!(),
        };

        self.slots.insert(
            kind,
            ActiveSensor {
                info: info.clone(),
                tracker,
            },
        );
        Ok(info)
    }

    /// Gracefully unsubscribes and disconnects a single auxiliary sensor slot.
    ///
    /// Leaves all other connected auxiliary sensors (and any trainer) untouched.
    pub async fn disconnect_sensor(
        &mut self,
        transport: &dyn BleTransport,
        kind: DeviceKind,
    ) -> Result<Option<SensorSessionEvent>, BleError> {
        let Some(active) = self.slots.remove(&kind) else {
            return Ok(None);
        };

        if let Err(err) = transport
            .unsubscribe(&active.info.device_id, &active.info.measurement_char_uuid)
            .await
        {
            warn!(
                device_id = %active.info.device_id,
                char_uuid = %active.info.measurement_char_uuid,
                error = %err,
                "best-effort sensor unsubscribe failed prior to disconnect"
            );
        }

        // Only disconnect the underlying BLE peripheral if no other auxiliary slot shares the device_id.
        let still_shared = self
            .slots
            .values()
            .any(|s| s.info.device_id == active.info.device_id);
        let disconnect_res = if still_shared {
            Ok(())
        } else {
            transport.disconnect(&active.info.device_id).await
        };

        let event = SensorSessionEvent::SensorDisconnected {
            kind,
            device_id: active.info.device_id,
            source: kind.as_str().to_string(),
            reason: "explicit_disconnect".to_string(),
        };
        disconnect_res?;
        Ok(Some(event))
    }

    /// Gracefully disconnects every active auxiliary sensor slot.
    pub async fn disconnect_all(
        &mut self,
        transport: &dyn BleTransport,
    ) -> Vec<SensorSessionEvent> {
        let entries: Vec<(DeviceKind, String)> = self
            .slots
            .iter()
            .map(|(kind, active)| (*kind, active.info.device_id.clone()))
            .collect();
        let mut events = Vec::with_capacity(entries.len());
        for (kind, device_id) in entries {
            match self.disconnect_sensor(transport, kind).await {
                Ok(Some(ev)) => events.push(ev),
                Ok(None) => {}
                Err(err) => {
                    warn!(kind = kind.as_str(), error = %err, "sensor disconnect returned error");
                    // Slot was already removed; still emit SensorDisconnected so TelemetryStore
                    // invalidates this source and falls back cleanly.
                    events.push(SensorSessionEvent::SensorDisconnected {
                        kind,
                        device_id,
                        source: kind.as_str().to_string(),
                        reason: format!("explicit_disconnect_error: {err}"),
                    });
                }
            }
        }
        events
    }

    /// Translates an incoming [`TransportEvent`] into zero or more [`SensorSessionEvent`]s.
    ///
    /// Events belonging to unmanaged devices (e.g., the trainer) are ignored so auxiliary sensor
    /// decoding never interferes with trainer control.
    pub fn handle_transport_event(&mut self, event: &TransportEvent) -> Vec<SensorSessionEvent> {
        match event {
            TransportEvent::CharacteristicValue {
                device_id,
                characteristic_uuid,
                payload,
                received_mono_ms,
            } => self.handle_characteristic_value(
                device_id,
                characteristic_uuid,
                payload,
                *received_mono_ms,
            ),
            TransportEvent::Disconnected { device_id, reason } => {
                self.handle_unexpected_disconnect(device_id, reason)
            }
            TransportEvent::AdapterStateChanged(_) | TransportEvent::DeviceDiscovered(_) => {
                Vec::new()
            }
        }
    }

    /// Evaluates coast-to-zero decay for active CPS/CSC sensors when notifications stop arriving.
    pub fn poll_coasting(&mut self, now_mono_ms: u64) -> Vec<SensorSessionEvent> {
        let mono_seconds = now_mono_ms as f64 / 1000.0;
        let mut out = Vec::new();
        for active in self.slots.values_mut() {
            match &mut active.tracker {
                SensorTracker::HeartRate => {}
                SensorTracker::Cps(tracker) => {
                    let prev = tracker.last_cadence_rpm();
                    if let Some(rpm) = tracker.poll_coast_to_zero(now_mono_ms)
                        && rpm == 0.0
                        && prev != Some(0.0)
                    {
                        out.push(make_observation_event(
                            active.info.kind,
                            &active.info.device_id,
                            TelemetryMetric::Cadence,
                            0.0,
                            mono_seconds,
                        ));
                    }
                }
                SensorTracker::Csc {
                    tracker,
                    cadence_zero_emitted,
                    wheel_zero_emitted,
                } => {
                    let sample = tracker.poll_coast_to_zero(now_mono_ms);
                    if let Some(rpm) = sample.cadence_rpm
                        && rpm == 0.0
                        && !*cadence_zero_emitted
                    {
                        *cadence_zero_emitted = true;
                        out.push(make_observation_event(
                            active.info.kind,
                            &active.info.device_id,
                            TelemetryMetric::Cadence,
                            0.0,
                            mono_seconds,
                        ));
                    }
                    if let Some(mps) = sample.raw_wheel_speed_mps
                        && mps == 0.0
                        && !*wheel_zero_emitted
                    {
                        *wheel_zero_emitted = true;
                        out.push(SensorSessionEvent::RawWheelSpeed {
                            kind: active.info.kind,
                            device_id: active.info.device_id.clone(),
                            raw_wheel_speed_mps: 0.0,
                            received_mono_ms: now_mono_ms,
                        });
                    }
                }
            }
        }
        out
    }

    fn handle_characteristic_value(
        &mut self,
        device_id: &str,
        characteristic_uuid: &str,
        payload: &[u8],
        received_mono_ms: u64,
    ) -> Vec<SensorSessionEvent> {
        let normalized_uuid = characteristic_uuid.trim().to_ascii_lowercase();
        let mono_seconds = received_mono_ms as f64 / 1000.0;
        let mut events = Vec::new();

        for active in self.slots.values_mut() {
            if active.info.device_id != device_id
                || active.info.measurement_char_uuid != normalized_uuid
            {
                continue;
            }

            match &mut active.tracker {
                SensorTracker::HeartRate => match parse_heart_rate_measurement(payload) {
                    Some(hr) => {
                        events.push(make_observation_event(
                            DeviceKind::HeartRate,
                            device_id,
                            TelemetryMetric::HeartRate,
                            hr.bpm_f64,
                            mono_seconds,
                        ));
                        if let Some(kj) = hr.energy_expended_kj {
                            events.push(SensorSessionEvent::CaloriesKcal {
                                kind: DeviceKind::HeartRate,
                                device_id: device_id.to_string(),
                                source: DeviceKind::HeartRate.as_str().to_string(),
                                calories_kcal: f64::from(kj) / 4.184,
                                received_mono_ms,
                            });
                        }
                        if !hr.rr_intervals_1024.is_empty() {
                            events.push(SensorSessionEvent::HrvRrIntervals1024 {
                                kind: DeviceKind::HeartRate,
                                device_id: device_id.to_string(),
                                source: DeviceKind::HeartRate.as_str().to_string(),
                                rr_intervals_1024: hr.rr_intervals_1024,
                                received_mono_ms,
                            });
                        }
                    }
                    None => {
                        events.push(SensorSessionEvent::MalformedPacket {
                            kind: DeviceKind::HeartRate,
                            device_id: device_id.to_string(),
                            characteristic_uuid: normalized_uuid.clone(),
                            reason: format!(
                                "HR measurement payload too short ({} bytes)",
                                payload.len()
                            ),
                        });
                    }
                },
                SensorTracker::Cps(tracker) => match parse_cps_measurement(payload) {
                    Ok(measurement) => {
                        events.push(make_observation_event(
                            DeviceKind::PowerMeter,
                            device_id,
                            TelemetryMetric::Power,
                            measurement.instantaneous_power_watts,
                            mono_seconds,
                        ));
                        if let Some(pct) = measurement.pedal_power_balance_percent {
                            let known_ref = measurement.pedal_power_balance_reference
                                == Some(PedalPowerBalanceReference::Left);
                            events.push(SensorSessionEvent::LeftRightBalance {
                                kind: DeviceKind::PowerMeter,
                                device_id: device_id.to_string(),
                                source: DeviceKind::PowerMeter.as_str().to_string(),
                                left_pct: pct,
                                known_ref,
                                received_mono_ms,
                            });
                        }
                        if let Some(rpm) =
                            tracker.update_from_measurement(&measurement, received_mono_ms)
                        {
                            events.push(make_observation_event(
                                DeviceKind::PowerMeter,
                                device_id,
                                TelemetryMetric::Cadence,
                                rpm,
                                mono_seconds,
                            ));
                        }
                    }
                    Err(err) => {
                        events.push(SensorSessionEvent::MalformedPacket {
                            kind: DeviceKind::PowerMeter,
                            device_id: device_id.to_string(),
                            characteristic_uuid: normalized_uuid.clone(),
                            reason: err.to_string(),
                        });
                    }
                },
                SensorTracker::Csc {
                    tracker,
                    cadence_zero_emitted,
                    wheel_zero_emitted,
                } => match parse_csc_measurement(payload) {
                    Ok(measurement) => {
                        let sample = tracker.update(&measurement, received_mono_ms);
                        if let Some(rpm) = sample.cadence_rpm {
                            if rpm == 0.0 {
                                if !*cadence_zero_emitted {
                                    *cadence_zero_emitted = true;
                                    events.push(make_observation_event(
                                        DeviceKind::CadenceSpeed,
                                        device_id,
                                        TelemetryMetric::Cadence,
                                        0.0,
                                        mono_seconds,
                                    ));
                                }
                            } else {
                                *cadence_zero_emitted = false;
                                events.push(make_observation_event(
                                    DeviceKind::CadenceSpeed,
                                    device_id,
                                    TelemetryMetric::Cadence,
                                    rpm,
                                    mono_seconds,
                                ));
                            }
                        }
                        if let Some(mps) = sample.raw_wheel_speed_mps {
                            if mps == 0.0 {
                                if !*wheel_zero_emitted {
                                    *wheel_zero_emitted = true;
                                    events.push(SensorSessionEvent::RawWheelSpeed {
                                        kind: DeviceKind::CadenceSpeed,
                                        device_id: device_id.to_string(),
                                        raw_wheel_speed_mps: 0.0,
                                        received_mono_ms,
                                    });
                                }
                            } else {
                                *wheel_zero_emitted = false;
                                events.push(SensorSessionEvent::RawWheelSpeed {
                                    kind: DeviceKind::CadenceSpeed,
                                    device_id: device_id.to_string(),
                                    raw_wheel_speed_mps: mps,
                                    received_mono_ms,
                                });
                            }
                        }
                    }
                    Err(err) => {
                        events.push(SensorSessionEvent::MalformedPacket {
                            kind: DeviceKind::CadenceSpeed,
                            device_id: device_id.to_string(),
                            characteristic_uuid: normalized_uuid.clone(),
                            reason: err.to_string(),
                        });
                    }
                },
            }
        }

        events
    }

    fn handle_unexpected_disconnect(
        &mut self,
        device_id: &str,
        reason: &str,
    ) -> Vec<SensorSessionEvent> {
        let matching_kinds: Vec<DeviceKind> = self
            .slots
            .iter()
            .filter(|(_, active)| active.info.device_id == device_id)
            .map(|(kind, _)| *kind)
            .collect();

        let mut events = Vec::with_capacity(matching_kinds.len());
        for kind in matching_kinds {
            if let Some(removed) = self.slots.remove(&kind) {
                events.push(SensorSessionEvent::SensorDisconnected {
                    kind,
                    device_id: removed.info.device_id,
                    source: kind.as_str().to_string(),
                    reason: reason.to_string(),
                });
            }
        }
        events
    }
}

fn find_characteristic<'a>(
    characteristics: &'a [GattCharacteristicInfo],
    target_uuid: &str,
) -> Option<&'a GattCharacteristicInfo> {
    let target = target_uuid.trim().to_ascii_lowercase();
    characteristics
        .iter()
        .find(|c| c.characteristic_uuid.trim().to_ascii_lowercase() == target)
}

fn make_observation_event(
    kind: DeviceKind,
    device_id: &str,
    metric: TelemetryMetric,
    value: f64,
    received_monotonic: f64,
) -> SensorSessionEvent {
    SensorSessionEvent::Observation {
        kind,
        device_id: device_id.to_string(),
        metric,
        observation: Observation {
            value: Some(value),
            source: Some(kind.as_str().to_string()),
            received_at: None,
            received_monotonic: Some(received_monotonic),
            current: true,
        },
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use cyclekit_core::protocols::cps::CPS_SERVICE_UUID;
    use cyclekit_core::protocols::csc::CSC_SERVICE_UUID;
    use cyclekit_core::protocols::hr::HR_SERVICE_UUID;

    use super::*;
    use crate::transport::{
        BleAdapterState, BleDeviceInfo, BoxFuture, GattCharacteristicProperties, GattWriteMode,
        uuids,
    };

    #[derive(Default)]
    struct MockBleTransportState {
        device_chars: HashMap<String, Vec<GattCharacteristicInfo>>,
        feature_reads: HashMap<(String, String), Vec<u8>>,
        subscribed: Vec<(String, String)>,
        unsubscribed: Vec<(String, String)>,
        disconnected: Vec<String>,
        write_calls: usize,
    }

    #[derive(Clone, Default)]
    struct MockBleTransport {
        state: Arc<Mutex<MockBleTransportState>>,
    }

    impl MockBleTransport {
        fn register_device(&self, device_id: &str, chars: Vec<GattCharacteristicInfo>) {
            self.state
                .lock()
                .unwrap()
                .device_chars
                .insert(device_id.to_string(), chars);
        }

        fn register_feature_read(&self, device_id: &str, char_uuid: &str, data: Vec<u8>) {
            self.state
                .lock()
                .unwrap()
                .feature_reads
                .insert((device_id.to_string(), char_uuid.to_string()), data);
        }
    }

    impl BleTransport for MockBleTransport {
        fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
            Box::pin(async { Ok(BleAdapterState::PoweredOn) })
        }

        fn start_scan(
            &self,
            _service_uuids: Vec<String>,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn retrieve_connected(
            &self,
            _service_uuids: Vec<String>,
        ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn connect(
            &self,
            device_id: &str,
            _timeout_ms: u64,
        ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
            let state = self.state.clone();
            let device_id = device_id.to_string();
            Box::pin(async move {
                state
                    .lock()
                    .unwrap()
                    .device_chars
                    .get(&device_id)
                    .cloned()
                    .ok_or(BleError::DeviceNotFound { device_id })
            })
        }

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            let state = self.state.clone();
            let device_id = device_id.to_string();
            Box::pin(async move {
                state.lock().unwrap().disconnected.push(device_id);
                Ok(())
            })
        }

        fn read_characteristic(
            &self,
            device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            let state = self.state.clone();
            let key = (device_id.to_string(), char_uuid.to_string());
            Box::pin(async move {
                state
                    .lock()
                    .unwrap()
                    .feature_reads
                    .get(&key)
                    .cloned()
                    .ok_or_else(|| BleError::GattFailed {
                        message: format!("no mock read registered for {}:{}", key.0, key.1),
                    })
            })
        }

        fn write_characteristic(
            &self,
            _device_id: &str,
            _char_uuid: &str,
            _data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let state = self.state.clone();
            Box::pin(async move {
                state.lock().unwrap().write_calls += 1;
                Ok(())
            })
        }

        fn subscribe(
            &self,
            device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let state = self.state.clone();
            let entry = (device_id.to_string(), char_uuid.to_string());
            Box::pin(async move {
                state.lock().unwrap().subscribed.push(entry);
                Ok(())
            })
        }

        fn unsubscribe(
            &self,
            device_id: &str,
            char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            let state = self.state.clone();
            let entry = (device_id.to_string(), char_uuid.to_string());
            Box::pin(async move {
                state.lock().unwrap().unsubscribed.push(entry);
                Ok(())
            })
        }
    }

    fn notify_char(service_uuid: &str, char_uuid: &str) -> GattCharacteristicInfo {
        GattCharacteristicInfo {
            service_uuid: service_uuid.to_string(),
            characteristic_uuid: char_uuid.to_string(),
            properties: GattCharacteristicProperties {
                notify: true,
                ..Default::default()
            },
        }
    }

    fn read_char(service_uuid: &str, char_uuid: &str) -> GattCharacteristicInfo {
        GattCharacteristicInfo {
            service_uuid: service_uuid.to_string(),
            characteristic_uuid: char_uuid.to_string(),
            properties: GattCharacteristicProperties {
                read: true,
                ..Default::default()
            },
        }
    }

    fn encode_cps_with_crank(power_watts: i16, crank_revs: u16, crank_time_1024: u16) -> Vec<u8> {
        let mut pkt = Vec::new();
        pkt.extend_from_slice(&0x0020u16.to_le_bytes()); // bit 5 = crank revolution data present
        pkt.extend_from_slice(&power_watts.to_le_bytes());
        pkt.extend_from_slice(&crank_revs.to_le_bytes());
        pkt.extend_from_slice(&crank_time_1024.to_le_bytes());
        pkt
    }

    fn encode_csc_combined(
        wheel_revs: u32,
        wheel_time: u16,
        crank_revs: u16,
        crank_time: u16,
    ) -> Vec<u8> {
        let mut pkt = vec![0x03u8]; // wheel + crank
        pkt.extend_from_slice(&wheel_revs.to_le_bytes());
        pkt.extend_from_slice(&wheel_time.to_le_bytes());
        pkt.extend_from_slice(&crank_revs.to_le_bytes());
        pkt.extend_from_slice(&crank_time.to_le_bytes());
        pkt
    }

    #[tokio::test]
    async fn concurrent_hr_cps_csc_subscription_rollover_arbitration_and_disconnect_fallback() {
        let transport = MockBleTransport::default();
        transport.register_device(
            "hr-1",
            vec![notify_char(HR_SERVICE_UUID, HR_MEASUREMENT_UUID)],
        );
        transport.register_device(
            "pm-1",
            vec![
                notify_char(CPS_SERVICE_UUID, CPS_MEASUREMENT_UUID),
                read_char(CPS_SERVICE_UUID, CPS_FEATURE_UUID),
            ],
        );
        transport.register_feature_read(
            "pm-1",
            CPS_FEATURE_UUID,
            ((1u32 << 0) | (1u32 << 3)).to_le_bytes().to_vec(),
        );
        transport.register_device(
            "csc-1",
            vec![
                notify_char(CSC_SERVICE_UUID, CSC_MEASUREMENT_UUID),
                read_char(CSC_SERVICE_UUID, CSC_FEATURE_UUID),
            ],
        );
        transport.register_feature_read(
            "csc-1",
            CSC_FEATURE_UUID,
            0x0003u16.to_le_bytes().to_vec(),
        );

        let mut session = SensorSession::default();
        let mut store = TelemetryStore::default();

        // Trainer kind MUST be rejected so SensorSession never touches trainer control.
        assert!(
            session
                .connect_sensor(&transport, DeviceKind::Trainer, "trainer-1", 5_000)
                .await
                .is_err()
        );

        // Connect all 3 auxiliary sensors concurrently.
        let hr_info = session
            .connect_sensor(&transport, DeviceKind::HeartRate, "hr-1", 5_000)
            .await
            .unwrap();
        let pm_info = session
            .connect_sensor(&transport, DeviceKind::PowerMeter, "pm-1", 5_000)
            .await
            .unwrap();
        let csc_info = session
            .connect_sensor(&transport, DeviceKind::CadenceSpeed, "csc-1", 5_000)
            .await
            .unwrap();

        assert_eq!(session.active_count(), 3);
        assert_eq!(hr_info.protocol, DeviceProtocol::HeartRate);
        assert!(
            pm_info
                .cps_features
                .unwrap()
                .crank_revolution_data_supported
        );
        assert!(
            csc_info
                .csc_features
                .unwrap()
                .crank_revolution_data_supported
        );
        assert_eq!(transport.state.lock().unwrap().write_calls, 0);

        // Trainer publishes baseline telemetry into TelemetryStore (simulating concurrent trainer).
        store
            .observe(TelemetryMetric::Power, 210.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 80.0, "trainer", 10.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::HeartRate, 140.0, "trainer", 10.0, None)
            .unwrap();

        // Trainer GATT notifications passing through handle_transport_event are ignored cleanly.
        let trainer_ignored =
            session.handle_transport_event(&TransportEvent::CharacteristicValue {
                device_id: "trainer-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![0x44, 0x00, 0x00, 0x00],
                received_mono_ms: 10_000,
            });
        assert!(trainer_ignored.is_empty());

        // 1. HR notification (156 BPM)
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "hr-1".to_string(),
            characteristic_uuid: HR_MEASUREMENT_UUID.to_string(),
            payload: vec![0x00, 156],
            received_mono_ms: 10_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }

        // 2. CPS power meter notifications across 16-bit crank rollover (235 W + 88 RPM).
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "pm-1".to_string(),
            characteristic_uuid: CPS_MEASUREMENT_UUID.to_string(),
            payload: encode_cps_with_crank(230, 65_534, 64_512),
            received_mono_ms: 10_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }
        // +3 revs (65534 -> 1) over +2048 ticks (64512 -> 1024, 2.0s) => 90.0 RPM
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "pm-1".to_string(),
            characteristic_uuid: CPS_MEASUREMENT_UUID.to_string(),
            payload: encode_cps_with_crank(235, 1, 1_024),
            received_mono_ms: 11_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }

        // 3. CSC notifications across 16-bit crank rollover + isolated raw wheel speed.
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "csc-1".to_string(),
            characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
            payload: encode_csc_combined(1_000, 65_000, 65_530, 65_000),
            received_mono_ms: 10_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }
        // Wheel: +5 revs over +1024 ticks (65000 -> 488, 1.0s) => ~10.48 m/s (isolated!)
        // Crank: +11 revs (65530 -> 5) over +7168 ticks (65000 -> 6632, 7.0s) => 94.2857 RPM
        let csc_events = session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "csc-1".to_string(),
            characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
            payload: encode_csc_combined(1_005, 488, 5, 6_632),
            received_mono_ms: 11_000,
        });
        assert!(
            csc_events
                .iter()
                .any(|e| matches!(e, SensorSessionEvent::RawWheelSpeed { raw_wheel_speed_mps, .. } if *raw_wheel_speed_mps > 10.0))
        );
        for ev in &csc_events {
            ev.apply_to_telemetry_store(&mut store);
        }

        // Verify TelemetryStore arbitration:
        // - Power prefers independent CPS power_meter (235 W) over trainer (210 W)
        // - Cadence prefers dedicated CSC cadence_speed (~94.29 RPM) over CPS (90 RPM) and trainer (80 RPM)
        // - HR prefers dedicated heart_rate (156 BPM) over trainer (140 BPM)
        // - Speed / raw_trainer_speed are NEVER polluted by CSC raw_wheel_speed_mps!
        let snap = store.snapshot(11.2);
        assert_eq!(snap.power.value, Some(235.0));
        assert_eq!(snap.power.source.as_deref(), Some("power_meter"));
        assert!((snap.cadence.value.unwrap() - (11.0 * 60.0 / 7.0)).abs() < 1e-6);
        assert_eq!(snap.cadence.source.as_deref(), Some("cadence_speed"));
        assert_eq!(snap.heart_rate.value, Some(156.0));
        assert_eq!(snap.heart_rate.source.as_deref(), Some("heart_rate"));
        assert_eq!(snap.speed.value, None);
        assert_eq!(snap.raw_trainer_speed.value, None);

        // 4. Unexpected CSC disconnect -> smooth fallback to CPS cadence (90.0 RPM) while PM + HR stay alive!
        let csc_drop = session.handle_transport_event(&TransportEvent::Disconnected {
            device_id: "csc-1".to_string(),
            reason: "link_supervision_timeout".to_string(),
        });
        assert_eq!(csc_drop.len(), 1);
        assert_eq!(session.active_count(), 2);
        for ev in &csc_drop {
            ev.apply_to_telemetry_store(&mut store);
        }
        let after_csc_drop = store.snapshot(11.4);
        assert_eq!(
            after_csc_drop.cadence.source.as_deref(),
            Some("power_meter")
        );
        assert!((after_csc_drop.cadence.value.unwrap() - 90.0).abs() < 1e-6);
        assert_eq!(after_csc_drop.power.source.as_deref(), Some("power_meter"));
        assert_eq!(
            after_csc_drop.heart_rate.source.as_deref(),
            Some("heart_rate")
        );

        // 5. Explicit CPS disconnect -> unsubscribes before disconnect & falls back cleanly to trainer power + cadence!
        let pm_drop = session
            .disconnect_sensor(&transport, DeviceKind::PowerMeter)
            .await
            .unwrap()
            .unwrap();
        pm_drop.apply_to_telemetry_store(&mut store);
        assert_eq!(session.active_count(), 1);
        assert!(session.connected_sensor(DeviceKind::HeartRate).is_some());

        let after_pm_drop = store.snapshot(11.5);
        assert!(after_pm_drop.power.current);
        assert_eq!(after_pm_drop.power.value, Some(210.0));
        assert_eq!(after_pm_drop.power.source.as_deref(), Some("trainer"));
        assert!(after_pm_drop.cadence.current);
        assert_eq!(after_pm_drop.cadence.value, Some(80.0));
        assert_eq!(after_pm_drop.cadence.source.as_deref(), Some("trainer"));
        assert_eq!(after_pm_drop.heart_rate.value, Some(156.0));

        // Verify explicit unsubscribe happened before disconnect.
        let state = transport.state.lock().unwrap();
        assert!(
            state
                .unsubscribed
                .contains(&("pm-1".to_string(), CPS_MEASUREMENT_UUID.to_string()))
        );
        assert!(state.disconnected.contains(&"pm-1".to_string()));
        assert_eq!(state.write_calls, 0);
    }

    #[tokio::test]
    async fn rejects_sensor_missing_notify_property_and_malformed_packets() {
        let transport = MockBleTransport::default();
        transport.register_device(
            "bad-pm",
            vec![read_char(CPS_SERVICE_UUID, CPS_MEASUREMENT_UUID)],
        );
        transport.register_device(
            "good-pm",
            vec![notify_char(CPS_SERVICE_UUID, CPS_MEASUREMENT_UUID)],
        );

        let mut session = SensorSession::default();
        let err = session
            .connect_sensor(&transport, DeviceKind::PowerMeter, "bad-pm", 5_000)
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            BleError::InvalidCharacteristicCapability { .. }
        ));
        assert_eq!(session.active_count(), 0);

        session
            .connect_sensor(&transport, DeviceKind::PowerMeter, "good-pm", 5_000)
            .await
            .unwrap();
        let malformed = session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "good-pm".to_string(),
            characteristic_uuid: CPS_MEASUREMENT_UUID.to_string(),
            payload: vec![0x20, 0x00, 0x64], // truncated
            received_mono_ms: 1_000,
        });
        assert_eq!(malformed.len(), 1);
        assert!(matches!(
            malformed[0],
            SensorSessionEvent::MalformedPacket {
                kind: DeviceKind::PowerMeter,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn failed_connect_missing_characteristic_or_subscribe_error_disconnects_peripheral() {
        struct FailSubscribeTransport {
            base: MockBleTransport,
            fail_subscribe: bool,
        }

        impl BleTransport for FailSubscribeTransport {
            fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
                self.base.adapter_state()
            }
            fn start_scan(
                &self,
                service_uuids: Vec<String>,
                timeout_ms: u64,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.base.start_scan(service_uuids, timeout_ms)
            }
            fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
                self.base.stop_scan()
            }
            fn retrieve_connected(
                &self,
                service_uuids: Vec<String>,
            ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
                self.base.retrieve_connected(service_uuids)
            }
            fn connect(
                &self,
                device_id: &str,
                timeout_ms: u64,
            ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
                self.base.connect(device_id, timeout_ms)
            }
            fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
                self.base.disconnect(device_id)
            }
            fn read_characteristic(
                &self,
                device_id: &str,
                char_uuid: &str,
            ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
                self.base.read_characteristic(device_id, char_uuid)
            }
            fn write_characteristic(
                &self,
                device_id: &str,
                char_uuid: &str,
                data: Vec<u8>,
                mode: GattWriteMode,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.base
                    .write_characteristic(device_id, char_uuid, data, mode)
            }
            fn subscribe(
                &self,
                device_id: &str,
                char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                if self.fail_subscribe {
                    return Box::pin(async {
                        Err(BleError::GattFailed {
                            message: "simulated subscribe failure".to_string(),
                        })
                    });
                }
                self.base.subscribe(device_id, char_uuid)
            }
            fn unsubscribe(
                &self,
                device_id: &str,
                char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.base.unsubscribe(device_id, char_uuid)
            }
        }

        // Case 1: peripheral connects, but is missing HR measurement characteristic -> MUST disconnect!
        let missing_char_transport = FailSubscribeTransport {
            base: MockBleTransport::default(),
            fail_subscribe: false,
        };
        missing_char_transport.base.register_device(
            "wrong-dev",
            vec![read_char(CPS_SERVICE_UUID, CPS_FEATURE_UUID)],
        );

        let mut session = SensorSession::default();
        let err = session
            .connect_sensor(
                &missing_char_transport,
                DeviceKind::HeartRate,
                "wrong-dev",
                2_000,
            )
            .await
            .expect_err("missing measurement char must error");
        assert!(matches!(
            err,
            BleError::InvalidCharacteristicCapability { .. }
        ));
        assert_eq!(
            missing_char_transport
                .base
                .state
                .lock()
                .unwrap()
                .disconnected
                .as_slice(),
            &["wrong-dev".to_string()],
            "failed sensor connect due to missing characteristic MUST disconnect peripheral"
        );
        assert_eq!(session.active_count(), 0);

        // Case 2: peripheral connects and has valid characteristic, but subscribe() fails -> MUST disconnect!
        let sub_fail_transport = FailSubscribeTransport {
            base: MockBleTransport::default(),
            fail_subscribe: true,
        };
        sub_fail_transport.base.register_device(
            "hr-sub-fail",
            vec![notify_char(HR_SERVICE_UUID, HR_MEASUREMENT_UUID)],
        );
        let err = session
            .connect_sensor(
                &sub_fail_transport,
                DeviceKind::HeartRate,
                "hr-sub-fail",
                2_000,
            )
            .await
            .expect_err("subscribe failure must error");
        assert!(matches!(err, BleError::GattFailed { .. }));
        assert_eq!(
            sub_fail_transport
                .base
                .state
                .lock()
                .unwrap()
                .disconnected
                .as_slice(),
            &["hr-sub-fail".to_string()],
            "failed sensor subscribe MUST disconnect peripheral"
        );
        assert_eq!(session.active_count(), 0);
    }

    #[tokio::test]
    async fn csc_poll_coasting_emits_zero_once_and_allows_telemetry_store_fallback_to_trainer() {
        let transport = MockBleTransport::default();
        transport.register_device(
            "csc-1",
            vec![notify_char(CSC_SERVICE_UUID, CSC_MEASUREMENT_UUID)],
        );

        let mut session = SensorSession::default();
        let mut store = TelemetryStore::default();
        session
            .connect_sensor(&transport, DeviceKind::CadenceSpeed, "csc-1", 5_000)
            .await
            .unwrap();

        // Feed two CSC crank notifications to establish 90 RPM cadence at t=1.0s and t=2.0s.
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "csc-1".to_string(),
            characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
            payload: encode_csc_combined(100, 1_000, 10, 1_000),
            received_mono_ms: 1_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }
        for ev in session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "csc-1".to_string(),
            characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
            payload: encode_csc_combined(105, 2_024, 13, 3_048),
            received_mono_ms: 2_000,
        }) {
            ev.apply_to_telemetry_store(&mut store);
        }

        // First poll past default 2.5s stale threshold (at t=5.0s): emits ONE 0.0 cadence + ONE 0.0 wheel speed.
        let first_coast = session.poll_coasting(5_000);
        assert_eq!(first_coast.len(), 2);
        assert!(first_coast.iter().any(|e| matches!(
            e,
            SensorSessionEvent::Observation {
                metric: TelemetryMetric::Cadence,
                observation,
                ..
            } if observation.value == Some(0.0)
        )));
        for ev in &first_coast {
            ev.apply_to_telemetry_store(&mut store);
        }

        // Subsequent polls at t=6.0s, 7.0s, 10.0s MUST NOT spam 0.0 observations!
        assert!(
            session.poll_coasting(6_000).is_empty(),
            "poll_coasting must not repeatedly spam 0.0 after emitting once"
        );
        assert!(session.poll_coasting(7_000).is_empty());
        assert!(session.poll_coasting(10_000).is_empty());

        // Trainer reports fresh 84 RPM cadence at t=10.5s: because CSC did not keep refreshing
        // freshness, TelemetryStore smoothly falls back to trainer cadence!
        store
            .observe(TelemetryMetric::Cadence, 84.0, "trainer", 10.5, None)
            .unwrap();
        let snap = store.snapshot(10.6);
        assert_eq!(snap.cadence.source.as_deref(), Some("trainer"));
        assert_eq!(snap.cadence.value, Some(84.0));

        // When CSC pedaling resumes (non-zero cadence), coast flag resets so next coast emits 0.0 once again.
        let resumed = session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "csc-1".to_string(),
            characteristic_uuid: CSC_MEASUREMENT_UUID.to_string(),
            payload: encode_csc_combined(110, 3_048, 16, 5_096),
            received_mono_ms: 12_000,
        });
        assert!(resumed.iter().any(|e| matches!(
            e,
            SensorSessionEvent::Observation {
                metric: TelemetryMetric::Cadence,
                observation,
                ..
            } if observation.value.unwrap_or(0.0) > 0.0
        )));

        let second_coast = session.poll_coasting(15_000);
        assert_eq!(second_coast.len(), 2);
        assert!(session.poll_coasting(16_000).is_empty());
    }

    #[test]
    fn sensor_session_extracts_hrs_calories_hrv_and_cps_lr_balance_into_telemetry_store() {
        let mut session = SensorSession::default();
        session
            .install_reconnected_sensor(DeviceKind::HeartRate, "hr-1", None, None)
            .unwrap();
        session
            .install_reconnected_sensor(DeviceKind::PowerMeter, "pm-1", None, None)
            .unwrap();

        // HR 0x2A37: flags=0x18 (8-bit HR + Energy Expended + RR intervals)
        // bpm=152, energy_expended=418 kJ (~100 kcal), rr=[820, 0xFFFF, 800] (1/1024s)
        let hr_payload = vec![0x18, 152, 0xA2, 0x01, 0x34, 0x03, 0xFF, 0xFF, 0x20, 0x03];
        let hr_events = session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "hr-1".to_string(),
            characteristic_uuid: HR_MEASUREMENT_UUID.to_string(),
            payload: hr_payload,
            received_mono_ms: 10_000,
        });

        // CPS 0x2A63: flags=0x0003 (balance present + Left ref), power=255W, balance=105 (52.5%)
        let cps_payload = vec![0x03, 0x00, 0xFF, 0x00, 105];
        let cps_events = session.handle_transport_event(&TransportEvent::CharacteristicValue {
            device_id: "pm-1".to_string(),
            characteristic_uuid: CPS_MEASUREMENT_UUID.to_string(),
            payload: cps_payload,
            received_mono_ms: 10_100,
        });

        let mut store = TelemetryStore::default();
        store
            .observe(TelemetryMetric::Power, 248.0, "trainer", 10.0, None)
            .unwrap();
        for ev in hr_events.iter().chain(cps_events.iter()) {
            ev.apply_to_telemetry_store(&mut store);
        }

        let snap = store.snapshot(10.2);
        assert_eq!(snap.heart_rate.value, Some(152.0));
        assert_eq!(snap.power.value, Some(255.0));
        assert_eq!(snap.power.source.as_deref(), Some("power_meter"));

        let extras = store.fit_extras_snapshot(10.2);
        assert_eq!(extras.secondary_power_watts, Some(248.0));
        assert_eq!(extras.calories_kcal, Some(100));
        assert_eq!(extras.left_right_balance_left_pct, Some(52.5));
        assert_eq!(extras.left_right_balance_known_ref, Some(true));
        assert_eq!(store.drain_hrv_rr_ms(), vec![801, 781]);
    }
}
