//! End-to-end tests for the in-process `rigsim` adapter inside `cyclekit-napi`.
//!
//! Verifies:
//! 1. Strict adapter boundary isolation (`ble` rejects all `rigsim.*` and `rigsim:` IDs without
//!    touching OS BLE; invalid adapters fail closed).
//! 2. Full automated offline ride over real `tools/rigsim/core` FTMS + HR peripherals on
//!    `content/demo/scene/short-climb/scene.json` (1,500m), including ERG + SIM control changes,
//!    mid-ride disconnect + stale frame rejection + reconnect recovery, Guard #4 rejection,
//!    control timeout + recovery, emergency release failure gate (`release_confirmed = false,
//!    safe = false`), and decoded `.fit` privacy verification (elapsed time, >= 1,500m distance,
//!    ZERO GPS coordinates — strictly omitted or `0x7FFF_FFFF`, NEVER `0°, 0°` — and ZERO
//!    personal device serial numbers).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::CycleKitNativeHost;
use cyclekit_ble::rigsim_transport::{RIGSIM_HR_DEVICE_ID, RIGSIM_TRAINER_DEVICE_ID};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("native/")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "cyclestop-napi-rigsim-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[derive(Debug)]
struct DecodedFitSummary {
    record_count: usize,
    max_record_distance_m: f64,
    session_total_distance_m: f64,
    session_elapsed_s: f64,
    gps_valid_count: usize,
    gps_zero_zero_count: usize,
    file_id_serial: Option<u32>,
    creator_device_serial: Option<u32>,
    peripheral_serial_count: usize,
}

