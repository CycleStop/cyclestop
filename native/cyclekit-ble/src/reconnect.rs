//! Async BLE reconnect executor (`#11`, `WP-M2-06`).
//!
//! Drives [`cyclekit_core::reconnect::ReconnectStateMachine`] against [`BleTransport`]:
//! - Targets ONLY the original bound `device_id` (attempts OS connected-peripheral recovery
//!   via `retrieve_connected` then targeted `connect(original_device_id, timeout_ms)`).
//! - Re-discovers GATT services and re-validates FTMS Control Point (`0x2AD9`)
//!   `properties.indicate == true` (Guard #4) before declaring reconnect success.
//! - **ZERO GATT writes during reconnect** (`write_characteristic` is NEVER called —
//!   prevents blind ERG/SIM target replay and emits `TrainerReconnectedRequiresRecovery`).

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use cyclekit_core::domain::{DeviceKind, DeviceProtocol};
use cyclekit_core::error::CycleKitCoreError;
use cyclekit_core::reconnect::{
    ReconnectEffect, ReconnectPolicy, ReconnectStateMachine, ReconnectStatusSnapshot,
    ReconnectStopReason, ReconnectTrigger,
};
use tracing::{info, warn};

use crate::btleplug_backend::validate_characteristic_subscribe_properties;
use crate::transport::{BleError, BleTransport, GattCharacteristicInfo, uuids};

/// Result of executing a single BLE reconnect attempt or bounded reconnect loop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BleReconnectOutcome {
    Reconnected {
        device_kind: DeviceKind,
        device_id: String,
        protocol: Option<DeviceProtocol>,
        characteristics: Vec<GattCharacteristicInfo>,
        effects: Vec<ReconnectEffect>,
        control_writes_performed: u64,
    },
    DeferredForScan,
    Exhausted {
        device_kind: DeviceKind,
        device_id: String,
        attempts: u32,
    },
    Cancelled,
    AttemptFailed {
        attempt: u32,
        error: String,
        next_effects: Vec<ReconnectEffect>,
    },
}

fn recovery_services_for_kind(kind: DeviceKind) -> Vec<String> {
    match kind {
        DeviceKind::Trainer => vec![
            uuids::FTMS_SERVICE.to_string(),
            uuids::FEC_SERVICE.to_string(),
        ],
        DeviceKind::HeartRate => vec![uuids::HR_SERVICE.to_string()],
        DeviceKind::PowerMeter => vec![uuids::CPS_SERVICE.to_string()],
        DeviceKind::CadenceSpeed => vec![uuids::CSC_SERVICE.to_string()],
    }
}

fn detect_trainer_protocol(chars: &[GattCharacteristicInfo]) -> Option<DeviceProtocol> {
    if chars
        .iter()
        .any(|c| c.service_uuid.eq_ignore_ascii_case(uuids::FTMS_SERVICE))
    {
        Some(DeviceProtocol::Ftms)
    } else if chars
        .iter()
        .any(|c| c.service_uuid.eq_ignore_ascii_case(uuids::FEC_SERVICE))
    {
        Some(DeviceProtocol::Fec)
    } else {
        None
    }
}

/// Async BLE reconnect executor coupling `ReconnectStateMachine` with `BleTransport`.
pub struct BleReconnectExecutor<T: BleTransport> {
    transport: Arc<T>,
    fsm: ReconnectStateMachine,
}

impl<T: BleTransport> BleReconnectExecutor<T> {
    pub fn new(transport: Arc<T>, policy: ReconnectPolicy) -> Self {
        Self {
            transport,
            fsm: ReconnectStateMachine::new(policy),
        }
    }

    pub fn fsm(&self) -> &ReconnectStateMachine {
        &self.fsm
    }

    pub fn fsm_mut(&mut self) -> &mut ReconnectStateMachine {
        &mut self.fsm
    }

    pub fn status(&self, kind: DeviceKind) -> Option<ReconnectStatusSnapshot> {
        self.fsm.status(kind)
    }

    pub fn register_bound_device(&mut self, kind: DeviceKind, device_id: impl Into<String>) {
        self.fsm.register_bound_device(kind, device_id);
    }

    pub fn set_activity_active(&mut self, active: bool) -> Vec<ReconnectEffect> {
        self.fsm.set_activity_active(active)
    }

