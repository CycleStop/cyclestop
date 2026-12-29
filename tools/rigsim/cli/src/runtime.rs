//! Shared runtime orchestrating `PeripheralEngine`, a background tick thread, and a BLE host.

use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rigsim_core::{
    CliAction, EngineConfig, GattServerSpec, PeripheralEffect, PeripheralEngine, ProtocolLogEntry,
    ReadOutcome, SimCommand, SimUiSnapshot, cli_help_text, parse_cli_command,
};
use serde::Serialize;

use crate::host::{HostError, HostRuntimeStatus, PeripheralHostPort};

/// Default background simulation tick interval (50 ms = 20 Hz).
pub const DEFAULT_TICK_INTERVAL: Duration = Duration::from_millis(50);

/// Result of executing a single interactive or API CLI command line.
#[derive(Debug, Clone, Serialize)]
pub struct CliCommandOutcome {
    pub action: String,
    pub output: String,
    pub should_quit: bool,
    pub effects_count: usize,
}

/// Thread-safe runtime combining [`PeripheralEngine`], a [`PeripheralHostPort`], and a stoppable
/// background simulation tick loop.
pub struct RigSimRuntime {
    engine: Arc<Mutex<PeripheralEngine>>,
    host: Arc<dyn PeripheralHostPort>,
    tick_interval: Duration,
    running: Arc<AtomicBool>,
    wakeup: Arc<(Mutex<u64>, Condvar)>,
    tick_handle: Mutex<Option<JoinHandle<()>>>,
}

impl RigSimRuntime {
    /// Creates a new runtime using [`DEFAULT_TICK_INTERVAL`] (50 ms).
    pub fn new(config: EngineConfig, host: Arc<dyn PeripheralHostPort>) -> Self {
        Self::with_tick_interval(config, host, DEFAULT_TICK_INTERVAL)
    }

    /// Creates a new runtime with a custom tick interval (minimum 10 ms).
    pub fn with_tick_interval(
        config: EngineConfig,
        host: Arc<dyn PeripheralHostPort>,
        tick_interval: Duration,
    ) -> Self {
        let clamped_interval = tick_interval.max(Duration::from_millis(10));
        Self {
            engine: Arc::new(Mutex::new(PeripheralEngine::new(config))),
            host,
            tick_interval: clamped_interval,
            running: Arc::new(AtomicBool::new(false)),
            wakeup: Arc::new((Mutex::new(0), Condvar::new())),
            tick_handle: Mutex::new(None),
        }
    }

    /// Starts the BLE peripheral host and launches the background tick thread.
    ///
    /// Safe to call repeatedly: if already running, returns `Ok(())`.
    pub fn start(&self) -> Result<(), HostError> {
        let mut handle_guard = self.tick_handle.lock().expect("tick handle mutex poisoned");
        if self.running.load(Ordering::SeqCst) {
            return Ok(());
        }

        let spec = self.gatt_spec();
        self.host.start(&spec)?;

        self.running.store(true, Ordering::SeqCst);
        let engine = Arc::clone(&self.engine);
        let host = Arc::clone(&self.host);
        let running = Arc::clone(&self.running);
        let wakeup = Arc::clone(&self.wakeup);
        let tick_interval = self.tick_interval;

        let handle = thread::Builder::new()
            .name("rigsim-tick".to_string())
            .spawn(move || {
                let mut last_tick = Instant::now();
                while running.load(Ordering::SeqCst) {
                    {
                        let guard = wakeup.0.lock().expect("wakeup mutex poisoned");
                        let _ = wakeup
                            .1
                            .wait_timeout(guard, tick_interval)
                            .expect("wakeup condvar poisoned");
                    }
                    if !running.load(Ordering::SeqCst) {
                        break;
                    }

                    let now = Instant::now();
                    let elapsed_ms = now
                        .saturating_duration_since(last_tick)
                        .as_millis()
                        .min(u128::from(u32::MAX)) as u32;
                    if elapsed_ms == 0 {
                        continue;
                    }
                    last_tick = now;

                    let (effects, spec_opt, log_advanced) = {
                        let mut eng = engine.lock().expect("engine mutex poisoned");
                        let prev_seq = eng.snapshot().latest_log_seq;
                        let effects = eng.on_tick(elapsed_ms);
                        let new_seq = eng.snapshot().latest_log_seq;
                        let spec_opt = if effects.is_empty() {
                            None
                        } else {
                            Some(eng.gatt_spec())
                        };
                        (effects, spec_opt, new_seq > prev_seq)
                    };

                    if let Some(spec) = spec_opt {
                        let _ = host.apply_effects(&effects, &spec);
                    }
                    if log_advanced {
                        notify_wakeup(&wakeup);
                    }
                }
            })
            .map_err(|err| HostError::StartFailed(format!("failed to spawn tick thread: {err}")))?;

        *handle_guard = Some(handle);
        notify_wakeup(&self.wakeup);
        Ok(())
    }

