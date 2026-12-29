//! Unified `btleplug 0.13.5` BLE transport backend behind [`BleTransport`] (`WP-M2-01`).
//!
//! Implements Owner's 2026-12-11 BLE Option 1 architecture with all four safety guards:
//! 1. **Guard #1 (Priority-isolated zero-blocking event pipeline)**: splits delivery into a
//!    dedicated lossless high-priority control/lifecycle channel (FTMS `0x2AD9` indications,
//!    FE-C `TX`, `Disconnected`, `AdapterStateChanged`) and a bounded `mpsc(1024)` telemetry
//!    channel where high-rate telemetry drops are counted and logged without ever dropping
//!    control or disconnect events, and keeps `central_event_task` free of blocking `.await`s
//!    so `btleplug`'s internal `broadcast(16)` stream never lags.
//! 2. **Guard #2 (macOS TCC authorization hook)**: delegates to `macos::auth::current_authorization()`
//!    BEFORE instantiating `btleplug::platform::Manager::new()` and on `adapter_state()` /
//!    `CentralEvent::StateUpdate` so `Unauthorized` fails fast without creating `CBCentralManager`
//!    and is never collapsed into `Unknown`.
//! 3. **Guard #3 (Windows MTA + explicit pre-disconnect unsubscribe + settle tracking)**:
//!    wires `windows::mta_guard::MtaWorkerPool` + `ensure_mta_initialized()` +
//!    `DisconnectCleanupPlan` and tracks per-device `last_unsubscribe_at` so explicit
//!    `unsubscribe()` immediately followed by `disconnect()` still honors the remaining
//!    `50ms` settle window.
//! 4. **Guard #4 (Pre-subscribe & pre-write GATT property verification)**: verifies
//!    `properties.indicate == true` before subscribing to FTMS Control Point (`0x2AD9`),
//!    enforces BOTH `properties.indicate == true` AND an active `0x2AD9` subscription before
//!    writing to `0x2AD9`, and bounds GATT I/O operations with explicit timeouts.

use std::collections::{BTreeSet, HashMap};
use std::pin::Pin;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use btleplug::api::{
    Central, CentralEvent, CentralState, CharPropFlags, Characteristic, Manager as _,
    Peripheral as _, RetrievePeripheralsOptions, ScanFilter, ValueNotification, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral, PeripheralId};
use futures::stream::{Stream, StreamExt};
use cyclekit_core::domain::{DeviceKind, DeviceProtocol};
use tokio::sync::{RwLock, mpsc};
use tokio::task::JoinHandle;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::transport::{
    BleAdapterState, BleDeviceInfo, BleError, BleTransport, BoxFuture, GattCharacteristicInfo,
    GattCharacteristicProperties, GattWriteMode, TransportEvent, uuids,
};

/// Bounded outbound telemetry channel capacity (Guard #1: replaces btleplug's 16-slot broadcast buffer).
pub const NOTIFICATION_CHANNEL_CAPACITY: usize = 1024;

/// Default bounded timeout (milliseconds) for GATT read/write/subscribe/unsubscribe/disconnect calls.
pub const DEFAULT_GATT_OP_TIMEOUT_MS: u64 = 1_500;

/// Windows post-unsubscribe settle window (milliseconds) so WinRT `CCCD::None` writes flush
/// before `disconnect()`.
pub const POST_UNSUBSCRIBE_SETTLE_MS: u64 = 50;

/// Per-characteristic unsubscribe timeout during graceful disconnect.
const UNSUBSCRIBE_TIMEOUT_MS: u64 = 250;

/// Bounded queue depth for off-loop peripheral discovery property queries.
const DISCOVERY_QUEUE_CAPACITY: usize = 256;

/// Small outbound bridge buffer for legacy `mpsc::Receiver<TransportEvent>` consumers so
/// priority control/disconnect events jump ahead of the 1,024-event telemetry backlog.
const BRIDGED_OUTBOUND_CAPACITY: usize = 16;

/// Returns `true` when `event` belongs to the lossless high-priority control/lifecycle lane
/// (`0x2AD9` FTMS Control Point indication, FE-C `TX`, `Disconnected`, or `AdapterStateChanged`).
pub fn is_priority_transport_event(event: &TransportEvent) -> bool {
    match event {
        TransportEvent::Disconnected { .. } | TransportEvent::AdapterStateChanged(_) => true,
        TransportEvent::CharacteristicValue {
            characteristic_uuid,
            ..
        } => {
            characteristic_uuid.eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                || characteristic_uuid.eq_ignore_ascii_case(uuids::FEC_TX)
        }
        TransportEvent::DeviceDiscovered(_) => false,
    }
}

/// Priority-isolated event sender:
/// - High-priority control/lifecycle events (`0x2AD9`, FE-C `TX`, `Disconnected`,
///   `AdapterStateChanged`) travel over an unbounded priority channel and are NEVER dropped
///   under telemetry backpressure.
/// - High-rate telemetry notifications and discovery events travel over a bounded `mpsc(1024)`
///   channel via non-blocking `try_send`, counting and logging drops when saturated.
#[derive(Clone)]
pub struct PriorityEventSender {
    priority_tx: mpsc::UnboundedSender<TransportEvent>,
    telemetry_tx: mpsc::Sender<TransportEvent>,
    dropped_notifications: Arc<AtomicU64>,
}

impl PriorityEventSender {
    /// Routes `event` to either the lossless priority channel or the bounded telemetry channel.
    ///
    /// Returns `false` only if the corresponding receiver has been dropped.
    pub fn send_event(&self, event: TransportEvent) -> bool {
        if is_priority_transport_event(&event) {
            self.priority_tx.send(event).is_ok()
        } else {
            match self.telemetry_tx.try_send(event) {
                Ok(()) => true,
                Err(mpsc::error::TrySendError::Full(dropped_event)) => {
                    let total_dropped =
                        self.dropped_notifications.fetch_add(1, Ordering::Relaxed) + 1;
                    warn!(
                        ?dropped_event,
                        total_dropped,
                        "cyclekit-ble telemetry channel full (capacity={}); dropped telemetry event without blocking BLE callback or dropping control/disconnect events",
                        NOTIFICATION_CHANNEL_CAPACITY
                    );
                    true
                }
                Err(mpsc::error::TrySendError::Closed(_)) => false,
            }
        }
    }

    /// Total number of telemetry events dropped due to channel saturation.
    pub fn dropped_count(&self) -> u64 {
        self.dropped_notifications.load(Ordering::Relaxed)
    }
}

/// Priority-isolated event receiver that ALWAYS delivers high-priority control/lifecycle events
/// (`0x2AD9`, FE-C `TX`, `Disconnected`, `AdapterStateChanged`) ahead of buffered telemetry.
pub struct PriorityEventReceiver {
    priority_rx: mpsc::UnboundedReceiver<TransportEvent>,
    telemetry_rx: mpsc::Receiver<TransportEvent>,
    priority_closed: bool,
    telemetry_closed: bool,
}

impl PriorityEventReceiver {
    /// Receives the next event, strictly prioritizing control/lifecycle events over telemetry.
    pub async fn recv(&mut self) -> Option<TransportEvent> {
        if !self.priority_closed
            && let Ok(ev) = self.priority_rx.try_recv()
        {
            return Some(ev);
        }

        loop {
            match (self.priority_closed, self.telemetry_closed) {
                (true, true) => return None,
                (false, true) => match self.priority_rx.recv().await {
                    Some(ev) => return Some(ev),
                    None => {
                        self.priority_closed = true;
                        return None;
                    }
                },
                (true, false) => match self.telemetry_rx.recv().await {
                    Some(ev) => return Some(ev),
                    None => {
                        self.telemetry_closed = true;
                        return None;
                    }
                },
                (false, false) => {
                    tokio::select! {
                        biased;
                        ev = self.priority_rx.recv() => match ev {
                            Some(ev) => return Some(ev),
                            None => self.priority_closed = true,
                        },
                        ev = self.telemetry_rx.recv() => match ev {
                            Some(ev) => return Some(ev),
                            None => self.telemetry_closed = true,
                        },
                    }
                }
            }
        }
    }

