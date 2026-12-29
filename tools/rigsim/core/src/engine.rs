//! Sans-I/O BLE peripheral state machine (`PeripheralEngine`) shared across all four platforms.
//!
//! Receives platform GATT read/write/subscription/disconnect/tick events and emits
//! declarative [`PeripheralEffect`] values without touching any OS BLE API or async runtime.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::advertising::{MAX_ADV_NAME_BYTES, sanitize_advertising_name};
use crate::faults::FaultConfig;
use crate::physics::{HeartRateEngine, RiderPhysics, TrainerControlMode};
use crate::profiles::{DeviceRole, ProfileSpec, SimPowerRange, SimProfile, SimResistanceRange};
use crate::protocols::cps::{CpsAccumulator, encode_cps_features, encode_cps_measurement};
use crate::protocols::csc::{CscAccumulator, encode_csc_features, encode_csc_measurement};
use crate::protocols::dis_bas::{encode_battery_level, encode_dis_string};
use crate::protocols::fec::{
    FEC_PAGE_COMMAND_STATUS, FEC_PAGE_FE_CAPABILITIES, FEC_PAGE_GENERAL_FE_DATA,
    FEC_PAGE_SPECIFIC_TRAINER_DATA, FEC_STATUS_INVALID_PARAMETER, FEC_STATUS_NOT_SUPPORTED,
    FEC_STATUS_SUCCESS, FecControlRequest, FecRxFramer, encode_command_status,
    encode_fe_capabilities, encode_general_fe_data, encode_specific_trainer_data, fec_page_name,
    fec_status_name, parse_fec_rx_page,
};
use crate::protocols::ftms::{
    FtmsControlRequest, FtmsOpCode, FtmsResultCode, FtmsStatusEvent, FtmsTrainingStatus,
    encode_control_point_response, encode_features, encode_indoor_bike_data,
    encode_supported_power_range, encode_supported_resistance_range, encode_training_status,
    format_hex, opcode_name, parse_control_point_request, result_code_name,
};
use crate::protocols::hr::{
    BodySensorLocation, encode_body_sensor_location, encode_heart_rate_measurement,
};
use crate::script::{PedalScriptRunner, ScriptPreset};
use crate::uuids::{
    BAS_BATTERY_LEVEL_SHORT, BAS_BATTERY_LEVEL_UUID, BAS_SERVICE_SHORT, BAS_SERVICE_UUID,
    BODY_SENSOR_LOCATION_SHORT, BODY_SENSOR_LOCATION_UUID, CPS_FEATURE_SHORT, CPS_FEATURE_UUID,
    CPS_MEASUREMENT_SHORT, CPS_MEASUREMENT_UUID, CPS_SERVICE_SHORT, CPS_SERVICE_UUID,
    CSC_FEATURE_SHORT, CSC_FEATURE_UUID, CSC_MEASUREMENT_SHORT, CSC_MEASUREMENT_UUID,
    CSC_SERVICE_SHORT, CSC_SERVICE_UUID, DIS_FIRMWARE_REVISION_SHORT, DIS_FIRMWARE_REVISION_UUID,
    DIS_MANUFACTURER_NAME_SHORT, DIS_MANUFACTURER_NAME_UUID, DIS_MODEL_NUMBER_SHORT,
    DIS_MODEL_NUMBER_UUID, DIS_SERVICE_SHORT, DIS_SERVICE_UUID, FEC_RX_SHORT, FEC_RX_UUID,
    FEC_SERVICE_SHORT, FEC_SERVICE_UUID, FEC_TX_SHORT, FEC_TX_UUID, FTMS_CONTROL_POINT_SHORT,
    FTMS_CONTROL_POINT_UUID, FTMS_FEATURE_SHORT, FTMS_FEATURE_UUID, FTMS_INDOOR_BIKE_DATA_SHORT,
    FTMS_INDOOR_BIKE_DATA_UUID, FTMS_SERVICE_SHORT, FTMS_SERVICE_UUID, FTMS_STATUS_SHORT,
    FTMS_STATUS_UUID, FTMS_SUPPORTED_POWER_RANGE_SHORT, FTMS_SUPPORTED_POWER_RANGE_UUID,
    FTMS_SUPPORTED_RESISTANCE_RANGE_SHORT, FTMS_SUPPORTED_RESISTANCE_RANGE_UUID,
    FTMS_TRAINING_STATUS_SHORT, FTMS_TRAINING_STATUS_UUID, HR_MEASUREMENT_SHORT,
    HR_MEASUREMENT_UUID, HRS_SERVICE_SHORT, HRS_SERVICE_UUID, short_uuid,
};

const IBD_INTERVAL_MS: u64 = 250; // 4 Hz
const HR_INTERVAL_MS: u64 = 1_000; // 1 Hz
const CPS_INTERVAL_MS: u64 = 1_000; // 1 Hz
const CSC_INTERVAL_MS: u64 = 1_000; // 1 Hz
const FEC_INTERVAL_MS: u64 = 250; // 4 Hz (alternating Page 0x19 & Page 0x10)
const MAX_LOG_ENTRIES: usize = 512;

/// Initial configuration for constructing a [`PeripheralEngine`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct EngineConfig {
    pub role: DeviceRole,
    pub profile: SimProfile,
    /// Optional explicit advertising name; when `None`, uses the active profile's default name.
    pub advertising_name: Option<String>,
    pub is_pedaling: bool,
    pub cadence_rpm: f64,
    pub base_power_watts: f64,
    pub heart_rate_bpm: u16,
    pub battery_level: u8,
    /// Include Device Information Service (`0x180A`) in [`GattServerSpec`].
    pub include_dis: bool,
    /// Include Battery Service (`0x180F`) in [`GattServerSpec`].
    pub include_bas: bool,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Standard,
            advertising_name: None,
            is_pedaling: true,
            cadence_rpm: 85.0,
            base_power_watts: RiderPhysics::DEFAULT_BASELINE_POWER_WATTS,
            heart_rate_bpm: 135,
            battery_level: 95,
            include_dis: true,
            include_bas: true,
        }
    }
}

/// GATT characteristic property flags exposed to platform BLE hosts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct GattCharProperties {
    pub read: bool,
    pub write: bool,
    pub write_without_response: bool,
    pub notify: bool,
    pub indicate: bool,
}

/// Specification of a single GATT characteristic to register with the OS BLE stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct GattCharSpec {
    pub uuid: String,
    pub short_uuid: String,
    pub properties: GattCharProperties,
    pub initial_value: Option<Vec<u8>>,
}

/// Specification of a GATT service to register with the OS BLE stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct GattServiceSpec {
    pub uuid: String,
    pub short_uuid: String,
    pub primary: bool,
    pub advertise: bool,
    pub characteristics: Vec<GattCharSpec>,
}

/// Complete GATT server topology and advertising payload metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct GattServerSpec {
    pub advertising_name: String,
    pub advertising_name_truncated: bool,
    pub advertised_service_uuids: Vec<String>,
    pub services: Vec<GattServiceSpec>,
}

/// Declarative side effect emitted by [`PeripheralEngine`] for host execution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PeripheralEffect {
    NotifyOrIndicate {
        char_uuid: String,
        payload: Vec<u8>,
        is_indication: bool,
        is_control_critical: bool,
        target_central_id: Option<String>,
        log_label: String,
    },
    RebuildGattAndAdvertise {
        reason: String,
    },
    DisconnectAll {
        reason: String,
        resume_after_ms: Option<u64>,
    },
}

/// Result of handling an inbound GATT read request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadOutcome {
    Value { data: Vec<u8> },
    AttError { code: u8, reason: String },
}

/// Direction tag for structured protocol log entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "UPPERCASE")]
pub enum LogDirection {
    Rx,
    Tx,
    Sys,
}

impl LogDirection {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rx => "RX",
            Self::Tx => "TX",
            Self::Sys => "SYS",
        }
    }
}

/// Monotonic structured protocol log entry for CLI, GUI, and HTTP/WS inspection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ProtocolLogEntry {
    pub seq: u64,
    pub timestamp_ms: u64,
    pub direction: LogDirection,
    pub characteristic: String,
    pub hex: String,
    pub decoded: String,
}

impl ProtocolLogEntry {
    pub fn formatted_line(&self) -> String {
        if self.hex.is_empty() {
            format!(
                "[#{} +{}ms] [{}] [{}] {}",
                self.seq,
                self.timestamp_ms,
                self.direction.as_str(),
                self.characteristic,
                self.decoded
            )
        } else {
            format!(
                "[#{} +{}ms] [{}] [{}] {} | {}",
                self.seq,
                self.timestamp_ms,
                self.direction.as_str(),
                self.characteristic,
                self.hex,
                self.decoded
            )
        }
    }
}

/// Runtime control and fault-injection commands accepted by [`PeripheralEngine::apply_command`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SimCommand {
    SetRole {
        role: DeviceRole,
    },
    SetProfile {
        profile: SimProfile,
    },
    SetAdvertisingName {
        name: String,
    },
    SetPedaling {
        enabled: bool,
    },
    SetCadence {
        rpm: f64,
    },
    SetBasePower {
        watts: f64,
    },
    SetHeartRateManual {
        bpm: u16,
    },
    SetHeartRatePowerLinked {
        hr_rest: f64,
        hr_max: f64,
        p_ref: f64,
        speed_multiplier: f64,
    },
    SetBatteryLevel {
        percent: u8,
    },
    SetFaultConfig {
        config: FaultConfig,
    },
    SetFaultTimeout {
        enabled: bool,
    },
    SetFaultZombie {
        enabled: bool,
    },
    SetFaultGuard4 {
        enabled: bool,
    },
    SetFaultResetUnsupported {
        enabled: bool,
    },
    SetFaultResponseDelayMs {
        delay_ms: u32,
    },
    SetFaultPowerSpike {
        watts: Option<i16>,
    },
    SetFaultOpcodeOverride {
        opcode: u8,
        result_code: Option<u8>,
    },
    SetFaultHrContactLost {
        #[serde(alias = "lost")]
        enabled: bool,
    },
    SetFaultHr16Bit {
        enabled: bool,
    },
    SetFaultHrIncludeRr {
        enabled: bool,
    },
    SetScriptPreset {
        preset: ScriptPreset,
    },
    LoadCustomScriptJson {
        json: String,
    },
    SetHrSpeedMultiplier {
        multiplier: f64,
    },
    SetFaultCounterRollover {
        enabled: bool,
    },
    SetFaultNegativePowerDrift {
        watts: Option<i16>,
    },
    ClearFaults,
    EmitControlPermissionLost,
    EmitStoppedByUser {
        pause: bool,
    },
    DropConnection {
        resume_after_ms: Option<u64>,
    },
}

/// Parsed CLI command action shared across macOS and Windows headless CLIs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum CliAction {
    Apply(SimCommand),
    ShowStatus,
    ShowHelp,
    Quit,
}

/// Immutable snapshot of simulator telemetry, subscriptions, and fault state for UI/CLI/HTTP.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SimUiSnapshot {
    pub role: DeviceRole,
    pub profile: SimProfile,
    pub advertising_name: String,
    pub advertising_name_truncated: bool,
    pub control_point_indicate: bool,
    pub has_control: bool,
    pub is_running: bool,
    pub is_pedaling: bool,
    pub control_mode_label: String,
    pub control_mode: TrainerControlMode,
    pub power_range: SimPowerRange,
    pub resistance_range: SimResistanceRange,
    pub instant_power_watts: i16,
    pub instant_cadence_rpm: f64,
    pub instant_speed_kmh: f64,
    pub total_distance_meters: u32,
    pub heart_rate_bpm: u16,
    pub heart_rate_power_linked: bool,
    pub battery_level: u8,
    pub subscribed_counts: HashMap<String, u32>,
    pub connected_central_count: u32,
    pub active_faults: FaultConfig,
    pub monotonic_ms: u64,
    pub latest_log_seq: u64,
    pub active_script: ScriptPreset,
    pub script_name: String,
    pub script_steps: Vec<crate::script::ScriptStep>,
    pub script_step_index: u32,
    pub script_step_total: u32,
    pub script_step_elapsed_ms: u32,
    pub script_total_elapsed_ms: u32,
    pub script_total_duration_ms: u32,
    pub hr_speed_multiplier: f64,
    pub cps_crank_revs: u16,
    pub csc_wheel_revs: u32,
}

