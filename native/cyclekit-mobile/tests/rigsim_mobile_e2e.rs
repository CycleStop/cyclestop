//! End-to-end tests for the in-process `rigsim` adapter inside `cyclekit-mobile` (zero FFI change).
//!
//! Uses a strict counting spy `MobileBleIoPort` to PROVE zero physical BLE calls during:
//! - valid `start_with_limits` (`-10.0..=20.0` SIM grade, `400W` ERG cap) with `adapter: "rigsim"`;
//! - fail-closed rejection of out-of-range safety limits (`±25.0`, `-10.1`, `20.1`, `0W`, `2001W`);
//! - fail-closed rejection of invalid `adapter` values;
//! - strict rejection of `rigsim.*` commands and `rigsim:` device IDs when `adapter` is `"ble"`;
//! - full automated offline ride on `content/demo/scene/short-climb/scene.json` (1,500m) with
//!   ERG + SIM control changes, mid-ride disconnect + stale frame rejection + reconnect recovery,
//!   Guard #4 rejection, emergency release failure gate, and decoded `.fit` privacy audit.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use cyclekit_mobile::rigsim_port::{RIGSIM_HR_DEVICE_ID, RIGSIM_TRAINER_DEVICE_ID};
use cyclekit_mobile::uniffi_api::{
    MobileBleIoError, MobileBleIoPort, MobileSafetyLimits, CycleKitMobileError, CycleKitMobileSession,
};
use serde_json::{Value, json};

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
            "cyclestop-mobile-rigsim-{label}-{}-{nanos}",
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

/// Counting sentinel `MobileBleIoPort`: records EVERY external BLE invocation so tests can
/// strictly assert `calls() == 0` (0 physical BLE adapter calls!).
#[derive(Default)]
struct SpySentinelBlePort {
    calls: AtomicUsize,
}

impl SpySentinelBlePort {
    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn bump(&self) {
        self.calls.fetch_add(1, Ordering::SeqCst);
    }
}

