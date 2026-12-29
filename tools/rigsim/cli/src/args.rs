//! Pure-std command-line argument parser compatible with legacy CLI usage.

use rigsim_core::{
    DeviceRole, EngineConfig, MAX_ADV_NAME_BYTES, RiderPhysics, SimProfile,
    sanitize_advertising_name,
};
use thiserror::Error;

use crate::http_ws::{DEFAULT_HTTP_BIND_ADDR, HttpServerConfig};

/// Errors produced while parsing CLI arguments.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CliArgError {
    #[error("{0}")]
    Invalid(String),
}

/// Parsed command-line options for `rigsim-cli`.
#[derive(Debug, Clone, PartialEq)]
pub struct CliArgs {
    pub name: Option<String>,
    pub name_truncated_warning: Option<String>,
    pub role: DeviceRole,
    pub profile: SimProfile,
    pub is_pedaling: bool,
    pub cadence_rpm: f64,
    pub base_power_watts: f64,
    pub heart_rate_bpm: u16,
    pub http_addr: String,
    pub http_enabled: bool,
    pub headless: bool,
    pub bearer_token: Option<String>,
    pub show_help: bool,
}

impl Default for CliArgs {
    fn default() -> Self {
        Self {
            name: None,
            name_truncated_warning: None,
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Standard,
            is_pedaling: true,
            cadence_rpm: 85.0,
            base_power_watts: RiderPhysics::DEFAULT_BASELINE_POWER_WATTS,
            heart_rate_bpm: 135,
            http_addr: DEFAULT_HTTP_BIND_ADDR.to_string(),
            http_enabled: true,
            headless: false,
            bearer_token: None,
            show_help: false,
        }
    }
}

impl CliArgs {
    /// Parses CLI arguments excluding `argv[0]`.
    pub fn parse<I, S>(iter: I) -> Result<Self, CliArgError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let raw_args: Vec<String> = iter.into_iter().map(|s| s.as_ref().to_string()).collect();
        let mut parsed = Self::default();
        let mut explicit_role: Option<DeviceRole> = None;

        let mut i = 0;
        while i < raw_args.len() {
            let current = raw_args[i].as_str();
            let (flag, inline_value) = match current.split_once('=') {
                Some((k, v)) if k.starts_with("--") => (k, Some(v)),
                _ => (current, None),
            };

            let next_value = |idx: &mut usize, flag_name: &str| -> Result<String, CliArgError> {
                if let Some(v) = inline_value {
                    *idx += 1;
                    return Ok(v.to_string());
                }
                let next_idx = *idx + 1;
                if next_idx >= raw_args.len() {
                    return Err(CliArgError::Invalid(format!("参数 {flag_name} 缺少值")));
                }
                *idx += 2;
                Ok(raw_args[next_idx].clone())
            };

            match flag {
                "--help" | "-h" => {
                    parsed.show_help = true;
                    return Ok(parsed);
                }
                "--no-pedal" => {
                    if inline_value.is_some() {
                        return Err(CliArgError::Invalid(
                            "参数 --no-pedal 不接受赋值".to_string(),
                        ));
                    }
                    parsed.is_pedaling = false;
                    i += 1;
                }
                "--no-http" => {
                    if inline_value.is_some() {
                        return Err(CliArgError::Invalid(
                            "参数 --no-http 不接受赋值".to_string(),
                        ));
                    }
                    parsed.http_enabled = false;
                    i += 1;
                }
                "--headless" => {
                    if inline_value.is_some() {
                        return Err(CliArgError::Invalid(
                            "参数 --headless 不接受赋值".to_string(),
                        ));
                    }
                    parsed.headless = true;
                    i += 1;
                }
                "--name" => {
                    let value = next_value(&mut i, "--name")?;
                    if value.trim().is_empty() {
                        return Err(CliArgError::Invalid("参数 --name 不能为空".to_string()));
                    }
                    let sanitized = sanitize_advertising_name(&value, MAX_ADV_NAME_BYTES);
                    if sanitized.name.is_empty() {
                        return Err(CliArgError::Invalid(
                            "参数 --name 按 UTF-8 16 字节上限截断后为空".to_string(),
                        ));
                    }
                    if sanitized.was_truncated {
                        parsed.name_truncated_warning = Some(format!(
                            "广播名 '{}' UTF-8 长度为 {} 字节，已按 UTF-8 边界安全截断为 '{}'（{} 字节）以适配 31B 广播包",
                            value,
                            sanitized.original_utf8_bytes,
                            sanitized.name,
                            sanitized.name.len()
                        ));
                    } else {
                        parsed.name_truncated_warning = None;
                    }
                    parsed.name = Some(sanitized.name);
                }
                "--role" => {
                    let value = next_value(&mut i, "--role")?;
                    let role = DeviceRole::from_str_name(&value).ok_or_else(|| {
                        CliArgError::Invalid(format!(
                            "无效角色 '{value}'，可选值: trainer, hr, cps, csc, fec, composite"
                        ))
                    })?;
                    explicit_role = Some(role);
                }
                "--profile" => {
                    let value = next_value(&mut i, "--profile")?;
                    let profile = SimProfile::from_str_name(&value).ok_or_else(|| {
                        let choices: Vec<&str> =
                            SimProfile::ALL.iter().map(|p| p.as_str()).collect();
                        CliArgError::Invalid(format!(
                            "无效档位 '{value}'，可选值: {}",
                            choices.join(", ")
                        ))
                    })?;
                    parsed.profile = profile;
                }
                "--cadence" => {
                    let value = next_value(&mut i, "--cadence")?;
                    let rpm: f64 = value
                        .parse()
                        .map_err(|_| CliArgError::Invalid(format!("无效踏频值 '{value}'")))?;
                    if !rpm.is_finite() || !(0.0..=200.0).contains(&rpm) {
                        return Err(CliArgError::Invalid(format!(
                            "踏频超出有效范围 0..=200: {rpm}"
                        )));
                    }
                    parsed.cadence_rpm = rpm;
                }
                "--power" => {
                    let value = next_value(&mut i, "--power")?;
                    let watts: f64 = value
                        .parse()
                        .map_err(|_| CliArgError::Invalid(format!("无效功率值 '{value}'")))?;
                    if !watts.is_finite() || !(0.0..=2000.0).contains(&watts) {
                        return Err(CliArgError::Invalid(format!(
                            "基础功率超出有效范围 0..=2000: {watts}"
                        )));
                    }
                    parsed.base_power_watts = watts;
                }
                "--hr" => {
                    let value = next_value(&mut i, "--hr")?;
                    let bpm: u16 = value
                        .parse()
                        .map_err(|_| CliArgError::Invalid(format!("无效心率值 '{value}'")))?;
                    if !(30..=240).contains(&bpm) {
                        return Err(CliArgError::Invalid(format!(
                            "心率超出有效范围 30..=240: {bpm}"
                        )));
                    }
                    parsed.heart_rate_bpm = bpm;
                }
                "--http-addr" => {
                    let value = next_value(&mut i, "--http-addr")?;
                    if value.trim().is_empty() {
                        return Err(CliArgError::Invalid(
                            "参数 --http-addr 不能为空".to_string(),
                        ));
                    }
                    parsed.http_addr = value;
                }
                "--token" => {
                    let value = next_value(&mut i, "--token")?;
                    if value.trim().is_empty() {
                        return Err(CliArgError::Invalid("参数 --token 不能为空".to_string()));
                    }
                    parsed.bearer_token = Some(value);
                }
                other => {
                    return Err(CliArgError::Invalid(format!(
                        "未知参数: {other}（使用 --help 查看用法）"
                    )));
                }
            }
        }