    /// Stops the background tick thread and stops the BLE peripheral host.
    pub fn stop(&self) {
        let was_running = self.running.swap(false, Ordering::SeqCst);
        notify_wakeup(&self.wakeup);

        let handle = self
            .tick_handle
            .lock()
            .expect("tick handle mutex poisoned")
            .take();
        if let Some(join_handle) = handle {
            let _ = join_handle.join();
        }
        if was_running {
            self.host.stop();
        }
    }

    /// Returns whether the background tick loop is currently active.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// Returns the current GATT server specification from the engine.
    pub fn gatt_spec(&self) -> GattServerSpec {
        self.engine
            .lock()
            .expect("engine mutex poisoned")
            .gatt_spec()
    }

    /// Returns a point-in-time snapshot of the simulation engine state.
    pub fn snapshot(&self) -> SimUiSnapshot {
        self.engine
            .lock()
            .expect("engine mutex poisoned")
            .snapshot()
    }

    /// Returns all buffered protocol log entries with `entry.seq > since_seq`.
    pub fn logs_since(&self, since_seq: u64) -> Vec<ProtocolLogEntry> {
        self.engine
            .lock()
            .expect("engine mutex poisoned")
            .logs_since(since_seq)
    }

    /// Returns the live status of the underlying BLE peripheral host.
    pub fn host_status(&self) -> HostRuntimeStatus {
        self.host.status()
    }

    /// Applies a structured [`SimCommand`] to the engine and dispatches any emitted effects to the
    /// host without holding the engine lock.
    pub fn apply_command(&self, command: SimCommand) -> Result<Vec<PeripheralEffect>, HostError> {
        let (effects, spec_opt) = {
            let mut eng = self.engine.lock().expect("engine mutex poisoned");
            let effects = eng.apply_command(command);
            let spec_opt = if effects.is_empty() {
                None
            } else {
                Some(eng.gatt_spec())
            };
            (effects, spec_opt)
        };

        if let Some(spec) = spec_opt {
            self.host.apply_effects(&effects, &spec)?;
        }
        notify_wakeup(&self.wakeup);
        Ok(effects)
    }

