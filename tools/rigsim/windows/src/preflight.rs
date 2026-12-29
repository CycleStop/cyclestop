//! Platform-agnostic Windows BLE peripheral preflight & advertisement diagnostics.
//!
//! Covers the core Windows WinRT BLE Peripheral constraints:
//! 1. Hardware capability gate via `BluetoothAdapter::IsPeripheralRoleSupported()`;
//! 2. Actionable USB BLE 5.x adapter recommendations when built-in radios lack peripheral role;
//! 3. Clear disclosure that WinRT always advertises the Windows computer / Bluetooth radio name;
//! 4. Structured classification of `GattServiceProviderAdvertisementStatus` including
//!    `StartedWithoutAllAdvertisementData` (31-byte legacy advertising payload truncation).

use rigsim_core::MAX_ADV_NAME_BYTES;
use serde::{Deserialize, Serialize};

/// Actionable USB BLE 5.x dongle recommendation when the host radio lacks Peripheral Role.
pub const RECOMMENDED_USB_DONGLE_GUIDANCE: &str = concat!(
    "Recommended USB BLE 5.x adapters verified for Windows BLE Peripheral Role:\n",
    "  - Intel AX200 / AX210 / BE200 (PCIe / M.2 Wi-Fi + Bluetooth 5.x)\n",
    "  - Realtek RTL8761B / RTL8761BU USB Bluetooth 5.0/5.3 adapters\n",
    "Disable legacy Bluetooth 4.0 dongles in Device Manager if multiple radios are attached."
);

/// Actionable guidance explaining Windows WinRT's non-customizable BLE Local Name behavior.
pub const WINDOWS_LOCAL_NAME_GUIDANCE: &str = concat!(
    "Windows WinRT GattServiceProvider does not support custom BLE Local Name overrides: ",
    "it always advertises this PC's Bluetooth adapter name / Windows hostname. ",
    "Search for the displayed actual broadcast name in your cycling app, or rename the PC / ",
    "Bluetooth radio in Windows Settings or Device Manager (keep <= 16 UTF-8 bytes) and restart."
);

/// Snapshot of the default Windows Bluetooth adapter capabilities inspected at startup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowsBleAdapterInfo {
    pub adapter_present: bool,
    pub device_id: Option<String>,
    pub bluetooth_address: Option<u64>,
    pub radio_name: Option<String>,
    pub computer_name: Option<String>,
    pub radio_on: Option<bool>,
    pub low_energy_supported: bool,
    pub peripheral_role_supported: bool,
    pub central_role_supported: bool,
    pub advertisement_offload_supported: bool,
}

impl WindowsBleAdapterInfo {
    /// Returns the actual BLE broadcast name that Windows WinRT will advertise to centrals.
    pub fn effective_broadcast_name(&self) -> String {
        if let Some(name) = self
            .radio_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return name.to_string();
        }
        if let Some(name) = self
            .computer_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return name.to_string();
        }
        "Windows-BLE-Host".to_string()
    }
}

/// Overall readiness level produced by [`evaluate_peripheral_preflight`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreflightSeverity {
    Ready,
    Warning,
    Blocked,
}

/// Structured startup preflight report for Windows BLE peripheral hosting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeripheralPreflightReport {
    pub ready: bool,
    pub severity: PreflightSeverity,
    pub peripheral_role_supported: bool,
    pub actual_broadcast_name: String,
    pub summary: String,
    pub warnings: Vec<String>,
    pub blocking_reasons: Vec<String>,
    pub guidance: Vec<String>,
}