#[derive(Debug, Clone)]
struct DelayedEffect {
    due_at_ms: u64,
    effect: PeripheralEffect,
    log_characteristic: String,
    log_hex: String,
    log_decoded: String,
}

/// Sans-I/O BLE trainer & heart-rate peripheral engine.
#[derive(Debug, Clone)]
pub struct PeripheralEngine {
    role: DeviceRole,
    profile_spec: ProfileSpec,
    custom_advertising_name: Option<String>,
    include_dis: bool,
    include_bas: bool,
    battery_level: u8,

    has_control: bool,
    controlling_central: Option<String>,
    is_running: bool,
    control_mode: TrainerControlMode,
    physics: RiderPhysics,
    hr_engine: HeartRateEngine,
    faults: FaultConfig,
    script_runner: PedalScriptRunner,
    cps_accum: CpsAccumulator,
    csc_accum: CscAccumulator,
    fec_rx_framer: FecRxFramer,
    fec_wind_mps: f64,
    fec_cw: f64,
    fec_command_seq: u8,
    fec_last_cmd_id: u8,
    fec_last_status_code: u8,
    fec_tx_toggle: bool,
    fec_update_event_count: u8,
    fec_accumulated_power: u16,
    fec_elapsed_quarter_secs: u8,

    subscriptions: BTreeMap<String, BTreeSet<String>>,
    connected_centrals: BTreeSet<String>,
    delayed_effects: VecDeque<DelayedEffect>,

    monotonic_ms: u64,
    ibd_accum_ms: u64,
    hr_accum_ms: u64,
    cps_accum_ms: u64,
    csc_accum_ms: u64,
    fec_accum_ms: u64,
    next_log_seq: u64,
    logs: VecDeque<ProtocolLogEntry>,
}

impl PeripheralEngine {
    pub fn new(config: EngineConfig) -> Self {
        let profile_spec = config.profile.spec();
        let faults = faults_from_profile(&profile_spec);
        let physics = RiderPhysics::new(
            config.is_pedaling,
            config.cadence_rpm,
            config.base_power_watts,
        );
        let hr_engine = HeartRateEngine::new(config.heart_rate_bpm);
        let battery_level = config.battery_level.min(100);

        let mut engine = Self {
            role: config.role,
            profile_spec,
            custom_advertising_name: config.advertising_name,
            include_dis: config.include_dis,
            include_bas: config.include_bas,
            battery_level,
            has_control: false,
            controlling_central: None,
            is_running: false,
            control_mode: TrainerControlMode::FreeRide,
            physics,
            hr_engine,
            faults,
            script_runner: PedalScriptRunner::new(),
            cps_accum: CpsAccumulator::default(),
            csc_accum: CscAccumulator::default(),
            fec_rx_framer: FecRxFramer::new(),
            fec_wind_mps: 0.0,
            fec_cw: 0.51,
            fec_command_seq: 0,
            fec_last_cmd_id: 0xFF,
            fec_last_status_code: 0xFF,
            fec_tx_toggle: false,
            fec_update_event_count: 0,
            fec_accumulated_power: 0,
            fec_elapsed_quarter_secs: 0,
            subscriptions: BTreeMap::new(),
            connected_centrals: BTreeSet::new(),
            delayed_effects: VecDeque::new(),
            monotonic_ms: 0,
            ibd_accum_ms: 0,
            hr_accum_ms: 0,
            cps_accum_ms: 0,
            csc_accum_ms: 0,
            fec_accum_ms: 0,
            next_log_seq: 1,
            logs: VecDeque::with_capacity(MAX_LOG_ENTRIES),
        };

        let adv = engine.sanitized_advertising_name();
        engine.push_log(
            LogDirection::Sys,
            "ENGINE",
            &[],
            format!(
                "初始化完成：角色={}，档位={}，广播名={}",
                engine.role.as_str(),
                engine.profile_spec.profile.as_str(),
                adv.name
            ),
        );
        engine
    }

    pub fn role(&self) -> DeviceRole {
        self.role
    }

    pub fn profile(&self) -> SimProfile {
        self.profile_spec.profile
    }

    pub fn profile_spec(&self) -> &ProfileSpec {
        &self.profile_spec
    }

    pub fn control_point_supports_indicate(&self) -> bool {
        !self.faults.guard4_notify_only
    }

    /// Returns the complete GATT service/characteristic topology and sanitized advertising spec.
    pub fn gatt_spec(&self) -> GattServerSpec {
        let adv = self.sanitized_advertising_name();
        let mut services = Vec::new();
        let mut advertised_service_uuids = Vec::new();

        if self.role.includes_ftms() {
            advertised_service_uuids.push(FTMS_SERVICE_SHORT.to_string());
            let indicate = self.control_point_supports_indicate();
            services.push(GattServiceSpec {
                uuid: FTMS_SERVICE_UUID.to_string(),
                short_uuid: FTMS_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: true,
                characteristics: vec![
                    GattCharSpec {
                        uuid: FTMS_FEATURE_UUID.to_string(),
                        short_uuid: FTMS_FEATURE_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_features().to_vec()),
                    },
                    GattCharSpec {
                        uuid: FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
                        short_uuid: FTMS_INDOOR_BIKE_DATA_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                    GattCharSpec {
                        uuid: FTMS_TRAINING_STATUS_UUID.to_string(),
                        short_uuid: FTMS_TRAINING_STATUS_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: Some(
                            encode_training_status(self.training_status()).to_vec(),
                        ),
                    },
                    GattCharSpec {
                        uuid: FTMS_SUPPORTED_RESISTANCE_RANGE_UUID.to_string(),
                        short_uuid: FTMS_SUPPORTED_RESISTANCE_RANGE_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(
                            encode_supported_resistance_range(self.profile_spec.resistance_range)
                                .to_vec(),
                        ),
                    },
                    GattCharSpec {
                        uuid: FTMS_SUPPORTED_POWER_RANGE_UUID.to_string(),
                        short_uuid: FTMS_SUPPORTED_POWER_RANGE_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(
                            encode_supported_power_range(self.profile_spec.power_range).to_vec(),
                        ),
                    },
                    GattCharSpec {
                        uuid: FTMS_CONTROL_POINT_UUID.to_string(),
                        short_uuid: FTMS_CONTROL_POINT_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: true,
                            write_without_response: false,
                            notify: !indicate,
                            indicate,
                        },
                        initial_value: None,
                    },
                    GattCharSpec {
                        uuid: FTMS_STATUS_UUID.to_string(),
                        short_uuid: FTMS_STATUS_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                ],
            });
        }

        if self.role.includes_hrs() {
            advertised_service_uuids.push(HRS_SERVICE_SHORT.to_string());
            services.push(GattServiceSpec {
                uuid: HRS_SERVICE_UUID.to_string(),
                short_uuid: HRS_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: true,
                characteristics: vec![
                    GattCharSpec {
                        uuid: HR_MEASUREMENT_UUID.to_string(),
                        short_uuid: HR_MEASUREMENT_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                    GattCharSpec {
                        uuid: BODY_SENSOR_LOCATION_UUID.to_string(),
                        short_uuid: BODY_SENSOR_LOCATION_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_body_sensor_location(BodySensorLocation::Chest)),
                    },
                ],
            });
        }

        if self.role.includes_cps() {
            advertised_service_uuids.push(CPS_SERVICE_SHORT.to_string());
            services.push(GattServiceSpec {
                uuid: CPS_SERVICE_UUID.to_string(),
                short_uuid: CPS_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: true,
                characteristics: vec![
                    GattCharSpec {
                        uuid: CPS_FEATURE_UUID.to_string(),
                        short_uuid: CPS_FEATURE_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_cps_features().to_vec()),
                    },
                    GattCharSpec {
                        uuid: CPS_MEASUREMENT_UUID.to_string(),
                        short_uuid: CPS_MEASUREMENT_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                ],
            });
        }

        if self.role.includes_csc() {
            advertised_service_uuids.push(CSC_SERVICE_SHORT.to_string());
            services.push(GattServiceSpec {
                uuid: CSC_SERVICE_UUID.to_string(),
                short_uuid: CSC_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: true,
                characteristics: vec![
                    GattCharSpec {
                        uuid: CSC_FEATURE_UUID.to_string(),
                        short_uuid: CSC_FEATURE_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_csc_features().to_vec()),
                    },
                    GattCharSpec {
                        uuid: CSC_MEASUREMENT_UUID.to_string(),
                        short_uuid: CSC_MEASUREMENT_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                ],
            });
        }

        if self.role.includes_fec() {
            advertised_service_uuids.push(FEC_SERVICE_SHORT.to_string());
            services.push(GattServiceSpec {
                uuid: FEC_SERVICE_UUID.to_string(),
                short_uuid: FEC_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: true,
                characteristics: vec![
                    GattCharSpec {
                        uuid: FEC_TX_UUID.to_string(),
                        short_uuid: FEC_TX_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: false,
                            write_without_response: false,
                            notify: true,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                    GattCharSpec {
                        uuid: FEC_RX_UUID.to_string(),
                        short_uuid: FEC_RX_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: false,
                            write: true,
                            write_without_response: true,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: None,
                    },
                ],
            });
        }

        if self.include_dis {
            services.push(GattServiceSpec {
                uuid: DIS_SERVICE_UUID.to_string(),
                short_uuid: DIS_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: false,
                characteristics: vec![
                    GattCharSpec {
                        uuid: DIS_MANUFACTURER_NAME_UUID.to_string(),
                        short_uuid: DIS_MANUFACTURER_NAME_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_dis_string(
                            &self.profile_spec.device_info.manufacturer_name,
                        )),
                    },
                    GattCharSpec {
                        uuid: DIS_MODEL_NUMBER_UUID.to_string(),
                        short_uuid: DIS_MODEL_NUMBER_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_dis_string(
                            &self.profile_spec.device_info.model_number,
                        )),
                    },
                    GattCharSpec {
                        uuid: DIS_FIRMWARE_REVISION_UUID.to_string(),
                        short_uuid: DIS_FIRMWARE_REVISION_SHORT.to_string(),
                        properties: GattCharProperties {
                            read: true,
                            write: false,
                            write_without_response: false,
                            notify: false,
                            indicate: false,
                        },
                        initial_value: Some(encode_dis_string(
                            &self.profile_spec.device_info.firmware_revision,
                        )),
                    },
                ],
            });
        }

        if self.include_bas {
            services.push(GattServiceSpec {
                uuid: BAS_SERVICE_UUID.to_string(),
                short_uuid: BAS_SERVICE_SHORT.to_string(),
                primary: true,
                advertise: false,
                characteristics: vec![GattCharSpec {
                    uuid: BAS_BATTERY_LEVEL_UUID.to_string(),
                    short_uuid: BAS_BATTERY_LEVEL_SHORT.to_string(),
                    properties: GattCharProperties {
                        read: true,
                        write: false,
                        write_without_response: false,
                        notify: true,
                        indicate: false,
                    },
                    initial_value: Some(encode_battery_level(self.battery_level)),
                }],
            });
        }