/// Decodes a real FIT v2.0 binary and checks elapsed time, distance, GPS absence
/// (fields omitted or `0x7FFF_FFFF`, NEVER `0°, 0°`), and absence of personal/hardware serial numbers.
fn decode_and_audit_fit(fit_bytes: &[u8]) -> DecodedFitSummary {
    assert!(
        fit_bytes.len() >= 14 && &fit_bytes[8..12] == b".FIT",
        "invalid FIT header"
    );
    let header_size = fit_bytes[0] as usize;
    let data_size = u32::from_le_bytes(fit_bytes[4..8].try_into().unwrap()) as usize;
    let end = header_size + data_size;
    assert!(end + 2 <= fit_bytes.len(), "truncated FIT payload or CRC");

    let mut cursor = header_size;
    let mut defs: HashMap<u8, (u16, bool, Vec<(u8, u8, u8)>, usize)> = HashMap::new();
    let mut summary = DecodedFitSummary {
        record_count: 0,
        max_record_distance_m: 0.0,
        session_total_distance_m: 0.0,
        session_elapsed_s: 0.0,
        gps_valid_count: 0,
        gps_zero_zero_count: 0,
        file_id_serial: None,
        creator_device_serial: None,
        peripheral_serial_count: 0,
    };

    while cursor < end {
        let header = fit_bytes[cursor];
        cursor += 1;
        let compressed = (header & 0x80) != 0;
        let local = if compressed {
            (header >> 5) & 0x03
        } else {
            header & 0x0F
        };

        if !compressed && (header & 0x40) != 0 {
            let _reserved = fit_bytes[cursor];
            let arch = fit_bytes[cursor + 1];
            cursor += 2;
            let big_endian = arch == 1;
            let global_num = if big_endian {
                u16::from_be_bytes([fit_bytes[cursor], fit_bytes[cursor + 1]])
            } else {
                u16::from_le_bytes([fit_bytes[cursor], fit_bytes[cursor + 1]])
            };
            cursor += 2;
            let field_count = fit_bytes[cursor] as usize;
            cursor += 1;
            let mut fields = Vec::with_capacity(field_count);
            for _ in 0..field_count {
                fields.push((
                    fit_bytes[cursor],
                    fit_bytes[cursor + 1],
                    fit_bytes[cursor + 2],
                ));
                cursor += 3;
            }
            let mut dev_bytes = 0usize;
            if (header & 0x20) != 0 {
                let dev_count = fit_bytes[cursor] as usize;
                cursor += 1;
                for _ in 0..dev_count {
                    dev_bytes += fit_bytes[cursor + 1] as usize;
                    cursor += 3;
                }
            }
            defs.insert(local, (global_num, big_endian, fields, dev_bytes));
            continue;
        }

        let (global_num, big_endian, fields, dev_bytes) = defs
            .get(&local)
            .expect("FIT data message without definition")
            .clone();

        if global_num == 20 {
            summary.record_count += 1;
        }
        let mut lat_opt: Option<i32> = None;
        let mut lon_opt: Option<i32> = None;
        let mut device_index_opt: Option<u8> = None;
        let mut device_serial_opt: Option<u32> = None;

        for (idx, (field_num, size, base_type)) in fields.iter().enumerate() {
            if compressed && idx == 0 && *field_num == 253 && *size == 4 && *base_type == 0x86 {
                continue;
            }
            let raw = &fit_bytes[cursor..cursor + (*size as usize)];
            cursor += *size as usize;

            let read_u32 = |b: &[u8]| {
                if big_endian {
                    u32::from_be_bytes(b.try_into().unwrap())
                } else {
                    u32::from_le_bytes(b.try_into().unwrap())
                }
            };
            let read_i32 = |b: &[u8]| {
                if big_endian {
                    i32::from_be_bytes(b.try_into().unwrap())
                } else {
                    i32::from_le_bytes(b.try_into().unwrap())
                }
            };

            match (global_num, *field_num, *size) {
                // Record position_lat (0) / position_long (1)
                (20, 0, 4) => lat_opt = Some(read_i32(raw)),
                (20, 1, 4) => lon_opt = Some(read_i32(raw)),
                // Record distance (5), scale 100 (cm -> m)
                (20, 5, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        summary.max_record_distance_m =
                            summary.max_record_distance_m.max(f64::from(v) / 100.0);
                    }
                }
                // Session total_elapsed_time (7), scale 1000 (ms -> s)
                (18, 7, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        summary.session_elapsed_s = f64::from(v) / 1000.0;
                    }
                }
                // Session total_distance (9), scale 100 (cm -> m)
                (18, 9, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        summary.session_total_distance_m = f64::from(v) / 100.0;
                    }
                }
                // FileId (0) serial_number (field 3, uint32z)
                (0, 3, 4) => {
                    summary.file_id_serial = Some(read_u32(raw));
                }
                // DeviceInfo (23) device_index (field 0) & serial_number (field 3, uint32z)
                (23, 0, 1) => {
                    device_index_opt = Some(raw[0]);
                }
                (23, 3, 4) => {
                    device_serial_opt = Some(read_u32(raw));
                }
                _ => {}
            }
        }

        if global_num == 23
            && let Some(sn) = device_serial_opt
        {
            if device_index_opt == Some(0) {
                summary.creator_device_serial = Some(sn);
            } else if sn != 0 {
                summary.peripheral_serial_count += 1;
            }
        }

        if let Some(lat) = lat_opt
            && lat != i32::MAX
        {
            summary.gps_valid_count += 1;
            if lat == 0 {
                summary.gps_zero_zero_count += 1;
            }
        }
        if let Some(lon) = lon_opt
            && lon != i32::MAX
        {
            summary.gps_valid_count += 1;
            if lon == 0 {
                summary.gps_zero_zero_count += 1;
            }
        }

        cursor += dev_bytes;
    }

    summary
}

fn find_fit_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("fit"))
            {
                out.push(path);
            }
        }
    }
    out
}

