//! Lightweight Windows WinRT BLE peripheral CLI entrypoint (`rigsim-win-cli`).
//!
//! Runs `BluetoothAdapter::IsPeripheralRoleSupported()` preflight, prints the actual Windows
//! broadcast name banner, drives `rigsim-core`'s `PeripheralEngine` + `WinRtPeripheralHost`,
//! and provides an interactive stdin command loop.

use std::io::{self, BufRead, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rigsim_core::{
    CliAction, DeviceRole, EngineConfig, PeripheralEngine, SimProfile, cli_help_text,
    parse_cli_command,
};
use rigsim_windows::{
    WINDOWS_LOCAL_NAME_GUIDANCE, WinRtHostConfig, WinRtHostError, WinRtPeripheralHost,
};

const TICK_INTERVAL_MS: u64 = 100;

#[derive(Debug, Clone, PartialEq)]
struct WinCliArgs {
    role: DeviceRole,
    profile: SimProfile,
    is_pedaling: bool,
    cadence_rpm: f64,
    heart_rate_bpm: u16,
    show_help: bool,
}

impl Default for WinCliArgs {
    fn default() -> Self {
        Self {
            role: DeviceRole::TrainerOnly,
            profile: SimProfile::Standard,
            is_pedaling: true,
            cadence_rpm: 85.0,
            heart_rate_bpm: 135,
            show_help: false,
        }
    }
}

fn usage_text() -> &'static str {
    concat!(
        "CycleStop RigSim Windows BLE Peripheral CLI (rigsim-win-cli)\n",
        "\n",
        "USAGE:\n",
        "  rigsim-win-cli [OPTIONS]\n",
        "\n",
        "OPTIONS:\n",
        "  --role <trainer|hr|cps|csc|fec|composite>  Initial BLE peripheral role (default: trainer)\n",
        "  --profile <name>               Vendor/fault profile: standard, magene-strict,\n",
        "                                 wahoo-rollr, tacx-neo, polar-h10, guard4-bad,\n",
        "                                 timeout, zombie-silent (default: standard)\n",
        "  --no-pedal                     Start with pedaling disabled (0 W / 0 rpm)\n",
        "  --cadence <rpm>                Initial target cadence in RPM (0..200, default: 85)\n",
        "  --hr <bpm>                     Initial manual heart rate in BPM (30..240, default: 135)\n",
        "  -h, --help                     Print this help message and exit\n",
        "\n",
        "WINDOWS NOTE:\n",
        "  WinRT GattServiceProvider always broadcasts this PC's Bluetooth adapter name /\n",
        "  Windows hostname (custom Local Name overrides are not supported by Windows).\n",
        "  Watch the startup banner for the exact name to scan in your cycling app.\n"
    )
}

fn parse_args<I, S>(iter: I) -> Result<WinCliArgs, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut args = WinCliArgs::default();
    let mut role_explicit = false;
    let raw: Vec<String> = iter.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut i = 0usize;

    while i < raw.len() {
        match raw[i].as_str() {
            "-h" | "--help" => {
                args.show_help = true;
                return Ok(args);
            }
            "--no-pedal" => {
                args.is_pedaling = false;
                i += 1;
            }
            "--role" => {
                let val = raw.get(i + 1).ok_or_else(|| {
                    "--role requires a value (trainer|hr|cps|csc|fec|composite)".to_string()
                })?;
                args.role = DeviceRole::from_str_name(val).ok_or_else(|| {
                    format!(
                        "unknown --role '{val}' (expected: trainer, hr, cps, csc, fec, composite)"
                    )
                })?;
                role_explicit = true;
                i += 2;
            }
            "--profile" => {
                let val = raw
                    .get(i + 1)
                    .ok_or_else(|| "--profile requires a profile name".to_string())?;
                args.profile = SimProfile::from_str_name(val).ok_or_else(|| {
                    format!(
                        "unknown --profile '{val}' (expected: standard, magene-strict, wahoo-rollr, tacx-neo, polar-h10, guard4-bad, timeout, zombie-silent)"
                    )
                })?;
                i += 2;
            }
            "--cadence" => {
                let val = raw
                    .get(i + 1)
                    .ok_or_else(|| "--cadence requires an RPM number (0..200)".to_string())?;
                let rpm: f64 = val
                    .parse()
                    .map_err(|_| format!("invalid --cadence value '{val}'"))?;
                if !rpm.is_finite() || !(0.0..=200.0).contains(&rpm) {
                    return Err(format!("--cadence out of range 0..=200: {rpm}"));
                }
                args.cadence_rpm = rpm;
                i += 2;
            }
            "--hr" => {
                let val = raw
                    .get(i + 1)
                    .ok_or_else(|| "--hr requires a BPM integer (30..240)".to_string())?;
                let bpm: u16 = val
                    .parse()
                    .map_err(|_| format!("invalid --hr value '{val}'"))?;
                if !(30..=240).contains(&bpm) {
                    return Err(format!("--hr out of range 30..=240: {bpm}"));
                }
                args.heart_rate_bpm = bpm;
                i += 2;
            }
            other => {
                return Err(format!(
                    "unrecognized argument '{other}' (pass --help for usage)"
                ));
            }
        }
    }

    if !role_explicit && args.profile == SimProfile::PolarH10 {
        args.role = DeviceRole::HrOnly;
    }

    Ok(args)
}