impl PeripheralPreflightReport {
    /// Renders a human-readable startup banner suitable for CLI output or diagnostic logs.
    pub fn format_banner(&self) -> String {
        let mut lines = Vec::new();
        lines.push("=== Windows BLE Peripheral Preflight ===".to_string());
        lines.push(format!("Status: {}", self.summary));
        if !self.actual_broadcast_name.is_empty() {
            lines.push(format!(
                "Actual Windows BLE Broadcast Name: {} (search for this name in your cycling app)",
                self.actual_broadcast_name
            ));
        }
        for reason in &self.blocking_reasons {
            lines.push(format!("[BLOCKED] {reason}"));
        }
        for warning in &self.warnings {
            lines.push(format!("[WARNING] {warning}"));
        }
        for tip in &self.guidance {
            lines.push(format!("[GUIDANCE] {tip}"));
        }
        lines.join("\n")
    }
}

/// Evaluates whether a Windows host Bluetooth adapter can run BLE Peripheral / GATT Server mode.
pub fn evaluate_peripheral_preflight(
    adapter: Option<&WindowsBleAdapterInfo>,
) -> PeripheralPreflightReport {
    let Some(info) = adapter.filter(|a| a.adapter_present) else {
        return PeripheralPreflightReport {
            ready: false,
            severity: PreflightSeverity::Blocked,
            peripheral_role_supported: false,
            actual_broadcast_name: String::new(),
            summary: "No Windows Bluetooth adapter detected".to_string(),
            warnings: Vec::new(),
            blocking_reasons: vec![
                "BluetoothAdapter::GetDefaultAsync() did not return an active Bluetooth adapter."
                    .to_string(),
            ],
            guidance: vec![RECOMMENDED_USB_DONGLE_GUIDANCE.to_string()],
        };
    };

    let broadcast_name = info.effective_broadcast_name();
    let mut blocking_reasons = Vec::new();
    let mut warnings = Vec::new();
    let mut guidance = Vec::new();

    if !info.low_energy_supported {
        blocking_reasons.push(
            "Bluetooth adapter does not support Bluetooth Low Energy (IsLowEnergySupported = false)."
                .to_string(),
        );
    }

    if !info.peripheral_role_supported {
        blocking_reasons.push(
            "Bluetooth adapter does not support BLE Peripheral Role (IsPeripheralRoleSupported = false). Legacy Bluetooth 4.0 dongles and some desktop motherboard radios cannot host a GATT server on Windows."
                .to_string(),
        );
    }

    if info.radio_on == Some(false) {
        blocking_reasons.push(
            "Windows Bluetooth radio is currently turned OFF. Turn Bluetooth ON in Windows Settings and retry."
                .to_string(),
        );
    }

    if !blocking_reasons.is_empty() {
        if !info.low_energy_supported || !info.peripheral_role_supported {
            guidance.push(RECOMMENDED_USB_DONGLE_GUIDANCE.to_string());
        }
        return PeripheralPreflightReport {
            ready: false,
            severity: PreflightSeverity::Blocked,
            peripheral_role_supported: info.peripheral_role_supported,
            actual_broadcast_name: broadcast_name,
            summary: "Windows BLE Peripheral Role preflight blocked".to_string(),
            warnings,
            blocking_reasons,
            guidance,
        };
    }

    if broadcast_name.len() > MAX_ADV_NAME_BYTES {
        warnings.push(format!(
            "Actual Windows broadcast name '{}' is {} UTF-8 bytes (> {} bytes). Combined with multiple Service UUIDs, Windows may truncate the 31-byte legacy BLE advertising packet (StartedWithoutAllAdvertisementData).",
            broadcast_name,
            broadcast_name.len(),
            MAX_ADV_NAME_BYTES
        ));
    }

    guidance.push(WINDOWS_LOCAL_NAME_GUIDANCE.to_string());

    let severity = if warnings.is_empty() {
        PreflightSeverity::Ready
    } else {
        PreflightSeverity::Warning
    };

    PeripheralPreflightReport {
        ready: true,
        severity,
        peripheral_role_supported: true,
        actual_broadcast_name: broadcast_name,
        summary: "Windows BLE Peripheral Role ready".to_string(),
        warnings,
        blocking_reasons,
        guidance,
    }
}

