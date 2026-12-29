use std::future::Future;
use std::pin::Pin;

use cyclekit_core::domain::{DeviceKind, DeviceProtocol};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Standard BLE GATT service & characteristic UUID constants frozen across macOS/Windows backends.
pub mod uuids {
    pub const FTMS_SERVICE: &str = "00001826-0000-1000-8000-00805f9b34fb";
    pub const FTMS_FEATURE: &str = "00002acc-0000-1000-8000-00805f9b34fb";
    pub const FTMS_INDOOR_BIKE_DATA: &str = "00002ad2-0000-1000-8000-00805f9b34fb";
    pub const FTMS_RESISTANCE_RANGE: &str = "00002ad6-0000-1000-8000-00805f9b34fb";
    pub const FTMS_POWER_RANGE: &str = "00002ad8-0000-1000-8000-00805f9b34fb";
    pub const FTMS_CONTROL_POINT: &str = "00002ad9-0000-1000-8000-00805f9b34fb";
    pub const FTMS_STATUS: &str = "00002ada-0000-1000-8000-00805f9b34fb";

    pub const FEC_SERVICE: &str = "6e40fec1-b5a3-f393-e0a9-e50e24dcca9e";
    pub const FEC_TX: &str = "6e40fec2-b5a3-f393-e0a9-e50e24dcca9e";
    pub const FEC_RX: &str = "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e";

    pub const HR_SERVICE: &str = "0000180d-0000-1000-8000-00805f9b34fb";
    pub const HR_MEASUREMENT: &str = "00002a37-0000-1000-8000-00805f9b34fb";

    pub const CPS_SERVICE: &str = "00001818-0000-1000-8000-00805f9b34fb";
    pub const CPS_MEASUREMENT: &str = "00002a63-0000-1000-8000-00805f9b34fb";

    pub const CSC_SERVICE: &str = "00001816-0000-1000-8000-00805f9b34fb";
    pub const CSC_MEASUREMENT: &str = "00002a5b-0000-1000-8000-00805f9b34fb";
}

/// Platform Bluetooth adapter & permission status.
///
/// On macOS, `Unauthorized` is populated directly via `CBManager::authorization_class()`
/// because `btleplug 0.13.5` collapses `CBManagerState::Unauthorized` into `Unknown`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BleAdapterState {
    PoweredOn,
    PoweredOff,
    Unauthorized,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BleDeviceInfo {
    pub id: String,
    pub kind: DeviceKind,
    pub label: String,
    pub protocol: Option<DeviceProtocol>,
    pub already_connected: bool,
}

/// GATT characteristic capability flags inspected BEFORE subscribing.
///
/// CoreBluetooth `setNotifyValue:forCharacteristic:` and `btleplug` automatically
/// negotiate Notify vs Indicate from characteristic properties (`btleplug` WinRT
/// prefers `Indicate` when advertised). Callers MUST assert `properties.indicate`
/// on FTMS Control Point (`0x2AD9`) rather than attempting to force CCCD mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GattCharacteristicProperties {
    pub read: bool,
    pub write: bool,
    pub write_without_response: bool,
    pub notify: bool,
    pub indicate: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GattCharacteristicInfo {
    pub service_uuid: String,
    pub characteristic_uuid: String,
    pub properties: GattCharacteristicProperties,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GattWriteMode {
    WithResponse,
    WithoutResponse,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportEvent {
    AdapterStateChanged(BleAdapterState),
    DeviceDiscovered(BleDeviceInfo),
    CharacteristicValue {
        device_id: String,
        characteristic_uuid: String,
        payload: Vec<u8>,
        received_mono_ms: u64,
    },
    Disconnected {
        device_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum BleError {
    #[error("bluetooth adapter unavailable: {message}")]
    AdapterUnavailable { message: String },

    #[error("bluetooth permission denied: {message}")]
    PermissionDenied { message: String },

    #[error("device not found: {device_id}")]
    DeviceNotFound { device_id: String },

    #[error("gatt characteristic missing required capability: {message}")]
    InvalidCharacteristicCapability { message: String },

    #[error("gatt operation failed: {message}")]
    GattFailed { message: String },

    #[error("operation timed out: {operation}")]
    Timeout { operation: String },

    #[error("unsupported on this platform/milestone: {message}")]
    Unsupported { message: String },
}

/// Frozen platform BLE abstraction implemented in M2 Stage B over `btleplug 0.13.5`
/// with platform guards (and a clean swap seam for Windows custom `windows-rs` MTA).
pub trait BleTransport: Send + Sync {
    fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>>;
    fn start_scan(
        &self,
        service_uuids: Vec<String>,
        timeout_ms: u64,
    ) -> BoxFuture<'_, Result<(), BleError>>;
    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>>;
    fn retrieve_connected(
        &self,
        service_uuids: Vec<String>,
    ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>>;
    /// Connects and returns discovered GATT characteristics with their capability flags.
    fn connect(
        &self,
        device_id: &str,
        timeout_ms: u64,
    ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>>;
    /// Cleanly unsubscribes active characteristics (CCCD `None`) before closing the link.
    fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>>;
    fn read_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
    ) -> BoxFuture<'_, Result<Vec<u8>, BleError>>;
    fn write_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
        data: Vec<u8>,
        mode: GattWriteMode,
    ) -> BoxFuture<'_, Result<(), BleError>>;
    /// Enables notifications/indications according to the characteristic's GATT properties.
    fn subscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>>;
    fn unsubscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>>;
}