fn print_status(engine: &PeripheralEngine, host: &WinRtPeripheralHost) {
    let snap = engine.snapshot();
    let host_status = host.status();
    println!("--- CycleStop RigSim (Windows WinRT) Status ---");
    println!(
        "Broadcast Name (Windows) : {} (truncated={})",
        host_status.actual_broadcast_name, host_status.advertisement_truncated
    );
    println!(
        "Advertising              : {} | services={:?} | skipped_optional={:?}",
        host_status.is_advertising,
        host_status.registered_services,
        host_status.skipped_optional_services
    );
    println!(
        "Role / Profile           : {} / {} (0x2AD9 indicate={})",
        snap.role.as_str(),
        snap.profile.as_str(),
        snap.control_point_indicate
    );
    println!(
        "Control / Mode           : has_control={} | running={} | mode={}",
        snap.has_control, snap.is_running, snap.control_mode_label
    );
    println!(
        "Telemetry                : {} W | {:.1} rpm | {:.1} km/h | {} bpm (linked={}) | dist={} m",
        snap.instant_power_watts,
        snap.instant_cadence_rpm,
        snap.instant_speed_kmh,
        snap.heart_rate_bpm,
        snap.heart_rate_power_linked,
        snap.total_distance_meters
    );
    println!(
        "Connections / Subscribers: centrals={} | subscribed_clients={} | per_char={:?}",
        snap.connected_central_count, host_status.subscribed_client_count, snap.subscribed_counts
    );
    if !host_status.warnings.is_empty() {
        for warning in &host_status.warnings {
            println!("[WARNING] {warning}");
        }
    }
}