/// Platform-agnostic mirror of WinRT `GattServiceProviderAdvertisementStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WinRtAdvertisementStatus {
    Created,
    Stopped,
    Started,
    Aborted,
    StartedWithoutAllAdvertisementData,
}

#[cfg(target_os = "windows")]
impl From<windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProviderAdvertisementStatus>
    for WinRtAdvertisementStatus
{
    fn from(
        status: windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProviderAdvertisementStatus,
    ) -> Self {
        use windows::Devices::Bluetooth::GenericAttributeProfile::GattServiceProviderAdvertisementStatus;

        match status {
            GattServiceProviderAdvertisementStatus::Created => Self::Created,
            GattServiceProviderAdvertisementStatus::Stopped => Self::Stopped,
            GattServiceProviderAdvertisementStatus::Started => Self::Started,
            GattServiceProviderAdvertisementStatus::Aborted => Self::Aborted,
            GattServiceProviderAdvertisementStatus::StartedWithoutAllAdvertisementData => {
                Self::StartedWithoutAllAdvertisementData
            }
            _ => Self::Aborted,
        }
    }
}

/// Structured evaluation of a WinRT `GattServiceProvider` advertisement status transition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdvertisementStatusAssessment {
    pub status: WinRtAdvertisementStatus,
    pub is_advertising: bool,
    pub is_truncated: bool,
    pub warning: Option<String>,
    pub error: Option<String>,
}

