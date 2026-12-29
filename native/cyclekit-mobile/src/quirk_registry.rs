//! Device Information Service (`0x180A`) fingerprinting and trainer quirk registry.
//!
//! Zero OS crates, zero Tokio: pure-Rust matching over optional DIS characteristics
//! (`0x2A29` Manufacturer Name, `0x2A24` Model Number, `0x2A26` Firmware Revision) and
//! advertised BLE device name.

use serde::{Deserialize, Serialize};

/// Bluetooth SIG Device Information Service UUID (`0x180A`).
pub const DIS_SERVICE_UUID: &str = "0000180a-0000-1000-8000-00805f9b34fb";
/// DIS Manufacturer Name String characteristic UUID (`0x2A29`).
pub const DIS_MANUFACTURER_NAME_UUID: &str = "00002a29-0000-1000-8000-00805f9b34fb";
/// DIS Model Number String characteristic UUID (`0x2A24`).
pub const DIS_MODEL_NUMBER_UUID: &str = "00002a24-0000-1000-8000-00805f9b34fb";
/// DIS Firmware Revision String characteristic UUID (`0x2A26`).
pub const DIS_FIRMWARE_REVISION_UUID: &str = "00002a26-0000-1000-8000-00805f9b34fb";

/// Known trainer brand family matched from DIS metadata or advertised BLE name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrainerBrand {
    Wahoo,
    Magene,
    ThinkRider,
    Tacx,
    Standard,
}

impl TrainerBrand {
    pub fn as_label(self) -> &'static str {
        match self {
            Self::Wahoo => "Wahoo",
            Self::Magene => "Magene",
            Self::ThinkRider => "ThinkRider",
            Self::Tacx => "Tacx",
            Self::Standard => "Standard",
        }
    }
}

/// Brand-specific quirk profile projected across UniFFI and status JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct TrainerQuirkProfile {
    /// Canonical brand label (`Wahoo`, `Magene`, `ThinkRider`, `Tacx`, or `Standard`).
    pub brand: String,
    pub manufacturer: Option<String>,
    pub model: Option<String>,
    pub firmware: Option<String>,
    /// Whether the trainer benefits from re-asserting `0x00 Request Control` on `0x2ADA` `0xFF`.
    pub reassert_control_on_loss: bool,
    /// Minimum recommended spacing (ms) between consecutive resistance writes.
    pub min_command_interval_ms: u64,
    /// Whether `0x07 StartOrResume` is expected before target commands.
    pub supports_ftms_start_or_resume: bool,
    /// Whether FE-C over BLE is commonly exposed alongside or instead of FTMS.
    pub fec_capable_family: bool,
}

impl Default for TrainerQuirkProfile {
    fn default() -> Self {
        Self::for_brand(TrainerBrand::Standard, None, None, None)
    }
}

impl TrainerQuirkProfile {
    pub fn for_brand(
        brand: TrainerBrand,
        manufacturer: Option<String>,
        model: Option<String>,
        firmware: Option<String>,
    ) -> Self {
        match brand {
            TrainerBrand::Wahoo => Self {
                brand: brand.as_label().to_string(),
                manufacturer,
                model,
                firmware,
                reassert_control_on_loss: true,
                min_command_interval_ms: 200,
                supports_ftms_start_or_resume: true,
                fec_capable_family: false,
            },
            TrainerBrand::Magene => Self {
                brand: brand.as_label().to_string(),
                manufacturer,
                model,
                firmware,
                reassert_control_on_loss: true,
                min_command_interval_ms: 200,
                supports_ftms_start_or_resume: true,
                fec_capable_family: true,
            },
            TrainerBrand::ThinkRider => Self {
                brand: brand.as_label().to_string(),
                manufacturer,
                model,
                firmware,
                reassert_control_on_loss: true,
                min_command_interval_ms: 250,
                supports_ftms_start_or_resume: true,
                fec_capable_family: true,
            },
            TrainerBrand::Tacx => Self {
                brand: brand.as_label().to_string(),
                manufacturer,
                model,
                firmware,
                reassert_control_on_loss: true,
                min_command_interval_ms: 250,
                supports_ftms_start_or_resume: true,
                fec_capable_family: true,
            },
            TrainerBrand::Standard => Self {
                brand: brand.as_label().to_string(),
                manufacturer,
                model,
                firmware,
                reassert_control_on_loss: true,
                min_command_interval_ms: 150,
                supports_ftms_start_or_resume: true,
                fec_capable_family: false,
            },
        }
    }
}

