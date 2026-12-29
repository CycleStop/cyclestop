//! Device roles, simulator vendor/fault profiles, and GATT range specifications.

use serde::{Deserialize, Serialize};

/// BLE peripheral role topology exposed over GATT and advertising.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum DeviceRole {
    /// Standalone smart trainer exposing FTMS (`0x1826`) + DIS/BAS.
    TrainerOnly,
    /// Standalone heart-rate strap exposing HRS (`0x180D`) + DIS/BAS.
    HrOnly,
    /// Composite peripheral exposing both FTMS (`0x1826`) and HRS (`0x180D`) + DIS/BAS.
    Composite,
    /// Standalone cycling power meter exposing CPS (`0x1818`) + DIS/BAS.
    PowerMeterOnly,
    /// Standalone cycling speed & cadence sensor exposing CSC (`0x1816`) + DIS/BAS.
    CscOnly,
    /// Standalone ANT+ FE-C over BLE smart trainer exposing `6e40fec1` + DIS/BAS.
    FecTrainerOnly,
}

impl DeviceRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TrainerOnly => "trainer",
            Self::HrOnly => "hr",
            Self::Composite => "composite",
            Self::PowerMeterOnly => "cps",
            Self::CscOnly => "csc",
            Self::FecTrainerOnly => "fec",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::TrainerOnly => "独立功率台 (FTMS)",
            Self::HrOnly => "独立心率带 (HRS)",
            Self::Composite => "复合外设 (FTMS + HRS)",
            Self::PowerMeterOnly => "独立功率计 (CPS)",
            Self::CscOnly => "独立踏频/速度计 (CSC)",
            Self::FecTrainerOnly => "ANT+ FE-C 功率台 (FE-C)",
        }
    }

    pub fn from_str_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "trainer" | "trainer-only" | "trainer_only" | "ftms" => Some(Self::TrainerOnly),
            "hr" | "hr-only" | "hr_only" | "hrs" | "strap" => Some(Self::HrOnly),
            "composite" | "combo" | "all" => Some(Self::Composite),
            "cps" | "power-meter" | "power_meter" | "powermeter" | "power-meter-only"
            | "power_meter_only" => Some(Self::PowerMeterOnly),
            "csc" | "cadence" | "csc-only" | "csc_only" | "speed-cadence" | "speed_cadence" => {
                Some(Self::CscOnly)
            }
            "fec" | "fec-trainer" | "fec_trainer" | "fec-trainer-only" | "fec_trainer_only"
            | "ant-fec" => Some(Self::FecTrainerOnly),
            _ => None,
        }
    }

    pub fn includes_ftms(self) -> bool {
        matches!(self, Self::TrainerOnly | Self::Composite)
    }

    pub fn includes_hrs(self) -> bool {
        matches!(self, Self::HrOnly | Self::Composite)
    }

    pub fn includes_cps(self) -> bool {
        matches!(self, Self::PowerMeterOnly)
    }

    pub fn includes_csc(self) -> bool {
        matches!(self, Self::CscOnly)
    }

    pub fn includes_fec(self) -> bool {
        matches!(self, Self::FecTrainerOnly)
    }
}

/// Supported power range (`0x2AD8`: `<HHH` in watts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SimPowerRange {
    pub minimum: u16,
    pub maximum: u16,
    pub increment: u16,
}

impl SimPowerRange {
    pub const STANDARD: Self = Self {
        minimum: 0,
        maximum: 2000,
        increment: 1,
    };

    pub const MAGENE_STRICT: Self = Self {
        minimum: 50,
        maximum: 1500,
        increment: 5,
    };

    pub fn is_valid_target(self, watts: i16) -> bool {
        let w = i32::from(watts);
        let min_w = i32::from(self.minimum);
        let max_w = i32::from(self.maximum);
        let inc_w = i32::from(self.increment);
        if inc_w <= 0 || w < min_w || w > max_w {
            return false;
        }
        (w - min_w) % inc_w == 0
    }
}

/// Supported resistance level range (`0x2AD6`: `<hhH`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct SimResistanceRange {
    pub minimum: i16,
    pub maximum: i16,
    pub increment: u16,
}

impl SimResistanceRange {
    pub const STANDARD: Self = Self {
        minimum: 0,
        maximum: 1000,
        increment: 10,
    };

    pub fn is_valid_target(self, level: i16) -> bool {
        level >= self.minimum && level <= self.maximum
    }
}