        parsed.role = explicit_role.unwrap_or_else(|| parsed.profile.spec().default_role);
        Ok(parsed)
    }

    /// Converts parsed CLI flags into a [`rigsim_core::EngineConfig`].
    pub fn to_engine_config(&self) -> EngineConfig {
        let profile_spec = self.profile.spec();
        EngineConfig {
            role: self.role,
            profile: self.profile,
            advertising_name: self.name.clone(),
            is_pedaling: self.is_pedaling,
            cadence_rpm: self.cadence_rpm,
            base_power_watts: self.base_power_watts,
            heart_rate_bpm: self.heart_rate_bpm,
            battery_level: profile_spec.default_battery_level,
            include_dis: true,
            include_bas: true,
        }
    }

    /// Builds an [`HttpServerConfig`] when the local automation server is enabled.
    pub fn to_http_config(&self) -> Option<HttpServerConfig> {
        if !self.http_enabled {
            return None;
        }
        Some(HttpServerConfig {
            bind_addr: self.http_addr.clone(),
            bearer_token: self.bearer_token.clone(),
            ..HttpServerConfig::default()
        })
    }
}

/// Returns formatted CLI usage text for `--help` / `-h`.
pub fn cli_usage_text() -> &'static str {
    concat!(
        "CycleStop RigSim — 跨平台虚拟功率台与心率带无头 CLI / HTTP+WS 远控服务\n\n",
        "用法:\n",
        "  rigsim-cli [选项]\n\n",
        "选项:\n",
        "  --name <name>           BLE 广播名（UTF-8 上限 16 字节，超长自动按边界安全截断）\n",
        "  --role <role>           外设角色: trainer | hr | cps | csc | fec | composite（默认跟随档位）\n",
        "  --profile <profile>     预设品牌/故障档位（默认: standard）:\n",
        "                            standard       标准 FTMS 1.0（0..2000W 步进 1W）\n",
        "                            magene-strict  Magene 严格档（50..1500W/5W，需先 0x07）\n",
        "                            wahoo-rollr    Wahoo ROLLR 档（重复 0x07 返回 0x04）\n",
        "                            tacx-neo       Tacx NEO 2T 档（默认 200ms 响应延迟）\n",
        "                            polar-h10      Polar H10 心率带档（独立 HRS + 接触 + RR）\n",
        "                            guard4-bad     护栏 #4 异常档（0x2AD9 仅 Notify）\n",
        "                            timeout        超时档（静默丢弃 0x2AD9 Indication）\n",
        "                            zombie-silent  僵尸静默档（停止遥测推流）\n",
        "  --no-pedal              启动时默认停脚（0W / 0rpm）\n",
        "  --cadence <rpm>         初始目标踏频，范围 0..200（默认: 85）\n",
        "  --power <watts>         初始自由骑行基础功率，范围 0..2000（默认: 125）\n",
        "  --hr <bpm>              初始手动心率，范围 30..240（默认: 135）\n",
        "  --http-addr <addr>      HTTP/WS 远控监听地址（默认: 127.0.0.1:17826）\n",
        "  --no-http               禁用 HTTP/WS 远控服务\n",
        "  --headless              无头守护模式（忽略标准输入 EOF，保持运行直至停止信号）\n",
        "  --token <secret>        启用 Bearer Token 鉴权（监听非回环地址时强制要求）\n",
        "  --help, -h              显示本帮助信息\n\n",
        "运行期交互命令（标准输入）:\n",
        "  输入 'help' 查看全部交互指令，输入 'status' 查看实时状态，输入 'quit' 退出。\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_legacy_and_extended_flags() {
        let args = CliArgs::parse([
            "--name",
            "MyTrainer",
            "--role",
            "composite",
            "--profile",
            "magene-strict",
            "--no-pedal",
            "--cadence=95",
            "--hr",
            "150",
            "--http-addr",
            "127.0.0.1:18000",
            "--token",
            "secret123",
        ])
        .unwrap();

        assert_eq!(args.name.as_deref(), Some("MyTrainer"));
        assert_eq!(args.role, DeviceRole::Composite);
        assert_eq!(args.profile, SimProfile::MageneStrict);
        assert!(!args.is_pedaling);
        assert!((args.cadence_rpm - 95.0).abs() < f64::EPSILON);
        assert_eq!(args.heart_rate_bpm, 150);
        assert_eq!(args.http_addr, "127.0.0.1:18000");
        assert!(args.http_enabled);
        assert_eq!(args.bearer_token.as_deref(), Some("secret123"));
        assert!(!args.show_help);
    }

    #[test]
    fn profile_default_role_applies_when_role_omitted() {
        let args = CliArgs::parse(["--profile", "polar-h10", "--no-http"]).unwrap();
        assert_eq!(args.role, DeviceRole::HrOnly);
        assert!(!args.http_enabled);
        assert!(args.to_http_config().is_none());
    }

    #[test]
    fn truncates_overlong_utf8_advertising_name_with_warning() {
        let args = CliArgs::parse(["--name", "SuperLongTrainerName123456"]).unwrap();
        let name = args.name.expect("name set");
        assert!(name.len() <= MAX_ADV_NAME_BYTES);
        assert!(args.name_truncated_warning.is_some());
    }

    #[test]
    fn rejects_invalid_flags_and_ranges() {
        assert!(CliArgs::parse(["--unknown"]).is_err());
        assert!(CliArgs::parse(["--cadence", "999"]).is_err());
        assert!(CliArgs::parse(["--hr", "10"]).is_err());
        assert!(CliArgs::parse(["--role", "invalid"]).is_err());
        assert!(CliArgs::parse(["--profile", "invalid"]).is_err());
        assert!(CliArgs::parse(["--name"]).is_err());
    }

    #[test]
    fn parses_m2_sensor_and_fec_roles() {
        assert_eq!(
            CliArgs::parse(["--role", "cps"]).unwrap().role,
            DeviceRole::PowerMeterOnly
        );
        assert_eq!(
            CliArgs::parse(["--role", "power-meter"]).unwrap().role,
            DeviceRole::PowerMeterOnly
        );
        assert_eq!(
            CliArgs::parse(["--role", "csc"]).unwrap().role,
            DeviceRole::CscOnly
        );
        assert_eq!(
            CliArgs::parse(["--role", "cadence"]).unwrap().role,
            DeviceRole::CscOnly
        );
        assert_eq!(
            CliArgs::parse(["--role", "fec"]).unwrap().role,
            DeviceRole::FecTrainerOnly
        );
        assert_eq!(
            CliArgs::parse(["--role", "fec-trainer"]).unwrap().role,
            DeviceRole::FecTrainerOnly
        );
    }

    #[test]
    fn parses_headless_flag_and_rejects_inline_value() {
        let default_args = CliArgs::parse(Vec::<&str>::new()).unwrap();
        assert!(!default_args.headless);

        let headless_args = CliArgs::parse(["--headless", "--no-http"]).unwrap();
        assert!(headless_args.headless);
        assert!(!headless_args.http_enabled);
        assert!(cli_usage_text().contains("--headless"));

        assert!(CliArgs::parse(["--headless=true"]).is_err());
    }
}