    /// Non-blockingly polls for the next event, draining priority events before telemetry.
    pub fn try_recv(&mut self) -> Result<TransportEvent, mpsc::error::TryRecvError> {
        if !self.priority_closed {
            match self.priority_rx.try_recv() {
                Ok(ev) => return Ok(ev),
                Err(mpsc::error::TryRecvError::Empty) => {}
                Err(mpsc::error::TryRecvError::Disconnected) => {
                    self.priority_closed = true;
                }
            }
        }
        if !self.telemetry_closed {
            match self.telemetry_rx.try_recv() {
                Ok(ev) => return Ok(ev),
                Err(mpsc::error::TryRecvError::Empty) => {
                    return Err(mpsc::error::TryRecvError::Empty);
                }
                Err(mpsc::error::TryRecvError::Disconnected) => {
                    self.telemetry_closed = true;
                }
            }
        }
        if self.priority_closed && self.telemetry_closed {
            Err(mpsc::error::TryRecvError::Disconnected)
        } else {
            Err(mpsc::error::TryRecvError::Empty)
        }
    }

    /// Converts this receiver into a priority-ordered [`Stream`] (`event_stream`).
    pub fn into_stream(self) -> Pin<Box<dyn Stream<Item = TransportEvent> + Send>> {
        Box::pin(futures::stream::unfold(self, |mut rx| async move {
            rx.recv().await.map(|ev| (ev, rx))
        }))
    }

    /// Alias matching `event_stream()` consumers.
    pub fn event_stream(self) -> Pin<Box<dyn Stream<Item = TransportEvent> + Send>> {
        self.into_stream()
    }

    /// Bridges this priority receiver into a single `mpsc::Receiver<TransportEvent>` while
    /// reserving outbound permits BEFORE polling so priority events jump ahead of the
    /// `1024`-slot telemetry backlog.
    pub fn spawn_bridged_mpsc(mut self) -> (mpsc::Receiver<TransportEvent>, JoinHandle<()>) {
        let (outbound_tx, outbound_rx) = mpsc::channel(BRIDGED_OUTBOUND_CAPACITY);
        let handle = tokio::spawn(async move {
            loop {
                let Ok(permit) = outbound_tx.reserve().await else {
                    break;
                };
                let Some(ev) = self.recv().await else {
                    break;
                };
                permit.send(ev);
            }
        });
        (outbound_rx, handle)
    }
}

/// Creates a paired [`PriorityEventSender`] and [`PriorityEventReceiver`].
pub fn priority_event_channel(
    telemetry_capacity: usize,
    dropped_notifications: Arc<AtomicU64>,
) -> (PriorityEventSender, PriorityEventReceiver) {
    let (priority_tx, priority_rx) = mpsc::unbounded_channel();
    let (telemetry_tx, telemetry_rx) = mpsc::channel(telemetry_capacity.max(1));
    (
        PriorityEventSender {
            priority_tx,
            telemetry_tx,
            dropped_notifications,
        },
        PriorityEventReceiver {
            priority_rx,
            telemetry_rx,
            priority_closed: false,
            telemetry_closed: false,
        },
    )
}

/// Maps `btleplug` `CharPropFlags` into our platform-neutral [`GattCharacteristicProperties`].
pub fn map_char_properties(flags: CharPropFlags) -> GattCharacteristicProperties {
    GattCharacteristicProperties {
        read: flags.contains(CharPropFlags::READ),
        write: flags.contains(CharPropFlags::WRITE),
        write_without_response: flags.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE),
        notify: flags.contains(CharPropFlags::NOTIFY),
        indicate: flags.contains(CharPropFlags::INDICATE),
    }
}

/// Guard #4: validates GATT characteristic capability bits BEFORE calling `subscribe()`.
///
/// FTMS Control Point (`0x2AD9`) MUST advertise `Indicate`; all other subscribable
/// characteristics must advertise `Notify` or `Indicate`.
pub fn validate_characteristic_subscribe_properties(
    char_uuid: &str,
    props: GattCharacteristicProperties,
) -> Result<(), BleError> {
    let normalized = char_uuid.trim().to_ascii_lowercase();
    if normalized == uuids::FTMS_CONTROL_POINT {
        if !props.indicate {
            return Err(BleError::InvalidCharacteristicCapability {
                message: format!(
                    "FTMS Control Point ({}) is missing required Indicate property (notify={}, indicate={})",
                    uuids::FTMS_CONTROL_POINT,
                    props.notify,
                    props.indicate
                ),
            });
        }
        return Ok(());
    }
    if !props.notify && !props.indicate {
        return Err(BleError::InvalidCharacteristicCapability {
            message: format!("characteristic {normalized} supports neither Notify nor Indicate"),
        });
    }
    Ok(())
}

/// Guard #4 (write-time): enforces that writing to FTMS Control Point (`0x2AD9`) requires
/// BOTH `properties.indicate == true` AND an active `0x2AD9` subscription on `device_id`.
pub fn validate_characteristic_write_guard(
    device_id: &str,
    char_uuid: &str,
    props: GattCharacteristicProperties,
    active_device_subscriptions: Option<&BTreeSet<String>>,
) -> Result<(), BleError> {
    let normalized = char_uuid.trim().to_ascii_lowercase();
    if normalized == uuids::FTMS_CONTROL_POINT {
        if !props.indicate {
            return Err(BleError::InvalidCharacteristicCapability {
                message: format!(
                    "refusing write to FTMS Control Point ({}) on device '{device_id}': missing required Indicate property (notify={}, indicate={})",
                    uuids::FTMS_CONTROL_POINT,
                    props.notify,
                    props.indicate
                ),
            });
        }
        let is_subscribed =
            active_device_subscriptions.is_some_and(|set| set.contains(uuids::FTMS_CONTROL_POINT));
        if !is_subscribed {
            return Err(BleError::GattFailed {
                message: format!(
                    "refusing write to FTMS Control Point ({}) on device '{device_id}': Control Point indications are not actively subscribed",
                    uuids::FTMS_CONTROL_POINT
                ),
            });
        }
    }
    Ok(())
}

/// Computes any remaining post-unsubscribe settle duration given whether `disconnect()`
/// just unsubscribed active characteristics or an explicit `unsubscribe()` occurred recently.
pub fn remaining_post_unsubscribe_settle(
    unsubscribed_during_disconnect: bool,
    last_unsubscribe_at: Option<Instant>,
    now: Instant,
    settle_window: Duration,
) -> Duration {
    if settle_window.is_zero() {
        return Duration::ZERO;
    }
    if unsubscribed_during_disconnect {
        return settle_window;
    }
    match last_unsubscribe_at {
        Some(ts) => settle_window.saturating_sub(now.saturating_duration_since(ts)),
        None => Duration::ZERO,
    }
}

/// Classifies a discovered peripheral's [`DeviceKind`] and [`DeviceProtocol`] from its advertised
/// or discovered service UUIDs, matching `ble.py:177-182` plus M2 CPS/CSC sensors.
pub fn classify_device_from_services(
    service_uuids: &[Uuid],
) -> Option<(DeviceKind, Option<DeviceProtocol>)> {
    let ftms = Uuid::from_str(uuids::FTMS_SERVICE).ok()?;
    let fec = Uuid::from_str(uuids::FEC_SERVICE).ok()?;
    let hr = Uuid::from_str(uuids::HR_SERVICE).ok()?;
    let cps = Uuid::from_str(uuids::CPS_SERVICE).ok()?;
    let csc = Uuid::from_str(uuids::CSC_SERVICE).ok()?;

    if service_uuids.contains(&ftms) {
        Some((DeviceKind::Trainer, Some(DeviceProtocol::Ftms)))
    } else if service_uuids.contains(&fec) {
        Some((DeviceKind::Trainer, Some(DeviceProtocol::Fec)))
    } else if service_uuids.contains(&hr) {
        Some((DeviceKind::HeartRate, None))
    } else if service_uuids.contains(&cps) {
        Some((DeviceKind::PowerMeter, None))
    } else if service_uuids.contains(&csc) {
        Some((DeviceKind::CadenceSpeed, None))
    } else {
        None
    }
}

