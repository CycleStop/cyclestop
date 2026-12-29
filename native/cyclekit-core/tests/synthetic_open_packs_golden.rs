//! Synthetic golden regression tests for CycleStop Open Asset Pack v0.1 demo scenes,
//! non-geographic v2 route parity, positionless FIT export guarantees, and safety closeout.
//!
//! Zero dependency on `apps/desktop/resources/` or `fixtures/golden/`.

use std::path::{Path, PathBuf};
use std::process::Command;

use cyclekit_core::domain::{ControlMode, SegmentPhase};
use cyclekit_core::kinematics::{self, VirtualKinematicsEngine};
use cyclekit_core::segment::{SegmentRoute, SegmentSession, TURNAROUND_EXIT_SPEED_MPS};
use serde_json::Value;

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
            "cyclestop-synth-golden-{label}-{}-{nanos}",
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

/// Minimal FIT binary scanner that verifies ZERO Record messages (global_num == 20)
/// contain position_lat (field 0) or position_long (field 1).
fn assert_fit_has_no_gps_coordinates(fit_bytes: &[u8]) -> usize {
    assert!(
        fit_bytes.len() >= 14 && &fit_bytes[8..12] == b".FIT",
        "invalid FIT header"
    );
    let header_size = fit_bytes[0] as usize;
    let data_size = u32::from_le_bytes(fit_bytes[4..8].try_into().unwrap()) as usize;
    let end = header_size + data_size;
    assert!(end <= fit_bytes.len(), "truncated FIT payload");

    let mut cursor = header_size;
    let mut defs: std::collections::HashMap<u8, (u16, bool, Vec<(u8, u8, u8)>, usize)> =
        std::collections::HashMap::new();
    let mut record_count = 0usize;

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
                fields.push((fit_bytes[cursor], fit_bytes[cursor + 1], fit_bytes[cursor + 2]));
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
            record_count += 1;
        }
        for (idx, (field_num, size, base_type)) in fields.iter().enumerate() {
            if compressed && idx == 0 && *field_num == 253 && *size == 4 && *base_type == 0x86 {
                continue;
            }
            let raw = &fit_bytes[cursor..cursor + (*size as usize)];
            cursor += *size as usize;

            if global_num == 20 && (*field_num == 0 || *field_num == 1) && *size == 4 {
                let val = if big_endian {
                    i32::from_be_bytes(raw.try_into().unwrap())
                } else {
                    i32::from_le_bytes(raw.try_into().unwrap())
                };
                assert_eq!(
                    val,
                    i32::MAX,
                    "Non-geographic synthetic FIT must NOT emit GPS coordinate (field={field_num}, val={val})"
                );
            }
        }
        cursor += dev_bytes;
    }

    assert!(record_count > 0, "FIT must contain at least one Record message");
    record_count
}

fn find_python312() -> Option<String> {
    for bin in ["python3.12", "python3"] {
        if let Ok(out) = Command::new(bin).arg("--version").output() {
            if out.status.success() {
                let ver = String::from_utf8_lossy(&out.stdout);
                if ver.contains("3.12") || ver.contains("3.13") {
                    return Some(bin.to_string());
                }
            }
        }
    }
    None
}

