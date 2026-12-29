//! Binary entrypoint for `cyclekit-ble-readonly` (`VS-01`, `WP-M2-01`).
//!
//! Strictly read-only FTMS hardware preflight CLI. Refuses to touch BLE hardware
//! unless `--confirm HUMAN_CONFIRMED_RUST_M2_READONLY_READY` is passed explicitly.

use std::process::ExitCode;

use cyclekit_ble::btleplug_backend::BtleplugBackend;
use cyclekit_ble::readonly_cli::{
    ParsedCliCommand, install_ctrl_c_handler, parse_readonly_args,
    run_readonly_preflight_with_cancel, usage_text, wait_for_ctrl_c,
};

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let parsed = match parse_readonly_args(args) {
        Ok(cmd) => cmd,
        Err(msg) => {
            eprintln!("{msg}\n\n{}", usage_text());
            return ExitCode::from(2);
        }
    };

    let config = match parsed {
        ParsedCliCommand::Help => {
            println!("{}", usage_text());
            return ExitCode::SUCCESS;
        }
        ParsedCliCommand::Run(cfg) => cfg,
    };

    let _ctrl_c_guard = install_ctrl_c_handler();

    let (backend, mut event_rx) = match BtleplugBackend::new().await {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("BLE adapter initialization failed: {err}");
            return ExitCode::from(1);
        }
    };

    match run_readonly_preflight_with_cancel(&backend, &mut event_rx, &config, wait_for_ctrl_c())
        .await
    {
        Ok(report) => match serde_json::to_string_pretty(&report) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("failed to serialize preflight report: {err}");
                ExitCode::from(1)
            }
        },
        Err(err) => {
            eprintln!("read-only FTMS preflight failed: {err}");
            ExitCode::from(1)
        }
    }
}