/// Classifies a peripheral returned by `retrieve_connected`, NEVER blindly defaulting unknown
/// peripherals to `DeviceProtocol::Ftms`.
///
/// Only falls back to `requested_services` when the caller queried a single specific service UUID
/// (which the OS filter already constrained) and the peripheral has not populated its service list.
pub fn classify_retrieved_peripheral(
    reported_services: &[Uuid],
    requested_services: &[Uuid],
) -> Option<(DeviceKind, Option<DeviceProtocol>)> {
    if !reported_services.is_empty() {
        return classify_device_from_services(reported_services);
    }
    if requested_services.len() == 1 {
        return classify_device_from_services(requested_services);
    }
    None
}

/// Aborts and removes a disconnected peripheral's notification drain task and clears its
/// `active_subscriptions`, `last_unsubscribe_at`, and cached peripheral handle so unexpected
/// disconnects never leak background drain tasks or stale state.
pub async fn cleanup_disconnected_device_state<P>(
    device_id: &str,
    drain_tasks: &RwLock<HashMap<String, JoinHandle<()>>>,
    active_subscriptions: &RwLock<HashMap<String, BTreeSet<String>>>,
    peripherals: &RwLock<HashMap<String, P>>,
    last_unsubscribe_at: &RwLock<HashMap<String, Instant>>,
) {
    if let Some(handle) = drain_tasks.write().await.remove(device_id) {
        handle.abort();
    }
    active_subscriptions.write().await.remove(device_id);
    peripherals.write().await.remove(device_id);
    last_unsubscribe_at.write().await.remove(device_id);
}

/// Guard #1: spawns a dedicated zero-blocking drain task that pulls notifications from
/// `btleplug`'s small internal `broadcast(16)` stream and forwards them into our
/// priority-isolated event channels (`0x2AD9` / `FEC_TX` lossless priority; telemetry
/// bounded `mpsc(1024)` with drop counting).
pub fn spawn_notification_drain_task(
    device_id: String,
    mut stream: Pin<Box<dyn Stream<Item = ValueNotification> + Send>>,
    tx: PriorityEventSender,
    boot_instant: Instant,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        while let Some(notif) = stream.next().await {
            let event = TransportEvent::CharacteristicValue {
                device_id: device_id.clone(),
                characteristic_uuid: notif.uuid.to_string().to_ascii_lowercase(),
                payload: notif.value,
                received_mono_ms: boot_instant.elapsed().as_millis() as u64,
            };
            if !tx.send_event(event) {
                debug!(
                    device_id = %device_id,
                    "cyclekit-ble notification receiver closed; stopping drain task"
                );
                break;
            }
        }
    })
}

fn parse_uuid_arg(raw: &str) -> Result<Uuid, BleError> {
    Uuid::from_str(raw.trim()).map_err(|err| BleError::GattFailed {
        message: format!("invalid BLE UUID '{raw}': {err}"),
    })
}

fn map_central_state(state: CentralState) -> BleAdapterState {
    match state {
        CentralState::PoweredOn => BleAdapterState::PoweredOn,
        CentralState::PoweredOff => BleAdapterState::PoweredOff,
        CentralState::Unknown => BleAdapterState::Unknown,
    }
}

#[cfg(not(target_os = "windows"))]
fn order_unsubscribe_uuids(subscribed: BTreeSet<String>) -> Vec<String> {
    let mut control_first = Vec::new();
    let mut telemetry = Vec::new();
    for uuid in subscribed {
        if uuid == uuids::FTMS_CONTROL_POINT || uuid == uuids::FEC_TX {
            control_first.push(uuid);
        } else {
            telemetry.push(uuid);
        }
    }
    control_first.extend(telemetry);
    control_first
}

/// Production BLE transport backend backed by `btleplug 0.13.5`.
pub struct BtleplugBackend {
    _manager: Manager,
    adapter: Adapter,
    event_tx: PriorityEventSender,
    boot_instant: Instant,
    peripherals: Arc<RwLock<HashMap<String, Peripheral>>>,
    active_subscriptions: Arc<RwLock<HashMap<String, BTreeSet<String>>>>,
    last_unsubscribe_at: Arc<RwLock<HashMap<String, Instant>>>,
    drain_tasks: Arc<RwLock<HashMap<String, JoinHandle<()>>>>,
    central_event_task: JoinHandle<()>,
    discovery_worker_task: JoinHandle<()>,
    disconnect_cleanup_task: JoinHandle<()>,
    bridge_task: Option<JoinHandle<()>>,
    dropped_notifications: Arc<AtomicU64>,
    #[cfg(target_os = "windows")]
    mta_pool: Arc<crate::windows::mta_guard::MtaWorkerPool>,
}

impl Drop for BtleplugBackend {
    fn drop(&mut self) {
        self.central_event_task.abort();
        self.discovery_worker_task.abort();
        self.disconnect_cleanup_task.abort();
        if let Some(handle) = self.bridge_task.take() {
            handle.abort();
        }
        if let Ok(mut tasks) = self.drain_tasks.try_write() {
            for (_, handle) in tasks.drain() {
                handle.abort();
            }
        }
    }
}

impl BtleplugBackend {
    /// Initializes the OS Bluetooth adapter via `btleplug 0.13.5` and returns a
    /// [`PriorityEventReceiver`] delivering control/disconnect events ahead of telemetry.
    ///
    /// NOTE: Touches the OS Bluetooth stack — MUST ONLY be called when real BLE hardware
    /// access is explicitly authorized (never during offline unit tests).
    pub async fn new_with_priority_receiver() -> Result<(Self, PriorityEventReceiver), BleError> {
        // Guard #2 (macOS): fail fast on TCC Denied/Restricted BEFORE calling `Manager::new()`
        // so we never create a `CBCentralManager` when unauthorized.
        #[cfg(target_os = "macos")]
        {
            let auth = crate::macos::auth::current_authorization();
            crate::macos::authorization_error_if_blocked(auth)?;
        }

        // Guard #3 (Windows): initialize dedicated MTA worker pool & WinRT MTA apartment so
        // Electron/UI STA callers never crash with `RPC_E_CHANGED_MODE`.
        #[cfg(target_os = "windows")]
        let mta_pool = {
            let pool = Arc::new(crate::windows::mta_guard::MtaWorkerPool::new()?);
            let outcome = crate::windows::mta_guard::initialize_current_thread_mta();
            if outcome.is_sta_conflict() {
                warn!(
                    "calling thread is STA (RPC_E_CHANGED_MODE); routing WinRT Manager::new() via MtaWorkerPool"
                );
            } else {
                outcome.into_result()?;
            }
            pool
        };

        #[cfg(target_os = "windows")]
        let manager = {
            let rt_handle = tokio::runtime::Handle::current();
            mta_pool
                .run(move || {
                    rt_handle
                        .block_on(Manager::new())
                        .map_err(|err| BleError::AdapterUnavailable {
                            message: format!("failed to create btleplug Manager: {err}"),
                        })
                })
                .await??
        };

        #[cfg(not(target_os = "windows"))]
        let manager = Manager::new()
            .await
            .map_err(|err| BleError::AdapterUnavailable {
                message: format!("failed to create btleplug Manager: {err}"),
            })?;

        let adapters = manager
            .adapters()
            .await
            .map_err(|err| BleError::AdapterUnavailable {
                message: format!("failed to list Bluetooth adapters: {err}"),
            })?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| BleError::AdapterUnavailable {
                message: "no Bluetooth adapter found on this host".to_string(),
            })?;