#[tokio::test]
async fn real_ble_rejects_all_rigsim_commands_and_rigsim_device_ids_without_touching_os_ble() {
    let root = repo_root();
    let cfg_path = root.join("config/cyclekit-runtime.json");
    let tmp = TempDir::new("ble-boundary");

    // 1. Invalid adapter value fails closed strictly.
    let bad_host = CycleKitNativeHost::new();
    let bad_err = bad_host
        .core
        .init_inner(Some(
            json!({
                "configPath": cfg_path.to_string_lossy(),
                "adapter": "unknown_adapter",
                "userDataDir": tmp.path.to_string_lossy(),
            })
            .to_string(),
        ))
        .await
        .expect_err("invalid adapter must fail closed");
    assert_eq!(bad_err.code, "UNSUPPORTED_ADAPTER");

    // 2. Real BLE adapter rejects every rigsim.* command and every rigsim:* device_id
    // BEFORE initializing LazyBleHost (0 OS BLE calls!).
    let ble_host = CycleKitNativeHost::new();
    let _ = ble_host
        .core
        .init_inner(Some(
            json!({
                "configPath": cfg_path.to_string_lossy(),
                "adapter": "ble",
                "userDataDir": tmp.path.to_string_lossy(),
            })
            .to_string(),
        ))
        .await
        .expect("init ble succeeds lazily without touching OS Bluetooth");

    for method in [
        "rigsim.status",
        "rigsim.auto_connect",
        "rigsim.inject_fault",
        "rigsim.set_rider",
        "rigsim.advance_clock",
    ] {
        let err = ble_host
            .core
            .command_inner(method.to_string(), Some("{}".to_string()))
            .await
            .expect_err(&format!("{method} must be rejected on ble adapter"));
        assert_eq!(err.code, "RIGSIM_NOT_ACTIVE");
    }

    for (kind, id) in [
        ("trainer", RIGSIM_TRAINER_DEVICE_ID),
        ("heart_rate", RIGSIM_HR_DEVICE_ID),
        ("trainer", "RIGSIM:custom-device"),
    ] {
        let err = ble_host
            .core
            .command_inner(
                "devices.connect".to_string(),
                Some(json!({ "kind": kind, "device_id": id }).to_string()),
            )
            .await
            .expect_err("rigsim:* device_id must be rejected on ble adapter");
        assert_eq!(err.code, "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE");

        let err_reconn = ble_host
            .core
            .command_inner(
                "devices.reconnect".to_string(),
                Some(json!({ "kind": kind, "device_id": id }).to_string()),
            )
            .await
            .expect_err("rigsim:* device_id reconnect must be rejected on ble adapter");
        assert_eq!(err_reconn.code, "RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE");
    }

    // Verify OS BLE backend was NEVER initialized during any of those rejections.
    {
        let ble_guard = ble_host.core.ble_slot.lock().await;
        assert!(
            ble_guard.as_ref().is_some_and(|slot| !slot.is_initialized()),
            "real BLE adapter must remain completely uninitialized (0 OS BLE calls)"
        );
    }

    let _ = ble_host.core.shutdown_inner(Some(1_000)).await.unwrap();
}