        GattServerSpec {
            advertising_name: adv.name,
            advertising_name_truncated: adv.was_truncated,
            advertised_service_uuids,
            services,
        }
    }

    /// Advances the simulation clock by `dt_ms`, updates physics/HR, flushes delayed
    /// `0x2AD9`/`0x2ADA` responses, and emits 4Hz `0x2AD2` and 1Hz `0x2A37` updates.
    pub fn on_tick(&mut self, dt_ms: u32) -> Vec<PeripheralEffect> {
        let mut effects = Vec::new();
        let dt_u64 = u64::from(dt_ms);
        self.monotonic_ms = self.monotonic_ms.saturating_add(dt_u64);

        if dt_ms > 0 {
            if let Some((step, changed)) = self.script_runner.advance(dt_ms) {
                self.apply_script_step(&step);
                if changed {
                    self.push_log(
                        LogDirection::Sys,
                        "SCRIPT",
                        &[],
                        format!(
                            "脚本步骤 {}/{}: pedal={}, cadence={:.0}rpm, power={:.0}W",
                            self.script_runner.step_index() + 1,
                            self.script_runner.step_total(),
                            if step.is_pedaling { "on" } else { "off" },
                            step.cadence_rpm,
                            step.base_power_watts
                        ),
                    );
                }
            }

            let dt_sec = f64::from(dt_ms) / 1000.0;
            self.physics.step(dt_sec, &self.control_mode);
            self.hr_engine
                .step(dt_sec, self.physics.current_power_watts);
            self.cps_accum.advance(
                dt_sec,
                self.physics.current_cadence_rpm,
                self.physics.current_speed_kmh,
            );
            self.csc_accum.advance(
                dt_sec,
                self.physics.current_cadence_rpm,
                self.physics.current_speed_kmh,
            );
        }

        // Flush delayed Control Point / Status responses whose delay window has elapsed.
        let mut remaining = VecDeque::with_capacity(self.delayed_effects.len());
        let pending = std::mem::take(&mut self.delayed_effects);
        for item in pending {
            if item.due_at_ms <= self.monotonic_ms {
                self.push_log_raw(
                    LogDirection::Tx,
                    item.log_characteristic,
                    item.log_hex,
                    item.log_decoded,
                );
                effects.push(item.effect);
            } else {
                remaining.push_back(item);
            }
        }
        self.delayed_effects = remaining;

        if dt_ms == 0 {
            return effects;
        }

        // 4 Hz FTMS Indoor Bike Data (`0x2AD2`).
        self.ibd_accum_ms = self.ibd_accum_ms.saturating_add(dt_u64);
        if self.ibd_accum_ms >= IBD_INTERVAL_MS {
            self.ibd_accum_ms %= IBD_INTERVAL_MS;
            if self.role.includes_ftms()
                && !self.faults.zombie_silent
                && self.has_subscribers(FTMS_INDOOR_BIKE_DATA_SHORT)
            {
                let power_w = self
                    .faults
                    .power_spike_watts
                    .unwrap_or_else(|| self.physics.instant_power_i16());
                let payload = encode_indoor_bike_data(
                    self.physics.current_speed_kmh,
                    self.physics.current_cadence_rpm,
                    self.physics.total_distance_u32(),
                    power_w,
                )
                .to_vec();
                effects.push(PeripheralEffect::NotifyOrIndicate {
                    char_uuid: FTMS_INDOOR_BIKE_DATA_UUID.to_string(),
                    payload,
                    is_indication: false,
                    is_control_critical: false,
                    target_central_id: None,
                    log_label: format!("IBD({power_w}W)"),
                });
            }
        }

        // 1 Hz Heart Rate Measurement (`0x2A37`).
        self.hr_accum_ms = self.hr_accum_ms.saturating_add(dt_u64);
        if self.hr_accum_ms >= HR_INTERVAL_MS {
            let full_seconds_ms = (self.hr_accum_ms / HR_INTERVAL_MS) * HR_INTERVAL_MS;
            self.hr_accum_ms %= HR_INTERVAL_MS;
            if self.role.includes_hrs()
                && !self.faults.zombie_silent
                && self.has_subscribers(HR_MEASUREMENT_SHORT)
            {
                let bpm = self.hr_engine.current_bpm_u16();
                let contact_supported =
                    self.profile_spec.hr_contact_supported || self.faults.hr_contact_lost;
                let contact_detected = !self.faults.hr_contact_lost;
                let rr = if self.faults.hr_include_rr {
                    self.hr_engine
                        .generate_rr_intervals_1024(full_seconds_ms as f64 / 1000.0)
                } else {
                    Vec::new()
                };
                let payload = encode_heart_rate_measurement(
                    bpm,
                    self.faults.hr_16bit_format,
                    contact_supported,
                    contact_detected,
                    &rr,
                );
                effects.push(PeripheralEffect::NotifyOrIndicate {
                    char_uuid: HR_MEASUREMENT_UUID.to_string(),
                    payload,
                    is_indication: false,
                    is_control_critical: false,
                    target_central_id: None,
                    log_label: format!("HR({bpm}bpm)"),
                });
            }
        }

        // 1 Hz Cycling Power Measurement (`0x2A63`).
        self.cps_accum_ms = self.cps_accum_ms.saturating_add(dt_u64);
        if self.cps_accum_ms >= CPS_INTERVAL_MS {
            self.cps_accum_ms %= CPS_INTERVAL_MS;
            if self.role.includes_cps()
                && !self.faults.zombie_silent
                && self.has_subscribers(CPS_MEASUREMENT_SHORT)
            {
                let power_w = self.cps_effective_power_i16();
                let payload = encode_cps_measurement(
                    power_w,
                    Some(50.0),
                    Some(self.cps_accum.wheel_data()),
                    Some(self.cps_accum.crank_data()),
                );
                effects.push(PeripheralEffect::NotifyOrIndicate {
                    char_uuid: CPS_MEASUREMENT_UUID.to_string(),
                    payload,
                    is_indication: false,
                    is_control_critical: false,
                    target_central_id: None,
                    log_label: format!("CPS({power_w}W)"),
                });
            }
        }

        // 1 Hz Cycling Speed & Cadence Measurement (`0x2A5B`).
        self.csc_accum_ms = self.csc_accum_ms.saturating_add(dt_u64);
        if self.csc_accum_ms >= CSC_INTERVAL_MS {
            self.csc_accum_ms %= CSC_INTERVAL_MS;
            if self.role.includes_csc()
                && !self.faults.zombie_silent
                && self.has_subscribers(CSC_MEASUREMENT_SHORT)
            {
                let wheel = self.csc_accum.wheel_data();
                let crank = self.csc_accum.crank_data();
                let payload = encode_csc_measurement(Some(wheel), Some(crank));
                effects.push(PeripheralEffect::NotifyOrIndicate {
                    char_uuid: CSC_MEASUREMENT_UUID.to_string(),
                    payload,
                    is_indication: false,
                    is_control_critical: false,
                    target_central_id: None,
                    log_label: format!("CSC(w={}, c={})", wheel.0, crank.0),
                });
            }
        }

        // 4 Hz ANT+ FE-C TX (`6e40fec2`, alternating Page `0x19` & Page `0x10`).
        self.fec_accum_ms = self.fec_accum_ms.saturating_add(dt_u64);
        if self.fec_accum_ms >= FEC_INTERVAL_MS {
            let quarters = (self.fec_accum_ms / FEC_INTERVAL_MS) as u8;
            self.fec_accum_ms %= FEC_INTERVAL_MS;
            self.fec_elapsed_quarter_secs = self.fec_elapsed_quarter_secs.wrapping_add(quarters);
            if self.role.includes_fec()
                && !self.faults.zombie_silent
                && self.has_subscribers(FEC_TX_SHORT)
            {
                let (payload, log_label) = if !self.fec_tx_toggle {
                    let power_w = self
                        .faults
                        .power_spike_watts
                        .unwrap_or_else(|| self.physics.instant_power_i16());
                    self.fec_update_event_count = self.fec_update_event_count.wrapping_add(1);
                    self.fec_accumulated_power = self
                        .fec_accumulated_power
                        .wrapping_add(power_w.max(0) as u16);
                    let frame = encode_specific_trainer_data(
                        self.fec_update_event_count,
                        self.physics.current_cadence_rpm,
                        power_w,
                        self.fec_accumulated_power,
                    );
                    (frame.to_vec(), format!("FEC_P19({power_w}W)"))
                } else {
                    let dist_mod = (self.physics.total_distance_u32() & 0xFF) as u8;
                    let frame = encode_general_fe_data(
                        self.physics.current_speed_kmh,
                        self.fec_elapsed_quarter_secs,
                        dist_mod,
                    );
                    (
                        frame.to_vec(),
                        format!("FEC_P10({:.1}km/h)", self.physics.current_speed_kmh),
                    )
                };
                self.fec_tx_toggle = !self.fec_tx_toggle;
                effects.push(PeripheralEffect::NotifyOrIndicate {
                    char_uuid: FEC_TX_UUID.to_string(),
                    payload,
                    is_indication: false,
                    is_control_critical: false,
                    target_central_id: None,
                    log_label,
                });
            }
        }

        effects
    }

    /// Handles an inbound GATT read request for any supported characteristic UUID.
    pub fn on_read_request(&mut self, char_uuid: &str) -> ReadOutcome {
        let short = short_uuid(char_uuid);
        match short.as_str() {
            FTMS_FEATURE_SHORT if self.role.includes_ftms() => {
                let data = encode_features().to_vec();
                self.push_log(LogDirection::Rx, &short, &data, "READ FTMS_FEATURE");
                ReadOutcome::Value { data }
            }
            FTMS_SUPPORTED_POWER_RANGE_SHORT if self.role.includes_ftms() => {
                let data = encode_supported_power_range(self.profile_spec.power_range).to_vec();
                self.push_log(
                    LogDirection::Rx,
                    &short,
                    &data,
                    "READ SUPPORTED_POWER_RANGE",
                );
                ReadOutcome::Value { data }
            }
            FTMS_SUPPORTED_RESISTANCE_RANGE_SHORT if self.role.includes_ftms() => {
                let data =
                    encode_supported_resistance_range(self.profile_spec.resistance_range).to_vec();
                self.push_log(
                    LogDirection::Rx,
                    &short,
                    &data,
                    "READ SUPPORTED_RESISTANCE_RANGE",
                );
                ReadOutcome::Value { data }
            }
            FTMS_TRAINING_STATUS_SHORT if self.role.includes_ftms() => {
                let data = encode_training_status(self.training_status()).to_vec();
                ReadOutcome::Value { data }
            }
            BODY_SENSOR_LOCATION_SHORT if self.role.includes_hrs() => {
                let data = encode_body_sensor_location(BodySensorLocation::Chest);
                ReadOutcome::Value { data }
            }
            CPS_FEATURE_SHORT if self.role.includes_cps() => {
                let data = encode_cps_features().to_vec();
                self.push_log(LogDirection::Rx, &short, &data, "READ CPS_FEATURE");
                ReadOutcome::Value { data }
            }
            CSC_FEATURE_SHORT if self.role.includes_csc() => {
                let data = encode_csc_features().to_vec();
                self.push_log(LogDirection::Rx, &short, &data, "READ CSC_FEATURE");
                ReadOutcome::Value { data }
            }
            DIS_MANUFACTURER_NAME_SHORT if self.include_dis => ReadOutcome::Value {
                data: encode_dis_string(&self.profile_spec.device_info.manufacturer_name),
            },
            DIS_MODEL_NUMBER_SHORT if self.include_dis => ReadOutcome::Value {
                data: encode_dis_string(&self.profile_spec.device_info.model_number),
            },
            DIS_FIRMWARE_REVISION_SHORT if self.include_dis => ReadOutcome::Value {
                data: encode_dis_string(&self.profile_spec.device_info.firmware_revision),
            },
            BAS_BATTERY_LEVEL_SHORT if self.include_bas => ReadOutcome::Value {
                data: encode_battery_level(self.battery_level),
            },
            FTMS_CONTROL_POINT_SHORT
            | FTMS_INDOOR_BIKE_DATA_SHORT
            | FTMS_STATUS_SHORT
            | HR_MEASUREMENT_SHORT
            | CPS_MEASUREMENT_SHORT
            | CSC_MEASUREMENT_SHORT
            | FEC_TX_SHORT
            | FEC_RX_SHORT => ReadOutcome::AttError {
                code: 0x02,
                reason: format!("read not permitted for {short}"),
            },
            _ => ReadOutcome::AttError {
                code: 0x0A,
                reason: format!("characteristic not found: {short}"),
            },
        }
    }

    /// Handles an inbound GATT write request (`0x2AD9` FTMS Control Point or `6e40fec3` FE-C RX).
    pub fn on_write_request(
        &mut self,
        central_id: &str,
        char_uuid: &str,
        payload: &[u8],
    ) -> Vec<PeripheralEffect> {
        let short = short_uuid(char_uuid);
        self.connected_centrals.insert(central_id.to_string());

        if short == FEC_RX_SHORT && self.role.includes_fec() {
            return self.handle_fec_rx_write(central_id, payload);
        }

        if short != FTMS_CONTROL_POINT_SHORT || !self.role.includes_ftms() {
            self.push_log(
                LogDirection::Rx,
                &short,
                payload,
                format!("忽略非控制点写入 (central={central_id})"),
            );
            return Vec::new();
        }

        let request = parse_control_point_request(payload);
        let req_opcode = request.opcode_byte();
        self.push_log(
            LogDirection::Rx,
            FTMS_CONTROL_POINT_SHORT,
            payload,
            request.describe(),
        );

        if self.faults.timeout {
            self.push_log(
                LogDirection::Sys,
                FTMS_CONTROL_POINT_SHORT,
                &[],
                "超时故障已激活：静默丢弃 0x2AD9 Indication 响应",
            );
            return Vec::new();
        }

        if let Some(&forced_code) = self.faults.opcode_overrides.get(&req_opcode) {
            return self.emit_control_point_outcome(central_id, req_opcode, forced_code, None);
        }

        let (result_code, status_event) = self.process_ftms_request(central_id, request);
        self.emit_control_point_outcome(central_id, req_opcode, result_code, status_event)
    }

    /// Records a central subscribing to or unsubscribing from a characteristic's CCCD.
    pub fn on_subscription_changed(&mut self, central_id: &str, char_uuid: &str, subscribed: bool) {
        let short = short_uuid(char_uuid);
        if subscribed {
            self.connected_centrals.insert(central_id.to_string());
            self.subscriptions
                .entry(short.clone())
                .or_default()
                .insert(central_id.to_string());
        } else if let Some(set) = self.subscriptions.get_mut(&short) {
            set.remove(central_id);
            if set.is_empty() {
                self.subscriptions.remove(&short);
            }
        }
        let action = if subscribed { "已订阅" } else { "已退订" };
        self.push_log(
            LogDirection::Sys,
            &short,
            &[],
            format!("主机 {central_id} {action} {short}"),
        );
    }

    /// Cleans up subscriptions, pending delayed indications, and control ownership on disconnect.
    pub fn on_central_disconnected(&mut self, central_id: &str) {
        self.connected_centrals.remove(central_id);
        for set in self.subscriptions.values_mut() {
            set.remove(central_id);
        }
        self.subscriptions.retain(|_, set| !set.is_empty());

        if self.connected_centrals.is_empty() {
            self.delayed_effects.clear();
        } else {
            self.delayed_effects.retain(|item| match &item.effect {
                PeripheralEffect::NotifyOrIndicate {
                    target_central_id: Some(target),
                    ..
                } => target != central_id,
                _ => true,
            });
        }

        let lost_controller = self
            .controlling_central
            .as_deref()
            .is_some_and(|c| c == central_id);
        if lost_controller || self.connected_centrals.is_empty() {
            self.has_control = false;
            self.controlling_central = None;
            self.is_running = false;
            self.control_mode = TrainerControlMode::FreeRide;
        }

        self.push_log(
            LogDirection::Sys,
            "LINK",
            &[],
            format!("主机 {central_id} 已断开连接"),
        );
    }

    /// Applies an operator/CLI/GUI/HTTP command and returns any host side effects.
    pub fn apply_command(&mut self, command: SimCommand) -> Vec<PeripheralEffect> {
        match command {
            SimCommand::SetRole { role } => {
                if self.role == role {
                    return Vec::new();
                }
                self.role = role;
                self.reset_link_state();
                self.push_log(
                    LogDirection::Sys,
                    "ROLE",
                    &[],
                    format!(
                        "切换设备角色 -> {} ({})",
                        role.as_str(),
                        role.display_name()
                    ),
                );
                vec![PeripheralEffect::RebuildGattAndAdvertise {
                    reason: format!("role changed to {}", role.as_str()),
                }]
            }
            SimCommand::SetProfile { profile } => {
                let prev_indicate = self.control_point_supports_indicate();
                let prev_adv = self.sanitized_advertising_name().name;
                let prev_role = self.role;

                self.profile_spec = profile.spec();
                self.faults = faults_from_profile(&self.profile_spec);
                self.battery_level = self.profile_spec.default_battery_level;

                if profile == SimProfile::PolarH10 && !self.role.includes_hrs() {
                    self.role = DeviceRole::HrOnly;
                } else if (profile != SimProfile::PolarH10 && self.role == DeviceRole::HrOnly)
                    || (matches!(
                        profile,
                        SimProfile::MageneStrict | SimProfile::WahooRollr | SimProfile::Guard4Bad
                    ) && !self.role.includes_ftms())
                {
                    self.role = DeviceRole::TrainerOnly;
                }

                let new_indicate = self.control_point_supports_indicate();
                let new_adv = self.sanitized_advertising_name().name;
                let needs_rebuild =
                    prev_indicate != new_indicate || prev_adv != new_adv || prev_role != self.role;

                self.delayed_effects.clear();
                self.push_log(
                    LogDirection::Sys,
                    "PROFILE",
                    &[],
                    format!("切换档案 -> {}（{}）", profile.as_str(), profile.summary()),
                );
                if needs_rebuild {
                    self.reset_link_state();
                    vec![PeripheralEffect::RebuildGattAndAdvertise {
                        reason: format!("profile changed to {}", profile.as_str()),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::SetAdvertisingName { name } => {
                self.custom_advertising_name = Some(name);
                let sanitized = self.sanitized_advertising_name();
                self.reset_link_state();
                self.push_log(
                    LogDirection::Sys,
                    "ADV",
                    &[],
                    format!(
                        "更新广播名 -> {}{}",
                        sanitized.name,
                        if sanitized.was_truncated {
                            "（已按 UTF-8 16B 边界安全截断）"
                        } else {
                            ""
                        }
                    ),
                );
                vec![PeripheralEffect::RebuildGattAndAdvertise {
                    reason: "advertising name updated".to_string(),
                }]
            }
            SimCommand::SetPedaling { enabled } => {
                self.physics.is_pedaling = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "RIDER",
                    &[],
                    if enabled {
                        "恢复蹬踏"
                    } else {
                        "已停脚（功率与踏频将平滑归零）"
                    },
                );
                Vec::new()
            }
            SimCommand::SetCadence { rpm } => {
                let clamped = rpm.clamp(0.0, 200.0);
                self.physics.target_cadence_rpm = clamped;
                self.push_log(
                    LogDirection::Sys,
                    "RIDER",
                    &[],
                    format!("设定目标踏频 -> {clamped:.1} rpm"),
                );
                Vec::new()
            }
            SimCommand::SetBasePower { watts } => {
                let clamped = watts.clamp(0.0, 2000.0);
                self.physics.baseline_power_watts = clamped;
                self.push_log(
                    LogDirection::Sys,
                    "RIDER",
                    &[],
                    format!("设定基础功率 -> {clamped:.0} W"),
                );
                Vec::new()
            }
            SimCommand::SetHeartRateManual { bpm } => {
                self.hr_engine.set_manual(bpm);
                self.push_log(
                    LogDirection::Sys,
                    "HR",
                    &[],
                    format!("设定手动心率 -> {} bpm", self.hr_engine.current_bpm_u16()),
                );
                Vec::new()
            }
            SimCommand::SetHeartRatePowerLinked {
                hr_rest,
                hr_max,
                p_ref,
                speed_multiplier,
            } => {
                let effective_speed = if !speed_multiplier.is_finite() || speed_multiplier <= 0.0 {
                    self.hr_engine.speed_multiplier()
                } else {
                    speed_multiplier
                };
                self.hr_engine
                    .set_power_linked(hr_rest, hr_max, p_ref, effective_speed);
                let applied_speed = self.hr_engine.speed_multiplier();
                self.push_log(
                    LogDirection::Sys,
                    "HR",
                    &[],
                    format!(
                        "启用功率-心率生理滞后联动 (rest={hr_rest:.0}, max={hr_max:.0}, p_ref={p_ref:.0}W, speed={applied_speed:.1}x)"
                    ),
                );
                Vec::new()
            }
            SimCommand::SetBatteryLevel { percent } => {
                self.battery_level = percent.min(100);
                let mut effects = Vec::new();
                if self.include_bas && self.has_subscribers(BAS_BATTERY_LEVEL_SHORT) {
                    effects.push(PeripheralEffect::NotifyOrIndicate {
                        char_uuid: BAS_BATTERY_LEVEL_UUID.to_string(),
                        payload: encode_battery_level(self.battery_level),
                        is_indication: false,
                        is_control_critical: false,
                        target_central_id: None,
                        log_label: format!("BAS({}%)", self.battery_level),
                    });
                }
                effects
            }
            SimCommand::SetFaultConfig { config } => {
                let prev_guard4 = self.faults.guard4_notify_only;
                let prev_rollover = self.faults.counter_rollover_test;
                self.faults = config;
                if !prev_rollover && self.faults.counter_rollover_test {
                    self.cps_accum.seed_near_rollover();
                    self.csc_accum.seed_near_rollover();
                }
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("更新故障配置: [{}]", self.faults.summary_tags().join(", ")),
                );
                if prev_guard4 != self.faults.guard4_notify_only && self.role.includes_ftms() {
                    self.reset_link_state();
                    vec![PeripheralEffect::RebuildGattAndAdvertise {
                        reason: "guard4 notify-only toggle changed".to_string(),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::SetFaultTimeout { enabled } => {
                self.faults.timeout = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("超时故障 -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetFaultZombie { enabled } => {
                self.faults.zombie_silent = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("僵尸静默故障 -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetFaultGuard4 { enabled } => {
                let changed = self.faults.guard4_notify_only != enabled;
                self.faults.guard4_notify_only = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("护栏 #4 仅 Notify 故障 -> {}", on_off(enabled)),
                );
                if changed && self.role.includes_ftms() {
                    self.reset_link_state();
                    vec![PeripheralEffect::RebuildGattAndAdvertise {
                        reason: format!("guard4_notify_only={enabled}"),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::SetFaultResetUnsupported { enabled } => {
                if enabled {
                    self.faults.opcode_overrides.insert(
                        FtmsOpCode::Reset.as_u8(),
                        FtmsResultCode::NotSupported.as_u8(),
                    );
                } else {
                    self.faults
                        .opcode_overrides
                        .remove(&FtmsOpCode::Reset.as_u8());
                }
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("Reset 返回 0x02 NOT_SUPPORTED -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetFaultResponseDelayMs { delay_ms } => {
                self.faults.response_delay_ms = delay_ms;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("控制点响应延迟 -> {delay_ms} ms"),
                );
                Vec::new()
            }
            SimCommand::SetFaultPowerSpike { watts } => {
                self.faults.power_spike_watts = watts;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    match watts {
                        Some(w) => format!("功率尖峰注入 -> {w} W"),
                        None => "已关闭功率尖峰注入".to_string(),
                    },
                );
                Vec::new()
            }
            SimCommand::SetFaultOpcodeOverride {
                opcode,
                result_code,
            } => {
                match result_code {
                    Some(code) => {
                        self.faults.opcode_overrides.insert(opcode, code);
                        self.push_log(
                            LogDirection::Sys,
                            "FAULT",
                            &[],
                            format!(
                                "操作码覆写 {} -> {}",
                                opcode_name(opcode),
                                result_code_name(code)
                            ),
                        );
                    }
                    None => {
                        self.faults.opcode_overrides.remove(&opcode);
                        self.push_log(
                            LogDirection::Sys,
                            "FAULT",
                            &[],
                            format!("清除操作码覆写 {}", opcode_name(opcode)),
                        );
                    }
                }
                Vec::new()
            }
            SimCommand::SetFaultHrContactLost { enabled } => {
                self.faults.hr_contact_lost = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("心率带接触丢失 -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetFaultHr16Bit { enabled } => {
                self.faults.hr_16bit_format = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("16-bit 心率编码 -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetFaultHrIncludeRr { enabled } => {
                self.faults.hr_include_rr = enabled;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!("RR 间期输出 -> {}", on_off(enabled)),
                );
                Vec::new()
            }
            SimCommand::SetScriptPreset { preset } => {
                if let Some(first_step) = self.script_runner.set_preset(preset) {
                    self.apply_script_step(&first_step);
                }
                self.push_log(
                    LogDirection::Sys,
                    "SCRIPT",
                    &[],
                    format!(
                        "切换踩踏脚本 -> {} ({}, 共 {} 步)",
                        preset.as_str(),
                        preset.display_name(),
                        self.script_runner.step_total()
                    ),
                );
                Vec::new()
            }
            SimCommand::LoadCustomScriptJson { json } => {
                match self.script_runner.load_custom_json(&json) {
                    Ok(first_step) => {
                        self.apply_script_step(&first_step);
                        self.push_log(
                            LogDirection::Sys,
                            "SCRIPT",
                            &[],
                            format!(
                                "已加载自定义踩踏脚本（共 {} 步）",
                                self.script_runner.step_total()
                            ),
                        );
                    }
                    Err(err) => {
                        self.push_log(
                            LogDirection::Sys,
                            "SCRIPT",
                            &[],
                            format!("自定义踩踏脚本加载失败: {err}"),
                        );
                    }
                }
                Vec::new()
            }
            SimCommand::SetHrSpeedMultiplier { multiplier } => {
                self.hr_engine.set_speed_multiplier(multiplier);
                self.push_log(
                    LogDirection::Sys,
                    "HR",
                    &[],
                    format!(
                        "设定心率生理滞后倍速 -> {:.1}x",
                        self.hr_engine.speed_multiplier()
                    ),
                );
                Vec::new()
            }
            SimCommand::SetFaultCounterRollover { enabled } => {
                self.faults.counter_rollover_test = enabled;
                if enabled {
                    self.cps_accum.seed_near_rollover();
                    self.csc_accum.seed_near_rollover();
                }
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    format!(
                        "16-bit 计数器溢出测试 -> {}{}",
                        on_off(enabled),
                        if enabled {
                            "（已将 CPS/CSC 置为 65530 转 / 65024 ticks）"
                        } else {
                            ""
                        }
                    ),
                );
                Vec::new()
            }
            SimCommand::SetFaultNegativePowerDrift { watts } => {
                self.faults.negative_power_drift_watts = watts;
                self.push_log(
                    LogDirection::Sys,
                    "FAULT",
                    &[],
                    match watts {
                        Some(w) => format!("CPS 负功率零漂注入 -> {w} W（停脚/空转时生效）"),
                        None => "已关闭 CPS 负功率零漂注入".to_string(),
                    },
                );
                Vec::new()
            }
            SimCommand::ClearFaults => {
                let prev_guard4 = self.faults.guard4_notify_only;
                self.faults.clear();
                self.push_log(LogDirection::Sys, "FAULT", &[], "已清除全部运行期故障开关");
                if prev_guard4 && self.role.includes_ftms() {
                    self.reset_link_state();
                    vec![PeripheralEffect::RebuildGattAndAdvertise {
                        reason: "cleared guard4 fault".to_string(),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::EmitControlPermissionLost => {
                self.has_control = false;
                self.controlling_central = None;
                let event = FtmsStatusEvent::ControlPermissionLost;
                let payload = event.encode();
                self.push_log(
                    LogDirection::Tx,
                    FTMS_STATUS_SHORT,
                    &payload,
                    event.describe(),
                );
                if self.role.includes_ftms() {
                    vec![PeripheralEffect::NotifyOrIndicate {
                        char_uuid: FTMS_STATUS_UUID.to_string(),
                        payload,
                        is_indication: false,
                        is_control_critical: true,
                        target_central_id: None,
                        log_label: "STATUS(CONTROL_PERMISSION_LOST)".to_string(),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::EmitStoppedByUser { pause } => {
                let control_info = if pause { 0x02 } else { 0x01 };
                self.is_running = false;
                if !pause {
                    self.control_mode = TrainerControlMode::FreeRide;
                }
                let event = FtmsStatusEvent::StoppedOrPausedByUser { control_info };
                let payload = event.encode();
                self.push_log(
                    LogDirection::Tx,
                    FTMS_STATUS_SHORT,
                    &payload,
                    event.describe(),
                );
                if self.role.includes_ftms() {
                    vec![PeripheralEffect::NotifyOrIndicate {
                        char_uuid: FTMS_STATUS_UUID.to_string(),
                        payload,
                        is_indication: false,
                        is_control_critical: true,
                        target_central_id: None,
                        log_label: "STATUS(STOPPED_OR_PAUSED_BY_USER)".to_string(),
                    }]
                } else {
                    Vec::new()
                }
            }
            SimCommand::DropConnection { resume_after_ms } => {
                self.reset_link_state();
                self.push_log(
                    LogDirection::Sys,
                    "LINK",
                    &[],
                    match resume_after_ms {
                        Some(ms) => format!("主动触发无线闪断（{ms}ms 后恢复广播）"),
                        None => "主动触发无线闪断并断开全部主机".to_string(),
                    },
                );
                vec![PeripheralEffect::DisconnectAll {
                    reason: "operator requested wireless drop".to_string(),
                    resume_after_ms,
                }]
            }
        }
    }

    /// Returns a complete UI/CLI/HTTP snapshot of the engine state.
    pub fn snapshot(&self) -> SimUiSnapshot {
        let adv = self.sanitized_advertising_name();
        let subscribed_counts: HashMap<String, u32> = self
            .subscriptions
            .iter()
            .map(|(k, v)| (k.clone(), u32::try_from(v.len()).unwrap_or(u32::MAX)))
            .collect();
        let power_w = if self.role.includes_cps() {
            self.cps_effective_power_i16()
        } else {
            self.faults
                .power_spike_watts
                .unwrap_or_else(|| self.physics.instant_power_i16())
        };
        SimUiSnapshot {
            role: self.role,
            profile: self.profile_spec.profile,
            advertising_name: adv.name,
            advertising_name_truncated: adv.was_truncated,
            control_point_indicate: self.control_point_supports_indicate(),
            has_control: self.has_control,
            is_running: self.is_running,
            is_pedaling: self.physics.is_pedaling,
            control_mode_label: self.control_mode.label(),
            control_mode: self.control_mode.clone(),
            power_range: self.profile_spec.power_range,
            resistance_range: self.profile_spec.resistance_range,
            instant_power_watts: power_w,
            instant_cadence_rpm: self.physics.current_cadence_rpm,
            instant_speed_kmh: self.physics.current_speed_kmh,
            total_distance_meters: self.physics.total_distance_u32(),
            heart_rate_bpm: self.hr_engine.current_bpm_u16(),
            heart_rate_power_linked: self.hr_engine.is_power_linked(),
            battery_level: self.battery_level,
            subscribed_counts,
            connected_central_count: u32::try_from(self.connected_centrals.len())
                .unwrap_or(u32::MAX),
            active_faults: self.faults.clone(),
            monotonic_ms: self.monotonic_ms,
            latest_log_seq: self.next_log_seq.saturating_sub(1),
            active_script: self.script_runner.active_preset(),
            script_name: self.script_runner.script_name(),
            script_steps: self.script_runner.steps().to_vec(),
            script_step_index: self.script_runner.step_index(),
            script_step_total: self.script_runner.step_total(),
            script_step_elapsed_ms: self.script_runner.elapsed_in_step_ms(),
            script_total_elapsed_ms: self.script_runner.total_elapsed_ms(),
            script_total_duration_ms: self.script_runner.total_duration_ms(),
            hr_speed_multiplier: self.hr_engine.speed_multiplier(),
            cps_crank_revs: self.cps_accum.crank_revs(),
            csc_wheel_revs: self.csc_accum.wheel_revs(),
        }
    }

    /// Returns all buffered protocol log entries with `entry.seq > since_seq`.
    pub fn logs_since(&self, since_seq: u64) -> Vec<ProtocolLogEntry> {
        self.logs
            .iter()
            .filter(|entry| entry.seq > since_seq)
            .cloned()
            .collect()
    }

    // -----------------------------------------------------------------------
    // Internal helpers
    // -----------------------------------------------------------------------

    fn apply_script_step(&mut self, step: &crate::script::ScriptStep) {
        self.physics.is_pedaling = step.is_pedaling;
        self.physics.target_cadence_rpm = step.cadence_rpm.clamp(0.0, 200.0);
        self.physics.baseline_power_watts = step.base_power_watts.clamp(0.0, 2000.0);
    }

    fn cps_effective_power_i16(&self) -> i16 {
        if let Some(spike) = self.faults.power_spike_watts {
            return spike;
        }
        let base_power = self.physics.instant_power_i16();
        if let Some(drift) = self.faults.negative_power_drift_watts
            && (!self.physics.is_pedaling || base_power == 0)
        {
            return drift;
        }
        base_power
    }

    fn handle_fec_rx_write(&mut self, central_id: &str, payload: &[u8]) -> Vec<PeripheralEffect> {
        let pages = self.fec_rx_framer.push(payload);
        if pages.is_empty() {
            self.push_log(
                LogDirection::Rx,
                FEC_RX_SHORT,
                payload,
                format!("FE-C RX 分片缓存或校验未通过 (central={central_id})"),
            );
            return Vec::new();
        }

        let mut effects = Vec::new();
        for page in pages {
            let req = parse_fec_rx_page(&page);
            let page_id = req.page_id();
            self.push_log(LogDirection::Rx, FEC_RX_SHORT, &page, req.describe());

            if self.faults.timeout {
                self.push_log(
                    LogDirection::Sys,
                    FEC_RX_SHORT,
                    &[],
                    "超时故障已激活：静默丢弃 FE-C TX 响应帧",
                );
                continue;
            }

            if let Some(&forced_code) = self.faults.opcode_overrides.get(&page_id) {
                self.fec_command_seq = self.fec_command_seq.wrapping_add(1);
                self.fec_last_cmd_id = page_id;
                self.fec_last_status_code = forced_code;
                let frame = encode_command_status(page_id, self.fec_command_seq, forced_code);
                let decoded = format!(
                    "FE-C STATUS({} -> {})",
                    fec_page_name(page_id),
                    fec_status_name(forced_code)
                );
                self.enqueue_or_emit_fec_tx(central_id, frame.to_vec(), decoded, &mut effects);
                continue;
            }

            match req {
                FecControlRequest::RequestDataPage { requested_page } => {
                    let (frame, decoded) = match requested_page {
                        FEC_PAGE_FE_CAPABILITIES => (
                            encode_fe_capabilities(true, true, true, Some(1000)).to_vec(),
                            "FE-C CAPABILITIES(basic|power|sim, max=1000N)".to_string(),
                        ),
                        FEC_PAGE_COMMAND_STATUS => (
                            encode_command_status(
                                self.fec_last_cmd_id,
                                self.fec_command_seq,
                                self.fec_last_status_code,
                            )
                            .to_vec(),
                            format!(
                                "FE-C STATUS(last=0x{:02X}, seq={}, status={})",
                                self.fec_last_cmd_id,
                                self.fec_command_seq,
                                fec_status_name(self.fec_last_status_code)
                            ),
                        ),
                        FEC_PAGE_GENERAL_FE_DATA => {
                            let dist_mod = (self.physics.total_distance_u32() & 0xFF) as u8;
                            (
                                encode_general_fe_data(
                                    self.physics.current_speed_kmh,
                                    self.fec_elapsed_quarter_secs,
                                    dist_mod,
                                )
                                .to_vec(),
                                format!("FE-C P10({:.1}km/h)", self.physics.current_speed_kmh),
                            )
                        }
                        FEC_PAGE_SPECIFIC_TRAINER_DATA => {
                            let power_w = self
                                .faults
                                .power_spike_watts
                                .unwrap_or_else(|| self.physics.instant_power_i16());
                            (
                                encode_specific_trainer_data(
                                    self.fec_update_event_count,
                                    self.physics.current_cadence_rpm,
                                    power_w,
                                    self.fec_accumulated_power,
                                )
                                .to_vec(),
                                format!("FE-C P19({power_w}W)"),
                            )
                        }
                        other => {
                            self.fec_command_seq = self.fec_command_seq.wrapping_add(1);
                            self.fec_last_cmd_id = page_id;
                            self.fec_last_status_code = FEC_STATUS_NOT_SUPPORTED;
                            (
                                encode_command_status(
                                    page_id,
                                    self.fec_command_seq,
                                    FEC_STATUS_NOT_SUPPORTED,
                                )
                                .to_vec(),
                                format!("FE-C REQUEST_PAGE(0x{other:02X} -> NOT_SUPPORTED)"),
                            )
                        }
                    };
                    self.enqueue_or_emit_fec_tx(central_id, frame, decoded, &mut effects);
                }
                other_req => {
                    let status_code = self.process_fec_control_request(central_id, other_req);
                    self.fec_command_seq = self.fec_command_seq.wrapping_add(1);
                    self.fec_last_cmd_id = page_id;
                    self.fec_last_status_code = status_code;
                    let frame = encode_command_status(page_id, self.fec_command_seq, status_code);
                    let decoded = format!(
                        "FE-C STATUS({} -> {})",
                        fec_page_name(page_id),
                        fec_status_name(status_code)
                    );
                    self.enqueue_or_emit_fec_tx(central_id, frame.to_vec(), decoded, &mut effects);
                }
            }
        }
        effects
    }

    fn process_fec_control_request(&mut self, central_id: &str, request: FecControlRequest) -> u8 {
        match request {
            FecControlRequest::BasicResistance { level } => {
                if level > 200 {
                    return FEC_STATUS_INVALID_PARAMETER;
                }
                self.has_control = true;
                self.controlling_central = Some(central_id.to_string());
                self.is_running = true;
                self.control_mode = TrainerControlMode::Resistance {
                    level: i16::from(level),
                };
                FEC_STATUS_SUCCESS
            }
            FecControlRequest::TargetPower {
                raw_quarter_watts,
                watts,
            } => {
                let min_w = i32::from(self.profile_spec.power_range.minimum);
                let max_w = i32::from(self.profile_spec.power_range.maximum);
                if raw_quarter_watts > 16_000
                    || i32::from(watts) < min_w
                    || i32::from(watts) > max_w
                {
                    return FEC_STATUS_INVALID_PARAMETER;
                }
                self.has_control = true;
                self.controlling_central = Some(central_id.to_string());
                self.is_running = true;
                self.control_mode = TrainerControlMode::Erg {
                    target_watts: watts,
                };
                FEC_STATUS_SUCCESS
            }
            FecControlRequest::WindResistance {
                cw_kg_per_m,
                wind_mps,
                ..
            } => {
                self.has_control = true;
                self.controlling_central = Some(central_id.to_string());
                self.fec_cw = cw_kg_per_m;
                self.fec_wind_mps = wind_mps;
                if let TrainerControlMode::Sim {
                    wind_mps: ref mut cur_wind,
                    cw: ref mut cur_cw,
                    ..
                } = self.control_mode
                {
                    *cur_wind = wind_mps;
                    *cur_cw = cw_kg_per_m;
                }
                FEC_STATUS_SUCCESS
            }
            FecControlRequest::TrackResistance { grade_percent, crr } => {
                self.has_control = true;
                self.controlling_central = Some(central_id.to_string());
                self.is_running = true;
                self.control_mode = TrainerControlMode::Sim {
                    wind_mps: self.fec_wind_mps,
                    grade_percent,
                    crr,
                    cw: self.fec_cw,
                };
                FEC_STATUS_SUCCESS
            }
            FecControlRequest::RequestDataPage { .. } => FEC_STATUS_SUCCESS,
            FecControlRequest::Unsupported { .. } => FEC_STATUS_NOT_SUPPORTED,
        }
    }

    fn enqueue_or_emit_fec_tx(
        &mut self,
        central_id: &str,
        payload: Vec<u8>,
        decoded: String,
        effects: &mut Vec<PeripheralEffect>,
    ) {
        let effect = PeripheralEffect::NotifyOrIndicate {
            char_uuid: FEC_TX_UUID.to_string(),
            payload: payload.clone(),
            is_indication: false,
            is_control_critical: true,
            target_central_id: Some(central_id.to_string()),
            log_label: decoded.clone(),
        };
        let delay_ms = self.faults.response_delay_ms;
        if delay_ms > 0 {
            let due_at_ms = self.monotonic_ms.saturating_add(u64::from(delay_ms));
            self.delayed_effects.push_back(DelayedEffect {
                due_at_ms,
                effect,
                log_characteristic: FEC_TX_SHORT.to_string(),
                log_hex: format_hex(&payload),
                log_decoded: decoded,
            });
        } else {
            self.push_log(LogDirection::Tx, FEC_TX_SHORT, &payload, decoded);
            effects.push(effect);
        }
    }

    fn process_ftms_request(
        &mut self,
        central_id: &str,
        request: FtmsControlRequest,
    ) -> (u8, Option<FtmsStatusEvent>) {
        match request {
            FtmsControlRequest::RequestControl => {
                self.has_control = true;
                self.controlling_central = Some(central_id.to_string());
                (FtmsResultCode::Success.as_u8(), None)
            }
            FtmsControlRequest::Reset => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if self.profile_spec.reset_result_code != FtmsResultCode::Success.as_u8() {
                    return (self.profile_spec.reset_result_code, None);
                }
                self.is_running = false;
                self.control_mode = TrainerControlMode::FreeRide;
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::Reset),
                )
            }
            FtmsControlRequest::StartOrResume => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if self.is_running
                    && self.profile_spec.start_when_running_result_code
                        != FtmsResultCode::Success.as_u8()
                {
                    return (self.profile_spec.start_when_running_result_code, None);
                }
                self.is_running = true;
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::StartedOrResumedByUser),
                )
            }
            FtmsControlRequest::StopOrPause { control_info } => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                self.is_running = false;
                if control_info == 0x01 {
                    self.control_mode = TrainerControlMode::FreeRide;
                }
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::StoppedOrPausedByUser { control_info }),
                )
            }
            FtmsControlRequest::SetTargetPower { watts } => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if self.profile_spec.require_start_before_target && !self.is_running {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if !self.profile_spec.power_range.is_valid_target(watts) {
                    return (FtmsResultCode::InvalidParameter.as_u8(), None);
                }
                self.is_running = true;
                self.control_mode = TrainerControlMode::Erg {
                    target_watts: watts,
                };
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::TargetPowerChanged { watts }),
                )
            }
            FtmsControlRequest::SetTargetResistanceLevel { level } => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if self.profile_spec.require_start_before_target && !self.is_running {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if !self.profile_spec.resistance_range.is_valid_target(level) {
                    return (FtmsResultCode::InvalidParameter.as_u8(), None);
                }
                self.is_running = true;
                self.control_mode = TrainerControlMode::Resistance { level };
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::TargetResistanceLevelChanged { level }),
                )
            }
            FtmsControlRequest::SetIndoorBikeSimulationParameters {
                wind_raw,
                grade_raw,
                crr_raw,
                cw_raw,
                wind_mps,
                grade_percent,
                crr,
                cw,
            } => {
                if !self.has_control {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                if self.profile_spec.require_start_before_target && !self.is_running {
                    return (FtmsResultCode::ControlNotPermitted.as_u8(), None);
                }
                self.is_running = true;
                self.control_mode = TrainerControlMode::Sim {
                    wind_mps,
                    grade_percent,
                    crr,
                    cw,
                };
                (
                    FtmsResultCode::Success.as_u8(),
                    Some(FtmsStatusEvent::IndoorBikeSimulationParametersChanged {
                        wind_raw,
                        grade_raw,
                        crr_raw,
                        cw_raw,
                    }),
                )
            }
            FtmsControlRequest::Unsupported { .. } => (FtmsResultCode::NotSupported.as_u8(), None),
            FtmsControlRequest::Malformed { .. } => {
                (FtmsResultCode::InvalidParameter.as_u8(), None)
            }
        }
    }

    fn emit_control_point_outcome(
        &mut self,
        central_id: &str,
        request_opcode: u8,
        result_code: u8,
        status_event: Option<FtmsStatusEvent>,
    ) -> Vec<PeripheralEffect> {
        let ind_payload = encode_control_point_response(request_opcode, result_code).to_vec();
        let ind_decoded = format!(
            "RESPONSE({} -> {})",
            opcode_name(request_opcode),
            result_code_name(result_code)
        );
        let ind_effect = PeripheralEffect::NotifyOrIndicate {
            char_uuid: FTMS_CONTROL_POINT_UUID.to_string(),
            payload: ind_payload.clone(),
            is_indication: self.control_point_supports_indicate(),
            is_control_critical: true,
            target_central_id: Some(central_id.to_string()),
            log_label: ind_decoded.clone(),
        };

        let status_tuple = status_event.map(|ev| {
            let payload = ev.encode();
            let decoded = ev.describe();
            let effect = PeripheralEffect::NotifyOrIndicate {
                char_uuid: FTMS_STATUS_UUID.to_string(),
                payload: payload.clone(),
                is_indication: false,
                is_control_critical: true,
                target_central_id: None,
                log_label: decoded.clone(),
            };
            (payload, decoded, effect)
        });

        let delay_ms = self.faults.response_delay_ms;
        if delay_ms > 0 {
            let due_at_ms = self.monotonic_ms.saturating_add(u64::from(delay_ms));
            self.delayed_effects.push_back(DelayedEffect {
                due_at_ms,
                effect: ind_effect,
                log_characteristic: FTMS_CONTROL_POINT_SHORT.to_string(),
                log_hex: format_hex(&ind_payload),
                log_decoded: ind_decoded,
            });
            if let Some((status_payload, status_decoded, status_effect)) = status_tuple {
                self.delayed_effects.push_back(DelayedEffect {
                    due_at_ms,
                    effect: status_effect,
                    log_characteristic: FTMS_STATUS_SHORT.to_string(),
                    log_hex: format_hex(&status_payload),
                    log_decoded: status_decoded,
                });
            }
            return Vec::new();
        }

        let mut effects = Vec::with_capacity(2);
        self.push_log(
            LogDirection::Tx,
            FTMS_CONTROL_POINT_SHORT,
            &ind_payload,
            ind_decoded,
        );
        effects.push(ind_effect);

        if let Some((status_payload, status_decoded, status_effect)) = status_tuple {
            self.push_log(
                LogDirection::Tx,
                FTMS_STATUS_SHORT,
                &status_payload,
                status_decoded,
            );
            effects.push(status_effect);
        }
        effects
    }

    fn sanitized_advertising_name(&self) -> crate::advertising::AdvertisingNameResult {
        let raw = self
            .custom_advertising_name
            .as_deref()
            .unwrap_or(&self.profile_spec.default_advertising_name);
        sanitize_advertising_name(raw, MAX_ADV_NAME_BYTES)
    }

    fn training_status(&self) -> FtmsTrainingStatus {
        if !self.is_running {
            FtmsTrainingStatus::Idle
        } else {
            FtmsTrainingStatus::ManualMode
        }
    }

    fn has_subscribers(&self, short_char_uuid: &str) -> bool {
        self.subscriptions
            .get(short_char_uuid)
            .is_some_and(|set| !set.is_empty())
    }

    fn reset_link_state(&mut self) {
        self.has_control = false;
        self.controlling_central = None;
        self.is_running = false;
        self.control_mode = TrainerControlMode::FreeRide;
        self.fec_rx_framer.clear();
        self.subscriptions.clear();
        self.connected_centrals.clear();
        self.delayed_effects.clear();
    }

    fn push_log(
        &mut self,
        direction: LogDirection,
        characteristic: &str,
        payload: &[u8],
        decoded: impl Into<String>,
    ) {
        self.push_log_raw(
            direction,
            characteristic.to_string(),
            format_hex(payload),
            decoded.into(),
        );
    }

    fn push_log_raw(
        &mut self,
        direction: LogDirection,
        characteristic: String,
        hex: String,
        decoded: String,
    ) {
        if self.logs.len() >= MAX_LOG_ENTRIES {
            self.logs.pop_front();
        }
        let seq = self.next_log_seq;
        self.next_log_seq = self.next_log_seq.saturating_add(1);
        self.logs.push_back(ProtocolLogEntry {
            seq,
            timestamp_ms: self.monotonic_ms,
            direction,
            characteristic,
            hex,
            decoded,
        });
    }
}

fn faults_from_profile(spec: &ProfileSpec) -> FaultConfig {
    FaultConfig {
        timeout: spec.default_timeout_fault,
        zombie_silent: spec.default_zombie_silent,
        guard4_notify_only: !spec.control_point_indicate,
        response_delay_ms: spec.default_response_delay_ms,
        opcode_overrides: HashMap::new(),
        power_spike_watts: None,
        hr_contact_lost: false,
        hr_16bit_format: false,
        hr_include_rr: spec.hr_include_rr,
        counter_rollover_test: false,
        negative_power_drift_watts: None,
    }
}

fn on_off(enabled: bool) -> &'static str {
    if enabled { "开启" } else { "关闭" }
}

/// Parses an interactive CLI command line shared across macOS and Windows headless binaries.
pub fn parse_cli_command(line: &str) -> Result<CliAction, String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let Some(&cmd) = tokens.first() else {
        return Err("empty command".to_string());
    };

    match cmd.to_ascii_lowercase().as_str() {
        "status" | "st" => Ok(CliAction::ShowStatus),
        "help" | "h" | "?" => Ok(CliAction::ShowHelp),
        "quit" | "exit" | "q" => Ok(CliAction::Quit),
        "role" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: role <trainer|hr|cps|csc|fec|composite>".to_string())?;
            let role = DeviceRole::from_str_name(arg).ok_or_else(|| {
                format!("unknown role '{arg}' (expected: trainer, hr, cps, csc, fec, composite)")
            })?;
            Ok(CliAction::Apply(SimCommand::SetRole { role }))
        }
        "script" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: script <none|ramp|sprint|coast>".to_string())?;
            let preset = ScriptPreset::from_str_name(arg).ok_or_else(|| {
                format!("unknown script '{arg}' (expected: none, ramp, sprint, coast)")
            })?;
            if preset == ScriptPreset::Custom {
                let trimmed = line.trim();
                let rest = trimmed
                    .strip_prefix(cmd)
                    .and_then(|s| s.trim_start().strip_prefix(arg))
                    .map(str::trim)
                    .unwrap_or("");
                if rest.is_empty() {
                    return Err("usage: script custom <json-steps-array>".to_string());
                }
                return Ok(CliAction::Apply(SimCommand::LoadCustomScriptJson {
                    json: rest.to_string(),
                }));
            }
            Ok(CliAction::Apply(SimCommand::SetScriptPreset { preset }))
        }
        "hr-speed" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: hr-speed <1..20>".to_string())?;
            let multiplier: f64 = arg
                .parse()
                .map_err(|_| format!("invalid hr-speed value '{arg}'"))?;
            if !multiplier.is_finite() || !(1.0..=20.0).contains(&multiplier) {
                return Err(format!("hr-speed out of range 1..=20: {multiplier}"));
            }
            Ok(CliAction::Apply(SimCommand::SetHrSpeedMultiplier {
                multiplier,
            }))
        }
        "profile" => {
            let arg = tokens.get(1).ok_or_else(|| {
                "usage: profile <standard|magene-strict|wahoo-rollr|tacx-neo|polar-h10|guard4-bad|timeout|zombie-silent>"
                    .to_string()
            })?;
            let profile = SimProfile::from_str_name(arg).ok_or_else(|| {
                format!(
                    "unknown profile '{arg}' (expected: standard, magene-strict, wahoo-rollr, tacx-neo, polar-h10, guard4-bad, timeout, zombie-silent)"
                )
            })?;
            Ok(CliAction::Apply(SimCommand::SetProfile { profile }))
        }
        "pedal" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: pedal <on|off>".to_string())?;
            let enabled = parse_bool_toggle(arg)
                .ok_or_else(|| format!("invalid pedal state '{arg}' (expected: on|off)"))?;
            Ok(CliAction::Apply(SimCommand::SetPedaling { enabled }))
        }
        "cadence" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: cadence <rpm>".to_string())?;
            let rpm: f64 = arg
                .parse()
                .map_err(|_| format!("invalid cadence value '{arg}'"))?;
            if !rpm.is_finite() || !(0.0..=200.0).contains(&rpm) {
                return Err(format!("cadence out of range 0..=200: {rpm}"));
            }
            Ok(CliAction::Apply(SimCommand::SetCadence { rpm }))
        }
        "power" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: power <watts>".to_string())?;
            let watts: f64 = arg
                .parse()
                .map_err(|_| format!("invalid power value '{arg}'"))?;
            if !watts.is_finite() || !(0.0..=2000.0).contains(&watts) {
                return Err(format!("power out of range 0..=2000: {watts}"));
            }
            Ok(CliAction::Apply(SimCommand::SetBasePower { watts }))
        }
        "hr" => {
            let arg = tokens
                .get(1)
                .ok_or_else(|| "usage: hr <bpm|auto>".to_string())?;
            if arg.eq_ignore_ascii_case("auto") {
                Ok(CliAction::Apply(SimCommand::SetHeartRatePowerLinked {
                    hr_rest: 60.0,
                    hr_max: 190.0,
                    p_ref: 250.0,
                    speed_multiplier: 0.0,
                }))
            } else {
                let bpm: u16 = arg.parse().map_err(|_| {
                    format!("invalid heart rate '{arg}' (expected 30..=240 or auto)")
                })?;
                if !(30..=240).contains(&bpm) {
                    return Err(format!("heart rate out of range 30..=240: {bpm}"));
                }
                Ok(CliAction::Apply(SimCommand::SetHeartRateManual { bpm }))
            }
        }
        "fault" => {
            let sub = tokens.get(1).ok_or_else(|| {
                "usage: fault <timeout|zombie|guard4|reset-unsupported|delay <ms>|spike <w|off>|rollover|neg-drift <w|off>|contact-lost|hr16|rr|clear>"
                    .to_string()
            })?;
            match sub.to_ascii_lowercase().as_str() {
                "timeout" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultTimeout { enabled }))
                }
                "zombie" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultZombie { enabled }))
                }
                "guard4" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultGuard4 { enabled }))
                }
                "reset-unsupported" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultResetUnsupported {
                        enabled,
                    }))
                }
                "delay" => {
                    let ms_str = tokens
                        .get(2)
                        .ok_or_else(|| "usage: fault delay <ms>".to_string())?;
                    let delay_ms: u32 = ms_str
                        .parse()
                        .map_err(|_| format!("invalid delay ms '{ms_str}'"))?;
                    Ok(CliAction::Apply(SimCommand::SetFaultResponseDelayMs {
                        delay_ms,
                    }))
                }
                "spike" => {
                    let val_str = tokens
                        .get(2)
                        .ok_or_else(|| "usage: fault spike <watts|off>".to_string())?;
                    if val_str.eq_ignore_ascii_case("off") || val_str.eq_ignore_ascii_case("clear")
                    {
                        Ok(CliAction::Apply(SimCommand::SetFaultPowerSpike {
                            watts: None,
                        }))
                    } else {
                        let watts: i16 = val_str
                            .parse()
                            .map_err(|_| format!("invalid spike watts '{val_str}'"))?;
                        Ok(CliAction::Apply(SimCommand::SetFaultPowerSpike {
                            watts: Some(watts),
                        }))
                    }
                }
                "rollover" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultCounterRollover {
                        enabled,
                    }))
                }
                "neg-drift" => {
                    let val_str = tokens
                        .get(2)
                        .ok_or_else(|| "usage: fault neg-drift <watts|off>".to_string())?;
                    if val_str.eq_ignore_ascii_case("off") || val_str.eq_ignore_ascii_case("clear")
                    {
                        Ok(CliAction::Apply(SimCommand::SetFaultNegativePowerDrift {
                            watts: None,
                        }))
                    } else {
                        let watts: i16 = val_str
                            .parse()
                            .map_err(|_| format!("invalid neg-drift watts '{val_str}'"))?;
                        Ok(CliAction::Apply(SimCommand::SetFaultNegativePowerDrift {
                            watts: Some(watts),
                        }))
                    }
                }
                "contact-lost" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultHrContactLost {
                        enabled,
                    }))
                }
                "hr16" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultHr16Bit { enabled }))
                }
                "rr" => {
                    let enabled = parse_optional_toggle(tokens.get(2).copied())?;
                    Ok(CliAction::Apply(SimCommand::SetFaultHrIncludeRr {
                        enabled,
                    }))
                }
                "clear" => Ok(CliAction::Apply(SimCommand::ClearFaults)),
                other => Err(format!(
                    "unknown fault '{other}' (expected: timeout, zombie, guard4, reset-unsupported, delay, spike, rollover, neg-drift, contact-lost, hr16, rr, clear)"
                )),
            }
        }
        "emit-lost" => Ok(CliAction::Apply(SimCommand::EmitControlPermissionLost)),
        "drop" => {
            let resume_after_ms = match tokens.get(1) {
                Some(raw) => Some(
                    raw.parse::<u64>()
                        .map_err(|_| format!("invalid resume_after_ms '{raw}'"))?,
                ),
                None => None,
            };
            Ok(CliAction::Apply(SimCommand::DropConnection {
                resume_after_ms,
            }))
        }
        other => Err(format!(
            "unknown command '{other}' (type 'help' to list supported commands)"
        )),
    }
}