        let dropped_notifications = Arc::new(AtomicU64::new(0));
        let (event_tx, event_rx) = priority_event_channel(
            NOTIFICATION_CHANNEL_CAPACITY,
            Arc::clone(&dropped_notifications),
        );
        let peripherals = Arc::new(RwLock::new(HashMap::new()));
        let active_subscriptions = Arc::new(RwLock::new(HashMap::new()));
        let last_unsubscribe_at = Arc::new(RwLock::new(HashMap::new()));
        let drain_tasks = Arc::new(RwLock::new(HashMap::new()));
        let boot_instant = Instant::now();

        let central_stream =
            adapter
                .events()
                .await
                .map_err(|err| BleError::AdapterUnavailable {
                    message: format!("failed to subscribe to adapter events: {err}"),
                })?;

        // Off-loop worker for peripheral property lookups during discovery so `central_event_task`
        // NEVER awaits inside `btleplug`'s small `broadcast(16)` event loop.
        let (discovery_tx, mut discovery_rx) =
            mpsc::channel::<PeripheralId>(DISCOVERY_QUEUE_CAPACITY);
        let discovery_adapter = adapter.clone();
        let discovery_peripherals = Arc::clone(&peripherals);
        let discovery_event_tx = event_tx.clone();
        let discovery_worker_task = tokio::spawn(async move {
            while let Some(id) = discovery_rx.recv().await {
                let peripheral = match tokio::time::timeout(
                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                    discovery_adapter.peripheral(&id),
                )
                .await
                {
                    Ok(Ok(p)) => p,
                    _ => continue,
                };
                let id_str = id.to_string();
                discovery_peripherals
                    .write()
                    .await
                    .insert(id_str.clone(), peripheral.clone());
                let props = match tokio::time::timeout(
                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                    peripheral.properties(),
                )
                .await
                {
                    Ok(Ok(Some(props))) => props,
                    _ => continue,
                };
                let mut services = props.services.clone();
                services.extend(props.service_data.keys().copied());
                if let Some((kind, protocol)) = classify_device_from_services(&services) {
                    let label = props
                        .local_name
                        .or(props.advertisement_name)
                        .unwrap_or_else(|| format!("{} device", kind.as_str()));
                    let info = BleDeviceInfo {
                        id: id_str,
                        kind,
                        label,
                        protocol,
                        already_connected: false,
                    };
                    let _ = discovery_event_tx.send_event(TransportEvent::DeviceDiscovered(info));
                }
            }
        });

        // Dedicated off-loop cleanup worker for unexpected `DeviceDisconnected` events so
        // drain tasks, active subscriptions, and cached handles are always cleaned up without
        // awaiting inside `central_event_task`.
        let (cleanup_tx, mut cleanup_rx) = mpsc::unbounded_channel::<String>();
        let cleanup_drain_tasks = Arc::clone(&drain_tasks);
        let cleanup_subs = Arc::clone(&active_subscriptions);
        let cleanup_peripherals = Arc::clone(&peripherals);
        let cleanup_last_unsub = Arc::clone(&last_unsubscribe_at);
        let disconnect_cleanup_task = tokio::spawn(async move {
            while let Some(id_str) = cleanup_rx.recv().await {
                cleanup_disconnected_device_state(
                    &id_str,
                    &cleanup_drain_tasks,
                    &cleanup_subs,
                    &cleanup_peripherals,
                    &cleanup_last_unsub,
                )
                .await;
            }
        });

        let tx_clone = event_tx.clone();
        let fast_drain_tasks = Arc::clone(&drain_tasks);
        let central_event_task = tokio::spawn(async move {
            let mut stream = central_stream;
            while let Some(ev) = stream.next().await {
                match ev {
                    CentralEvent::StateUpdate(state) => {
                        #[cfg(target_os = "macos")]
                        let mapped = crate::macos::auth::query_bluetooth_authorization()
                            .unwrap_or_else(|| map_central_state(state));
                        #[cfg(not(target_os = "macos"))]
                        let mapped = map_central_state(state);
                        let _ = tx_clone.send_event(TransportEvent::AdapterStateChanged(mapped));
                    }
                    CentralEvent::DeviceDiscovered(id)
                    | CentralEvent::DeviceUpdated(id)
                    | CentralEvent::ServicesAdvertisement { id, .. } => {
                        if discovery_tx.try_send(id).is_err() {
                            debug!(
                                "discovery metadata queue full; dropping duplicate advertisement"
                            );
                        }
                    }
                    CentralEvent::DeviceDisconnected(id) => {
                        let id_str = id.to_string();
                        // Fast-path immediate abort if uncontended, plus guaranteed async cleanup.
                        if let Ok(mut tasks) = fast_drain_tasks.try_write()
                            && let Some(handle) = tasks.remove(&id_str)
                        {
                            handle.abort();
                        }
                        let _ = cleanup_tx.send(id_str.clone());
                        let _ = tx_clone.send_event(TransportEvent::Disconnected {
                            device_id: id_str,
                            reason: "peripheral_disconnected".to_string(),
                        });
                    }
                    _ => {}
                }
            }
        });

        Ok((
            Self {
                _manager: manager,
                adapter,
                event_tx,
                boot_instant,
                peripherals,
                active_subscriptions,
                last_unsubscribe_at,
                drain_tasks,
                central_event_task,
                discovery_worker_task,
                disconnect_cleanup_task,
                bridge_task: None,
                dropped_notifications,
                #[cfg(target_os = "windows")]
                mta_pool,
            },
            event_rx,
        ))
    }

    /// Initializes the OS Bluetooth adapter via `btleplug 0.13.5` and starts the priority-isolated
    /// event forwarder bridged into a standard `mpsc::Receiver<TransportEvent>` for callers such
    /// as `BleRuntimeHost` and `cyclekit-ble-readonly`.
    ///
    /// NOTE: Touches the OS Bluetooth stack — MUST ONLY be called when real BLE hardware
    /// access is explicitly authorized (never during offline unit tests).
    pub async fn new() -> Result<(Self, mpsc::Receiver<TransportEvent>), BleError> {
        let (mut backend, priority_rx) = Self::new_with_priority_receiver().await?;
        let (bridged_rx, bridge_handle) = priority_rx.spawn_bridged_mpsc();
        backend.bridge_task = Some(bridge_handle);
        Ok((backend, bridged_rx))
    }

    /// Initializes the OS Bluetooth adapter and returns a priority-ordered `Stream` of
    /// [`TransportEvent`]s (`0x2AD9`, `FEC_TX`, `Disconnected`, `AdapterStateChanged` delivered
    /// strictly ahead of telemetry).
    pub async fn subscribe_events()
    -> Result<(Self, Pin<Box<dyn Stream<Item = TransportEvent> + Send>>), BleError> {
        let (backend, priority_rx) = Self::new_with_priority_receiver().await?;
        Ok((backend, priority_rx.event_stream()))
    }

    /// Total number of telemetry notifications dropped due to a saturated `mpsc(1024)` queue.
    pub fn dropped_notification_count(&self) -> u64 {
        self.dropped_notifications.load(Ordering::Relaxed)
    }

    /// Access to the Windows dedicated WinRT MTA worker pool (`Guard #3`).
    #[cfg(target_os = "windows")]
    pub fn mta_worker_pool(&self) -> &Arc<crate::windows::mta_guard::MtaWorkerPool> {
        &self.mta_pool
    }

    async fn resolve_peripheral(&self, device_id: &str) -> Result<Peripheral, BleError> {
        if let Some(p) = self.peripherals.read().await.get(device_id).cloned() {
            return Ok(p);
        }
        if let Ok(Ok(list)) = tokio::time::timeout(
            Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
            self.adapter.peripherals(),
        )
        .await
        {
            let mut cache = self.peripherals.write().await;
            for p in list {
                let id = p.id().to_string();
                cache.insert(id, p);
            }
            if let Some(p) = cache.get(device_id).cloned() {
                return Ok(p);
            }
        }
        Err(BleError::DeviceNotFound {
            device_id: device_id.to_string(),
        })
    }

    async fn cleanup_failed_connect(&self, device_id: &str, peripheral: &Peripheral) {
        let _ = tokio::time::timeout(
            Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
            peripheral.disconnect(),
        )
        .await;
        cleanup_disconnected_device_state(
            device_id,
            &self.drain_tasks,
            &self.active_subscriptions,
            &self.peripherals,
            &self.last_unsubscribe_at,
        )
        .await;
    }

    fn find_characteristic(
        peripheral: &Peripheral,
        char_uuid: &str,
    ) -> Result<Characteristic, BleError> {
        let target = parse_uuid_arg(char_uuid)?;
        peripheral
            .characteristics()
            .into_iter()
            .find(|c| c.uuid == target)
            .ok_or_else(|| BleError::GattFailed {
                message: format!("characteristic {char_uuid} not found on peripheral"),
            })
    }
}