#[test]
fn open_demo_scene_packs_parse_as_positionless_routes_and_reject_geo_tampering() {
    let root = repo_root();
    let cases = [
        ("content/demo/scene/short-climb/scene.json", "csp-synth-short-climb", 1500.0, 87, 3),
        ("content/demo/scene/hairpins/scene.json", "csp-synth-alpine-hairpins", 4500.0, 351, 5),
    ];

    for (rel_path, expected_id, expected_dist, expected_ascent, expected_sectors) in cases {
        let raw = std::fs::read_to_string(root.join(rel_path))
            .unwrap_or_else(|e| panic!("read {rel_path}: {e}"));
        let route = SegmentRoute::from_open_scene_pack_str(&raw)
            .unwrap_or_else(|e| panic!("parse {rel_path}: {e}"));

        assert_eq!(route.route_id, expected_id);
        assert_eq!(route.distance, expected_dist);
        assert_eq!(route.start, 200.0);
        assert_eq!(route.end, 200.0 + expected_dist);
        assert_eq!(route.total, 200.0 + expected_dist + 300.0);
        assert_eq!(route.ascent, expected_ascent);
        assert_eq!(route.sectors.len(), expected_sectors);
        assert!(route.is_positionless_synthetic());
        assert!(!route.geo.has_real_geo_path);
        assert_eq!(route.geo.origin_lat_deg, 0.0);
        assert_eq!(route.geo.origin_lon_deg, 0.0);
        assert!(route.world_binding.is_none());
        let hash = route
            .content_hash
            .as_deref()
            .expect("open scene must compute canonical sha256 content_hash");
        assert!(hash.starts_with("sha256:") && hash.len() == 71);
        assert_ne!(hash, "open-scene-pack-v0.1");

        // Verify coordinates() and lane_coordinates() ALWAYS return (None, None)
        for sample_s in [0.0, 200.0, 200.0 + expected_dist * 0.5, route.end, route.total] {
            assert_eq!(route.coordinates(sample_s), (None, None));
            assert_eq!(route.lane_coordinates(sample_s), (None, None));
        }

        // Tamper geoCompliance flags -> MUST reject
        let mut doc: Value = serde_json::from_str(&raw).unwrap();
        doc["geoCompliance"]["relativeCoordinatesOnly"] = serde_json::json!(false);
        assert!(SegmentRoute::from_open_scene_pack_value(&doc).is_err());

        let mut doc2: Value = serde_json::from_str(&raw).unwrap();
        doc2["geoCompliance"]["fitPositionlessOutput"] = serde_json::json!(false);
        assert!(SegmentRoute::from_open_scene_pack_value(&doc2).is_err());

        let mut doc3: Value = serde_json::from_str(&raw).unwrap();
        doc3["coordinateSystem"]["originZeroed"] = serde_json::json!(false);
        assert!(SegmentRoute::from_open_scene_pack_value(&doc3).is_err());
    }
}

