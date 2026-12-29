//! Cross-platform headless CLI, runtime orchestration, and pure-`std` HTTP/WS automation server
//! for CycleStop RigSim.

pub mod args;
pub mod host;
pub mod http_ws;
pub mod runtime;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use thiserror::Error;

pub use args::{CliArgError, CliArgs, cli_usage_text};
pub use host::{HeadlessMockHost, HostError, HostRuntimeStatus, PeripheralHostPort};
pub use http_ws::{
    DEFAULT_HTTP_BIND_ADDR, DEFAULT_WS_SNAPSHOT_INTERVAL_MS, HttpAutomationServer,
    HttpServerConfig, HttpServerError, websocket_accept_key,
};
pub use runtime::{
    CliCommandOutcome, DEFAULT_TICK_INTERVAL, RigSimRuntime, format_status_report,
    run_interactive_loop, run_interactive_loop_io,
};

/// Top-level startup error returned by [`run_cli_with_host`].
#[derive(Debug, Error)]
pub enum CliRunError {
    #[error(transparent)]
    Host(#[from] HostError),
    #[error(transparent)]
    Http(#[from] HttpServerError),
}

/// Starts [`RigSimRuntime`] with the supplied platform [`PeripheralHostPort`], optionally launches
/// [`HttpAutomationServer`], prints the startup banner, runs either the interactive stdin
/// controller or the headless daemon wait loop (when [`CliArgs::headless`] is `true`), and
/// performs clean shutdown on exit.
///
/// Platform host crates (such as Windows WinRT or Apple CoreBluetooth wrappers) can parse
/// [`CliArgs`] and delegate their entire CLI + HTTP/WS lifecycle to this entry point.
pub fn run_cli_with_host(
    args: CliArgs,
    host: Arc<dyn PeripheralHostPort>,
) -> Result<(), CliRunError> {
    run_cli_with_host_until_stopped(args, host, Arc::new(AtomicBool::new(false)))
}

/// Like [`run_cli_with_host`], but accepts an external `stop_flag` so callers and tests can
/// cleanly terminate `--headless` mode without sending a process signal.
pub fn run_cli_with_host_until_stopped(
    args: CliArgs,
    host: Arc<dyn PeripheralHostPort>,
    stop_flag: Arc<AtomicBool>,
) -> Result<(), CliRunError> {
    if let Some(warning) = &args.name_truncated_warning {
        eprintln!("警告: {warning}");
    }

    let runtime = Arc::new(RigSimRuntime::new(args.to_engine_config(), host));
    runtime.start()?;

    let http_server = match args.to_http_config() {
        Some(cfg) => Some(HttpAutomationServer::start(Arc::clone(&runtime), cfg)?),
        None => None,
    };

    let snap = runtime.snapshot();
    let host_status = runtime.host_status();
    println!("CycleStop RigSim CLI 已启动");
    println!("{}", format_status_report(&snap, &host_status));
    if let Some(server) = &http_server {
        let addr = server.local_addr();
        let auth_note = if args.bearer_token.is_some() {
            "（已启用 Bearer Token 鉴权）"
        } else {
            "（仅本机回环免鉴权）"
        };
        println!(
            "HTTP/WS 远控服务: http://{addr}/api/v1/state | ws://{addr}/api/v1/events {auth_note}"
        );
    }

    if args.headless {
        println!("无头守护模式运行中（忽略标准输入 EOF；按 Ctrl+C 或发送停止信号退出）。");
        while !stop_flag.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(50));
        }
    } else {
        println!("输入 'help' 查看交互命令，输入 'quit' 退出。");
        run_interactive_loop(&runtime);
    }

    if let Some(server) = http_server {
        server.stop();
    }
    runtime.stop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headless_mode_stays_alive_until_stop_flag_is_set() {
        let host = Arc::new(HeadlessMockHost::new());
        let stop_flag = Arc::new(AtomicBool::new(false));
        let args = CliArgs {
            headless: true,
            http_addr: "127.0.0.1:0".to_string(),
            ..CliArgs::default()
        };

        let host_for_thread = Arc::clone(&host);
        let stop_for_thread = Arc::clone(&stop_flag);
        let handle = thread::spawn(move || {
            run_cli_with_host_until_stopped(args, host_for_thread, stop_for_thread)
        });

        // Wait until advertising starts, then confirm it does NOT exit on stdin EOF.
        let mut started = false;
        for _ in 0..40 {
            if host.status().is_advertising {
                started = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(started, "headless host must start advertising");
        thread::sleep(Duration::from_millis(120));
        assert!(
            !handle.is_finished(),
            "headless mode must stay alive instead of exiting on stdin EOF"
        );

        stop_flag.store(true, Ordering::SeqCst);
        let res = handle.join().expect("headless thread must not panic");
        assert!(res.is_ok());
        assert!(!host.status().is_advertising);
    }
}