/// Returns formatted CLI help text shared across headless runners.
pub fn cli_help_text() -> &'static str {
    concat!(
        "CycleStop RigSim 命令清单:\n",
        "  status                                     查看当前角色、档案、功率/踏频/心率与订阅状态\n",
        "  role <trainer|hr|cps|csc|fec|composite>    切换外设角色拓扑并重建 GATT\n",
        "  profile <name>                             切换品牌/故障档案 (standard|magene-strict|wahoo-rollr|tacx-neo|polar-h10|guard4-bad|timeout|zombie-silent)\n",
        "  script <none|ramp|sprint|coast>            启停内置踩踏脚本（不覆盖 ERG 控阻目标）\n",
        "  pedal <on|off>                             启停踩踏模拟\n",
        "  cadence <rpm>                              设定目标踏频 (0..200)\n",
        "  power <watts>                              设定自由骑行基础功率 (0..2000)\n",
        "  hr <bpm|auto>                              设定手动心率 (30..240) 或开启功率联动 (auto)\n",
        "  hr-speed <1..20>                           设定功率-心率生理滞后倍速 (1x..20x)\n",
        "  fault timeout [on|off]                     静默丢弃控制点 Indication / FE-C TX 响应\n",
        "  fault zombie [on|off]                      保持连接但停止遥测特征推流\n",
        "  fault guard4 [on|off]                      将 0x2AD9 降级为仅 Notify（去除 Indicate）\n",
        "  fault reset-unsupported                    强制 0x01 Reset 返回 0x02 NOT_SUPPORTED\n",
        "  fault delay <ms>                           设定控制点响应延迟毫秒数\n",
        "  fault spike <watts|off>                    注入或关闭功率尖峰\n",
        "  fault rollover [on|off]                    触发 CPS/CSC 16-bit 计数器溢出种子 (65530/65024)\n",
        "  fault neg-drift <watts|off>                注入停脚/空转时 CPS 负功率零漂（如 -8）\n",
        "  fault contact-lost [on|off]                模拟心率带皮肤接触丢失\n",
        "  fault hr16 [on|off]                        强制 16-bit 心率编码\n",
        "  fault rr [on|off]                          开启或关闭 1/1024s RR 间期输出\n",
        "  fault clear                                清除全部运行期故障开关\n",
        "  emit-lost                                  向 0x2ADA 推送 0xFF 控制权丢失事件\n",
        "  drop [resume_ms]                           主动断链，可选延迟后恢复广播\n",
        "  help / quit                                显示帮助或退出\n"
    )
}