#[test]
fn open_scene_parser_rejects_bad_version_multi_segment_geo_redlines_grade_and_ascent_tampering() {
    let root = repo_root();
    let short_raw = std::fs::read_to_string(root.join("content/demo/scene/short-climb/scene.json"))
        .expect("read short-climb");
    let hairpins_raw = std::fs::read_to_string(root.join("content/demo/scene/hairpins/scene.json"))
        .expect("read hairpins");
    let short_route = SegmentRoute::from_open_scene_pack_str(&short_raw).unwrap();
    let hairpins_route = SegmentRoute::from_open_scene_pack_str(&hairpins_raw).unwrap();

    // Distinct contents MUST produce distinct canonical content hashes
    assert_ne!(short_route.content_hash, hairpins_route.content_hash);
    let mut modified_short: Value = serde_json::from_str(&short_raw).unwrap();
    modified_short["world"]["name"]["en"] = serde_json::json!("Synthetic Short Climb Variant");
    let modified_route = SegmentRoute::from_open_scene_pack_value(&modified_short).unwrap();
    assert_ne!(short_route.content_hash, modified_route.content_hash);

    // 1. Unsupported schemaVersion values MUST be rejected (not naive starts_with("0.1."))
    for bad_ver in ["0.1.1", "0.1.99", "0.1.foo", "0.2.0", "1.0.0"] {
        let mut doc: Value = serde_json::from_str(&short_raw).unwrap();
        doc["schemaVersion"] = serde_json::json!(bad_ver);
        assert!(
            SegmentRoute::from_open_scene_pack_value(&doc).is_err(),
            "schemaVersion {bad_ver} must be rejected"
        );
    }

    // 2. Multi-segment pack without explicit selection MUST be rejected; explicit selection works
    let mut multi: Value = serde_json::from_str(&short_raw).unwrap();
    let mut second_seg = multi["segments"][0].clone();
    second_seg["id"] = serde_json::json!("csp-synth-short-climb-alt");
    multi["segments"].as_array_mut().unwrap().push(second_seg);
    assert!(
        SegmentRoute::from_open_scene_pack_value(&multi).is_err(),
        "multi-segment scene without explicit selection must be rejected"
    );
    let selected =
        SegmentRoute::from_open_scene_pack_value_for_segment(&multi, Some("csp-synth-short-climb-alt"))
            .expect("explicit segment selection should succeed");
    assert_eq!(selected.route_id, "csp-synth-short-climb-alt");
    assert!(
        SegmentRoute::from_open_scene_pack_value_for_segment(&multi, Some("non-existent-seg"))
            .is_err()
    );

    // Duplicate segment IDs MUST be rejected even with explicit selection
    let mut dup: Value = serde_json::from_str(&short_raw).unwrap();
    let dup_seg = dup["segments"][0].clone();
    dup["segments"].as_array_mut().unwrap().push(dup_seg);
    assert!(
        SegmentRoute::from_open_scene_pack_value_for_segment(&dup, Some("csp-synth-short-climb"))
            .is_err()
    );

    // 3. Forbidden geographic keys and redline strings MUST be rejected
    let mut geo_key: Value = serde_json::from_str(&short_raw).unwrap();
    geo_key["world"]["latitude"] = serde_json::json!(30.25);
    assert!(SegmentRoute::from_open_scene_pack_value(&geo_key).is_err());

    let mut geo_text_cn: Value = serde_json::from_str(&short_raw).unwrap();
    geo_text_cn["world"]["name"]["zh-CN"] = serde_json::json!("含国界敏感点位路线");
    assert!(SegmentRoute::from_open_scene_pack_value(&geo_text_cn).is_err());

    let mut geo_text_crs: Value = serde_json::from_str(&short_raw).unwrap();
    geo_text_crs["world"]["name"]["en"] = serde_json::json!("Route EPSG:4326");
    assert!(SegmentRoute::from_open_scene_pack_value(&geo_text_crs).is_err());

    // 4. Inconsistent gradeBps, totalAscentMm, and maxGradeBps MUST be rejected
    let mut bad_grade: Value = serde_json::from_str(&short_raw).unwrap();
    bad_grade["segments"][0]["samples"][5]["gradeBps"] = serde_json::json!(1200);
    assert!(SegmentRoute::from_open_scene_pack_value(&bad_grade).is_err());

    let mut bad_ascent: Value = serde_json::from_str(&short_raw).unwrap();
    bad_ascent["segments"][0]["totalAscentMm"] = serde_json::json!(120_000);
    assert!(SegmentRoute::from_open_scene_pack_value(&bad_ascent).is_err());

    let mut bad_max_grade: Value = serde_json::from_str(&short_raw).unwrap();
    bad_max_grade["segments"][0]["maxGradeBps"] = serde_json::json!(950);
    assert!(SegmentRoute::from_open_scene_pack_value(&bad_max_grade).is_err());
}