impl MobileBleIoPort for SpySentinelBlePort {
    fn start_scan(&self, _service_uuids: Vec<String>) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn stop_scan(&self) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn connect(&self, _device_id: String) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn request_mtu(&self, _device_id: String, _mtu: u32) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn discover_services(&self, _device_id: String) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn read_characteristic(
        &self,
        _device_id: String,
        _characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn write_characteristic(
        &self,
        _device_id: String,
        _characteristic_uuid: String,
        _payload: Vec<u8>,
        _with_response: bool,
    ) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn subscribe_characteristic(
        &self,
        _device_id: String,
        _characteristic_uuid: String,
        _use_indication: bool,
    ) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn unsubscribe_characteristic(
        &self,
        _device_id: String,
        _characteristic_uuid: String,
    ) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
    fn disconnect(&self, _device_id: String) -> Result<(), MobileBleIoError> {
        self.bump();
        Ok(())
    }
}

fn load_public_config_with_overrides(extra: Value) -> String {
    let raw = std::fs::read_to_string(repo_root().join("config/cyclekit-runtime.json"))
        .expect("read config/cyclekit-runtime.json");
    let mut obj: Value = serde_json::from_str(&raw).expect("parse cyclekit-runtime.json");
    if let (Some(dst), Some(src)) = (obj.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    serde_json::to_string(&obj).unwrap()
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

#[derive(Debug)]
struct FitAudit {
    record_count: usize,
    max_record_distance_m: f64,
    session_distance_m: f64,
    session_elapsed_s: f64,
    gps_valid_count: usize,
    gps_zero_zero_count: usize,
    file_id_serial: Option<u32>,
    creator_device_serial: Option<u32>,
    peripheral_serial_count: usize,
}

fn decode_and_audit_fit(fit_bytes: &[u8]) -> FitAudit {
    assert!(fit_bytes.len() >= 14 && &fit_bytes[8..12] == b".FIT");
    let header_size = fit_bytes[0] as usize;
    let data_size = u32::from_le_bytes(fit_bytes[4..8].try_into().unwrap()) as usize;
    let end = header_size + data_size;
    assert!(end + 2 <= fit_bytes.len());

    let mut cursor = header_size;
    let mut defs: HashMap<u8, (u16, bool, Vec<(u8, u8, u8)>, usize)> = HashMap::new();
    let mut audit = FitAudit {
        record_count: 0,
        max_record_distance_m: 0.0,
        session_distance_m: 0.0,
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
            let arch = fit_bytes[cursor + 1];
            cursor += 2;
            let be = arch == 1;
            let global_num = if be {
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
            defs.insert(local, (global_num, be, fields, dev_bytes));
            continue;
        }

        let (global_num, be, fields, dev_bytes) = defs.get(&local).unwrap().clone();
        if global_num == 20 {
            audit.record_count += 1;
        }
        let mut device_index_opt: Option<u8> = None;
        let mut device_serial_opt: Option<u32> = None;
        for (idx, (field_num, size, base_type)) in fields.iter().enumerate() {
            if compressed && idx == 0 && *field_num == 253 && *size == 4 && *base_type == 0x86 {
                continue;
            }
            let raw = &fit_bytes[cursor..cursor + (*size as usize)];
            cursor += *size as usize;
            let read_u32 = |b: &[u8]| {
                if be {
                    u32::from_be_bytes(b.try_into().unwrap())
                } else {
                    u32::from_le_bytes(b.try_into().unwrap())
                }
            };
            let read_i32 = |b: &[u8]| {
                if be {
                    i32::from_be_bytes(b.try_into().unwrap())
                } else {
                    i32::from_le_bytes(b.try_into().unwrap())
                }
            };
            match (global_num, *field_num, *size) {
                (20, 0 | 1, 4) => {
                    let v = read_i32(raw);
                    if v != i32::MAX {
                        audit.gps_valid_count += 1;
                        if v == 0 {
                            audit.gps_zero_zero_count += 1;
                        }
                    }
                }
                (20, 5, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        audit.max_record_distance_m =
                            audit.max_record_distance_m.max(f64::from(v) / 100.0);
                    }
                }
                (18, 7, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        audit.session_elapsed_s = f64::from(v) / 1000.0;
                    }
                }
                (18, 9, 4) => {
                    let v = read_u32(raw);
                    if v != u32::MAX {
                        audit.session_distance_m = f64::from(v) / 100.0;
                    }
                }
                (0, 3, 4) => {
                    audit.file_id_serial = Some(read_u32(raw));
                }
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
                audit.creator_device_serial = Some(sn);
            } else if sn != 0 {
                audit.peripheral_serial_count += 1;
            }
        }
        cursor += dev_bytes;
    }

    audit
}

#[test]
fn mobile_safety_limit_and_adapter_boundary_checks_fail_closed_with_zero_ble_calls() {
    let tmp = TempDir::new("mobile-boundaries");
    let spy = Arc::new(SpySentinelBlePort::default());
    let rigsim_cfg = load_public_config_with_overrides(json!({ "adapter": "rigsim" }));

    // 1. Out-of-range SIM limits (including ±25.0) and invalid ERG limits MUST fail closed!
    let bad_limits = [
        MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -25.0,
            max_sim_grade_percent: 25.0,
        },
        MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.1,
            max_sim_grade_percent: 20.0,
        },
        MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.1,
        },
        MobileSafetyLimits {
            max_erg_watts: 0,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        },
        MobileSafetyLimits {
            max_erg_watts: 2001,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        },
    ];
    for limits in bad_limits {
        let err = CycleKitMobileSession::start_with_limits(
            rigsim_cfg.clone(),
            Some(tmp.path.to_string_lossy().to_string()),
            limits,
            spy.clone(),
            None,
        );
        assert!(
            matches!(err, Err(CycleKitMobileError::InvalidConfig { .. })),
            "invalid limits {limits:?} MUST fail closed"
        );
    }

    // 2. Invalid adapter values fail closed without fallback.
    for bad_adapter in [json!("invalid"), json!("fake"), json!(123), json!("")] {
        let bad_cfg = load_public_config_with_overrides(json!({ "adapter": bad_adapter }));
        let err = CycleKitMobileSession::start_with_limits(
            bad_cfg,
            Some(tmp.path.to_string_lossy().to_string()),
            MobileSafetyLimits {
                max_erg_watts: 400,
                min_sim_grade_percent: -10.0,
                max_sim_grade_percent: 20.0,
            },
            spy.clone(),
            None,
        );
        assert!(
            matches!(err, Err(CycleKitMobileError::InvalidConfig { .. })),
            "invalid adapter {bad_adapter:?} MUST fail closed"
        );
    }

    // 3. Official default BLE path rejects ALL rigsim.* commands AND rigsim:* device IDs
    // with ZERO calls to external MobileBleIoPort!
    let ble_cfg = load_public_config_with_overrides(json!({}));
    let ble_session = CycleKitMobileSession::start_with_limits(
        ble_cfg,
        Some(tmp.path.to_string_lossy().to_string()),
        MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        },
        spy.clone(),
        None,
    )
    .expect("default ble session starts with valid limits");

    for method in [
        "rigsim.status",
        "rigsim.auto_connect",
        "rigsim.inject_fault",
        "rigsim.set_rider",
        "rigsim.advance_clock",
    ] {
        let err = ble_session
            .dispatch_command_json(method.to_string(), "{}".to_string(), None)
            .expect_err(&format!("{method} must be rejected on ble session"));
        assert!(
            matches!(err, CycleKitMobileError::ControlBlocked { ref code, .. } if code == "RIGSIM_NOT_ACTIVE"),
            "unexpected error for {method}: {err:?}"
        );
    }

    assert!(matches!(
        ble_session.connect_ftms_trainer(RIGSIM_TRAINER_DEVICE_ID.to_string(), None),
        Err(CycleKitMobileError::InvalidInput { .. })
    ));
    assert!(matches!(
        ble_session.connect_hr_sensor(RIGSIM_HR_DEVICE_ID.to_string(), None),
        Err(CycleKitMobileError::InvalidInput { .. })
    ));
    assert!(matches!(
        ble_session.dispatch_command_json(
            "devices.connect".to_string(),
            json!({ "kind": "trainer", "device_id": RIGSIM_TRAINER_DEVICE_ID }).to_string(),
            None,
        ),
        Err(CycleKitMobileError::InvalidInput { .. })
    ));

    let _ = ble_session.shutdown(1_000).unwrap();
    assert_eq!(
        spy.calls(),
        0,
        "none of the rejected calls may touch external MobileBleIoPort"
    );
}