    pub fn set_scan_active(&mut self, active: bool, now_mono_ms: u64) -> Vec<ReconnectEffect> {
        self.fsm.set_scan_active(active, now_mono_ms)
    }

    pub fn cancel(
        &mut self,
        kind: DeviceKind,
        reason: ReconnectStopReason,
    ) -> Vec<ReconnectEffect> {
        self.fsm.cancel(kind, reason)
    }

    pub fn cancel_all(&mut self, reason: ReconnectStopReason) -> Vec<ReconnectEffect> {
        self.fsm.cancel_all(reason)
    }

    /// Executes a single targeted BLE reconnect attempt for `device_id` without ever writing
    /// to any GATT control characteristic (`0x2AD9` / `FEC_RX`).
    ///
    /// Strictly bounds both OS `retrieve_connected` recovery and `connect` within `timeout_ms`,
    /// and advances `now_mono_ms` by actual elapsed attempt duration before reporting failure
    /// to [`ReconnectStateMachine`].
    pub async fn execute_single_attempt(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        attempt: u32,
        timeout_ms: u64,
        trigger: ReconnectTrigger,
        now_mono_ms: u64,
    ) -> BleReconnectOutcome {
        info!(
            device_kind = kind.as_str(),
            device_id,
            attempt,
            timeout_ms,
            ?trigger,
            "starting targeted BLE reconnect attempt (zero control writes)"
        );

        let attempt_started = Instant::now();
        let total_budget = Duration::from_millis(timeout_ms.max(1));
        let attempt_deadline = attempt_started + total_budget;

        // Best-effort OS connected-peripheral recovery without starting a scan, bounded so it
        // cannot consume the entire connect timeout budget.
        let retrieve_budget = total_budget.min(Duration::from_millis(500));
        let _ = tokio::time::timeout(
            retrieve_budget,
            self.transport
                .retrieve_connected(recovery_services_for_kind(kind)),
        )
        .await;

        let remaining_for_connect = attempt_deadline.saturating_duration_since(Instant::now());
        if remaining_for_connect.is_zero() {
            let now_after =
                now_mono_ms.saturating_add(attempt_started.elapsed().as_millis() as u64);
            let next_effects = self.fsm.on_attempt_failed(kind, now_after);
            return BleReconnectOutcome::AttemptFailed {
                attempt,
                error: BleError::Timeout {
                    operation: format!("connect({device_id})"),
                }
                .to_string(),
                next_effects,
            };
        }

        let connect_timeout_ms = (remaining_for_connect.as_millis() as u64).max(1);
        let connect_result = match tokio::time::timeout(
            remaining_for_connect,
            self.transport.connect(device_id, connect_timeout_ms),
        )
        .await
        {
            Ok(res) => res,
            Err(_) => {
                let _ = self.transport.disconnect(device_id).await;
                Err(BleError::Timeout {
                    operation: format!("connect({device_id})"),
                })
            }
        };

        let chars = match connect_result {
            Ok(c) => c,
            Err(err) => {
                warn!(
                    device_kind = kind.as_str(),
                    device_id,
                    attempt,
                    error = %err,
                    "BLE reconnect attempt failed"
                );
                let now_after =
                    now_mono_ms.saturating_add(attempt_started.elapsed().as_millis() as u64);
                let next_effects = self.fsm.on_attempt_failed(kind, now_after);
                return BleReconnectOutcome::AttemptFailed {
                    attempt,
                    error: err.to_string(),
                    next_effects,
                };
            }
        };

        let protocol = if kind == DeviceKind::Trainer {
            let detected = detect_trainer_protocol(&chars);
            if detected.is_none() {
                let _ = self.transport.disconnect(device_id).await;
                let now_after =
                    now_mono_ms.saturating_add(attempt_started.elapsed().as_millis() as u64);
                let next_effects = self.fsm.on_attempt_failed(kind, now_after);
                return BleReconnectOutcome::AttemptFailed {
                    attempt,
                    error: format!(
                        "reconnected trainer '{device_id}' does not expose FTMS or FE-C service"
                    ),
                    next_effects,
                };
            }
            // Guard #4: re-validate FTMS 0x2AD9 Indicate capability before signaling ready!
            if detected == Some(DeviceProtocol::Ftms) {
                let cp_check = match chars.iter().find(|c| {
                    c.characteristic_uuid
                        .eq_ignore_ascii_case(uuids::FTMS_CONTROL_POINT)
                }) {
                    Some(c) => validate_characteristic_subscribe_properties(
                        uuids::FTMS_CONTROL_POINT,
                        c.properties,
                    ),
                    None => Err(BleError::InvalidCharacteristicCapability {
                        message: format!(
                            "reconnected FTMS trainer missing Control Point ({})",
                            uuids::FTMS_CONTROL_POINT
                        ),
                    }),
                };
                if let Err(err) = cp_check {
                    let _ = self.transport.disconnect(device_id).await;
                    let now_after =
                        now_mono_ms.saturating_add(attempt_started.elapsed().as_millis() as u64);
                    let next_effects = self.fsm.on_attempt_failed(kind, now_after);
                    return BleReconnectOutcome::AttemptFailed {
                        attempt,
                        error: err.to_string(),
                        next_effects,
                    };
                }
            }
            detected
        } else {
            None
        };

        match self.fsm.on_attempt_succeeded(kind, device_id) {
            Ok(effects) => BleReconnectOutcome::Reconnected {
                device_kind: kind,
                device_id: device_id.to_string(),
                protocol,
                characteristics: chars,
                effects,
                control_writes_performed: 0,
            },
            Err(err) => {
                let _ = self.transport.disconnect(device_id).await;
                BleReconnectOutcome::AttemptFailed {
                    attempt,
                    error: err.to_string(),
                    next_effects: Vec::new(),
                }
            }
        }
    }