/// Device Information Service (`0x180A`) identity strings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct DeviceInfoSpec {
    pub manufacturer_name: String,
    pub model_number: String,
    pub firmware_revision: String,
}

/// Built-in vendor compatibility and fault-injection preset profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "kebab-case")]
pub enum SimProfile {
    Standard,
    MageneStrict,
    WahooRollr,
    TacxNeo,
    PolarH10,
    Guard4Bad,
    Timeout,
    ZombieSilent,
}

impl SimProfile {
    pub const ALL: [Self; 8] = [
        Self::Standard,
        Self::MageneStrict,
        Self::WahooRollr,
        Self::TacxNeo,
        Self::PolarH10,
        Self::Guard4Bad,
        Self::Timeout,
        Self::ZombieSilent,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::MageneStrict => "magene-strict",
            Self::WahooRollr => "wahoo-rollr",
            Self::TacxNeo => "tacx-neo",
            Self::PolarH10 => "polar-h10",
            Self::Guard4Bad => "guard4-bad",
            Self::Timeout => "timeout",
            Self::ZombieSilent => "zombie-silent",
        }
    }

    pub fn from_str_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "standard" | "std" | "ftms" => Some(Self::Standard),
            "magene-strict" | "magene_strict" | "magene" => Some(Self::MageneStrict),
            "wahoo-rollr" | "wahoo_rollr" | "wahoo" | "rollr" => Some(Self::WahooRollr),
            "tacx-neo" | "tacx_neo" | "tacx" | "neo" => Some(Self::TacxNeo),
            "polar-h10" | "polar_h10" | "polar" | "h10" => Some(Self::PolarH10),
            "guard4-bad" | "guard4_bad" | "guard4" => Some(Self::Guard4Bad),
            "timeout" | "to" => Some(Self::Timeout),
            "zombie-silent" | "zombie_silent" | "zombie" => Some(Self::ZombieSilent),
            _ => None,
        }
    }

    pub fn summary(self) -> &'static str {
        match self {
            Self::Standard => "标准 FTMS 1.0 功率台（0..2000W 步进 1W，支持 Indicate）",
            Self::MageneStrict => {
                "Magene 严格档（50..1500W 步进 5W，控阻前需 0x07 Start，Reset 返回 0x02）"
            }
            Self::WahooRollr => "Wahoo KICKR ROLLR 档（已运行时重复 0x07 返回 0x04）",
            Self::TacxNeo => "Tacx NEO 2T 档（默认控制点响应延迟 200ms）",
            Self::PolarH10 => "Polar H10 心率带档（默认独立心率带 + 接触检测 + RR 间期）",
            Self::Guard4Bad => "护栏 #4 异常档（0x2AD9 仅 Notify 不含 Indicate）",
            Self::Timeout => "控制点超时档（接收 0x2AD9 写入但静默丢弃 Indication）",
            Self::ZombieSilent => "僵尸静默档（保持连接但停止 0x2AD2 / 0x2A37 遥测推流）",
        }
    }

    pub fn spec(self) -> ProfileSpec {
        match self {
            Self::Standard => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "CS-RigSim".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "CycleStop Sim".to_string(),
                    model_number: "RigSim-FTMS".to_string(),
                    firmware_revision: "1.0.0".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 95,
            },
            Self::MageneStrict => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "Magene-T300Sim".to_string(),
                power_range: SimPowerRange::MAGENE_STRICT,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "Magene".to_string(),
                    model_number: "T300-Sim".to_string(),
                    firmware_revision: "0.114".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: true,
                reset_result_code: 0x02,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 90,
            },
            Self::WahooRollr => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "KICKR-ROLLRSim".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "Wahoo Fitness".to_string(),
                    model_number: "KICKR ROLLR Sim".to_string(),
                    firmware_revision: "1.5.36".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x04,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 92,
            },
            Self::TacxNeo => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "Tacx-NEOSim".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "Garmin".to_string(),
                    model_number: "Tacx NEO 2T Sim".to_string(),
                    firmware_revision: "2.6.0".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 200,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 96,
            },
            Self::PolarH10 => ProfileSpec {
                profile: self,
                default_role: DeviceRole::HrOnly,
                default_advertising_name: "Polar-H10Sim".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "Polar Electro".to_string(),
                    model_number: "Polar H10 Sim".to_string(),
                    firmware_revision: "3.2.0".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: true,
                hr_include_rr: true,
                default_battery_level: 88,
            },
            Self::Guard4Bad => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "CS-RigSim-G4".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "CycleStop Sim".to_string(),
                    model_number: "RigSim-Guard4".to_string(),
                    firmware_revision: "1.0.0".to_string(),
                },
                control_point_indicate: false,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 95,
            },
            Self::Timeout => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "CS-RigSim-TO".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "CycleStop Sim".to_string(),
                    model_number: "RigSim-Timeout".to_string(),
                    firmware_revision: "1.0.0".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: true,
                default_zombie_silent: false,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 95,
            },
            Self::ZombieSilent => ProfileSpec {
                profile: self,
                default_role: DeviceRole::TrainerOnly,
                default_advertising_name: "CS-RigSim-ZMB".to_string(),
                power_range: SimPowerRange::STANDARD,
                resistance_range: SimResistanceRange::STANDARD,
                device_info: DeviceInfoSpec {
                    manufacturer_name: "CycleStop Sim".to_string(),
                    model_number: "RigSim-Zombie".to_string(),
                    firmware_revision: "1.0.0".to_string(),
                },
                control_point_indicate: true,
                require_start_before_target: false,
                reset_result_code: 0x01,
                start_when_running_result_code: 0x01,
                default_response_delay_ms: 0,
                default_timeout_fault: false,
                default_zombie_silent: true,
                hr_contact_supported: false,
                hr_include_rr: false,
                default_battery_level: 95,
            },
        }
    }
}