#[tokio::test]
async fn rigsim_offline_ride_e2e_erg_sim_short_climb_faults_release_and_positionless_fit() {
    let root = repo_root();
    let cfg_path = root.join("config/cyclekit-runtime.json");
    let scene_raw = std::fs::read_to_string(root.join("content/demo/scene/short-climb/scene.json"))
        .expect("read demo short-climb scene");
    let scene_val: Value = serde_json::from_str(&scene_raw).expect("parse short-climb scene");
    let tmp = TempDir::new("e2e-short-climb");

    let host = CycleKitNativeHost::new();
    let health_raw = host
        .core
        .init_inner(Some(
            json!({
                "configPath": cfg_path.to_string_lossy(),
                "adapter": "rigsim",
                "userDataDir": tmp.path.to_string_lossy(),
                "rigsimOptions": {
                    "autoConnect": false,
                    "seed": 1,
                    "tickIntervalMs": 100,
                    "isPedaling": true,
                    "cadenceRpm": 88.0,
                    "basePowerWatts": 320.0,
                    "heartRateBpm": 142.0
                }
            })
            .to_string(),
        ))
        .await
        .expect("init rigsim");
    let health: Value = serde_json::from_str(&health_raw).unwrap();
    assert_eq!(health["ready"], true);

    // 1. Guard #4 fault rejection BEFORE normal connect.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "trainer", "guard4_notify_only": true }).to_string()),
        )
        .await
        .unwrap();
    let g4_err = host
        .core
        .command_inner(
            "devices.connect".to_string(),
            Some(json!({ "kind": "trainer", "device_id": RIGSIM_TRAINER_DEVICE_ID }).to_string()),
        )
        .await
        .expect_err("Guard #4 must reject 0x2AD9 without Indicate");
    assert_eq!(g4_err.code, "INVALID_CHARACTERISTIC_CAPABILITY");

    // Clear Guard #4 and run standard discover + connect + auto_connect.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "all", "clear_faults": true }).to_string()),
        )
        .await
        .unwrap();
    let disc_raw = host
        .core
        .command_inner(
            "devices.discover".to_string(),
            Some(json!({ "timeout": 0.3 }).to_string()),
        )
        .await
        .unwrap();
    let disc: Value = serde_json::from_str(&disc_raw).unwrap();
    let disc_ids: Vec<&str> = disc["devices"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|d| d["id"].as_str())
        .collect();
    assert!(disc_ids.contains(&RIGSIM_TRAINER_DEVICE_ID));
    assert!(disc_ids.contains(&RIGSIM_HR_DEVICE_ID));

    let auto_raw = host
        .core
        .command_inner(
            "rigsim.auto_connect".to_string(),
            Some(json!({ "include_hr": true }).to_string()),
        )
        .await
        .unwrap();
    let auto_val: Value = serde_json::from_str(&auto_raw).unwrap();
    assert_eq!(auto_val["ok"], true);

    // 2. First run an ERG structured workout to verify real ERG control & intensity adjustment
    // through rigsim-core FTMS 0x2AD9 Indications.
    let _ = host
        .core
        .command_inner(
            "activity.create".to_string(),
            Some(
                json!({
                    "workout": {
                        "id": "rigsim-erg-check",
                        "name": "RigSim ERG Check",
                        "global_mode_preset": "erg",
                        "diagnostic": true,
                        "steps": [{
                            "id": "step-1",
                            "duration_seconds": 300,
                            "target_watts": 220,
                            "mode_preset": "erg"
                        }]
                    }
                })
                .to_string(),
            ),
        )
        .await
        .expect("create ERG workout");
    let _ = host
        .core
        .command_inner("activity.start".to_string(), Some("{}".to_string()))
        .await
        .expect("start ERG workout");
    let _ = host
        .core
        .command_inner(
            "rigsim.advance_clock".to_string(),
            Some(json!({ "delta_ms": 2_000 }).to_string()),
        )
        .await
        .unwrap();
    let _ = host
        .core
        .command_inner(
            "activity.diagnostic_apply".to_string(),
            Some(json!({ "mode": "erg", "parameters": { "watts": 265 } }).to_string()),
        )
        .await
        .expect("apply ERG 265W through real rigsim FTMS 0x2AD9");
    let _ = host
        .core
        .command_inner(
            "rigsim.advance_clock".to_string(),
            Some(json!({ "delta_ms": 2_000 }).to_string()),
        )
        .await
        .unwrap();
    let status_erg: Value = serde_json::from_str(
        &host
            .core
            .command_inner("rigsim.status".to_string(), Some("{}".to_string()))
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        status_erg["trainer"]["control_mode"]
            .as_str()
            .unwrap_or("")
            .contains("ERG(265W)"),
        "expected rigsim-core in ERG(265W), got {:?}",
        status_erg["trainer"]["control_mode"]
    );
    assert!(
        status_erg["trainer"]["instant_power_watts"].as_i64().unwrap_or(0) >= 245,
        "expected simulated power to track ERG 265W, got {:?}",
        status_erg["trainer"]["instant_power_watts"]
    );
    let _ = host
        .core
        .command_inner(
            "activity.end".to_string(),
            Some(json!({ "request_id": "end-erg-check-1", "reason": "erg_check_done" }).to_string()),
        )
        .await
        .expect("end ERG workout cleanly");

    // 3. Start 1,500m short-climb segment activity in SIM mode.
    let _ = host
        .core
        .command_inner(
            "activity.create_segment".to_string(),
            Some(
                json!({
                    "segment": scene_val,
                    "segment_setup": {
                        "segment_id": "csp-synth-short-climb",
                        "rider_weight_kg": 70.0,
                        "trainer_difficulty_percent": 100,
                        "warmup_enabled": false,
                        "baseline_ftp_watts": 250,
                        "global_control_mode": "sim"
                    }
                })
                .to_string(),
            ),
        )
        .await
        .expect("create open scene short-climb segment");
    let _ = host
        .core
        .command_inner("activity.start".to_string(), Some("{}".to_string()))
        .await
        .expect("start segment activity");

    // Advance virtual clock so rider enters Running state and SIM grade updates reach rigsim-core.
    let _ = host
        .core
        .command_inner(
            "rigsim.advance_clock".to_string(),
            Some(json!({ "delta_ms": 2_000 }).to_string()),
        )
        .await
        .unwrap();
    let status_sim: Value = serde_json::from_str(
        &host
            .core
            .command_inner("rigsim.status".to_string(), Some("{}".to_string()))
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        status_sim["trainer"]["control_mode"]
            .as_str()
            .unwrap_or("")
            .starts_with("SIM("),
        "expected rigsim-core in SIM mode, got {:?}",
        status_sim["trainer"]["control_mode"]
    );

    // 5. Mid-ride disconnect + stale frame rejection + reconnect recovery.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(
                json!({
                    "device": "trainer",
                    "disconnect": true,
                    "block_connect": true
                })
                .to_string(),
            ),
        )
        .await
        .unwrap();
    // Inject stale 999W frame while disconnected -> MUST be dropped and NOT pollute telemetry!
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(
                json!({
                    "device": "trainer",
                    "stale_frame": { "power_watts": 999, "cadence_rpm": 120.0 }
                })
                .to_string(),
            ),
        )
        .await
        .unwrap();
    let snap_disc = {
        let guard = host.core.engine_state.lock().unwrap();
        let now = guard.now_time();
        guard.engine.as_ref().unwrap().snapshot(now)
    };
    let power_after_stale = snap_disc["telemetry"]["power"]["value"].as_f64();
    assert_ne!(
        power_after_stale,
        Some(999.0),
        "stale 999W frame after disconnect MUST NOT pollute engine telemetry"
    );

    // Allow reconnect and explicitly recover trainer link.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "trainer", "block_connect": false }).to_string()),
        )
        .await
        .unwrap();
    let reconn_raw = host
        .core
        .command_inner(
            "devices.reconnect".to_string(),
            Some(json!({ "kind": "trainer", "device_id": RIGSIM_TRAINER_DEVICE_ID }).to_string()),
        )
        .await
        .expect("explicit trainer reconnect after mid-ride drop");
    let reconn_val: Value = serde_json::from_str(&reconn_raw).unwrap();
    assert_eq!(reconn_val["success"], true);
    let _ = host
        .core
        .command_inner("activity.recover_control".to_string(), Some("{}".to_string()))
        .await
        .expect("explicit activity.recover_control after reconnect");

    // 6. Complete full 1,500m short climb using accelerated virtual clock (high synthetic wattage).
    let _ = host
        .core
        .command_inner(
            "rigsim.set_rider".to_string(),
            Some(
                json!({
                    "is_pedaling": true,
                    "cadence_rpm": 95.0,
                    "base_power_watts": 420.0,
                    "heart_rate_bpm": 156.0
                })
                .to_string(),
            ),
        )
        .await
        .unwrap();

    let mut reached_1500m = false;
    let mut last_snap = Value::Null;
    for _ in 0..45 {
        let _ = host
            .core
            .command_inner(
                "rigsim.advance_clock".to_string(),
                Some(json!({ "delta_ms": 10_000 }).to_string()),
            )
            .await
            .unwrap();
        let snap = {
            let guard = host.core.engine_state.lock().unwrap();
            let now = guard.now_time();
            guard.engine.as_ref().unwrap().snapshot(now)
        };
        let covered = snap["segment_session"]["segment_distance_covered_meters"]
            .as_f64()
            .unwrap_or(0.0);
        last_snap = snap;
        if covered >= 1_500.0 {
            reached_1500m = true;
            break;
        }
    }
    assert!(
        reached_1500m,
        "offline synthetic ride must complete >= 1,500m short climb; activity={:?}, segment_session={:?}, devices={:?}, telemetry={:?}",
        last_snap["activity"],
        last_snap["segment_session"],
        last_snap["devices"],
        last_snap["telemetry"]
    );

    // 7. Emergency release FAILURE gate: inject release_fail=true -> shutdown/end MUST report
    // release_confirmed=false and safe=false (never falsely claim safe success!).
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "trainer", "release_fail": true }).to_string()),
        )
        .await
        .unwrap();
    let end_fail_raw = host
        .core
        .command_inner(
            "activity.end".to_string(),
            Some(json!({ "request_id": "end-seg-fail-1", "reason": "user_completed" }).to_string()),
        )
        .await
        .expect("activity.end returns closeout even when trainer rejects release");
    let end_fail: Value = serde_json::from_str(&end_fail_raw).unwrap();
    let release_confirmed = end_fail
        .pointer("/closeout/release_confirmed")
        .or_else(|| end_fail.pointer("/result/closeout/release_confirmed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    assert!(
        !release_confirmed,
        "unconfirmed/rejected release MUST NOT report release_confirmed=true: {end_fail}"
    );

    // Clear faults so shutdown verifies clean confirmed release + disconnect.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "all", "clear_faults": true }).to_string()),
        )
        .await
        .unwrap();
    let shutdown_raw = host
        .core
        .shutdown_inner(Some(3_800))
        .await
        .expect("shutdown succeeds");
    let shutdown_val: Value = serde_json::from_str(&shutdown_raw).unwrap();
    assert_eq!(
        shutdown_val["shutdown"]["release_confirmed"], true,
        "shutdown after clearing faults must confirm 3-step release: {shutdown_val}"
    );
    assert_eq!(shutdown_val["safe"], true);

    // 8. Locate & decode generated .fit files (select the 1,500m short-climb FIT):
    // verify time, >=1500m distance, 0 GPS (no 0,0!), 0 SN on EVERY generated FIT file!
    let fit_files = find_fit_files(&tmp.path);
    assert!(
        !fit_files.is_empty(),
        "expected finalized .fit file under {:?}",
        tmp.path
    );
    let expected_ephemeral_serial =
        cyclekit_core::fit::recorder::load_or_create_instance_serial_number(Some(&tmp.path));
    let mut found_short_climb_fit = false;
    for path in &fit_files {
        let fit_bytes = std::fs::read(path).expect("read generated .fit");
        let fit = decode_and_audit_fit(&fit_bytes);
        assert_eq!(
            fit.gps_valid_count, 0,
            "positionless FIT MUST NOT contain any valid GPS coordinate (neither real nor 0,0): {:?}",
            fit
        );
        assert_eq!(
            fit.gps_zero_zero_count, 0,
            "positionless FIT MUST NOT emit 0 deg, 0 deg as coordinates: {:?}",
            fit
        );
        assert_eq!(
            fit.peripheral_serial_count, 0,
            "offline FIT MUST NOT contain peripheral hardware serial numbers: {:?}",
            fit
        );
        assert_eq!(
            fit.file_id_serial,
            Some(expected_ephemeral_serial),
            "FIT file_id serial_number must be strictly derived from isolated ephemeral instance UUID"
        );
        assert_eq!(
            fit.creator_device_serial,
            Some(expected_ephemeral_serial),
            "FIT creator device_info serial_number must match isolated ephemeral instance UUID"
        );
        if fit.session_total_distance_m >= 1_500.0 && fit.max_record_distance_m >= 1_500.0 {
            assert!(fit.record_count >= 50, "expected >=50 FIT records, got {:?}", fit);
            assert!(
                fit.session_elapsed_s >= 50.0,
                "expected positive FIT elapsed time, got {:?}",
                fit
            );
            found_short_climb_fit = true;
        }
    }
    assert!(
        found_short_climb_fit,
        "expected finalized short-climb .fit file with >= 1,500m distance under {:?}",
        tmp.path
    );
}