/// Classifies a WinRT advertisement status and attaches actionable truncation or abort guidance.
pub fn classify_advertisement_status(
    status: WinRtAdvertisementStatus,
    actual_broadcast_name: &str,
    advertised_service_count: usize,
) -> AdvertisementStatusAssessment {
    match status {
        WinRtAdvertisementStatus::Started => AdvertisementStatusAssessment {
            status,
            is_advertising: true,
            is_truncated: false,
            warning: None,
            error: None,
        },
        WinRtAdvertisementStatus::StartedWithoutAllAdvertisementData => {
            let warning = format!(
                "WinRT reported StartedWithoutAllAdvertisementData: the 31-byte legacy BLE advertising packet was truncated (hostname='{}' [{} bytes], advertised_services={}). Shorten the Windows computer/Bluetooth name to <= {} bytes or switch to single-role mode (--role trainer or --role hr) so centrals reliably discover all services.",
                actual_broadcast_name,
                actual_broadcast_name.len(),
                advertised_service_count,
                MAX_ADV_NAME_BYTES
            );
            AdvertisementStatusAssessment {
                status,
                is_advertising: true,
                is_truncated: true,
                warning: Some(warning),
                error: None,
            }
        }
        WinRtAdvertisementStatus::Stopped | WinRtAdvertisementStatus::Created => {
            AdvertisementStatusAssessment {
                status,
                is_advertising: false,
                is_truncated: false,
                warning: None,
                error: None,
            }
        }
        WinRtAdvertisementStatus::Aborted => AdvertisementStatusAssessment {
            status,
            is_advertising: false,
            is_truncated: false,
            warning: None,
            error: Some(
                "WinRT BLE advertising was aborted by the Windows Bluetooth stack (radio turned off, adapter removed, or peripheral advertising resource contention)."
                    .to_string(),
            ),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_ready_adapter() -> WindowsBleAdapterInfo {
        WindowsBleAdapterInfo {
            adapter_present: true,
            device_id: Some("Bluetooth#Bluetooth00:11:22:33:44:55".to_string()),
            bluetooth_address: Some(0x0011_2233_4455),
            radio_name: Some("WIN-RIG-01".to_string()),
            computer_name: Some("DESKTOP-FALLBACK".to_string()),
            radio_on: Some(true),
            low_energy_supported: true,
            peripheral_role_supported: true,
            central_role_supported: true,
            advertisement_offload_supported: true,
        }
    }

    #[test]
    fn blocks_when_adapter_is_missing() {
        let report = evaluate_peripheral_preflight(None);
        assert!(!report.ready);
        assert_eq!(report.severity, PreflightSeverity::Blocked);
        assert!(!report.peripheral_role_supported);
        assert!(!report.blocking_reasons.is_empty());
        assert!(report.guidance.iter().any(|g| g.contains("Intel AX200")));
        assert!(report.guidance.iter().any(|g| g.contains("RTL8761B")));
    }

    #[test]
    fn blocks_and_recommends_verified_dongles_when_peripheral_role_unsupported() {
        let mut info = sample_ready_adapter();
        info.peripheral_role_supported = false;

        let report = evaluate_peripheral_preflight(Some(&info));
        assert!(!report.ready);
        assert_eq!(report.severity, PreflightSeverity::Blocked);
        assert!(!report.peripheral_role_supported);
        assert!(
            report
                .blocking_reasons
                .iter()
                .any(|r| r.contains("IsPeripheralRoleSupported = false"))
        );
        let guidance_joined = report.guidance.join("\n");
        assert!(guidance_joined.contains("Intel AX200"));
        assert!(guidance_joined.contains("AX210"));
        assert!(guidance_joined.contains("Realtek RTL8761B"));
        assert!(guidance_joined.contains("RTL8761BU"));
    }

    #[test]
    fn passes_when_peripheral_role_supported_and_warns_on_long_hostname() {
        let info = sample_ready_adapter();
        let report = evaluate_peripheral_preflight(Some(&info));
        assert!(report.ready);
        assert_eq!(report.severity, PreflightSeverity::Ready);
        assert!(report.peripheral_role_supported);
        assert_eq!(report.actual_broadcast_name, "WIN-RIG-01");
        assert!(report.warnings.is_empty());
        assert!(
            report
                .guidance
                .iter()
                .any(|g| g.contains("does not support custom BLE Local Name"))
        );

        let mut long_name_info = sample_ready_adapter();
        long_name_info.radio_name = None;
        long_name_info.computer_name = Some("DESKTOP-VERY-LONG-WORKSTATION-NAME".to_string());
        let long_report = evaluate_peripheral_preflight(Some(&long_name_info));
        assert!(long_report.ready);
        assert_eq!(long_report.severity, PreflightSeverity::Warning);
        assert_eq!(
            long_report.actual_broadcast_name,
            "DESKTOP-VERY-LONG-WORKSTATION-NAME"
        );
        assert_eq!(long_report.warnings.len(), 1);
        assert!(
            long_report.warnings[0].contains("StartedWithoutAllAdvertisementData"),
            "long hostname warning should explain truncation risk"
        );
    }

    #[test]
    fn classifies_all_advertisement_statuses_with_actionable_truncation_advice() {
        let started = classify_advertisement_status(WinRtAdvertisementStatus::Started, "RIG-PC", 1);
        assert!(started.is_advertising);
        assert!(!started.is_truncated);
        assert!(started.warning.is_none());
        assert!(started.error.is_none());

        let truncated = classify_advertisement_status(
            WinRtAdvertisementStatus::StartedWithoutAllAdvertisementData,
            "DESKTOP-LONG-HOSTNAME-99",
            2,
        );
        assert!(truncated.is_advertising);
        assert!(truncated.is_truncated);
        assert!(truncated.error.is_none());
        let warning = truncated.warning.expect("truncation must emit warning");
        assert!(warning.contains("StartedWithoutAllAdvertisementData"));
        assert!(warning.contains("Shorten"));
        assert!(warning.contains("single-role mode"));

        let stopped = classify_advertisement_status(WinRtAdvertisementStatus::Stopped, "RIG-PC", 1);
        assert!(!stopped.is_advertising);
        assert!(!stopped.is_truncated);
        assert!(stopped.warning.is_none());
        assert!(stopped.error.is_none());

        let aborted = classify_advertisement_status(WinRtAdvertisementStatus::Aborted, "RIG-PC", 1);
        assert!(!aborted.is_advertising);
        assert!(!aborted.is_truncated);
        assert!(aborted.error.is_some());
    }
}