fn parse_bool_toggle(raw: &str) -> Option<bool> {
    match raw.to_ascii_lowercase().as_str() {
        "on" | "true" | "1" | "yes" => Some(true),
        "off" | "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn parse_optional_toggle(raw: Option<&str>) -> Result<bool, String> {
    match raw {
        None => Ok(true),
        Some(v) => {
            parse_bool_toggle(v).ok_or_else(|| format!("invalid toggle '{v}' (expected: on|off)"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_cli_commands() {
        assert_eq!(parse_cli_command("status").unwrap(), CliAction::ShowStatus);
        assert_eq!(parse_cli_command("help").unwrap(), CliAction::ShowHelp);
        assert_eq!(parse_cli_command("quit").unwrap(), CliAction::Quit);
        assert_eq!(
            parse_cli_command("role hr").unwrap(),
            CliAction::Apply(SimCommand::SetRole {
                role: DeviceRole::HrOnly
            })
        );
        assert_eq!(
            parse_cli_command("profile magene-strict").unwrap(),
            CliAction::Apply(SimCommand::SetProfile {
                profile: SimProfile::MageneStrict
            })
        );
        assert_eq!(
            parse_cli_command("pedal off").unwrap(),
            CliAction::Apply(SimCommand::SetPedaling { enabled: false })
        );
        assert_eq!(
            parse_cli_command("cadence 92").unwrap(),
            CliAction::Apply(SimCommand::SetCadence { rpm: 92.0 })
        );
        assert_eq!(
            parse_cli_command("power 210").unwrap(),
            CliAction::Apply(SimCommand::SetBasePower { watts: 210.0 })
        );
        assert_eq!(
            parse_cli_command("hr 148").unwrap(),
            CliAction::Apply(SimCommand::SetHeartRateManual { bpm: 148 })
        );
        assert!(matches!(
            parse_cli_command("hr auto").unwrap(),
            CliAction::Apply(SimCommand::SetHeartRatePowerLinked { .. })
        ));
        assert_eq!(
            parse_cli_command("fault timeout").unwrap(),
            CliAction::Apply(SimCommand::SetFaultTimeout { enabled: true })
        );
        assert_eq!(
            parse_cli_command("fault delay 250").unwrap(),
            CliAction::Apply(SimCommand::SetFaultResponseDelayMs { delay_ms: 250 })
        );
        assert_eq!(
            parse_cli_command("fault spike 1850").unwrap(),
            CliAction::Apply(SimCommand::SetFaultPowerSpike { watts: Some(1850) })
        );
        assert_eq!(
            parse_cli_command("fault clear").unwrap(),
            CliAction::Apply(SimCommand::ClearFaults)
        );
        assert_eq!(
            parse_cli_command("emit-lost").unwrap(),
            CliAction::Apply(SimCommand::EmitControlPermissionLost)
        );
        assert_eq!(
            parse_cli_command("drop 1500").unwrap(),
            CliAction::Apply(SimCommand::DropConnection {
                resume_after_ms: Some(1500)
            })
        );
        assert_eq!(
            parse_cli_command("role cps").unwrap(),
            CliAction::Apply(SimCommand::SetRole {
                role: DeviceRole::PowerMeterOnly
            })
        );
        assert_eq!(
            parse_cli_command("role csc").unwrap(),
            CliAction::Apply(SimCommand::SetRole {
                role: DeviceRole::CscOnly
            })
        );
        assert_eq!(
            parse_cli_command("role fec").unwrap(),
            CliAction::Apply(SimCommand::SetRole {
                role: DeviceRole::FecTrainerOnly
            })
        );
        assert_eq!(
            parse_cli_command("script ramp").unwrap(),
            CliAction::Apply(SimCommand::SetScriptPreset {
                preset: ScriptPreset::RampStep
            })
        );
        assert_eq!(
            parse_cli_command("hr-speed 10").unwrap(),
            CliAction::Apply(SimCommand::SetHrSpeedMultiplier { multiplier: 10.0 })
        );
        assert_eq!(
            parse_cli_command("fault rollover on").unwrap(),
            CliAction::Apply(SimCommand::SetFaultCounterRollover { enabled: true })
        );
        assert_eq!(
            parse_cli_command("fault neg-drift -8").unwrap(),
            CliAction::Apply(SimCommand::SetFaultNegativePowerDrift { watts: Some(-8) })
        );
        assert_eq!(
            parse_cli_command("fault contact-lost on").unwrap(),
            CliAction::Apply(SimCommand::SetFaultHrContactLost { enabled: true })
        );
        assert_eq!(
            parse_cli_command("fault hr16 on").unwrap(),
            CliAction::Apply(SimCommand::SetFaultHr16Bit { enabled: true })
        );
        assert_eq!(
            parse_cli_command("fault rr on").unwrap(),
            CliAction::Apply(SimCommand::SetFaultHrIncludeRr { enabled: true })
        );
    }

    #[test]
    fn delays_control_point_indication_until_tick_reaches_delay() {
        let mut engine = PeripheralEngine::new(EngineConfig {
            profile: SimProfile::TacxNeo, // default 200ms delay
            ..EngineConfig::default()
        });
        let immediate = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x00]);
        assert!(immediate.is_empty());

        let early = engine.on_tick(150);
        assert!(early.is_empty());

        let due = engine.on_tick(50);
        assert_eq!(due.len(), 1);
        match &due[0] {
            PeripheralEffect::NotifyOrIndicate {
                payload,
                is_indication,
                ..
            } => {
                assert_eq!(payload, &[0x80, 0x00, 0x01]);
                assert!(*is_indication);
            }
            other => panic!("unexpected effect: {other:?}"),
        }
    }

    #[test]
    fn rebuild_gatt_resets_link_state_for_guard4_clear_faults_and_adv_name() {
        let seed_connected = |engine: &mut PeripheralEngine| {
            engine.on_subscription_changed("central-1", FTMS_INDOOR_BIKE_DATA_UUID, true);
            engine.on_subscription_changed("central-1", FTMS_CONTROL_POINT_UUID, true);
            let _ = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x00]);
            let _ = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x07]);
            let snap = engine.snapshot();
            assert_eq!(snap.connected_central_count, 1);
            assert!(!snap.subscribed_counts.is_empty());
            assert!(snap.has_control);
            assert!(snap.is_running);
        };

        // 1. Toggle Guard #4 via SetFaultGuard4.
        let mut engine = PeripheralEngine::new(EngineConfig::default());
        seed_connected(&mut engine);
        let effects = engine.apply_command(SimCommand::SetFaultGuard4 { enabled: true });
        assert!(matches!(
            effects.as_slice(),
            [PeripheralEffect::RebuildGattAndAdvertise { .. }]
        ));
        let snap = engine.snapshot();
        assert_eq!(snap.connected_central_count, 0);
        assert!(snap.subscribed_counts.is_empty());
        assert!(!snap.has_control);
        assert!(!snap.is_running);

        // 2. ClearFaults while Guard #4 is active.
        seed_connected(&mut engine);
        let effects = engine.apply_command(SimCommand::ClearFaults);
        assert!(matches!(
            effects.as_slice(),
            [PeripheralEffect::RebuildGattAndAdvertise { .. }]
        ));
        let snap = engine.snapshot();
        assert_eq!(snap.connected_central_count, 0);
        assert!(snap.subscribed_counts.is_empty());
        assert!(!snap.has_control);
        assert!(!snap.is_running);

        // 3. SetFaultConfig toggling guard4_notify_only.
        seed_connected(&mut engine);
        let mut cfg = engine.snapshot().active_faults;
        cfg.guard4_notify_only = true;
        let effects = engine.apply_command(SimCommand::SetFaultConfig { config: cfg });
        assert!(matches!(
            effects.as_slice(),
            [PeripheralEffect::RebuildGattAndAdvertise { .. }]
        ));
        let snap = engine.snapshot();
        assert_eq!(snap.connected_central_count, 0);
        assert!(snap.subscribed_counts.is_empty());
        assert!(!snap.has_control);
        assert!(!snap.is_running);

        // 4. SetAdvertisingName.
        seed_connected(&mut engine);
        let effects = engine.apply_command(SimCommand::SetAdvertisingName {
            name: "RenamedRig".to_string(),
        });
        assert!(matches!(
            effects.as_slice(),
            [PeripheralEffect::RebuildGattAndAdvertise { .. }]
        ));
        let snap = engine.snapshot();
        assert_eq!(snap.connected_central_count, 0);
        assert!(snap.subscribed_counts.is_empty());
        assert!(!snap.has_control);
        assert!(!snap.is_running);
    }

    #[test]
    fn snapshot_reflects_cps_negative_power_drift_while_coasting() {
        let mut engine = PeripheralEngine::new(EngineConfig {
            role: DeviceRole::PowerMeterOnly,
            is_pedaling: false,
            ..EngineConfig::default()
        });
        engine.apply_command(SimCommand::SetFaultNegativePowerDrift { watts: Some(-8) });

        // Snapshot matches BLE 0x2A63 payload power (-8W).
        assert_eq!(engine.snapshot().instant_power_watts, -8);

        engine.on_subscription_changed("central-1", CPS_MEASUREMENT_UUID, true);
        let effects = engine.on_tick(1_000);
        let cps_payload = effects
            .iter()
            .find_map(|e| match e {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid, payload, ..
                } if char_uuid == CPS_MEASUREMENT_UUID => Some(payload.as_slice()),
                _ => None,
            })
            .expect("expected 0x2A63 notification");
        let wire_power = i16::from_le_bytes([cps_payload[2], cps_payload[3]]);
        assert_eq!(wire_power, -8);
        assert_eq!(engine.snapshot().instant_power_watts, wire_power);
    }

    #[test]
    fn ftms_sim_parameters_sets_is_running_and_training_status_active() {
        let mut engine = PeripheralEngine::new(EngineConfig::default());
        let _ = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x00]);
        assert!(!engine.snapshot().is_running);

        // 0x11 Set Indoor Bike Simulation Parameters: wind=0, grade=+5.00% (500 = 0x01F4), crr=40, cw=51
        let sim_cmd = [0x11, 0x00, 0x00, 0xF4, 0x01, 0x28, 0x33];
        let effects = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &sim_cmd);
        assert_eq!(effects.len(), 2);
        assert!(engine.snapshot().is_running);

        let read_status = engine.on_read_request(FTMS_TRAINING_STATUS_UUID);
        assert_eq!(
            read_status,
            ReadOutcome::Value {
                data: encode_training_status(FtmsTrainingStatus::ManualMode).to_vec(),
            }
        );
    }

    #[test]
    fn stale_delayed_effects_purged_on_last_disconnect_and_profile_change() {
        // 1. Last central disconnects while a delayed 0x2ADA broadcast status is queued.
        let mut engine = PeripheralEngine::new(EngineConfig {
            profile: SimProfile::TacxNeo, // 200ms response delay
            ..EngineConfig::default()
        });
        let _ = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x00]);
        let _ = engine.on_tick(250);
        // Queue StartOrResume (produces delayed 0x2AD9 targeted + 0x2ADA untargeted status).
        let immediate = engine.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x07]);
        assert!(immediate.is_empty());

        engine.on_central_disconnected("central-1");
        let after_disconnect = engine.on_tick(500);
        assert!(
            after_disconnect.is_empty(),
            "stale delayed effects must be purged when last central disconnects"
        );

        // 2. Profile switch without GATT rebuild (custom advertising name keeps name unchanged).
        let mut engine2 = PeripheralEngine::new(EngineConfig {
            profile: SimProfile::TacxNeo,
            advertising_name: Some("FixedName".to_string()),
            ..EngineConfig::default()
        });
        let _ = engine2.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x00]);
        let _ = engine2.on_tick(250);
        let immediate2 = engine2.on_write_request("central-1", FTMS_CONTROL_POINT_UUID, &[0x07]);
        assert!(immediate2.is_empty());

        let switch_effects = engine2.apply_command(SimCommand::SetProfile {
            profile: SimProfile::Standard,
        });
        assert!(
            switch_effects.is_empty(),
            "same adv name, role, and indicate should not trigger GATT rebuild"
        );
        let after_switch = engine2.on_tick(500);
        assert!(
            after_switch.is_empty(),
            "stale delayed effects must be purged on SetProfile even without GATT rebuild"
        );
    }

    #[test]
    fn hr_auto_preserves_existing_hr_speed_multiplier() {
        let mut engine = PeripheralEngine::new(EngineConfig::default());

        let CliAction::Apply(cmd_speed) = parse_cli_command("hr-speed 5").unwrap() else {
            panic!("expected Apply for hr-speed");
        };
        engine.apply_command(cmd_speed);
        assert!((engine.snapshot().hr_speed_multiplier - 5.0).abs() < f64::EPSILON);

        let CliAction::Apply(cmd_manual) = parse_cli_command("hr 140").unwrap() else {
            panic!("expected Apply for hr 140");
        };
        engine.apply_command(cmd_manual);
        assert!(!engine.snapshot().heart_rate_power_linked);
        assert_eq!(engine.snapshot().heart_rate_bpm, 140);

        let CliAction::Apply(cmd_auto) = parse_cli_command("hr auto").unwrap() else {
            panic!("expected Apply for hr auto");
        };
        engine.apply_command(cmd_auto);
        let snap = engine.snapshot();
        assert!(snap.heart_rate_power_linked);
        assert!(
            (snap.hr_speed_multiplier - 5.0).abs() < f64::EPSILON,
            "hr auto must preserve hr-speed 5.0, got {}",
            snap.hr_speed_multiplier
        );
    }
}