#[test]
fn synthetic_segment_session_full_lifecycle_and_turnaround_dropout() {
    let root = repo_root();
    let short_raw = std::fs::read_to_string(root.join("content/demo/scene/short-climb/scene.json"))
        .expect("read short-climb scene.json");
    let hairpins_raw = std::fs::read_to_string(root.join("content/demo/scene/hairpins/scene.json"))
        .expect("read hairpins scene.json");

    let short_route = SegmentRoute::from_open_scene_pack_str(&short_raw).expect("parse short-climb");
    let hairpins_route =
        SegmentRoute::from_open_scene_pack_str(&hairpins_raw).expect("parse hairpins");

    // 1. Warmup -> enter -> LeadIn -> InSegment -> Cooldown on short-climb (one-way synthetic, no world binding)
    let mut session =
        SegmentSession::new(short_route.clone(), 100, true, None)
            .expect("create synthetic segment session");
    assert_eq!(session.phase, SegmentPhase::Warmup);
    assert_eq!(session.grade_percent_at(400.0), 0.0);
    assert_eq!(session.coordinates_at(400.0), (None, None));

    session.enter(500.0);
    assert_eq!(session.phase, SegmentPhase::LeadIn);
    assert_eq!(session.s(500.0), 0.0);

    let telemetry = (Some(240.0), Some(88.0), Some(154.0));
    session.step_dt(699.0, 701.0, 10.0, telemetry, ControlMode::Sim, true);
    assert_eq!(session.phase, SegmentPhase::InSegment);
    let delta = session.delta_clock(701.0);
    assert_eq!(delta.active_sector.expect("active sector").index, 0);

    // Complete entire 1500m climb into Cooldown
    session.step_dt(
        701.0,
        500.0 + short_route.end + 5.0,
        320.0,
        telemetry,
        ControlMode::Sim,
        true,
    );
    assert_eq!(session.phase, SegmentPhase::Cooldown);
    let summary = session
        .snapshot(500.0 + short_route.end + 5.0)
        .to_segment_summary(&short_route.route_id, &short_route.name);
    assert!(summary.completed);
    assert_eq!(summary.completed_efforts.len(), 1);

    // 2. Low-speed turnaround + dropout on synthetic hairpins route
    let mut turn_seg = SegmentSession::new(hairpins_route.clone(), 100, false, None).unwrap();
    let mut eng = VirtualKinematicsEngine::new(
        70.0,
        turn_seg.sample_at(0.0).0,
        hairpins_route.route_id.clone(),
    )
    .unwrap();
    eng.distance_meters = 4800.0;
    eng.speed_mps = 2.0;
    turn_seg.begin_turnaround(&mut eng);
    for _ in 0..32 {
        turn_seg.advance_turnaround(&mut eng, 300.0, true, Some(90.0));
    }
    assert_eq!(eng.speed_mps, TURNAROUND_EXIT_SPEED_MPS);
    let d0 = eng.distance_meters;
    turn_seg.advance_turnaround(&mut eng, 280.0, false, None);
    assert!(
        (eng.speed_mps - (TURNAROUND_EXIT_SPEED_MPS - 1.5 * kinematics::DT)).abs() < 1e-9,
        "turnaround dropout deceleration mismatch"
    );
    assert!(eng.distance_meters > d0);
}

#[test]
fn prepare_demo_packs_v2_segments_pass_rust_jcs_hash_validation() {
    let Some(python) = find_python312() else {
        // Pure Rust environments without python3.12 skip subprocess staging check
        return;
    };
    let root = repo_root();
    let tmp = TempDir::new("prepare-v2");
    let status = Command::new(python)
        .arg(root.join("scripts/prepare_demo_packs.py"))
        .arg("--out")
        .arg(&tmp.path)
        .arg("--root")
        .arg(root.join("content/demo"))
        .status()
        .expect("run prepare_demo_packs.py");
    assert!(status.success(), "prepare_demo_packs.py failed");

    let expected = [
        (
            "csp-synth-short-climb",
            "sha256:1d31a3f392f01a2896f42ba748a49c2a5c44e7222771ee36f9d40728bb4f9912",
            1500.0,
            87,
        ),
        (
            "csp-synth-alpine-hairpins",
            "sha256:1e44ac4759536eb1c3d8e40a769a4e2cb806d7607db665f53fbed3af1073a3e1",
            4500.0,
            351,
        ),
    ];

    for (seg_id, expected_hash, expected_dist, expected_ascent) in expected {
        let seg_path = tmp.path.join("segments").join(format!("{seg_id}.json"));
        let raw = std::fs::read_to_string(&seg_path).expect("read staged v2 segment");
        let route = SegmentRoute::from_json_str(&raw)
            .unwrap_or_else(|e| panic!("Rust v2 validation failed for {seg_id}: {e}"));
        assert_eq!(route.route_id, seg_id);
        assert_eq!(route.content_hash.as_deref(), Some(expected_hash));
        assert_eq!(route.distance, expected_dist);
        assert_eq!(route.ascent, expected_ascent);
        assert!(route.is_positionless_synthetic());
        assert_eq!(route.coordinates(route.start), (None, None));
        assert_eq!(route.coordinates(route.end), (None, None));
    }
}

#[cfg(feature = "fake-adapter")]
mod engine_synthetic_safety_tests {
    use super::*;
    use cyclekit_core::config::RuntimeConfig;
    use cyclekit_core::domain::{
        ActivitySetup, ActivityState, DeviceKind, SegmentSetup, Step, TelemetryMetric, Workout,
        owner_activity_results_dir,
    };
    use cyclekit_core::engine::{EngineOptions, EngineTime, CycleKitCoreEngine};
    use cyclekit_core::fake::{FakeAdapterConfig, FakeTransport};