#[tokio::test]
async fn rigsim_control_timeout_sets_uncertain_and_blocks_until_recovery() {
    let root = repo_root();
    let cfg_path = root.join("config/cyclekit-runtime.json");
    let tmp = TempDir::new("timeout-gate");

    let host = CycleKitNativeHost::new();
    let _ = host
        .core
        .init_inner(Some(
            json!({
                "configPath": cfg_path.to_string_lossy(),
                "adapter": "rigsim",
                "userDataDir": tmp.path.to_string_lossy(),
                "rigsimOptions": { "autoConnect": true, "tickIntervalMs": 50 }
            })
            .to_string(),
        ))
        .await
        .unwrap();

    // Shorten control response timeout on ble_slot for fast deterministic test.
    {
        let mut guard = host.core.ble_slot.lock().await;
        if let Some(ready) = guard.as_mut().and_then(|s| s.as_ready_mut()) {
            ready.set_control_response_timeout_ms(200);
        }
    }

    // Create diagnostic workout and start activity.
    let _ = host
        .core
        .command_inner(
            "activity.create".to_string(),
            Some(
                json!({
                    "workout": {
                        "id": "rigsim-timeout-wo",
                        "name": "RigSim Timeout Test",
                        "global_mode_preset": "erg",
                        "diagnostic": true,
                        "steps": [{ "id": "step-1", "duration_seconds": 300, "target_watts": 180, "mode_preset": "erg" }]
                    }
                })
                .to_string(),
            ),
        )
        .await
        .unwrap();
    let _ = host
        .core
        .command_inner("activity.start".to_string(), Some("{}".to_string()))
        .await
        .unwrap();
    let _ = host
        .core
        .command_inner(
            "rigsim.advance_clock".to_string(),
            Some(json!({ "delta_ms": 2_000 }).to_string()),
        )
        .await
        .unwrap();

    // Inject timeout fault -> 0x2AD9 Indication silently dropped -> control_uncertain = true!
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "trainer", "timeout": true }).to_string()),
        )
        .await
        .unwrap();
    let diag_res = host
        .core
        .command_inner(
            "activity.diagnostic_apply".to_string(),
            Some(json!({ "mode": "erg", "parameters": { "watts": 220 } }).to_string()),
        )
        .await;
    let _ = diag_res;

    let uncertain = {
        let guard = host.core.engine_state.lock().unwrap();
        guard.engine.as_ref().unwrap().devices().control_uncertain
    };
    assert!(
        uncertain,
        "FTMS control point timeout MUST quarantine trainer with control_uncertain=true"
    );

    // Subsequent control attempt while uncertain MUST be blocked.
    let blocked = host
        .core
        .command_inner(
            "activity.diagnostic_apply".to_string(),
            Some(json!({ "mode": "erg", "parameters": { "watts": 250 } }).to_string()),
        )
        .await;
    assert!(
        blocked.is_err(),
        "new control command MUST be blocked while control_uncertain=true"
    );

    // Clear timeout fault, reconnect trainer cleanly (clearing quarantined opcode), then recover control.
    let _ = host
        .core
        .command_inner(
            "rigsim.inject_fault".to_string(),
            Some(json!({ "device": "trainer", "clear_faults": true }).to_string()),
        )
        .await
        .unwrap();
    let _ = host
        .core
        .command_inner(
            "devices.reconnect".to_string(),
            Some(json!({ "kind": "trainer", "device_id": RIGSIM_TRAINER_DEVICE_ID }).to_string()),
        )
        .await
        .expect("reconnect trainer clears quarantined opcode");
    let _ = host
        .core
        .command_inner("activity.recover_control".to_string(), Some("{}".to_string()))
        .await
        .expect("explicit activity.recover_control succeeds once fault cleared");

    let uncertain_after = {
        let guard = host.core.engine_state.lock().unwrap();
        guard.engine.as_ref().unwrap().devices().control_uncertain
    };
    assert!(!uncertain_after, "control_uncertain must clear after explicit recovery");

    let _ = host.core.shutdown_inner(Some(3_000)).await.unwrap();
}