/// Decodes a DIS UTF-8 string characteristic (`0x2A29` / `0x2A24` / `0x2A26`), trimming NUL bytes.
pub fn decode_dis_utf8(raw: &[u8]) -> Option<String> {
    let trimmed_bytes: Vec<u8> = raw.iter().copied().take_while(|&b| b != 0).collect();
    let text = String::from_utf8_lossy(&trimmed_bytes).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// Matches Magene T-series trainer model tokens (`t600`, `t500`, `t300`, `t200`, `t110`, `t100`)
/// strictly on token boundaries with valid trainer suffixes (end, whitespace, or `_`/`-` followed by
/// digits / `sim` / `plus` / `pro`), so unrelated BLE names like `BT600_Headset`, `T500_Watch`,
/// `T600BT`, or `T1100` are never misclassified as Magene trainers.
fn matches_magene_model_token(text: &str) -> bool {
    const MODELS: &[&str] = &["t600", "t500", "t300", "t200", "t110", "t100"];
    for raw_token in text.split(|c: char| c.is_ascii_whitespace()) {
        let token = raw_token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
        if token.is_empty() {
            continue;
        }
        for model in MODELS {
            if let Some(rest) = token.strip_prefix(model) {
                if rest.is_empty() {
                    return true;
                }
                if let Some(after_sep) = rest.strip_prefix('_').or_else(|| rest.strip_prefix('-')) {
                    if !after_sep.is_empty()
                        && (after_sep.chars().all(|c| c.is_ascii_digit())
                            || matches!(after_sep, "sim" | "plus" | "pro"))
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Identifies a trainer's brand quirk profile from optional DIS strings and advertised name.
pub fn identify_trainer_quirk(
    manufacturer: Option<&str>,
    model: Option<&str>,
    firmware: Option<&str>,
    advertised_name: Option<&str>,
) -> TrainerQuirkProfile {
    let norm = |opt: Option<&str>| -> Option<String> {
        opt.map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let mfr = norm(manufacturer);
    let mdl = norm(model);
    let fw = norm(firmware);

    let haystack = [
        mfr.as_deref().unwrap_or(""),
        mdl.as_deref().unwrap_or(""),
        advertised_name.unwrap_or(""),
    ]
    .join(" ")
    .to_ascii_lowercase();

    let brand = if haystack.contains("wahoo") || haystack.contains("kickr") {
        TrainerBrand::Wahoo
    } else if haystack.contains("magene")
        || haystack.contains("gravat")
        || matches_magene_model_token(&haystack)
    {
        TrainerBrand::Magene
    } else if haystack.contains("thinkrider")
        || haystack.contains("think rider")
        || haystack.contains("x7")
        || haystack.contains("x5")
    {
        TrainerBrand::ThinkRider
    } else if haystack.contains("tacx")
        || haystack.contains("garmin")
        || haystack.contains("neo")
        || haystack.contains("flux")
    {
        TrainerBrand::Tacx
    } else {
        TrainerBrand::Standard
    };

    TrainerQuirkProfile::for_brand(brand, mfr, mdl, fw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_all_known_brands_and_standard_fallback() {
        let wahoo = identify_trainer_quirk(
            Some("Wahoo Fitness"),
            Some("KICKR CORE"),
            Some("1.5.36"),
            None,
        );
        assert_eq!(wahoo.brand, "Wahoo");
        assert_eq!(wahoo.manufacturer.as_deref(), Some("Wahoo Fitness"));
        assert_eq!(wahoo.model.as_deref(), Some("KICKR CORE"));
        assert_eq!(wahoo.firmware.as_deref(), Some("1.5.36"));

        let magene = identify_trainer_quirk(Some("Magene"), Some("T300"), Some("0.114"), None);
        assert_eq!(magene.brand, "Magene");
        assert!(magene.fec_capable_family);

        let magene_t600 = identify_trainer_quirk(None, None, None, Some("T600_42862"));
        assert_eq!(magene_t600.brand, "Magene");
        assert!(magene_t600.fec_capable_family);
        assert_eq!(magene_t600.min_command_interval_ms, 200);
        assert!(magene_t600.supports_ftms_start_or_resume);

        let magene_t500 = identify_trainer_quirk(None, Some("T500"), None, None);
        assert_eq!(magene_t500.brand, "Magene");
        let magene_t300_sim = identify_trainer_quirk(None, None, None, Some("T300-Sim"));
        assert_eq!(magene_t300_sim.brand, "Magene");
        let magene_t300_plus = identify_trainer_quirk(None, None, None, Some("T300 Plus"));
        assert_eq!(magene_t300_plus.brand, "Magene");
        let magene_t110 = identify_trainer_quirk(None, None, None, Some("T110_10021"));
        assert_eq!(magene_t110.brand, "Magene");

        // Negative boundary cases: must NOT misclassify unrelated peripherals as Magene
        for non_magene in ["BT600_Headset", "T500_Watch", "T600BT", "T1100", "FT100_Sensor"] {
            let prof = identify_trainer_quirk(None, None, None, Some(non_magene));
            assert_eq!(
                prof.brand, "Standard",
                "{non_magene} must not match Magene quirk"
            );
        }

        let think = identify_trainer_quirk(None, Some("ThinkRider X7 Pro"), None, None);
        assert_eq!(think.brand, "ThinkRider");
        assert_eq!(think.min_command_interval_ms, 250);

        let tacx = identify_trainer_quirk(Some("Garmin"), Some("Tacx NEO 2T"), Some("2.6.0"), None);
        assert_eq!(tacx.brand, "Tacx");
        assert!(tacx.fec_capable_family);

        let std_profile = identify_trainer_quirk(None, None, None, Some("Generic Trainer"));
        assert_eq!(std_profile.brand, "Standard");
    }

    #[test]
    fn decode_dis_utf8_strips_nul_and_whitespace() {
        assert_eq!(
            decode_dis_utf8(b"Wahoo Fitness\0\0 ").as_deref(),
            Some("Wahoo Fitness")
        );
        assert_eq!(decode_dis_utf8(b"\0\0   "), None);
    }
}