    /// Triggers an immediate manual reconnect (`#11`) for the original bound `device_id`.
    pub async fn run_manual_reconnect(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        now_mono_ms: u64,
    ) -> Result<BleReconnectOutcome, CycleKitCoreError> {
        let effects = self
            .fsm
            .request_manual_reconnect(kind, device_id, now_mono_ms)?;
        for effect in effects {
            if let ReconnectEffect::AttemptReconnect {
                device_kind,
                device_id,
                attempt,
                timeout_ms,
                trigger,
            } = effect
            {
                return Ok(self
                    .execute_single_attempt(
                        device_kind,
                        &device_id,
                        attempt,
                        timeout_ms,
                        trigger,
                        now_mono_ms,
                    )
                    .await);
            }
        }
        Ok(BleReconnectOutcome::DeferredForScan)
    }

    /// Runs the full bounded auto-reconnect episode using real non-blocking
    /// `tokio::time::sleep` backoff and monotonic wall-clock tracking, strictly enforcing
    /// `policy.max_window_ms` across backoff sleeps and attempt timeouts without overshooting.
    pub async fn run_auto_reconnect(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
    ) -> BleReconnectOutcome {
        let started = Instant::now();
        self.run_auto_reconnect_episode(kind, device_id, 0, move |delay_ms| async move {
            Self::sleep_real_backoff(delay_ms).await;
            started.elapsed().as_millis() as u64
        })
        .await
    }