fn main() -> ExitCode {
    let parsed = match parse_args(std::env::args().skip(1)) {
        Ok(args) => args,
        Err(err) => {
            eprintln!("error: {err}");
            eprintln!();
            eprintln!("{}", usage_text());
            return ExitCode::from(2);
        }
    };

    if parsed.show_help {
        print!("{}", usage_text());
        return ExitCode::SUCCESS;
    }

    let preflight_report = match WinRtPeripheralHost::probe_preflight() {
        Ok((_, report)) => report,
        Err(WinRtHostError::UnsupportedOs { current_os }) => {
            eprintln!(
                "rigsim-win-cli requires Windows WinRT BLE APIs (detected OS: {current_os})."
            );
            return ExitCode::from(1);
        }
        Err(err) => {
            eprintln!("Windows BLE preflight failed: {err}");
            return ExitCode::from(1);
        }
    };

    println!("{}", preflight_report.format_banner());
    if !preflight_report.ready {
        return ExitCode::from(1);
    }

    let engine = Arc::new(Mutex::new(PeripheralEngine::new(EngineConfig {
        role: parsed.role,
        profile: parsed.profile,
        is_pedaling: parsed.is_pedaling,
        cadence_rpm: parsed.cadence_rpm,
        heart_rate_bpm: parsed.heart_rate_bpm,
        ..EngineConfig::default()
    })));

    let host = match WinRtPeripheralHost::start(WinRtHostConfig::default(), Arc::clone(&engine)) {
        Ok(host) => Arc::new(host),
        Err(err) => {
            eprintln!("Failed to start WinRtPeripheralHost: {err}");
            return ExitCode::from(1);
        }
    };

    let host_status = host.status();
    println!("============================================================");
    println!(
        "  Windows BLE Broadcast Name: {}",
        host_status.actual_broadcast_name
    );
    println!(
        "  Registered Services       : {:?}",
        host_status.registered_services
    );
    if !host_status.skipped_optional_services.is_empty() {
        println!(
            "  Skipped Optional Services : {:?}",
            host_status.skipped_optional_services
        );
    }
    println!("  Note: {WINDOWS_LOCAL_NAME_GUIDANCE}");
    for warning in &host_status.warnings {
        println!("  [WARNING] {warning}");
    }
    println!("============================================================");
    println!("Type 'help' for interactive commands, or 'quit' to stop advertising.");

    let running = Arc::new(AtomicBool::new(true));
    let tick_running = Arc::clone(&running);
    let tick_engine = Arc::clone(&engine);
    let tick_host = Arc::clone(&host);

    let tick_handle = thread::spawn(move || {
        let mut last_log_seq = 0u64;
        while tick_running.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(TICK_INTERVAL_MS));
            let (effects, new_logs) = {
                let mut eng = tick_engine.lock().unwrap_or_else(|e| e.into_inner());
                let effects = eng.on_tick(TICK_INTERVAL_MS as u32);
                let logs = eng.logs_since(last_log_seq);
                if let Some(last) = logs.last() {
                    last_log_seq = last.seq;
                }
                (effects, logs)
            };
            for entry in new_logs {
                println!("{}", entry.formatted_line());
            }
            if !effects.is_empty()
                && let Err(err) = tick_host.apply_effects(effects)
            {
                eprintln!("[WinRT ERROR] failed to apply effects: {err}");
            }
        }
    });

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match parse_cli_command(trimmed) {
            Ok(CliAction::ShowStatus) => {
                let eng = engine.lock().unwrap_or_else(|e| e.into_inner());
                print_status(&eng, &host);
            }
            Ok(CliAction::ShowHelp) => {
                print!("{}", cli_help_text());
            }
            Ok(CliAction::Quit) => {
                break;
            }
            Ok(CliAction::Apply(cmd)) => {
                let effects = {
                    let mut eng = engine.lock().unwrap_or_else(|e| e.into_inner());
                    eng.apply_command(cmd)
                };
                if !effects.is_empty()
                    && let Err(err) = host.apply_effects(effects)
                {
                    eprintln!("[WinRT ERROR] {err}");
                }
            }
            Err(err) => {
                eprintln!("command error: {err}");
            }
        }
        let _ = stdout.flush();
    }

    running.store(false, Ordering::Release);
    host.stop();
    let _ = tick_handle.join();
    println!("CycleStop RigSim Windows host stopped.");
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_cli_flags_and_defaults() {
        let defaults = parse_args(Vec::<&str>::new()).expect("empty args should parse");
        assert_eq!(defaults.role, DeviceRole::TrainerOnly);
        assert_eq!(defaults.profile, SimProfile::Standard);
        assert!(defaults.is_pedaling);
        assert_eq!(defaults.cadence_rpm, 85.0);
        assert_eq!(defaults.heart_rate_bpm, 135);
        assert!(!defaults.show_help);

        let custom = parse_args([
            "--role",
            "composite",
            "--profile",
            "magene-strict",
            "--no-pedal",
            "--cadence",
            "95",
            "--hr",
            "152",
        ])
        .expect("custom flags should parse");
        assert_eq!(custom.role, DeviceRole::Composite);
        assert_eq!(custom.profile, SimProfile::MageneStrict);
        assert!(!custom.is_pedaling);
        assert_eq!(custom.cadence_rpm, 95.0);
        assert_eq!(custom.heart_rate_bpm, 152);

        let polar_default_role =
            parse_args(["--profile", "polar-h10"]).expect("polar profile should parse");
        assert_eq!(polar_default_role.role, DeviceRole::HrOnly);

        let help = parse_args(["--help"]).expect("--help should parse");
        assert!(help.show_help);
    }

    #[test]
    fn rejects_invalid_cli_arguments() {
        assert!(parse_args(["--role", "invalid"]).is_err());
        assert!(parse_args(["--profile", "unknown"]).is_err());
        assert!(parse_args(["--cadence", "250"]).is_err());
        assert!(parse_args(["--hr", "20"]).is_err());
        assert!(parse_args(["--unknown-flag"]).is_err());
    }
}