/// Complete profile behavior specification derived from a [`SimProfile`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct ProfileSpec {
    pub profile: SimProfile,
    pub default_role: DeviceRole,
    pub default_advertising_name: String,
    pub power_range: SimPowerRange,
    pub resistance_range: SimResistanceRange,
    pub device_info: DeviceInfoSpec,
    pub control_point_indicate: bool,
    pub require_start_before_target: bool,
    pub reset_result_code: u8,
    pub start_when_running_result_code: u8,
    pub default_response_delay_ms: u32,
    pub default_timeout_fault: bool,
    pub default_zombie_silent: bool,
    pub hr_contact_supported: bool,
    pub hr_include_rr: bool,
    pub default_battery_level: u8,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::advertising::MAX_ADV_NAME_BYTES;

    #[test]
    fn all_profiles_have_valid_default_adv_names_and_expected_quirks() {
        for profile in SimProfile::ALL {
            let spec = profile.spec();
            assert!(
                spec.default_advertising_name.len() <= MAX_ADV_NAME_BYTES,
                "default adv name exceeds 16B for {profile:?}: {}",
                spec.default_advertising_name
            );
            assert_eq!(SimProfile::from_str_name(profile.as_str()), Some(profile));
        }

        let magene = SimProfile::MageneStrict.spec();
        assert_eq!(magene.power_range, SimPowerRange::MAGENE_STRICT);
        assert!(magene.require_start_before_target);
        assert_eq!(magene.reset_result_code, 0x02);
        assert_eq!(magene.device_info.manufacturer_name, "Magene");
        assert_eq!(magene.device_info.model_number, "T300-Sim");
        assert_eq!(magene.device_info.firmware_revision, "0.114");

        assert!(!SimProfile::Guard4Bad.spec().control_point_indicate);
        assert!(SimProfile::Timeout.spec().default_timeout_fault);
        assert!(SimProfile::ZombieSilent.spec().default_zombie_silent);

        let polar = SimProfile::PolarH10.spec();
        assert_eq!(polar.default_role, DeviceRole::HrOnly);
        assert!(polar.hr_contact_supported);
        assert!(polar.hr_include_rr);

        assert_eq!(
            DeviceRole::from_str_name("cps"),
            Some(DeviceRole::PowerMeterOnly)
        );
        assert_eq!(
            DeviceRole::from_str_name("power-meter"),
            Some(DeviceRole::PowerMeterOnly)
        );
        assert_eq!(DeviceRole::from_str_name("csc"), Some(DeviceRole::CscOnly));
        assert_eq!(
            DeviceRole::from_str_name("cadence"),
            Some(DeviceRole::CscOnly)
        );
        assert_eq!(
            DeviceRole::from_str_name("fec"),
            Some(DeviceRole::FecTrainerOnly)
        );
        assert_eq!(
            DeviceRole::from_str_name("fec-trainer"),
            Some(DeviceRole::FecTrainerOnly)
        );
    }
}