    /// Runs the full bounded auto-reconnect episode from unexpected disconnect until
    /// reconnected, deferred for scan, exhausted, or cancelled.
    ///
    /// `sleep_backoff` is async so production callers await `tokio::time::sleep` without
    /// blocking executor threads while unit tests can advance a synthetic clock instantaneously.
    /// Strictly clamps backoff sleeps and per-attempt connect timeouts against
    /// `policy.max_window_ms` so total reconnect duration never overshoots the window.
    pub async fn run_auto_reconnect_episode<F, Fut>(
        &mut self,
        kind: DeviceKind,
        device_id: &str,
        start_mono_ms: u64,
        mut sleep_backoff: F,
    ) -> BleReconnectOutcome
    where
        F: FnMut(u64) -> Fut,
        Fut: Future<Output = u64>,
    {
        let max_window_ms = self.fsm.policy().max_window_ms;
        let window_deadline = start_mono_ms.saturating_add(max_window_ms);
        let mut now = start_mono_ms;
        let mut pending = self.fsm.on_unexpected_disconnect(kind, device_id, now);
        if pending.is_empty() {
            return if self.fsm.is_scan_active() {
                BleReconnectOutcome::DeferredForScan
            } else {
                BleReconnectOutcome::Cancelled
            };
        }

        loop {
            let mut next_batch = Vec::new();
            for effect in pending {
                match effect {
                    ReconnectEffect::ScheduleRetryTimer { delay_ms, .. } => {
                        let remaining_window = window_deadline.saturating_sub(now);
                        if remaining_window == 0 {
                            next_batch.extend(
                                self.fsm
                                    .on_retry_timer_fired(kind, window_deadline.saturating_add(1)),
                            );
                            continue;
                        }
                        let clamped_delay = delay_ms.min(remaining_window);
                        let slept_now = sleep_backoff(clamped_delay).await;
                        now = now.max(slept_now);
                        if now >= window_deadline {
                            // Window expired during backoff: transition FSM to Exhausted without
                            // starting a late attempt that would overshoot `max_window_ms`.
                            next_batch.extend(
                                self.fsm
                                    .on_retry_timer_fired(kind, window_deadline.saturating_add(1)),
                            );
                        } else {
                            next_batch.extend(self.fsm.on_retry_timer_fired(kind, now));
                        }
                    }
                    ReconnectEffect::AttemptReconnect {
                        device_kind,
                        device_id,
                        attempt,
                        timeout_ms,
                        trigger,
                    } => {
                        let remaining_window = window_deadline.saturating_sub(now);
                        if remaining_window == 0 {
                            let effects = self
                                .fsm
                                .on_attempt_failed(device_kind, window_deadline.saturating_add(1));
                            next_batch.extend(effects);
                            continue;
                        }
                        let effective_timeout_ms = timeout_ms.min(remaining_window).max(1);
                        let attempt_started = Instant::now();
                        match self
                            .execute_single_attempt(
                                device_kind,
                                &device_id,
                                attempt,
                                effective_timeout_ms,
                                trigger,
                                now,
                            )
                            .await
                        {
                            outcome @ BleReconnectOutcome::Reconnected { .. } => return outcome,
                            BleReconnectOutcome::AttemptFailed { next_effects, .. } => {
                                now = now
                                    .saturating_add(attempt_started.elapsed().as_millis() as u64);
                                next_batch.extend(next_effects);
                            }
                            other => return other,
                        }
                    }
                    ReconnectEffect::ReconnectExhausted {
                        device_kind,
                        device_id,
                        attempts,
                    } => {
                        return BleReconnectOutcome::Exhausted {
                            device_kind,
                            device_id,
                            attempts,
                        };
                    }
                    _ => {}
                }
            }
            if next_batch.is_empty() {
                return if self.fsm.is_scan_active() {
                    BleReconnectOutcome::DeferredForScan
                } else {
                    BleReconnectOutcome::Cancelled
                };
            }
            pending = next_batch;
        }
    }

    /// Production Tokio backoff sleep helper (`Duration::from_millis`).
    pub async fn sleep_real_backoff(delay_ms: u64) {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::transport::{
        BleAdapterState, BleDeviceInfo, BoxFuture, GattCharacteristicProperties, GattWriteMode,
    };

    struct MockReconnectTransport {
        failures_before_success: AtomicUsize,
        connect_calls: Arc<Mutex<Vec<String>>>,
        disconnect_calls: Arc<Mutex<Vec<String>>>,
        write_calls: Arc<AtomicUsize>,
        control_point_indicate: bool,
    }

    impl MockReconnectTransport {
        fn new(failures_before_success: usize, control_point_indicate: bool) -> Self {
            Self {
                failures_before_success: AtomicUsize::new(failures_before_success),
                connect_calls: Arc::new(Mutex::new(Vec::new())),
                disconnect_calls: Arc::new(Mutex::new(Vec::new())),
                write_calls: Arc::new(AtomicUsize::new(0)),
                control_point_indicate,
            }
        }
    }

    impl BleTransport for MockReconnectTransport {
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
            self.connect_calls
                .lock()
                .unwrap()
                .push(device_id.to_string());
            let prev = self.failures_before_success.load(Ordering::SeqCst);
            if prev > 0 {
                self.failures_before_success.fetch_sub(1, Ordering::SeqCst);
                return Box::pin(async {
                    Err(BleError::Timeout {
                        operation: "connect".to_string(),
                    })
                });
            }
            let indicate = self.control_point_indicate;
            Box::pin(async move {
                Ok(vec![
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_INDOOR_BIKE_DATA.to_string(),
                        properties: GattCharacteristicProperties {
                            notify: true,
                            ..Default::default()
                        },
                    },
                    GattCharacteristicInfo {
                        service_uuid: uuids::FTMS_SERVICE.to_string(),
                        characteristic_uuid: uuids::FTMS_CONTROL_POINT.to_string(),
                        properties: GattCharacteristicProperties {
                            write: true,
                            indicate,
                            ..Default::default()
                        },
                    },
                ])
            })
        }