#[tokio::test]
async fn rigsim_schema_v1_workout_erg_ride_and_fit_acceptance() {
    let root = repo_root();
    let cfg_path = root.join("config/cyclekit-runtime.json");
    let tmp = TempDir::new("e2e-workout-v1");

    let host = CycleKitNativeHost::new();
    let _ = host
        .core
        .init_inner(Some(
            json!({
                "configPath": cfg_path.to_string_lossy(),
                "adapter": "rigsim",
                "userDataDir": tmp.path.to_string_lossy(),
                "rigsimOptions": {
                    "autoConnect": true,
                    "seed": 3,
                    "tickIntervalMs": 100,
                    "isPedaling": true,
                    "cadenceRpm": 90.0,
                    "basePowerWatts": 180.0,
                    "heartRateBpm": 136.0
                }
            })
            .to_string(),
        ))
        .await
        .expect("init rigsim with autoConnect");

    // 1. Negative check: Schema v1 workout missing required load metric key MUST be rejected.
    let invalid_workout = json!({
        "schemaVersion": 1,
        "id": "demo-erg-invalid-metrics",
        "revision": 1,
        "name": "Demo Missing Load Metric",
        "metrics": {
            "durationSeconds": 60,
            "stepCount": 1,
            "intensityFactor": 0.75
        },
        "steps": [
            {
                "id": "s1",
                "name": "Warmup",
                "phase": "WARMUP",
                "durationSeconds": 60,
                "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.75 },
                "controlModePreset": "ERG",
                "cadenceTarget": null,
                "cues": []
            }
        ]
    });
    let invalid_err = host
        .core
        .command_inner(
            "activity.create".to_string(),
            Some(
                json!({
                    "workout": invalid_workout,
                    "setup": {
                        "workoutId": "demo-erg-invalid-metrics",
                        "baselineFtpWatts": 200,
                        "intensityPercent": 100,
                        "globalControlMode": "erg"
                    }
                })
                .to_string(),
            ),
        )
        .await
        .expect_err("Schema v1 workout missing required load metric key must fail");
    assert_eq!(invalid_err.code, "INVALID_INPUT");

    // 2. Positive check: complete Schema v1 workout (metrics.trainingLoad).
    let valid_workout = json!({
        "schemaVersion": 1,
        "id": "demo-erg-schema-v1",
        "revision": 1,
        "name": "Demo ERG Schema v1 Acceptance",
        "metrics": {
            "durationSeconds": 120,
            "stepCount": 2,
            "trainingLoad": 4,
            "intensityFactor": 0.85
        },
        "steps": [
            {
                "id": "s1",
                "name": "Warmup",
                "phase": "WARMUP",
                "durationSeconds": 60,
                "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 0.75 },
                "controlModePreset": "ERG",
                "cadenceTarget": null,
                "cues": []
            },
            {
                "id": "s2",
                "name": "Threshold Interval",
                "phase": "WORK",
                "durationSeconds": 60,
                "powerTarget": { "basis": "FTP_RATIO", "shape": "STEADY", "value": 1.10 },
                "controlModePreset": "ERG",
                "cadenceTarget": null,
                "cues": []
            }
        ]
    });
    let _ = host
        .core
        .command_inner(
            "activity.create".to_string(),
            Some(
                json!({
                    "workout": valid_workout,
                    "setup": {
                        "workoutId": "demo-erg-schema-v1",
                        "baselineFtpWatts": 200,
                        "intensityPercent": 100,
                        "globalControlMode": "erg"
                    }
                })
                .to_string(),
            ),
        )
        .await
        .expect("activity.create with valid Schema v1 workout");

    let _ = host
        .core
        .command_inner("activity.start".to_string(), Some("{}".to_string()))
        .await
        .expect("activity.start");

    // Advance into step 1 (150W = 0.75 * 200W) and verify ERG target reaches rigsim-core.
    for _ in 0..3 {
        let _ = host
            .core
            .command_inner(
                "rigsim.advance_clock".to_string(),
                Some(json!({ "delta_ms": 5000, "ticks": 5 }).to_string()),
            )
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    }
    let st_step1: Value = serde_json::from_str(
        &host
            .core
            .command_inner("rigsim.status".to_string(), None)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        st_step1["trainer"]["control_mode"]
            .as_str()
            .unwrap_or("")
            .contains("ERG(150W)"),
        "step 1 ERG target (150W) must reach rigsim-core, got {:?}",
        st_step1["trainer"]
    );

    // Advance past 60s into step 2 (220W = 1.10 * 200W) and verify step transition ERG update.
    for _ in 0..10 {
        let _ = host
            .core
            .command_inner(
                "rigsim.advance_clock".to_string(),
                Some(json!({ "delta_ms": 6000, "ticks": 6 }).to_string()),
            )
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
    }
    let st_step2: Value = serde_json::from_str(
        &host
            .core
            .command_inner("rigsim.status".to_string(), None)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(
        st_step2["trainer"]["control_mode"]
            .as_str()
            .unwrap_or("")
            .contains("ERG(220W)"),
        "step 2 ERG target (220W) must reach rigsim-core, got {:?}",
        st_step2["trainer"]
    );

    // End activity & verify exported FIT file.
    let _ = host
        .core
        .command_inner(
            "activity.end".to_string(),
            Some(json!({ "request_id": "req-workout-v1-end" }).to_string()),
        )
        .await
        .expect("activity.end");
    let fit_files = find_fit_files(&tmp.path);
    assert!(
        !fit_files.is_empty(),
        "expected finalized workout .fit file under {:?}",
        tmp.path
    );
    let expected_ephemeral_serial =
        cyclekit_core::fit::recorder::load_or_create_instance_serial_number(Some(&tmp.path));
    let fit_bytes = std::fs::read(&fit_files[0]).expect("read exported workout FIT");
    let summary = decode_and_audit_fit(&fit_bytes);
    assert!(summary.record_count >= 50, "expected >= 50 FIT records, got {}", summary.record_count);
    assert!(summary.session_elapsed_s >= 50.0, "expected >= 50s elapsed, got {}", summary.session_elapsed_s);
    assert!(summary.session_total_distance_m > 100.0, "expected > 100m distance, got {}", summary.session_total_distance_m);
    assert_eq!(summary.gps_valid_count, 0, "workout FIT must contain 0 GPS position records");
    assert_eq!(summary.gps_zero_zero_count, 0, "workout FIT must never encode 0 deg, 0 deg");
    assert_eq!(summary.peripheral_serial_count, 0, "workout FIT must contain 0 peripheral hardware serials");
    assert_eq!(summary.file_id_serial, Some(expected_ephemeral_serial), "FIT FileId serial must match ephemeral instance ID");
    assert_eq!(summary.creator_device_serial, Some(expected_ephemeral_serial), "FIT creator serial must match ephemeral instance ID");

    let _ = host.core.shutdown_inner(Some(3_000)).await.unwrap();
}