    /// Parses and executes a CLI command line (`status`, `help`, `quit`, `profile ...`, etc.).
    pub fn apply_cli_line(&self, line: &str) -> Result<CliCommandOutcome, String> {
        let trimmed = line.trim();
        let action = parse_cli_command(trimmed)?;
        match action {
            CliAction::ShowStatus => {
                let snap = self.snapshot();
                let host = self.host_status();
                Ok(CliCommandOutcome {
                    action: "status".to_string(),
                    output: format_status_report(&snap, &host),
                    should_quit: false,
                    effects_count: 0,
                })
            }
            CliAction::ShowHelp => Ok(CliCommandOutcome {
                action: "help".to_string(),
                output: cli_help_text().to_string(),
                should_quit: false,
                effects_count: 0,
            }),
            CliAction::Quit => Ok(CliCommandOutcome {
                action: "quit".to_string(),
                output: "正在停止外设模拟器...".to_string(),
                should_quit: true,
                effects_count: 0,
            }),
            CliAction::Apply(command) => {
                let before_seq = self.snapshot().latest_log_seq;
                let effects = self
                    .apply_command(command)
                    .map_err(|err| format!("宿主执行失败: {err}"))?;
                let new_logs = self.logs_since(before_seq);
                let output = if new_logs.is_empty() {
                    "命令已应用。".to_string()
                } else {
                    new_logs
                        .iter()
                        .map(ProtocolLogEntry::formatted_line)
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                Ok(CliCommandOutcome {
                    action: "apply".to_string(),
                    output,
                    should_quit: false,
                    effects_count: effects.len(),
                })
            }
        }
    }

    /// Handles an inbound GATT read request from the platform BLE host.
    pub fn handle_read(&self, char_uuid: &str) -> ReadOutcome {
        let outcome = self
            .engine
            .lock()
            .expect("engine mutex poisoned")
            .on_read_request(char_uuid);
        notify_wakeup(&self.wakeup);
        outcome
    }

    /// Handles an inbound GATT write request from the platform BLE host and dispatches any
    /// resulting effects back to the host.
    pub fn handle_write(
        &self,
        central_id: &str,
        char_uuid: &str,
        payload: &[u8],
    ) -> Result<Vec<PeripheralEffect>, HostError> {
        let (effects, spec_opt) = {
            let mut eng = self.engine.lock().expect("engine mutex poisoned");
            let effects = eng.on_write_request(central_id, char_uuid, payload);
            let spec_opt = if effects.is_empty() {
                None
            } else {
                Some(eng.gatt_spec())
            };
            (effects, spec_opt)
        };

        if let Some(spec) = spec_opt {
            self.host.apply_effects(&effects, &spec)?;
        }
        notify_wakeup(&self.wakeup);
        Ok(effects)
    }

    /// Records a GATT characteristic CCCD subscription or unsubscription event.
    pub fn handle_subscription(&self, central_id: &str, char_uuid: &str, subscribed: bool) {
        self.engine
            .lock()
            .expect("engine mutex poisoned")
            .on_subscription_changed(central_id, char_uuid, subscribed);
        notify_wakeup(&self.wakeup);
    }

    /// Records a BLE central disconnect event.
    pub fn handle_disconnect(&self, central_id: &str) {
        self.engine
            .lock()
            .expect("engine mutex poisoned")
            .on_central_disconnected(central_id);
        notify_wakeup(&self.wakeup);
    }

    /// Manually advances the simulation engine by `dt_ms` and dispatches any effects to the host.
    pub fn tick_once(&self, dt_ms: u32) -> Result<Vec<PeripheralEffect>, HostError> {
        let (effects, spec_opt) = {
            let mut eng = self.engine.lock().expect("engine mutex poisoned");
            let effects = eng.on_tick(dt_ms);
            let spec_opt = if effects.is_empty() {
                None
            } else {
                Some(eng.gatt_spec())
            };
            (effects, spec_opt)
        };

        if let Some(spec) = spec_opt {
            self.host.apply_effects(&effects, &spec)?;
        }
        notify_wakeup(&self.wakeup);
        Ok(effects)
    }

    /// Waits until state/log version changes or `timeout` elapses, returning the latest version.
    pub(crate) fn wait_for_change(&self, last_version: u64, timeout: Duration) -> u64 {
        let guard = self.wakeup.0.lock().expect("wakeup mutex poisoned");
        if *guard != last_version {
            return *guard;
        }
        let (guard, _) = self
            .wakeup
            .1
            .wait_timeout(guard, timeout)
            .expect("wakeup condvar poisoned");
        *guard
    }

    /// Returns the current monotonic change-notification counter.
    pub(crate) fn change_version(&self) -> u64 {
        *self.wakeup.0.lock().expect("wakeup mutex poisoned")
    }
}

impl Drop for RigSimRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

fn notify_wakeup(wakeup: &(Mutex<u64>, Condvar)) {
    let mut guard = wakeup.0.lock().expect("wakeup mutex poisoned");
    *guard = guard.wrapping_add(1);
    wakeup.1.notify_all();
}

/// Formats a concise human-readable simulator status summary for interactive CLI output.
pub fn format_status_report(snapshot: &SimUiSnapshot, host: &HostRuntimeStatus) -> String {
    let fault_tags = snapshot.active_faults.summary_tags();
    let faults_display = if fault_tags.is_empty() {
        "无".to_string()
    } else {
        fault_tags.join(", ")
    };

    let mut subs: Vec<String> = snapshot
        .subscribed_counts
        .iter()
        .map(|(uuid, count)| format!("{uuid}:{count}"))
        .collect();
    subs.sort();
    let subs_display = if subs.is_empty() {
        "无".to_string()
    } else {
        subs.join(", ")
    };

    let mut lines = vec![
        format!(
            "角色: {} ({}) | 档位: {} | 广播名: {} [{}]",
            snapshot.role.as_str(),
            snapshot.role.display_name(),
            snapshot.profile.as_str(),
            if host.broadcast_name.is_empty() {
                &snapshot.advertising_name
            } else {
                &host.broadcast_name
            },
            if host.is_advertising {
                "广播中"
            } else {
                "已停止"
            }
        ),
        format!(
            "宿主平台: {} | 外设支持: {} | 控制点 Indicate: {}",
            host.platform,
            if host.peripheral_supported {
                "是"
            } else {
                "否"
            },
            if snapshot.control_point_indicate {
                "是"
            } else {
                "否 (Guard4)"
            }
        ),
        format!(
            "控制状态: {} | 控权: {} | 运行中: {} | 蹬踏: {}",
            snapshot.control_mode_label,
            if snapshot.has_control {
                "已获取"
            } else {
                "未获取"
            },
            if snapshot.is_running { "是" } else { "否" },
            if snapshot.is_pedaling {
                "是"
            } else {
                "停脚"
            }
        ),
        format!(
            "实时遥测: 功率={}W | 踏频={:.1}rpm | 车速={:.1}km/h | 里程={}m | 心率={}bpm({}, {:.1}x) | 电量={}%",
            snapshot.instant_power_watts,
            snapshot.instant_cadence_rpm,
            snapshot.instant_speed_kmh,
            snapshot.total_distance_meters,
            snapshot.heart_rate_bpm,
            if snapshot.heart_rate_power_linked {
                "功率联动"
            } else {
                "手动"
            },
            snapshot.hr_speed_multiplier,
            snapshot.battery_level
        ),
        format!(
            "踩踏脚本: {} ({}/{}) | CPS 曲柄转数: {} | CSC 轮圈转数: {}",
            snapshot.active_script.as_str(),
            if snapshot.script_step_total > 0 {
                snapshot.script_step_index + 1
            } else {
                0
            },
            snapshot.script_step_total,
            snapshot.cps_crank_revs,
            snapshot.csc_wheel_revs
        ),
        format!(
            "连接主机数: {} | 订阅特征: {} | 故障开关: {}",
            snapshot.connected_central_count, subs_display, faults_display
        ),
    ];

    for warning in &host.warnings {
        lines.push(format!("警告: {warning}"));
    }

    lines.join("\n")
}

/// Runs the interactive stdin/stdout command loop until `quit`, `exit`, or EOF.
pub fn run_interactive_loop(runtime: &RigSimRuntime) {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let _ = run_interactive_loop_io(runtime, stdin.lock(), &mut stdout);
}

/// Testable interactive command loop operating over arbitrary [`BufRead`] and [`Write`] streams.
pub fn run_interactive_loop_io<R: BufRead, W: Write>(
    runtime: &RigSimRuntime,
    mut reader: R,
    writer: &mut W,
) -> io::Result<()> {
    let mut line = String::new();
    loop {
        write!(writer, "rigsim> ")?;
        writer.flush()?;

        line.clear();
        let bytes = reader.read_line(&mut line)?;
        if bytes == 0 {
            writeln!(writer)?;
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        match runtime.apply_cli_line(trimmed) {
            Ok(outcome) => {
                if !outcome.output.is_empty() {
                    writeln!(writer, "{}", outcome.output)?;
                }
                if outcome.should_quit {
                    break;
                }
            }
            Err(err) => {
                writeln!(writer, "命令错误: {err}")?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use rigsim_core::SimProfile;

    use super::*;
    use crate::host::HeadlessMockHost;

    #[test]
    fn runtime_background_tick_and_gatt_handlers_work() {
        let host = Arc::new(HeadlessMockHost::new());
        let runtime = RigSimRuntime::with_tick_interval(
            EngineConfig::default(),
            host.clone(),
            Duration::from_millis(20),
        );

        runtime.start().unwrap();
        assert!(runtime.is_running());
        assert!(runtime.host_status().is_advertising);

        // Subscribe to 0x2AD2 Indoor Bike Data and verify ticks dispatch notifications.
        runtime.handle_subscription("central-1", "2AD2", true);
        let read_feature = runtime.handle_read("2ACC");
        assert!(matches!(read_feature, ReadOutcome::Value { .. }));

        // Request control and set ERG 220W.
        let rc = runtime.handle_write("central-1", "2AD9", &[0x00]).unwrap();
        assert_eq!(rc.len(), 1);
        let erg = runtime
            .handle_write("central-1", "2AD9", &[0x05, 0xDC, 0x00])
            .unwrap();
        assert_eq!(erg.len(), 2);

        // Wait briefly for the background tick thread to advance the clock and emit IBD.
        thread::sleep(Duration::from_millis(320));
        assert!(runtime.snapshot().monotonic_ms >= 200);
        let effects = host.applied_effects();
        assert!(
            effects.iter().any(|e| matches!(
                e,
                PeripheralEffect::NotifyOrIndicate { char_uuid, .. }
                if char_uuid.to_ascii_uppercase().contains("2AD2")
            )),
            "expected at least one 0x2AD2 notification from background tick thread"
        );

        runtime.handle_disconnect("central-1");
        assert_eq!(runtime.snapshot().connected_central_count, 0);

        runtime.stop();
        assert!(!runtime.is_running());
        assert!(!runtime.host_status().is_advertising);
    }

    #[test]
    fn interactive_loop_handles_commands_and_quit() {
        let host = Arc::new(HeadlessMockHost::new());
        let runtime = RigSimRuntime::new(EngineConfig::default(), host);
        runtime.start().unwrap();

        let input = Cursor::new("help\nprofile magene-strict\nstatus\nunknown_cmd\nquit\n");
        let mut output = Vec::new();
        run_interactive_loop_io(&runtime, input, &mut output).unwrap();

        let text = String::from_utf8(output).unwrap();
        assert!(text.contains("CycleStop RigSim 命令清单"));
        assert!(text.contains("magene-strict"));
        assert!(text.contains("命令错误"));
        assert_eq!(runtime.snapshot().profile, SimProfile::MageneStrict);

        runtime.stop();
    }
}