        fn disconnect(&self, device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
            self.disconnect_calls
                .lock()
                .unwrap()
                .push(device_id.to_string());
            Box::pin(async { Ok(()) })
        }

        fn read_characteristic(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn write_characteristic(
            &self,
            _device_id: &str,
            _char_uuid: &str,
            _data: Vec<u8>,
            _mode: GattWriteMode,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            self.write_calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Err(BleError::Unsupported {
                    message: "control writes are strictly forbidden during reconnect".to_string(),
                })
            })
        }

        fn subscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }

        fn unsubscribe(
            &self,
            _device_id: &str,
            _char_uuid: &str,
        ) -> BoxFuture<'_, Result<(), BleError>> {
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test]
    async fn disconnect_bounded_retry_reconnect_emits_recovery_required_with_zero_control_writes() {
        let transport = Arc::new(MockReconnectTransport::new(2, true));
        let mut exec =
            BleReconnectExecutor::new(Arc::clone(&transport), ReconnectPolicy::default());
        exec.register_bound_device(DeviceKind::Trainer, "trainer-orig");
        exec.set_activity_active(true);

        let clock = Arc::new(Mutex::new(10_000u64));
        let observed_delays = Arc::new(Mutex::new(Vec::new()));
        let clock_for_cb = Arc::clone(&clock);
        let delays_for_cb = Arc::clone(&observed_delays);
        let outcome = exec
            .run_auto_reconnect_episode(DeviceKind::Trainer, "trainer-orig", 10_000, move |delay| {
                let clock = Arc::clone(&clock_for_cb);
                let delays = Arc::clone(&delays_for_cb);
                async move {
                    delays.lock().unwrap().push(delay);
                    let mut c = clock.lock().unwrap();
                    *c += delay;
                    *c
                }
            })
            .await;

        assert_eq!(
            observed_delays.lock().unwrap().as_slice(),
            &[1_000, 2_000, 4_000]
        );
        assert_eq!(
            transport.connect_calls.lock().unwrap().as_slice(),
            &["trainer-orig", "trainer-orig", "trainer-orig"]
        );
        assert_eq!(
            transport.write_calls.load(Ordering::SeqCst),
            0,
            "ZERO GATT control writes permitted during reconnect!"
        );

        match outcome {
            BleReconnectOutcome::Reconnected {
                device_kind,
                device_id,
                protocol,
                effects,
                control_writes_performed,
                ..
            } => {
                assert_eq!(device_kind, DeviceKind::Trainer);
                assert_eq!(device_id, "trainer-orig");
                assert_eq!(protocol, Some(DeviceProtocol::Ftms));
                assert_eq!(control_writes_performed, 0);
                assert_eq!(
                    effects,
                    vec![ReconnectEffect::TrainerReconnectedRequiresRecovery {
                        device_id: "trainer-orig".to_string(),
                        preserve_activity_and_wal: true,
                        keep_segment_tainted: true,
                        auto_erg_replay_count: 0,
                    }]
                );
            }
            other => panic!("expected Reconnected, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn trainer_reconnect_rejects_control_point_missing_indicate_and_makes_zero_writes() {
        let transport = Arc::new(MockReconnectTransport::new(0, false));
        let mut exec = BleReconnectExecutor::new(
            Arc::clone(&transport),
            ReconnectPolicy {
                max_attempts: 1,
                ..ReconnectPolicy::default()
            },
        );
        exec.register_bound_device(DeviceKind::Trainer, "trainer-bad");
        exec.set_activity_active(true);

        let clock = Arc::new(Mutex::new(5_000u64));
        let clock_for_cb = Arc::clone(&clock);
        let outcome = exec
            .run_auto_reconnect_episode(DeviceKind::Trainer, "trainer-bad", 5_000, move |delay| {
                let clock = Arc::clone(&clock_for_cb);
                async move {
                    let mut c = clock.lock().unwrap();
                    *c += delay;
                    *c
                }
            })
            .await;

        assert_eq!(
            outcome,
            BleReconnectOutcome::Exhausted {
                device_kind: DeviceKind::Trainer,
                device_id: "trainer-bad".to_string(),
                attempts: 1,
            }
        );
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
        assert_eq!(
            transport.disconnect_calls.lock().unwrap().as_slice(),
            &["trainer-bad"]
        );
    }

    #[tokio::test]
    async fn manual_reconnect_triggers_immediate_attempt_and_guards_original_device_id() {
        let transport = Arc::new(MockReconnectTransport::new(0, true));
        let mut exec =
            BleReconnectExecutor::new(Arc::clone(&transport), ReconnectPolicy::default());
        exec.register_bound_device(DeviceKind::Trainer, "trainer-orig");
        exec.set_activity_active(true);

        let mismatch = exec
            .run_manual_reconnect(DeviceKind::Trainer, "trainer-other", 1_000)
            .await
            .expect_err("must reject non-original device_id");
        assert_eq!(mismatch.code(), "RECONNECT_DEVICE_MISMATCH");

        let ok = exec
            .run_manual_reconnect(DeviceKind::Trainer, "trainer-orig", 1_000)
            .await
            .expect("manual reconnect succeeds");
        assert!(matches!(
            ok,
            BleReconnectOutcome::Reconnected {
                control_writes_performed: 0,
                ..
            }
        ));
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn run_auto_reconnect_uses_async_tokio_sleep_and_enforces_max_window_without_overshoot() {
        struct HangingConnectTransport {
            connect_timeouts_seen: Arc<Mutex<Vec<u64>>>,
            write_calls: Arc<AtomicUsize>,
        }

        impl BleTransport for HangingConnectTransport {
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
                _device_id: &str,
                timeout_ms: u64,
            ) -> BoxFuture<'_, Result<Vec<GattCharacteristicInfo>, BleError>> {
                self.connect_timeouts_seen.lock().unwrap().push(timeout_ms);
                // Hang longer than max_window_ms unless caller enforces timeout!
                Box::pin(async {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    Err(BleError::Timeout {
                        operation: "connect".to_string(),
                    })
                })
            }
            fn disconnect(&self, _device_id: &str) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
            fn read_characteristic(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<Vec<u8>, BleError>> {
                Box::pin(async { Ok(Vec::new()) })
            }
            fn write_characteristic(
                &self,
                _device_id: &str,
                _char_uuid: &str,
                _data: Vec<u8>,
                _mode: GattWriteMode,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                self.write_calls.fetch_add(1, Ordering::SeqCst);
                Box::pin(async { Ok(()) })
            }
            fn subscribe(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
            fn unsubscribe(
                &self,
                _device_id: &str,
                _char_uuid: &str,
            ) -> BoxFuture<'_, Result<(), BleError>> {
                Box::pin(async { Ok(()) })
            }
        }

        let transport = Arc::new(HangingConnectTransport {
            connect_timeouts_seen: Arc::new(Mutex::new(Vec::new())),
            write_calls: Arc::new(AtomicUsize::new(0)),
        });
        let mut exec = BleReconnectExecutor::new(
            Arc::clone(&transport),
            ReconnectPolicy {
                backoff_schedule_ms: vec![20, 60, 120, 240],
                single_attempt_timeout_ms: 2_000, // deliberately larger than max_window_ms!
                max_window_ms: 250,
                max_attempts: 5,
            },
        );
        exec.register_bound_device(DeviceKind::Trainer, "trainer-hang");
        exec.set_activity_active(true);

        let started = Instant::now();
        let outcome = exec
            .run_auto_reconnect(DeviceKind::Trainer, "trainer-hang")
            .await;
        let elapsed = started.elapsed();

        assert!(
            matches!(outcome, BleReconnectOutcome::Exhausted { .. }),
            "expected Exhausted within max_window_ms, got {outcome:?}"
        );
        assert!(
            elapsed < Duration::from_millis(900),
            "auto-reconnect must enforce max_window_ms (250ms) without overshooting into 2000ms/5s hangs; took {elapsed:?}"
        );
        let timeouts = transport.connect_timeouts_seen.lock().unwrap();
        assert!(!timeouts.is_empty());
        assert!(
            timeouts.iter().all(|&t| t <= 250),
            "connect timeout must be clamped to remaining max_window_ms (<=250ms), got {timeouts:?}"
        );
        assert_eq!(transport.write_calls.load(Ordering::SeqCst), 0);
    }
}