    fn engine_time(mono: f64) -> EngineTime {
        EngineTime::new(mono, 1_770_000_000.0 + mono, 28_800)
    }

    fn run_positionless_open_scene_ride(scene_rel_path: &str, segment_id: &str) {
        let root = repo_root();
        let scene_raw = std::fs::read_to_string(root.join(scene_rel_path)).expect("read scene.json");
        let scene_val: Value = serde_json::from_str(&scene_raw).expect("parse scene.json");

        let tmp = TempDir::new(segment_id);
        let t0 = engine_time(1000.0);
        let mut engine = CycleKitCoreEngine::with_options(
            RuntimeConfig::default(),
            EngineOptions {
                user_data_dir: Some(tmp.path.clone()),
                training_state_path: Some(tmp.path.join("training-state.json")),
                fixture_dir: None,
                initial_time: Some(t0),
            },
        );
        engine.attach_fake_transport(FakeTransport::new(FakeAdapterConfig {
            emit_speed: false,
            auto_emit_telemetry: false,
            ..FakeAdapterConfig::default()
        }));
        engine
            .connect_device(DeviceKind::Trainer, "synth-trainer", t0)
            .unwrap();
        engine
            .connect_device(DeviceKind::HeartRate, "synth-hr", t0)
            .unwrap();

        let mut setup = SegmentSetup::new(segment_id);
        setup.warmup_enabled = false;
        setup.rider_weight_kg = 70.0;
        setup.trainer_difficulty_percent = 100;

        engine
            .create_open_scene_segment_activity(&scene_val, setup, "guest", t0)
            .expect("create open scene segment activity");
        assert!(engine.is_segment_mode());
        let act_hash = &engine.activity().unwrap().workout.content_hash;
        assert!(
            act_hash.starts_with("sha256:") && act_hash.len() == 71,
            "activity content_hash must bind to canonical scene digest, got {act_hash}"
        );
        assert_ne!(act_hash, "open-scene-pack-v0.1");

        engine
            .observe_telemetry(TelemetryMetric::Power, 240.0, "trainer", Some(1), t0)
            .unwrap();
        engine
            .observe_telemetry(TelemetryMetric::Cadence, 86.0, "trainer", Some(1), t0)
            .unwrap();
        engine
            .observe_telemetry(TelemetryMetric::HeartRate, 152.0, "heart_rate", Some(1), t0)
            .unwrap();
        engine.start_activity(None, t0, None).unwrap();
        assert_eq!(engine.activity().unwrap().state, ActivityState::Running);

        // Ride for 12 seconds
        for sec in 1..=12 {
            let t = engine_time(1000.0 + sec as f64);
            engine
                .observe_telemetry(TelemetryMetric::Power, 245.0, "trainer", Some(1), t)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::Cadence, 88.0, "trainer", Some(1), t)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::HeartRate, 156.0, "heart_rate", Some(1), t)
                .unwrap();
            engine.step_kinematics_and_fit(t);
        }

        // Pause must release trainer resistance to FreeRide
        let t_pause = engine_time(1013.0);
        engine.pause_activity(t_pause, None).unwrap();
        assert_eq!(engine.activity().unwrap().state, ActivityState::Paused);
        assert_eq!(engine.devices().applied_mode, Some(ControlMode::FreeRide));

        // Resume and ride 3 more seconds
        let t_resume = engine_time(1015.0);
        engine.resume_activity(t_resume, None).unwrap();
        assert_eq!(engine.activity().unwrap().state, ActivityState::Running);
        for sec in 1..=3 {
            let t = engine_time(1015.0 + sec as f64);
            engine
                .observe_telemetry(TelemetryMetric::Power, 250.0, "trainer", Some(1), t)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::Cadence, 90.0, "trainer", Some(1), t)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::HeartRate, 158.0, "heart_rate", Some(1), t)
                .unwrap();
            engine.step_kinematics_and_fit(t);
        }

        // End activity safely and inspect generated FIT binary
        let t_end = engine_time(1019.0);
        engine
            .end_activity("completed_test", Some("req-synth-end"), t_end)
            .unwrap();
        assert_eq!(engine.activity().unwrap().state, ActivityState::Ended);
        assert_eq!(engine.last_end().unwrap()["closeout"]["control_safe"], true);

        let session_id = engine.session_id().expect("session id");
        let fit_path = owner_activity_results_dir(&tmp.path, "guest")
            .unwrap()
            .join(format!("{session_id}.fit"));
        assert!(Path::new(&fit_path).is_file(), "expected FIT output file");
        let fit_bytes = std::fs::read(&fit_path).expect("read FIT bytes");
        let records = assert_fit_has_no_gps_coordinates(&fit_bytes);
        assert!(records >= 10, "expected >=10 FIT records, got {records}");
    }

    #[test]
    fn engine_open_scene_short_climb_and_hairpins_emit_positionless_fit_and_safe_closeout() {
        run_positionless_open_scene_ride(
            "content/demo/scene/short-climb/scene.json",
            "csp-synth-short-climb",
        );
        run_positionless_open_scene_ride(
            "content/demo/scene/hairpins/scene.json",
            "csp-synth-alpine-hairpins",
        );
    }

    #[test]
    fn engine_synthetic_workout_erg_control_failure_triggers_safe_closeout() {
        let tmp = TempDir::new("erg-fail-safe");
        let t0 = engine_time(2000.0);
        let mut engine = CycleKitCoreEngine::with_options(
            RuntimeConfig::default(),
            EngineOptions {
                user_data_dir: Some(tmp.path.clone()),
                training_state_path: Some(tmp.path.join("training-state.json")),
                fixture_dir: None,
                initial_time: Some(t0),
            },
        );
        let mut cfg = FakeAdapterConfig {
            auto_emit_telemetry: false,
            ..FakeAdapterConfig::default()
        };
        cfg.failures
            .insert("erg".to_string(), "simulated_ble_write_failure".to_string());
        engine.attach_fake_transport(FakeTransport::new(cfg));
        engine
            .connect_device(DeviceKind::Trainer, "synth-trainer", t0)
            .unwrap();

        let setup = ActivitySetup::new("synth-safety-check", 200, 100, ControlMode::Erg).unwrap();
        let workout = Workout {
            id: "synth-safety-check".to_string(),
            name: "合成安全测试课程".to_string(),
            global_mode_preset: ControlMode::Erg,
            steps: vec![Step::steady_watts("s1", 60.0, 130)],
            diagnostic: false,
            revision: 1,
            content_hash: "sha256:synthetic-safety-test".to_string(),
        };

        engine
            .create_activity(workout, Some(setup), "guest", t0)
            .unwrap();
        engine
            .observe_telemetry(TelemetryMetric::Power, 140.0, "trainer", Some(1), t0)
            .unwrap();
        engine
            .observe_telemetry(TelemetryMetric::Cadence, 85.0, "trainer", Some(1), t0)
            .unwrap();

        // Start triggers ERG failure -> engine remains safely bounded and end_activity releases cleanly
        let _start_res = engine.start_activity(None, t0, None);
        let t_end = engine_time(2005.0);
        engine
            .end_activity("safety_abort", Some("req-safe-abort"), t_end)
            .unwrap();
        assert_eq!(engine.activity().unwrap().state, ActivityState::Ended);
        assert_eq!(engine.last_end().unwrap()["closeout"]["control_safe"], true);
    }

    #[test]
    fn removing_optional_hairpins_still_stages_parses_and_rides_short_climb_end_to_end() {
        let Some(python) = find_python312() else {
            return;
        };
        let root = repo_root();
        let tmp = TempDir::new("without-hairpins");
        let demo_copy = tmp.path.join("demo-root");
        let staged_out = tmp.path.join("staged-out");

        // Copy content/demo into isolated temp dir and physically remove optional scene/hairpins
        fn copy_dir_all(src: &Path, dst: &Path) {
            std::fs::create_dir_all(dst).expect("mkdir");
            for entry in std::fs::read_dir(src).expect("readdir") {
                let entry = entry.expect("entry");
                let ty = entry.file_type().expect("file_type");
                let dst_path = dst.join(entry.file_name());
                if ty.is_dir() {
                    copy_dir_all(&entry.path(), &dst_path);
                } else {
                    std::fs::copy(entry.path(), dst_path).expect("copy");
                }
            }
        }
        copy_dir_all(&root.join("content/demo"), &demo_copy);
        std::fs::remove_dir_all(demo_copy.join("scene/hairpins")).expect("remove optional hairpins");
        assert!(!demo_copy.join("scene/hairpins").exists());

        let status = Command::new(python)
            .arg(root.join("scripts/prepare_demo_packs.py"))
            .arg("--out")
            .arg(&staged_out)
            .arg("--root")
            .arg(&demo_copy)
            .status()
            .expect("run prepare_demo_packs.py without hairpins");
        assert!(status.success(), "prepare_demo_packs.py must succeed without optional hairpins");

        let index: Value = serde_json::from_str(
            &std::fs::read_to_string(staged_out.join("index.json")).expect("read index.json"),
        )
        .expect("parse index.json");
        assert_eq!(index["packs"].as_array().unwrap().len(), 4);
        assert!(!staged_out.join("segments/csp-synth-alpine-hairpins.json").exists());
        assert!(staged_out.join("segments/csp-synth-short-climb.json").is_file());

        // 1. Parse staged v2 short-climb segment & verify positionless JCS hash
        let v2_raw = std::fs::read_to_string(staged_out.join("segments/csp-synth-short-climb.json"))
            .expect("read v2 short-climb");
        let v2_val: Value = serde_json::from_str(&v2_raw).expect("parse v2 short-climb");
        let v2_route = SegmentRoute::from_json_value(&v2_val).expect("validate v2 short-climb");
        assert!(v2_route.is_positionless_synthetic());
        assert_eq!(
            v2_route.content_hash.as_deref(),
            Some("sha256:1d31a3f392f01a2896f42ba748a49c2a5c44e7222771ee36f9d40728bb4f9912")
        );

        // 2. Run full CycleKitCoreEngine ride on staged v2 short-climb and verify positionless FIT
        let ride_dir = tmp.path.join("ride-data");
        std::fs::create_dir_all(&ride_dir).unwrap();
        let t0 = engine_time(3000.0);
        let mut engine = CycleKitCoreEngine::with_options(
            RuntimeConfig::default(),
            EngineOptions {
                user_data_dir: Some(ride_dir.clone()),
                training_state_path: Some(ride_dir.join("training-state.json")),
                fixture_dir: None,
                initial_time: Some(t0),
            },
        );
        engine.attach_fake_transport(FakeTransport::new(FakeAdapterConfig {
            auto_emit_telemetry: false,
            ..FakeAdapterConfig::default()
        }));
        engine
            .connect_device(DeviceKind::Trainer, "synth-trainer", t0)
            .unwrap();
        let mut setup = SegmentSetup::new("csp-synth-short-climb");
        setup.warmup_enabled = false;
        engine
            .create_segment_activity(&v2_val, setup, "guest", None, t0)
            .expect("create v2 short-climb activity");
        engine
            .observe_telemetry(TelemetryMetric::Power, 220.0, "trainer", Some(1), t0)
            .unwrap();
        engine
            .observe_telemetry(TelemetryMetric::Cadence, 85.0, "trainer", Some(1), t0)
            .unwrap();
        engine.start_activity(None, t0, None).unwrap();
        for sec in 1..=8 {
            let t = engine_time(3000.0 + sec as f64);
            engine
                .observe_telemetry(TelemetryMetric::Power, 225.0, "trainer", Some(1), t)
                .unwrap();
            engine
                .observe_telemetry(TelemetryMetric::Cadence, 86.0, "trainer", Some(1), t)
                .unwrap();
            engine.step_kinematics_and_fit(t);
        }
        engine
            .end_activity("completed_short_climb_only", Some("req-short-only"), engine_time(3010.0))
            .unwrap();
        assert_eq!(engine.last_end().unwrap()["closeout"]["control_safe"], true);

        let fit_path = owner_activity_results_dir(&ride_dir, "guest")
            .unwrap()
            .join(format!("{}.fit", engine.session_id().unwrap()));
        let records = assert_fit_has_no_gps_coordinates(&std::fs::read(&fit_path).unwrap());
        assert!(records >= 6);
    }
}