#[test]
fn mobile_rigsim_full_offline_ride_faults_and_positionless_fit_with_zero_external_ble_calls() {
    let root = repo_root();
    let scene_raw = std::fs::read_to_string(root.join("content/demo/scene/short-climb/scene.json"))
        .expect("read demo short-climb scene");
    let scene_val: Value = serde_json::from_str(&scene_raw).expect("parse short-climb scene");
    let tmp = TempDir::new("mobile-e2e");
    let spy = Arc::new(SpySentinelBlePort::default());

    let cfg = load_public_config_with_overrides(json!({
        "adapter": "rigsim",
        "rigsim": {
            "autoConnect": false,
            "seed": 1,
            "tickIntervalMs": 100,
            "isPedaling": true,
            "cadenceRpm": 90.0,
            "basePowerWatts": 360.0,
            "heartRateBpm": 146.0
        }
    }));

    let session = CycleKitMobileSession::start_with_limits(
        cfg,
        Some(tmp.path.to_string_lossy().to_string()),
        MobileSafetyLimits {
            max_erg_watts: 400,
            min_sim_grade_percent: -10.0,
            max_sim_grade_percent: 20.0,
        },
        spy.clone(),
        None,
    )
    .expect("start_with_limits succeeds with adapter=rigsim and authoritative -10..=20 limits");

    // 1. Existing set_scan_active(true) + unified devices.scan discover both rigsim peripherals.
    session.set_scan_active(true);
    let scan_raw = session
        .dispatch_command_json("devices.scan".to_string(), "{}".to_string(), None)
        .unwrap();
    let scan_val: Value = serde_json::from_str(&scan_raw).unwrap();
    let ids: Vec<&str> = scan_val["devices"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|d| d["id"].as_str())
        .collect();
    assert!(ids.contains(&RIGSIM_TRAINER_DEVICE_ID));
    assert!(ids.contains(&RIGSIM_HR_DEVICE_ID));

    // 2. Guard #4 fault check before normal connect.
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "trainer", "guard4_notify_only": true }).to_string(),
            None,
        )
        .unwrap();
    let g4 = session.connect_ftms_trainer(RIGSIM_TRAINER_DEVICE_ID.to_string(), None);
    assert!(
        matches!(g4, Err(CycleKitMobileError::InvalidCharacteristicCapability { .. })),
        "Guard #4 must reject 0x2AD9 without Indicate, got {g4:?}"
    );
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "all", "clear_faults": true }).to_string(),
            None,
        )
        .unwrap();

    // 3. Connect trainer & HR via real GATT handshake.
    let auto_raw = session
        .dispatch_command_json(
            "rigsim.auto_connect".to_string(),
            json!({ "include_hr": true }).to_string(),
            None,
        )
        .unwrap();
    let auto_val: Value = serde_json::from_str(&auto_raw).unwrap();
    assert_eq!(auto_val["ok"], true);

    // 4. Test guarded ERG + SIM direct UniFFI controls through real rigsim-core 0x2AD9 Indications.
    let epoch = session.current_control_epoch();
    let erg_raw = session
        .set_erg_target_watts_guarded(240, epoch)
        .expect("guarded ERG 240W succeeds");
    let erg_val: Value = serde_json::from_str(&erg_raw).unwrap();
    assert_eq!(erg_val["outcome"], "confirmed");

    // Exceeding 400W safety limit MUST fail closed!
    assert!(
        session.set_erg_target_watts_guarded(450, epoch).is_err(),
        "450W exceeds 400W safety cap and must be blocked"
    );

    let sim_raw = session
        .set_sim_grade_percent_guarded(5.8, epoch)
        .expect("guarded SIM 5.8% succeeds");
    let sim_val: Value = serde_json::from_str(&sim_raw).unwrap();
    assert_eq!(sim_val["outcome"], "confirmed");

    // 5. Start 1,500m short-climb segment activity.
    let _ = session
        .dispatch_command_json(
            "activity.create_segment".to_string(),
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
            None,
        )
        .unwrap();
    let _ = session
        .dispatch_command_json("activity.start".to_string(), "{}".to_string(), None)
        .unwrap();
    let _ = session
        .dispatch_command_json(
            "rigsim.advance_clock".to_string(),
            json!({ "delta_ms": 2_000 }).to_string(),
            None,
        )
        .unwrap();

    // 6. Mid-ride disconnect + stale 999W frame rejection + reconnect recovery.
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "trainer", "disconnect": true, "block_connect": true }).to_string(),
            None,
        )
        .unwrap();
    thread::sleep(Duration::from_millis(50));
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "trainer", "stale_frame": { "power_watts": 999, "cadence_rpm": 120.0 } })
                .to_string(),
            None,
        )
        .unwrap();
    thread::sleep(Duration::from_millis(80));
    let snap_disc: Value = serde_json::from_str(&session.get_engine_snapshot_json().unwrap()).unwrap();
    assert_ne!(
        snap_disc["telemetry"]["power"]["value"].as_f64(),
        Some(999.0),
        "stale 999W frame after disconnect MUST be dropped"
    );

    // Re-allow connect & reconnect trainer.
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "trainer", "block_connect": false }).to_string(),
            None,
        )
        .unwrap();
    let _ = session
        .connect_ftms_trainer(RIGSIM_TRAINER_DEVICE_ID.to_string(), None)
        .expect("reconnect trainer succeeds");
    let snap_reconn: Value =
        serde_json::from_str(&session.get_engine_snapshot_json().unwrap()).unwrap();
    if snap_reconn["devices"]["recovery_required"].as_bool().unwrap_or(false)
        || snap_reconn["devices"]["control_uncertain"].as_bool().unwrap_or(false)
    {
        let _ = session
            .dispatch_command_json("activity.recover_control".to_string(), "{}".to_string(), None)
            .expect("recover control after mid-ride reconnect");
    }

    // 7. Complete full 1,500m short climb using accelerated virtual clock.
    let _ = session
        .dispatch_command_json(
            "rigsim.set_rider".to_string(),
            json!({ "is_pedaling": true, "cadence_rpm": 94.0, "base_power_watts": 420.0, "heart_rate_bpm": 154.0 }).to_string(),
            None,
        )
        .unwrap();
    let mut completed = false;
    for _ in 0..45 {
        let _ = session
            .dispatch_command_json(
                "rigsim.advance_clock".to_string(),
                json!({ "delta_ms": 10_000 }).to_string(),
                None,
            )
            .unwrap();
        let snap: Value =
            serde_json::from_str(&session.get_engine_snapshot_json().unwrap()).unwrap();
        if snap["segment_session"]["segment_distance_covered_meters"]
            .as_f64()
            .unwrap_or(0.0)
            >= 1_500.0
        {
            completed = true;
            break;
        }
    }
    assert!(completed, "mobile offline ride must complete >= 1,500m short climb");

    // 8. Emergency release failure gate: inject release_fail -> MUST NOT claim confirmed!
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "trainer", "release_fail": true }).to_string(),
            None,
        )
        .unwrap();
    let rel_fail_raw = session
        .release_trainer_control_graceful(2_000)
        .expect("release returns structured summary");
    let rel_fail: Value = serde_json::from_str(&rel_fail_raw).unwrap();
    assert_ne!(
        rel_fail["status"], "confirmed",
        "rejected release MUST NOT claim confirmed: {rel_fail}"
    );

    // Clear faults, end activity, and shut down safely.
    let _ = session
        .dispatch_command_json(
            "rigsim.inject_fault".to_string(),
            json!({ "device": "all", "clear_faults": true }).to_string(),
            None,
        )
        .unwrap();
    let _ = session
        .dispatch_command_json(
            "activity.end".to_string(),
            json!({ "request_id": "mobile-end-1", "reason": "user_completed" }).to_string(),
            None,
        )
        .unwrap();
    let shutdown_raw = session.shutdown(3_800).expect("shutdown succeeds");
    let shutdown_val: Value = serde_json::from_str(&shutdown_raw).unwrap();
    assert_eq!(shutdown_val["shutdown"]["release_confirmed"], true);
    assert_eq!(shutdown_val["safe"], true);

    // 9. Verify external MobileBleIoPort sentinel was NEVER called once across the entire lifecycle!
    assert_eq!(
        spy.calls(),
        0,
        "rigsim mode + faults MUST NEVER call external MobileBleIoPort or trigger physical scan"
    );

    // 10. Decode generated .fit and verify time, >=1500m distance, 0 GPS (no 0,0!), 0 SN.
    let fit_files = find_fit_files(&tmp.path);
    assert!(!fit_files.is_empty(), "expected .fit file under {:?}", tmp.path);
    let fit = decode_and_audit_fit(&std::fs::read(&fit_files[0]).unwrap());
    assert!(fit.record_count >= 50, "expected >=50 FIT records, got {fit:?}");
    assert!(fit.session_elapsed_s >= 50.0, "expected positive elapsed time, got {fit:?}");
    assert!(
        fit.session_distance_m >= 1_500.0 && fit.max_record_distance_m >= 1_500.0,
        "expected >= 1,500m FIT distance, got {fit:?}"
    );
    assert_eq!(fit.gps_valid_count, 0, "FIT must have 0 valid GPS coords: {fit:?}");
    assert_eq!(fit.gps_zero_zero_count, 0, "FIT must NOT encode 0,0 as coords: {fit:?}");
    assert_eq!(fit.peripheral_serial_count, 0, "FIT must have 0 peripheral hardware serial numbers: {fit:?}");
    assert!(fit.file_id_serial.is_some() && fit.file_id_serial == fit.creator_device_serial);
}