impl BleTransport for BtleplugBackend {
    fn adapter_state(&self) -> BoxFuture<'_, Result<BleAdapterState, BleError>> {
        Box::pin(async move {
            // Guard #2: on macOS, query CBManager authorization before btleplug's CentralState.
            #[cfg(target_os = "macos")]
            if let Some(override_state) = crate::macos::auth::query_bluetooth_authorization() {
                return Ok(override_state);
            }
            let state = tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                self.adapter.adapter_state(),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: "adapter_state".to_string(),
            })?
            .map_err(|err| BleError::AdapterUnavailable {
                message: format!("adapter_state query failed: {err}"),
            })?;
            Ok(map_central_state(state))
        })
    }

    fn start_scan(
        &self,
        service_uuids: Vec<String>,
        _timeout_ms: u64,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async move {
            let mut services = Vec::with_capacity(service_uuids.len());
            for raw in service_uuids {
                services.push(parse_uuid_arg(&raw)?);
            }
            tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                self.adapter.start_scan(ScanFilter { services }),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: "start_scan".to_string(),
            })?
            .map_err(|err| BleError::GattFailed {
                message: format!("start_scan failed: {err}"),
            })
        })
    }

    fn stop_scan(&self) -> BoxFuture<'_, Result<(), BleError>> {
        Box::pin(async move {
            tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                self.adapter.stop_scan(),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: "stop_scan".to_string(),
            })?
            .map_err(|err| BleError::GattFailed {
                message: format!("stop_scan failed: {err}"),
            })
        })
    }

    fn retrieve_connected(
        &self,
        service_uuids: Vec<String>,
    ) -> BoxFuture<'_, Result<Vec<BleDeviceInfo>, BleError>> {
        Box::pin(async move {
            let mut uuids = Vec::with_capacity(service_uuids.len());
            for raw in service_uuids {
                uuids.push(parse_uuid_arg(&raw)?);
            }
            let opts = RetrievePeripheralsOptions {
                identifiers: None,
                services: Some(uuids.clone()),
            };
            let retrieved = match tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                self.adapter.retrieve_peripherals(opts),
            )
            .await
            {
                Ok(Ok(list)) => list,
                Ok(Err(btleplug::Error::NotSupported(_))) => return Ok(Vec::new()),
                Ok(Err(err)) => {
                    return Err(BleError::GattFailed {
                        message: format!("retrieve_peripherals failed: {err}"),
                    });
                }
                Err(_) => {
                    return Err(BleError::Timeout {
                        operation: "retrieve_connected".to_string(),
                    });
                }
            };

            let mut out = Vec::new();
            let mut cache = self.peripherals.write().await;
            for peripheral in retrieved {
                let id_str = peripheral.id().to_string();
                let props = tokio::time::timeout(
                    Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                    peripheral.properties(),
                )
                .await
                .ok()
                .and_then(|r| r.ok())
                .flatten();

                let mut reported_services: Vec<Uuid> = props
                    .as_ref()
                    .map(|p| {
                        let mut list = p.services.clone();
                        list.extend(p.service_data.keys().copied());
                        list
                    })
                    .unwrap_or_default();
                for svc in peripheral.services() {
                    if !reported_services.contains(&svc.uuid) {
                        reported_services.push(svc.uuid);
                    }
                }

                // P2 fix: NEVER blindly default unknown peripherals to `DeviceProtocol::Ftms`.
                let Some((kind, protocol)) =
                    classify_retrieved_peripheral(&reported_services, &uuids)
                else {
                    debug!(
                        device_id = %id_str,
                        "skipping retrieved peripheral with unrecognized service UUIDs"
                    );
                    continue;
                };

                cache.insert(id_str.clone(), peripheral.clone());
                let label = props
                    .and_then(|p| p.local_name.or(p.advertisement_name))
                    .unwrap_or_else(|| format!("{} device", kind.as_str()));
                out.push(BleDeviceInfo {
                    id: id_str,
                    kind,
                    label,
                    protocol,
                    already_connected: true,
                });
            }
            Ok(out)
        })
    }

    fn connect(
        &self,
        device_id: &str,
        timeout_ms: u64,
    ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
        let device_id = device_id.to_string();
        Box::pin(async move {
            let peripheral = self.resolve_peripheral(&device_id).await?;
            let timeout = Duration::from_millis(timeout_ms.max(1));

            if let Err(err) = peripheral.connect_with_timeout(timeout).await {
                self.cleanup_failed_connect(&device_id, &peripheral).await;
                return Err(match err {
                    btleplug::Error::TimedOut(_) => BleError::Timeout {
                        operation: format!("connect({device_id})"),
                    },
                    other => BleError::GattFailed {
                        message: format!("connect({device_id}) failed: {other}"),
                    },
                });
            }

            if let Err(err) = peripheral.discover_services_with_timeout(timeout).await {
                self.cleanup_failed_connect(&device_id, &peripheral).await;
                return Err(match err {
                    btleplug::Error::TimedOut(_) => BleError::Timeout {
                        operation: format!("discover_services({device_id})"),
                    },
                    other => BleError::GattFailed {
                        message: format!("discover_services({device_id}) failed: {other}"),
                    },
                });
            }

            // Guard #1: attach dedicated priority-isolated non-blocking notification drain task.
            let notif_stream = match tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.notifications(),
            )
            .await
            {
                Ok(Ok(stream)) => stream,
                Ok(Err(err)) => {
                    self.cleanup_failed_connect(&device_id, &peripheral).await;
                    return Err(BleError::GattFailed {
                        message: format!("notifications({device_id}) failed: {err}"),
                    });
                }
                Err(_) => {
                    self.cleanup_failed_connect(&device_id, &peripheral).await;
                    return Err(BleError::Timeout {
                        operation: format!("notifications({device_id})"),
                    });
                }
            };

            let handle = spawn_notification_drain_task(
                device_id.clone(),
                notif_stream,
                self.event_tx.clone(),
                self.boot_instant,
            );
            if let Some(prev) = self
                .drain_tasks
                .write()
                .await
                .insert(device_id.clone(), handle)
            {
                prev.abort();
            }

            let chars = peripheral
                .characteristics()
                .into_iter()
                .map(|c| GattCharacteristicInfo {
                    service_uuid: c.service_uuid.to_string().to_ascii_lowercase(),
                    characteristic_uuid: c.uuid.to_string().to_ascii_lowercase(),
                    properties: map_char_properties(c.properties),
                })
                .collect();
            Ok(chars)
        })
    }

    fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let device_id = device_id.to_string();
        Box::pin(async move {
            let peripheral = match self.resolve_peripheral(&device_id).await {
                Ok(p) => p,
                Err(BleError::DeviceNotFound { .. }) => {
                    cleanup_disconnected_device_state(
                        &device_id,
                        &self.drain_tasks,
                        &self.active_subscriptions,
                        &self.peripherals,
                        &self.last_unsubscribe_at,
                    )
                    .await;
                    return Ok(());
                }
                Err(err) => return Err(err),
            };

            // Guard #3: explicitly unsubscribe every active characteristic (CCCD::None) before
            // disconnect AND honor any remaining post-unsubscribe settle window from a recent
            // explicit `unsubscribe()` call even when `active_subscriptions` is already empty.
            let subscribed = self
                .active_subscriptions
                .write()
                .await
                .remove(&device_id)
                .unwrap_or_default();
            let last_unsub = self.last_unsubscribe_at.write().await.remove(&device_id);

            #[cfg(target_os = "windows")]
            {
                let plan = crate::windows::mta_guard::DisconnectCleanupPlan::from_uuids(subscribed)
                    .with_per_char_timeout(Duration::from_millis(UNSUBSCRIBE_TIMEOUT_MS))
                    .with_last_unsubscribe_at(last_unsub);
                let peripheral_ref = &peripheral;
                let report = plan
                    .execute(|char_uuid| {
                        let char_uuid = char_uuid.to_string();
                        async move {
                            if let Ok(ch) = Self::find_characteristic(peripheral_ref, &char_uuid) {
                                peripheral_ref.unsubscribe(&ch).await.map_err(|err| {
                                    BleError::GattFailed {
                                        message: format!("unsubscribe({char_uuid}) failed: {err}"),
                                    }
                                })
                            } else {
                                Ok(())
                            }
                        }
                    })
                    .await;
                debug!(
                    device_id = %device_id,
                    attempted = report.attempted.len(),
                    succeeded = report.succeeded.len(),
                    timed_out = report.timed_out.len(),
                    failed = report.failed.len(),
                    settle_executed = report.settle_executed,
                    settle_delay_ms = report.settle_delay_ms,
                    "Windows DisconnectCleanupPlan finished prior to disconnect"
                );
            }

            #[cfg(not(target_os = "windows"))]
            {
                let _ = last_unsub;
                for char_uuid in order_unsubscribe_uuids(subscribed) {
                    if let Ok(ch) = Self::find_characteristic(&peripheral, &char_uuid) {
                        let _ = tokio::time::timeout(
                            Duration::from_millis(UNSUBSCRIBE_TIMEOUT_MS),
                            peripheral.unsubscribe(&ch),
                        )
                        .await;
                    }
                }
            }

            if let Some(handle) = self.drain_tasks.write().await.remove(&device_id) {
                handle.abort();
            }

            let disc_res = tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.disconnect(),
            )
            .await;

            self.peripherals.write().await.remove(&device_id);

            match disc_res {
                Ok(Ok(())) => Ok(()),
                Ok(Err(err)) => Err(BleError::GattFailed {
                    message: format!("disconnect({device_id}) failed: {err}"),
                }),
                Err(_) => Err(BleError::Timeout {
                    operation: format!("disconnect({device_id})"),
                }),
            }
        })
    }

    fn read_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
    ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
        let device_id = device_id.to_string();
        let char_uuid = char_uuid.to_string();
        Box::pin(async move {
            let peripheral = self.resolve_peripheral(&device_id).await?;
            let ch = Self::find_characteristic(&peripheral, &char_uuid)?;
            tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.read(&ch),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: format!("read({char_uuid})"),
            })?
            .map_err(|err| BleError::GattFailed {
                message: format!("read({char_uuid}) failed: {err}"),
            })
        })
    }

    fn write_characteristic(
        &self,
        device_id: &str,
        char_uuid: &str,
        data: Vec<u8>,
        mode: GattWriteMode,
    ) -> BoxFuture<'_, Result<(), BleError>> {
        let device_id = device_id.to_string();
        let char_uuid = char_uuid.to_string();
        Box::pin(async move {
            let peripheral = self.resolve_peripheral(&device_id).await?;
            let ch = Self::find_characteristic(&peripheral, &char_uuid)?;
            let props = map_char_properties(ch.properties);

            // Guard #4 (write-time): 0x2AD9 writes require BOTH `properties.indicate == true`
            // AND an active `0x2AD9` subscription for this device.
            {
                let subs = self.active_subscriptions.read().await;
                validate_characteristic_write_guard(
                    &device_id,
                    &char_uuid,
                    props,
                    subs.get(&device_id),
                )?;
            }

            let write_type = match mode {
                GattWriteMode::WithResponse => WriteType::WithResponse,
                GattWriteMode::WithoutResponse => WriteType::WithoutResponse,
            };
            tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.write(&ch, &data, write_type),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: format!("write({char_uuid})"),
            })?
            .map_err(|err| BleError::GattFailed {
                message: format!("write({char_uuid}) failed: {err}"),
            })
        })
    }

    fn subscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let device_id = device_id.to_string();
        let char_uuid = char_uuid.to_string();
        Box::pin(async move {
            let peripheral = self.resolve_peripheral(&device_id).await?;
            let ch = Self::find_characteristic(&peripheral, &char_uuid)?;
            // Guard #4: enforce GATT property capabilities before subscribing!
            let props = map_char_properties(ch.properties);
            validate_characteristic_subscribe_properties(&char_uuid, props)?;

            tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.subscribe(&ch),
            )
            .await
            .map_err(|_| BleError::Timeout {
                operation: format!("subscribe({char_uuid})"),
            })?
            .map_err(|err| BleError::GattFailed {
                message: format!("subscribe({char_uuid}) failed: {err}"),
            })?;

            self.active_subscriptions
                .write()
                .await
                .entry(device_id)
                .or_default()
                .insert(char_uuid.trim().to_ascii_lowercase());
            Ok(())
        })
    }

    fn unsubscribe(&self, device_id: &str, char_uuid: &str) -> BoxFuture<'_, Result<(), BleError>> {
        let device_id = device_id.to_string();
        let char_uuid = char_uuid.to_string();
        Box::pin(async move {
            let peripheral = self.resolve_peripheral(&device_id).await?;
            let ch = Self::find_characteristic(&peripheral, &char_uuid)?;
            let res = match tokio::time::timeout(
                Duration::from_millis(DEFAULT_GATT_OP_TIMEOUT_MS),
                peripheral.unsubscribe(&ch),
            )
            .await
            {
                Ok(Ok(())) => Ok(()),
                Ok(Err(err)) => Err(BleError::GattFailed {
                    message: format!("unsubscribe({char_uuid}) failed: {err}"),
                }),
                Err(_) => Err(BleError::Timeout {
                    operation: format!("unsubscribe({char_uuid})"),
                }),
            };
            if let Some(set) = self.active_subscriptions.write().await.get_mut(&device_id) {
                set.remove(&char_uuid.trim().to_ascii_lowercase());
            }
            // Record explicit unsubscribe timestamp so an immediate `disconnect()` still honors
            // the remaining Windows `POST_UNSUBSCRIBE_SETTLE_MS` window even if `active_subscriptions`
            // is now empty.
            self.last_unsubscribe_at
                .write()
                .await
                .insert(device_id, Instant::now());
            res
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard4_rejects_ftms_control_point_without_indicate_and_allows_indicate() {
        let notify_only = GattCharacteristicProperties {
            write: true,
            notify: true,
            indicate: false,
            ..Default::default()
        };
        let err =
            validate_characteristic_subscribe_properties(uuids::FTMS_CONTROL_POINT, notify_only)
                .expect_err("0x2AD9 without Indicate must be rejected");
        assert!(matches!(
            err,
            BleError::InvalidCharacteristicCapability { .. }
        ));

        let with_indicate = GattCharacteristicProperties {
            write: true,
            indicate: true,
            ..Default::default()
        };
        assert!(
            validate_characteristic_subscribe_properties(uuids::FTMS_CONTROL_POINT, with_indicate)
                .is_ok()
        );
    }

    #[test]
    fn guard4_requires_notify_or_indicate_for_telemetry_characteristics() {
        let read_only = GattCharacteristicProperties {
            read: true,
            ..Default::default()
        };
        assert!(matches!(
            validate_characteristic_subscribe_properties(uuids::FTMS_INDOOR_BIKE_DATA, read_only),
            Err(BleError::InvalidCharacteristicCapability { .. })
        ));

        let notify_ok = GattCharacteristicProperties {
            notify: true,
            ..Default::default()
        };
        assert!(
            validate_characteristic_subscribe_properties(uuids::FTMS_INDOOR_BIKE_DATA, notify_ok)
                .is_ok()
        );
    }

    #[test]
    fn guard4_write_guard_enforces_indicate_and_active_subscription_for_0x2ad9() {
        let mut active_subs = BTreeSet::new();
        active_subs.insert(uuids::FTMS_INDOOR_BIKE_DATA.to_string());

        let with_indicate = GattCharacteristicProperties {
            write: true,
            indicate: true,
            ..Default::default()
        };
        let without_indicate = GattCharacteristicProperties {
            write: true,
            notify: true,
            indicate: false,
            ..Default::default()
        };

        // Missing Indicate -> rejected with InvalidCharacteristicCapability even if subscribed.
        let mut subs_with_cp = active_subs.clone();
        subs_with_cp.insert(uuids::FTMS_CONTROL_POINT.to_string());
        let err_cap = validate_characteristic_write_guard(
            "trainer-1",
            uuids::FTMS_CONTROL_POINT,
            without_indicate,
            Some(&subs_with_cp),
        )
        .expect_err("0x2AD9 write without Indicate property must fail closed");
        assert!(matches!(
            err_cap,
            BleError::InvalidCharacteristicCapability { .. }
        ));

        // Has Indicate, but 0x2AD9 NOT actively subscribed -> rejected!
        let err_unsub = validate_characteristic_write_guard(
            "trainer-1",
            uuids::FTMS_CONTROL_POINT,
            with_indicate,
            Some(&active_subs),
        )
        .expect_err("0x2AD9 write without active subscription must fail closed");
        assert!(matches!(err_unsub, BleError::GattFailed { .. }));

        // No subscription map at all -> rejected!
        assert!(matches!(
            validate_characteristic_write_guard(
                "trainer-1",
                uuids::FTMS_CONTROL_POINT,
                with_indicate,
                None,
            ),
            Err(BleError::GattFailed { .. })
        ));

        // Both Indicate AND active 0x2AD9 subscription -> allowed!
        assert!(
            validate_characteristic_write_guard(
                "trainer-1",
                uuids::FTMS_CONTROL_POINT,
                with_indicate,
                Some(&subs_with_cp),
            )
            .is_ok()
        );

        // Non-0x2AD9 writes (e.g. FE-C RX) are unaffected by the 0x2AD9 indicate rule.
        assert!(
            validate_characteristic_write_guard(
                "trainer-1",
                uuids::FEC_RX,
                GattCharacteristicProperties {
                    write_without_response: true,
                    ..Default::default()
                },
                None,
            )
            .is_ok()
        );
    }

    #[test]
    fn classify_device_prioritizes_ftms_over_fec_and_identifies_all_sensor_kinds() {
        let ftms = Uuid::from_str(uuids::FTMS_SERVICE).unwrap();
        let fec = Uuid::from_str(uuids::FEC_SERVICE).unwrap();
        let hr = Uuid::from_str(uuids::HR_SERVICE).unwrap();
        let cps = Uuid::from_str(uuids::CPS_SERVICE).unwrap();
        let csc = Uuid::from_str(uuids::CSC_SERVICE).unwrap();

        assert_eq!(
            classify_device_from_services(&[fec, ftms]),
            Some((DeviceKind::Trainer, Some(DeviceProtocol::Ftms)))
        );
        assert_eq!(
            classify_device_from_services(&[fec]),
            Some((DeviceKind::Trainer, Some(DeviceProtocol::Fec)))
        );
        assert_eq!(
            classify_device_from_services(&[hr]),
            Some((DeviceKind::HeartRate, None))
        );
        assert_eq!(
            classify_device_from_services(&[cps]),
            Some((DeviceKind::PowerMeter, None))
        );
        assert_eq!(
            classify_device_from_services(&[csc]),
            Some((DeviceKind::CadenceSpeed, None))
        );
    }

    #[test]
    fn retrieve_connected_classification_never_blindly_defaults_unknown_peripherals_to_ftms() {
        let ftms = Uuid::from_str(uuids::FTMS_SERVICE).unwrap();
        let hr = Uuid::from_str(uuids::HR_SERVICE).unwrap();
        let unknown = Uuid::from_str("0000180f-0000-1000-8000-00805f9b34fb").unwrap(); // Battery Service

        // Unknown advertised service must return None, NEVER default to FTMS!
        assert_eq!(classify_retrieved_peripheral(&[unknown], &[ftms]), None);
        assert_eq!(classify_retrieved_peripheral(&[unknown], &[unknown]), None);

        // Empty reported services + multi-service query must return None (never guess FTMS!).
        assert_eq!(classify_retrieved_peripheral(&[], &[ftms, hr]), None);
        assert_eq!(classify_retrieved_peripheral(&[], &[]), None);

        // Empty reported services + single-service query can safely trust the OS single-service filter.
        assert_eq!(
            classify_retrieved_peripheral(&[], &[hr]),
            Some((DeviceKind::HeartRate, None))
        );
        assert_eq!(
            classify_retrieved_peripheral(&[], &[ftms]),
            Some((DeviceKind::Trainer, Some(DeviceProtocol::Ftms)))
        );

        // Reported HR overrides multi-service query ordering.
        assert_eq!(
            classify_retrieved_peripheral(&[hr], &[ftms, hr]),
            Some((DeviceKind::HeartRate, None))
        );
    }

    #[test]
    fn remaining_post_unsubscribe_settle_honors_explicit_unsubscribe_timestamp() {
        let t0 = Instant::now();
        let settle = Duration::from_millis(POST_UNSUBSCRIBE_SETTLE_MS);

        // Unsubscribed during disconnect -> full 50ms window.
        assert_eq!(
            remaining_post_unsubscribe_settle(true, None, t0, settle),
            settle
        );

        // Explicit unsubscribe 12ms ago, active_subscriptions now empty -> 38ms remaining!
        assert_eq!(
            remaining_post_unsubscribe_settle(
                false,
                Some(t0),
                t0 + Duration::from_millis(12),
                settle
            ),
            Duration::from_millis(38)
        );

        // Explicit unsubscribe 60ms ago -> already settled (0ms).
        assert_eq!(
            remaining_post_unsubscribe_settle(
                false,
                Some(t0),
                t0 + Duration::from_millis(60),
                settle
            ),
            Duration::ZERO
        );

        // Never subscribed/unsubscribed -> 0ms.
        assert_eq!(
            remaining_post_unsubscribe_settle(false, None, t0, settle),
            Duration::ZERO
        );
    }

    #[tokio::test]
    async fn guard1_priority_channel_never_drops_control_or_disconnect_under_telemetry_flood() {
        let dropped = Arc::new(AtomicU64::new(0));
        let (tx, rx) = priority_event_channel(NOTIFICATION_CHANNEL_CAPACITY, Arc::clone(&dropped));
        let ibd_uuid = Uuid::from_str(uuids::FTMS_INDOOR_BIKE_DATA).unwrap();
        let cp_uuid = Uuid::from_str(uuids::FTMS_CONTROL_POINT).unwrap();
        let fec_tx_uuid = Uuid::from_str(uuids::FEC_TX).unwrap();
        let svc_uuid = Uuid::from_str(uuids::FTMS_SERVICE).unwrap();

        // Flood 1,100 telemetry packets (exceeding 1,024 capacity by 76) PLUS a 0x2AD9 indication
        // and a FE-C TX notification inside the exact same notification stream!
        let total_telemetry = NOTIFICATION_CHANNEL_CAPACITY + 76;
        let mut items: Vec<ValueNotification> = (0..total_telemetry)
            .map(|i| ValueNotification {
                uuid: ibd_uuid,
                service_uuid: svc_uuid,
                value: vec![(i & 0xFF) as u8],
            })
            .collect();
        items.push(ValueNotification {
            uuid: cp_uuid,
            service_uuid: svc_uuid,
            value: vec![0x80, 0x05, 0x01], // FTMS Response Code: Set Target Power -> Success
        });
        items.push(ValueNotification {
            uuid: fec_tx_uuid,
            service_uuid: svc_uuid,
            value: vec![0xA4, 0x09, 0x4E],
        });

        let stream: Pin<Box<dyn Stream<Item = ValueNotification> + Send>> =
            Box::pin(futures::stream::iter(items));

        let handle = spawn_notification_drain_task(
            "trainer-1".to_string(),
            stream,
            tx.clone(),
            Instant::now(),
        );
        handle.await.expect("drain task must finish cleanly");

        // Also emit Disconnected and AdapterStateChanged while telemetry buffer is 100% saturated!
        assert!(tx.send_event(TransportEvent::Disconnected {
            device_id: "trainer-1".to_string(),
            reason: "link_lost".to_string(),
        }));
        assert!(tx.send_event(TransportEvent::AdapterStateChanged(
            BleAdapterState::PoweredOff,
        )));
        drop(tx);

        // Exactly 76 telemetry packets dropped; ZERO control/lifecycle events dropped!
        assert_eq!(dropped.load(Ordering::Relaxed), 76);

        // All 4 priority events MUST be delivered strictly AHEAD of the 1,024 buffered telemetry events!
        let mut stream_out = rx.event_stream();
        let first = stream_out.next().await.expect("0x2AD9 indication");
        assert!(matches!(
            first,
            TransportEvent::CharacteristicValue { ref characteristic_uuid, ref payload, .. }
                if characteristic_uuid == uuids::FTMS_CONTROL_POINT && payload == &[0x80, 0x05, 0x01]
        ));
        let second = stream_out.next().await.expect("FEC_TX notification");
        assert!(matches!(
            second,
            TransportEvent::CharacteristicValue { ref characteristic_uuid, .. }
                if characteristic_uuid == uuids::FEC_TX
        ));
        let third = stream_out.next().await.expect("Disconnected event");
        assert!(matches!(
            third,
            TransportEvent::Disconnected { ref device_id, .. } if device_id == "trainer-1"
        ));
        let fourth = stream_out.next().await.expect("AdapterStateChanged event");
        assert_eq!(
            fourth,
            TransportEvent::AdapterStateChanged(BleAdapterState::PoweredOff)
        );

        // Followed by all 1,024 buffered telemetry packets.
        let mut telemetry_received = 0usize;
        while let Some(ev) = stream_out.next().await {
            assert!(matches!(
                ev,
                TransportEvent::CharacteristicValue { ref characteristic_uuid, .. }
                    if characteristic_uuid == uuids::FTMS_INDOOR_BIKE_DATA
            ));
            telemetry_received += 1;
        }
        assert_eq!(telemetry_received, NOTIFICATION_CHANNEL_CAPACITY);
    }

    #[tokio::test]
    async fn unexpected_disconnect_cleanup_aborts_drain_task_and_clears_state() {
        let drain_tasks: RwLock<HashMap<String, JoinHandle<()>>> = RwLock::new(HashMap::new());
        let active_subs: RwLock<HashMap<String, BTreeSet<String>>> = RwLock::new(HashMap::new());
        let peripherals: RwLock<HashMap<String, &'static str>> = RwLock::new(HashMap::new());
        let last_unsub: RwLock<HashMap<String, Instant>> = RwLock::new(HashMap::new());

        let (tx, mut rx) = mpsc::channel::<()>(1);
        let task = tokio::spawn(async move {
            let _hold = tx;
            futures::future::pending::<()>().await;
        });

        drain_tasks
            .write()
            .await
            .insert("trainer-1".to_string(), task);
        active_subs.write().await.insert(
            "trainer-1".to_string(),
            BTreeSet::from([uuids::FTMS_CONTROL_POINT.to_string()]),
        );
        peripherals
            .write()
            .await
            .insert("trainer-1".to_string(), "cached-handle");
        last_unsub
            .write()
            .await
            .insert("trainer-1".to_string(), Instant::now());

        cleanup_disconnected_device_state(
            "trainer-1",
            &drain_tasks,
            &active_subs,
            &peripherals,
            &last_unsub,
        )
        .await;

        // Task was aborted -> its held sender dropped -> `rx.recv()` resolves to `None` immediately!
        assert!(
            tokio::time::timeout(Duration::from_millis(200), rx.recv())
                .await
                .expect("aborted drain task must exit promptly")
                .is_none()
        );
        assert!(drain_tasks.read().await.is_empty());
        assert!(active_subs.read().await.is_empty());
        assert!(peripherals.read().await.is_empty());
        assert!(last_unsub.read().await.is_empty());
    }

    #[tokio::test]
    async fn guard1_bridged_mpsc_preserves_and_prioritizes_control_and_disconnect_under_flood() {
        let dropped = Arc::new(AtomicU64::new(0));
        let (tx, priority_rx) =
            priority_event_channel(NOTIFICATION_CHANNEL_CAPACITY, Arc::clone(&dropped));
        let (mut bridged_rx, bridge_handle) = priority_rx.spawn_bridged_mpsc();

        // Flood 1,200 telemetry packets without reading bridged_rx yet.
        for i in 0..(NOTIFICATION_CHANNEL_CAPACITY + 176) {
            assert!(tx.send_event(TransportEvent::CharacteristicValue {
                device_id: "trainer-1".to_string(),
                characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                payload: vec![(i & 0xFF) as u8],
                received_mono_ms: i as u64,
            }));
        }
        // Let the bridge task fill its small outbound buffer (`BRIDGED_OUTBOUND_CAPACITY`),
        // then inject priority 0x2AD9 + Disconnected while telemetry is saturated.
        tokio::task::yield_now().await;
        assert!(tx.send_event(TransportEvent::CharacteristicValue {
            device_id: "trainer-1".to_string(),
            characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
            payload: vec![0x80, 0x08, 0x01],
            received_mono_ms: 9_999,
        }));
        assert!(tx.send_event(TransportEvent::Disconnected {
            device_id: "trainer-1".to_string(),
            reason: "supervision_timeout".to_string(),
        }));
        drop(tx);

        let mut cp_seen_at: Option<usize> = None;
        let mut disc_seen_at: Option<usize> = None;
        let mut total = 0usize;
        while let Some(ev) = bridged_rx.recv().await {
            match ev {
                TransportEvent::CharacteristicValue {
                    characteristic_uuid,
                    ..
                } if characteristic_uuid == uuids::FTMS_CONTROL_POINT => {
                    cp_seen_at = Some(total);
                }
                TransportEvent::Disconnected { .. } => {
                    disc_seen_at = Some(total);
                }
                _ => {}
            }
            total += 1;
        }
        bridge_handle.await.expect("bridge task must exit cleanly");

        let cp_idx = cp_seen_at.expect("0x2AD9 indication must NEVER be dropped");
        let disc_idx = disc_seen_at.expect("Disconnected event must NEVER be dropped");
        // Both priority events must jump ahead of the 1,024-slot telemetry backlog (at most
        // `BRIDGED_OUTBOUND_CAPACITY + 1` in-flight items ahead of them).
        assert!(
            cp_idx <= BRIDGED_OUTBOUND_CAPACITY + 2,
            "0x2AD9 should jump ahead of telemetry backlog, got index {cp_idx}"
        );
        assert!(
            disc_idx <= BRIDGED_OUTBOUND_CAPACITY + 3,
            "Disconnected should jump ahead of telemetry backlog, got index {disc_idx}"
        );
        assert!(dropped.load(Ordering::Relaxed) > 0);
    }
}
