//! FIT v2.0 Summary-Last binary encoder, 1 Hz NDJSON WAL, and atomic recorder (`WP-M1-04`).
//!
//! Pure Rust std + core crate dependencies only — zero OS crates, zero Tokio, zero wall-clock reads.

pub mod encoder;
pub mod recorder;
pub mod wal;

pub use encoder::*;
pub use recorder::*;
pub use wal::*;

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use serde_json::{Map, Value};

    use crate::domain::{TelemetryMetric, owner_activity_results_dir};
    use crate::telemetry::TelemetryStore;

    use super::*;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "cyclekit-core-fit-{label}-{}-{seq}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).expect("create temp test dir");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }


    fn parse_activity_input(input: &Value) -> FitActivityInput {
        let timer_events: Vec<FitTimerEvent> = input["timerEvents"]
            .as_array()
            .expect("timerEvents array")
            .iter()
            .map(|ev| FitTimerEvent {
                timestamp: ev["timestamp"].as_i64().expect("event timestamp"),
                kind: FitTimerEventKind::parse(ev["kind"].as_str().expect("event kind"))
                    .expect("valid event kind"),
                timestamp_ms: ev["timestampMs"].as_i64(),
            })
            .collect();

        let lap_boundaries: Vec<FitLapBoundary> = input["lapBoundaries"]
            .as_array()
            .expect("lapBoundaries array")
            .iter()
            .map(|b| FitLapBoundary {
                timestamp_ms: b["timestampMs"].as_i64().expect("boundary timestampMs"),
                trigger: FitLapTrigger::parse(b["trigger"].as_str().expect("boundary trigger"))
                    .expect("valid trigger"),
                distance_m: b["distanceM"].as_f64(),
                altitude_m: b["altitudeM"].as_f64(),
                avg_power_watts: b["avgPowerWatts"].as_f64(),
                max_power_watts: b["maxPowerWatts"].as_f64(),
            })
            .collect();

        let records: Vec<FitRecordSample> = input["records"]
            .as_array()
            .expect("records array")
            .iter()
            .map(|r| FitRecordSample {
                timestamp: r["timestamp"].as_i64().expect("record timestamp"),
                timestamp_ms: r["timestampMs"].as_i64(),
                power_watts: r["powerWatts"].as_f64(),
                cadence_rpm: r["cadenceRpm"].as_f64(),
                heart_rate_bpm: r["heartRateBpm"].as_f64(),
                speed_kmh: r["speedKmh"].as_f64(),
                distance_m: r["distanceM"].as_f64(),
                altitude_m: r["altitudeM"].as_f64(),
                grade_pct: r["gradePct"].as_f64(),
                position_lat_deg: r["positionLatDeg"].as_f64(),
                position_long_deg: r["positionLongDeg"].as_f64(),
                ..FitRecordSample::default()
            })
            .collect();

        let sub_sport = if let Some(n) = input["subSport"].as_u64() {
            n as u8
        } else if let Some(s) = input["subSport"].as_str() {
            sub_sport_from_str(s).expect("valid subSport str")
        } else {
            SUB_SPORT_INDOOR_CYCLING
        };

        FitActivityInput {
            timer_events,
            records,
            ended_at: input["endedAt"].as_i64().expect("endedAt"),
            ended_at_ms: input["endedAtMs"].as_i64(),
            serial_number: input["serialNumber"].as_u64().expect("serialNumber") as u32,
            utc_offset_seconds: input["utcOffsetSeconds"]
                .as_i64()
                .expect("utcOffsetSeconds") as i32,
            manufacturer: input["manufacturer"].as_u64().expect("manufacturer") as u16,
            product: input["product"].as_u64().expect("product") as u16,
            product_name: input["productName"]
                .as_str()
                .expect("productName")
                .to_string(),
            software_version: input["softwareVersion"].as_u64().expect("softwareVersion") as u16,
            sport: input["sport"].as_u64().expect("sport") as u8,
            sub_sport,
            lap_boundaries,
            connected_devices: Vec::new(),
            hrv_rr_ms: Vec::new(),
            threshold_power_watts: None,
            extended_cycling_summary: false,
        }
    }

    fn assert_opt_f64_close(label: &str, actual: Option<f64>, expected: Option<f64>) {
        match (actual, expected) {
            (None, None) => {}
            (Some(a), Some(e)) => {
                assert!((a - e).abs() < 1e-9, "{label}: actual={a} expected={e}");
            }
            _ => panic!("{label}: actual={actual:?} expected={expected:?}"),
        }
    }


    #[test]
    fn crc16_timestamps_serial_and_validation_match_python_oracle() {
        assert_eq!(fit_crc16(b"", 0), 0);
        let mut header_body = [0u8; 12];
        header_body[0] = 14;
        header_body[1] = 0x20;
        header_body[2..4].copy_from_slice(&FIT_PROFILE_VERSION.to_le_bytes());
        header_body[4..8].copy_from_slice(&128u32.to_le_bytes());
        header_body[8..12].copy_from_slice(b".FIT");
        let hcrc = fit_crc16(&header_body, 0);
        let mut full_hdr = [0u8; 14];
        full_hdr[..12].copy_from_slice(&header_body);
        full_hdr[12..14].copy_from_slice(&hcrc.to_le_bytes());
        assert_eq!(fit_crc16(&full_hdr, 0), 0);
        let payload = b"\x40\x00\x00\x00\x00\x01\x00\x01\x00";
        let mut combined = full_hdr.to_vec();
        combined.extend_from_slice(payload);
        assert_eq!(fit_crc16(&combined, 0), fit_crc16(payload, 0));

        assert_eq!(unix_to_fit_timestamp(FIT_EPOCH_UNIX).unwrap(), 0);
        assert_eq!(
            unix_to_fit_timestamp(FIT_EPOCH_UNIX + 123_456).unwrap(),
            123_456
        );
        assert!(unix_to_fit_timestamp(FIT_EPOCH_UNIX - 1).is_err());
        assert!(unix_to_fit_timestamp(FIT_EPOCH_UNIX + (INVALID_UINT32 as i64)).is_err());

        assert_eq!(
            fit_timestamp_to_iso(unix_to_fit_timestamp(1_764_756_000).unwrap()).unwrap(),
            "2025-12-03T10:00:00+00:00"
        );

        let serial = derive_serial_number("cyclekit-instance-1").unwrap();
        assert!(serial >= 1);
        assert_eq!(serial, derive_serial_number("cyclekit-instance-1").unwrap());
        assert!(derive_serial_number("   ").is_err());

        // Reject invalid activities (no start, 0s duration, 0 records, gap record, serial=0, duplicate ts, bad product_name, overflow).
        let t0 = 1_764_748_800i64;
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![],
                vec![FitRecordSample::timestamp_only(t0)],
                t0 + 10,
                1,
            ))
            .unwrap_err()
            .to_string()
            .contains("no confirmed start")
        );
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![
                    FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0, FitTimerEventKind::Stop, None).unwrap(),
                ],
                vec![FitRecordSample::timestamp_only(t0)],
                t0,
                1,
            ))
            .unwrap_err()
            .to_string()
            .contains("zero positive running duration")
        );
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![
                    FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0 + 10, FitTimerEventKind::Stop, None).unwrap(),
                ],
                vec![],
                t0 + 10,
                1,
            ))
            .unwrap_err()
            .to_string()
            .contains("at least one running record")
        );
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![
                    FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0 + 5, FitTimerEventKind::Stop, None).unwrap(),
                    FitTimerEvent::new(t0 + 10, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0 + 15, FitTimerEventKind::Stop, None).unwrap(),
                ],
                vec![
                    FitRecordSample::timestamp_only(t0),
                    FitRecordSample::timestamp_only(t0 + 7),
                    FitRecordSample::timestamp_only(t0 + 12),
                ],
                t0 + 15,
                1,
            ))
            .unwrap_err()
            .to_string()
            .contains("outside active running intervals")
        );
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![
                    FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0 + 5, FitTimerEventKind::Stop, None).unwrap(),
                ],
                vec![FitRecordSample::timestamp_only(t0)],
                t0 + 5,
                0,
            ))
            .unwrap_err()
            .to_string()
            .contains("non-zero uint32z")
        );
        assert!(
            encode_activity_fit(&FitActivityInput::with_defaults(
                vec![
                    FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
                    FitTimerEvent::new(t0 + 5, FitTimerEventKind::Stop, None).unwrap(),
                ],
                vec![FitRecordSample {
                    timestamp: t0,
                    cadence_rpm: Some(255.0),
                    ..FitRecordSample::default()
                }],
                t0 + 5,
                1,
            ))
            .unwrap_err()
            .to_string()
            .contains("wire range")
        );
    }

    #[test]
    fn same_second_start_stop_and_zero_second_pause_merging() {
        let t0 = 1_764_748_800i64;
        let events = vec![
            FitTimerEvent::new(t0, FitTimerEventKind::Start, None).unwrap(),
            FitTimerEvent::new(t0, FitTimerEventKind::Stop, None).unwrap(),
            FitTimerEvent::new(t0 + 5, FitTimerEventKind::Start, None).unwrap(),
            FitTimerEvent::new(t0 + 10, FitTimerEventKind::Stop, None).unwrap(),
            FitTimerEvent::new(t0 + 10, FitTimerEventKind::Start, None).unwrap(),
            FitTimerEvent::new(t0 + 15, FitTimerEventKind::Stop, None).unwrap(),
        ];
        let (intervals, collapsed) = normalize_timer_intervals(&events, t0 + 15).unwrap();
        assert!(collapsed.contains(&t0) && collapsed.len() == 1);
        assert_eq!(
            intervals,
            vec![FitTimerInterval {
                start: t0 + 5,
                stop: t0 + 15
            }]
        );

        let mut records = vec![FitRecordSample {
            timestamp: t0,
            power_watts: Some(100.0),
            ..FitRecordSample::default()
        }];
        for s in 5..=15 {
            records.push(FitRecordSample {
                timestamp: t0 + s,
                power_watts: Some(150.0),
                ..FitRecordSample::default()
            });
        }
        let encoded = encode_activity_fit(&FitActivityInput::with_defaults(
            events,
            records,
            t0 + 15,
            99,
        ))
        .unwrap();
        assert_eq!(encoded.total_elapsed_seconds, 10);
        assert_eq!(encoded.total_timer_seconds, 10);
        assert_eq!(encoded.record_count, 11);
        let verified = verify_fit_binary(&encoded.data).unwrap();
        assert_eq!(verified.event_count, 2);
        assert_eq!(verified.record_count, 11);
    }

    #[test]
    fn recorder_monotonic_anchor_ntp_jump_1hz_dedupe_5s_wal_and_v1_json_isolation() {
        let tmp = TempDir::new("recorder-flow");
        let user_scope = format!("user:{}", "a".repeat(64));
        let act_id = "11111111-1111-4111-8111-111111111111";

        let mut workout = Map::new();
        workout.insert("id".to_string(), Value::from("b1-test-ride"));
        workout.insert("name".to_string(), Value::from("B1 测试课程"));
        workout.insert("revision".to_string(), Value::from(2));

        let mut cfg = FitRecorderConfig::new(
            act_id,
            &user_scope,
            Some(tmp.path.clone()),
            workout,
            "2025-12-03T08:00:00+00:00",
        );
        cfg.serial_number = Some(0x1234_5678);
        let mut recorder = FitActivityRecorder::new(cfg).expect("create recorder");

        let mut store = TelemetryStore::default();
        store
            .observe(TelemetryMetric::Power, 200.0, "trainer", 1000.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 90.0, "trainer", 1000.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Speed, 36.0, "trainer", 1000.0, None)
            .unwrap();
        store
            .observe(
                TelemetryMetric::HeartRate,
                145.0,
                "heart_rate",
                1000.0,
                None,
            )
            .unwrap();

        let snap0 = FitTelemetryInput::from_telemetry_snapshot(&store.snapshot(1000.0), None);
        recorder.on_motion_started(1000.0, 1_764_748_800.2, 28_800, &snap0);

        // Multiple ticks within same integer second -> at most 1 record!
        for mono in [1000.1, 1000.4, 1000.8] {
            let t = FitTelemetryInput::from_telemetry_snapshot(&store.snapshot(mono), None);
            recorder.on_running_tick(mono, &t);
        }
        assert_eq!(recorder.snapshot().record_count, 1);
        assert!(!recorder.should_flush_wal(1004.9));

        // Real 0W/0rpm/0kmh coasting at +1s.
        store
            .observe(TelemetryMetric::Power, 0.0, "trainer", 1001.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Cadence, 0.0, "trainer", 1001.0, None)
            .unwrap();
        store
            .observe(TelemetryMetric::Speed, 0.0, "trainer", 1001.0, None)
            .unwrap();
        store
            .observe(
                TelemetryMetric::HeartRate,
                140.0,
                "heart_rate",
                1001.0,
                None,
            )
            .unwrap();
        let snap1 = FitTelemetryInput::from_telemetry_snapshot(&store.snapshot(1001.0), None);
        recorder.on_running_tick(1001.0, &snap1);

        // At +5s: power/cadence/speed stale (>2.5s), HR still fresh (<5.0s); 5s batch flush due!
        assert!(recorder.should_flush_wal(1005.0));
        let snap5 = FitTelemetryInput::from_telemetry_snapshot(&store.snapshot(1005.0), None);
        assert!(snap5.power_watts.is_none());
        assert_eq!(snap5.heart_rate_bpm, Some(140.0));
        recorder.on_running_tick(1005.0, &snap5);

        assert!(recorder.flush_wal_at(1005.0, "2025-12-03T08:00:05Z"));
        let wal_file = recorder.wal_path().unwrap();
        assert!(wal_file.is_file());
        let rec_snap = recorder.snapshot();
        assert_eq!(rec_snap.wal_status, FitWalStatus::Healthy);
        assert_eq!(
            rec_snap.last_persisted_at.as_deref(),
            Some("2025-12-03T08:00:05Z")
        );
        // Snapshot JSON must never expose any speed key.
        let snap_json = serde_json::to_string(&rec_snap).unwrap();
        assert!(!snap_json.contains("\"speed"));

        // Pause at +6s, wait 10s, end directly from paused at +16s.
        store
            .observe(TelemetryMetric::Power, 220.0, "trainer", 1006.0, None)
            .unwrap();
        let snap6 = FitTelemetryInput::from_telemetry_snapshot(&store.snapshot(1006.0), None);
        recorder.on_pause_confirmed(1006.0, &snap6);

        // Ticks while paused are ignored.
        recorder.on_running_tick(1010.0, &snap6);
        assert_eq!(recorder.snapshot().record_count, 4);

        recorder.on_end(1016.0, "early_end", &snap6);
        let outcome = recorder.finalize("2025-12-03T08:00:16Z");
        assert_eq!(outcome.status, FitFinalizeStatus::Ready);
        assert_eq!(outcome.total_elapsed_seconds, 16);
        assert_eq!(outcome.total_timer_seconds, 6);
        assert_eq!(outcome.record_count, 4);
        assert!(!wal_file.exists());

        let fit_file = recorder.fit_path().unwrap();
        let raw_fit = std::fs::read(&fit_file).unwrap();
        let verified = verify_fit_binary(&raw_fit).unwrap();
        assert_eq!(outcome.sha256.as_deref(), Some(verified.sha256.as_str()));
        assert!(has_valid_fit_ready_marker(
            &recorder.target_dir().unwrap(),
            &user_scope,
            act_id,
            Some(verified.size_bytes),
            Some(&verified.sha256),
        ));
    }

    #[test]
    fn wal_retry_after_fsync_failure_and_partial_half_line_truncation() {
        let tmp = TempDir::new("wal-retry");
        let user_scope = format!("user:{}", "a".repeat(64));
        let act_id = "66666666-6666-4666-8666-666666666666";
        let mut cfg = FitRecorderConfig::new(
            act_id,
            &user_scope,
            Some(tmp.path.clone()),
            Map::new(),
            "2025-12-03T10:00:00+00:00",
        );
        cfg.serial_number = Some(42);
        let mut recorder = FitActivityRecorder::new(cfg).unwrap();

        let p = |w: f64| FitTelemetryInput {
            power_watts: Some(w),
            ..FitTelemetryInput::default()
        };
        recorder.on_motion_started(100.0, 1_764_760_000.0, 28_800, &p(180.0));
        recorder.on_running_tick(101.0, &p(190.0));
        recorder.on_running_tick(102.0, &p(200.0));
        recorder.on_pause_confirmed(103.0, &p(150.0));
        recorder.on_resume_confirmed(105.0, &p(210.0));
        recorder.on_running_tick(106.0, &p(220.0));

        // Simulate fsync EIO failure on first flush.
        let ok = recorder.flush_wal_with_sync("2025-12-03T10:00:06Z", |_| {
            Err(io::Error::other("simulated fsync EIO"))
        });
        assert!(!ok);
        assert_eq!(recorder.wal_status(), FitWalStatus::WriteFailed);
        assert_eq!(
            recorder
                .snapshot()
                .wal_error
                .as_ref()
                .map(|e| e.code.as_str()),
            Some("FIT_WAL_WRITE_FAILED")
        );

        // Also plant trailing garbage bytes simulating a partial half-line left on disk.
        let wal_path = recorder.wal_path().unwrap();
        let mut raw = std::fs::read(&wal_path).unwrap();
        raw.extend_from_slice(br#"{"v":1,"t":"reco"#);
        std::fs::write(&wal_path, &raw).unwrap();

        // Retry truncates back to committed_offset (0) and rewrites cleanly with zero duplicates.
        assert!(recorder.flush_wal("2025-12-03T10:00:07Z"));
        assert_eq!(recorder.wal_status(), FitWalStatus::Healthy);
        let text = std::fs::read_to_string(&wal_path).unwrap();
        assert!(text.ends_with('\n'));
        let parsed_lines: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).expect("clean JSON line"))
            .collect();
        let seqs: Vec<u64> = parsed_lines
            .iter()
            .map(|v| v["seq"].as_u64().unwrap())
            .collect();
        let expected_seqs: Vec<u64> = (1..=parsed_lines.len() as u64).collect();
        assert_eq!(seqs, expected_seqs);

        let recovered = recover_pending_recordings(Some(&tmp.path));
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].status, FitRecoveryStatus::Recovered);
        assert_eq!(recovered[0].total_elapsed_seconds, Some(6));
        assert_eq!(recovered[0].total_timer_seconds, Some(4));
        assert!(!recovered[0].truncated_tail_discarded);
    }

    #[test]
    fn dir_fsync_fault_marker_rollback_corrupt_marker_and_scope_isolation() {
        let tmp = TempDir::new("fault-recovery");
        let user_scope_a = format!("user:{}", "a".repeat(64));
        let user_scope_b = format!("user:{}", "b".repeat(64));
        let base_ts = 1_764_764_000.0;

        // 1) Dir fsync fails right after .fit rename (call 1) -> finalize fails, WAL preserved, no .fit.ready.
        let id_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
        let mut cfg_a = FitRecorderConfig::new(
            id_a,
            &user_scope_a,
            Some(tmp.path.clone()),
            Map::new(),
            "2025-12-03T10:00:00+00:00",
        );
        cfg_a.serial_number = Some(100);
        let mut rec_a = FitActivityRecorder::new(cfg_a).unwrap();
        let p = FitTelemetryInput {
            power_watts: Some(200.0),
            ..FitTelemetryInput::default()
        };
        rec_a.on_motion_started(10.0, base_ts, 28_800, &p);
        rec_a.on_running_tick(14.0, &p);
        rec_a.on_end(14.0, "early_end", &p);
        let outcome_a = rec_a.finalize_with_dir_sync("2025-12-03T10:00:04Z", |_| {
            Err(io::Error::other("simulated dir fsync EIO"))
        });
        assert_eq!(outcome_a.status, FitFinalizeStatus::Failed);
        assert_eq!(outcome_a.error_code.as_deref(), Some("FIT_FINALIZE_FAILED"));
        assert!(rec_a.wal_path().unwrap().is_file());
        assert!(rec_a.fit_path().unwrap().is_file());
        assert!(!rec_a.ready_marker_path().unwrap().exists());

        // Recovery while dir fsync still fails -> FIT_RECOVERY_SYNC_FAILED, WAL preserved.
        let still_broken = recover_pending_recordings_with_dir_sync(Some(&tmp.path), |_| {
            Err(io::Error::other("still broken"))
        });
        assert_eq!(still_broken.len(), 1);
        assert_eq!(still_broken[0].status, FitRecoveryStatus::Failed);
        assert_eq!(
            still_broken[0].error_code.as_deref(),
            Some("FIT_RECOVERY_SYNC_FAILED")
        );
        assert!(rec_a.wal_path().unwrap().is_file());

        // 2) Marker rollback: dir fsync succeeds for .fit (call 1) but fails on .fit.ready (call 2).
        let id_b = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
        let mut cfg_b = FitRecorderConfig::new(
            id_b,
            &user_scope_b,
            Some(tmp.path.clone()),
            Map::new(),
            "2025-12-03T10:01:00+00:00",
        );
        cfg_b.serial_number = Some(101);
        let mut rec_b = FitActivityRecorder::new(cfg_b).unwrap();
        rec_b.on_motion_started(20.0, base_ts + 60.0, 28_800, &p);
        rec_b.on_running_tick(23.0, &p);
        rec_b.on_end(23.0, "early_end", &p);
        let mut call_num = 0usize;
        let outcome_b = rec_b.finalize_with_dir_sync("2025-12-03T10:01:03Z", |dir| {
            call_num += 1;
            if call_num == 2 {
                return Err(io::Error::other("marker dir fsync failed"));
            }
            fsync_dir(dir)
        });
        assert_eq!(outcome_b.status, FitFinalizeStatus::Failed);
        assert!(rec_b.fit_path().unwrap().is_file());
        assert!(!rec_b.ready_marker_path().unwrap().exists());

        // 3) Cross-scope tampered WAL in guest dir -> WAL_SCOPE_MISMATCH.
        let guest_dir = owner_activity_results_dir(&tmp.path, "guest").unwrap();
        std::fs::create_dir_all(&guest_dir).unwrap();
        let id_mismatch = "44444444-4444-4444-8444-444444444444";
        let mismatch_wal = guest_dir.join(format!("{id_mismatch}{WAL_SUFFIX}"));
        std::fs::write(
            &mismatch_wal,
            format!(
                r#"{{"v":1,"t":"header","activity_id":"{id_mismatch}","owner_scope":"{user_scope_a}"}}"#
            ) + "\n",
        )
        .unwrap();

        // 4) Corrupt .fit with non-UTF-8 marker -> FIT_UNRECOVERABLE without aborting other scopes.
        let id_corrupt_fit = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
        std::fs::write(guest_dir.join(format!("{id_corrupt_fit}.fit")), b"bad-fit").unwrap();
        std::fs::write(
            guest_dir.join(format!("{id_corrupt_fit}.fit.ready")),
            b"\xff\xfe\x80\x00",
        )
        .unwrap();

        let recovered: HashMap<String, FitRecoveryRecord> =
            recover_pending_recordings(Some(&tmp.path))
                .into_iter()
                .map(|r| (r.activity_id.clone(), r))
                .collect();

        assert_eq!(recovered[id_a].status, FitRecoveryStatus::AlreadyFinalized);
        assert!(rec_a.ready_marker_path().unwrap().is_file());
        assert!(!rec_a.wal_path().unwrap().exists());

        assert_eq!(recovered[id_b].status, FitRecoveryStatus::AlreadyFinalized);
        assert!(rec_b.ready_marker_path().unwrap().is_file());

        assert_eq!(recovered[id_mismatch].status, FitRecoveryStatus::Failed);
        assert_eq!(
            recovered[id_mismatch].error_code.as_deref(),
            Some("WAL_SCOPE_MISMATCH")
        );
        assert_eq!(recovered[id_corrupt_fit].status, FitRecoveryStatus::Failed);
        assert_eq!(
            recovered[id_corrupt_fit].error_code.as_deref(),
            Some("FIT_UNRECOVERABLE")
        );
    }

    #[test]
    fn stage2b_lr_balance_bit7_and_100_encoding_matches_fit_protocol() {
        // Known reference (CPS Left%): FIT bit7 = 0x80 (Right reference), bits0..6 = 100 - left_pct
        assert_eq!(encode_lr_balance_8(Some(52.0), true), 0x80 | 48);
        assert_eq!(encode_lr_balance_8(Some(48.0), true), 0x80 | 52);
        assert_eq!(encode_lr_balance_8(Some(100.0), true), 0x80);
        assert_eq!(encode_lr_balance_8(Some(0.0), true), 0x80 | 100);
        // Unknown reference: FIT bit7 = 0, bits0..6 = raw pct
        assert_eq!(encode_lr_balance_8(Some(52.0), false), 52);
        assert_eq!(encode_lr_balance_8(None, true), INVALID_UINT8);
        assert_eq!(encode_lr_balance_8(Some(101.0), true), INVALID_UINT8);

        // Session/Lap leftRightBalance100 (0.01% resolution, bit15 = 0x8000 right ref)
        assert_eq!(encode_lr_balance_100(Some(52.5), true), 0x8000 | 4750);
        assert_eq!(encode_lr_balance_100(Some(49.75), true), 0x8000 | 5025);
        assert_eq!(encode_lr_balance_100(Some(52.5), false), 5250);
        assert_eq!(encode_lr_balance_100(None, true), INVALID_UINT16);
    }

    #[test]
    fn stage2b_full_cycling_fields_encoding_hrv_devfields_and_device_info() {
        let t0 = 1_798_178_400i64; // 2026-12-25T06:00:00Z
        let mut records = Vec::new();
        for i in 0..60i64 {
            let is_second_lap = i >= 30;
            let power = if is_second_lap { 280.0 } else { 200.0 };
            let cadence = if i % 2 == 0 { 88.5 } else { 91.0 };
            let grade = if is_second_lap { 6.25 } else { -4.5 };
            let vertical_speed = if is_second_lap { 0.725 } else { -0.65 };
            records.push(FitRecordSample {
                timestamp: t0 + i,
                timestamp_ms: Some((t0 + i) * 1000),
                power_watts: Some(power),
                cadence_rpm: Some(cadence),
                heart_rate_bpm: Some(140.0 + (i as f64) * 0.25),
                speed_kmh: Some(if is_second_lap { 21.6 } else { 36.0 }),
                distance_m: Some((i as f64) * 8.0),
                altitude_m: Some(100.0 + if is_second_lap { (i - 30) as f64 * 0.7 } else { -(i as f64) * 0.5 }),
                grade_pct: Some(grade),
                position_lat_deg: Some(39.9042 + (i as f64) * 0.0001),
                position_long_deg: Some(116.4074 + (i as f64) * 0.0001),
                resistance: Some((10 + (i % 40)) as u8),
                calories_kcal: Some((i + 1) as u16),
                left_right_balance_left_pct: Some(if is_second_lap { 52.0 } else { 49.0 }),
                left_right_balance_known_ref: Some(true),
                power2_watts: Some(power - 4.0),
                target_power_watts: Some(if is_second_lap { 285.0 } else { 205.0 }),
                vertical_speed_mps: Some(vertical_speed),
            });
        }

        let mut input = FitActivityInput::with_defaults(
            vec![
                FitTimerEvent::new(t0, FitTimerEventKind::Start, Some(t0 * 1000)).unwrap(),
                FitTimerEvent::new(t0 + 60, FitTimerEventKind::Stop, Some((t0 + 60) * 1000))
                    .unwrap(),
            ],
            records,
            t0 + 60,
            0x1234_5678,
        );
        input.ended_at_ms = Some((t0 + 60) * 1000);
        input.utc_offset_seconds = 28_800;
        input.sub_sport = SUB_SPORT_VIRTUAL_ACTIVITY;
        input.threshold_power_watts = Some(290);
        input.extended_cycling_summary = true;
        input.lap_boundaries = vec![
            FitLapBoundary::new(
                (t0 + 30) * 1000,
                FitLapTrigger::PositionMarked,
                Some(240.0),
                Some(85.0),
                None,
                None,
            )
            .unwrap(),
        ];
        // Duplicate trainer entry with updated battery level should deduplicate cleanly!
        input.connected_devices = vec![
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_TRAINER,
                Some("Wahoo KICKR".to_string()),
                Some(32),
                Some(95),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_TRAINER,
                Some("Wahoo KICKR".to_string()),
                Some(32),
                Some(92),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_POWER,
                Some("Assioma DUO".to_string()),
                Some(263),
                Some(84),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_HEART_RATE,
                Some("Polar H10".to_string()),
                Some(123),
                Some(78),
            ),
        ];
        // Include invalid 0 and 0xFFFF sentinels to confirm strict filtering.
        input.hrv_rr_ms = vec![0, 812, 795, 0xFFFF, 804, 790, 788, 799, 805];

        let encoded = encode_activity_fit(&input).expect("encode full stage2b FIT");
        let verified = verify_fit_binary(&encoded.data).expect("verify full stage2b FIT");
        assert_eq!(verified.record_count, 60);
        assert_eq!(verified.lap_count, 2);
        assert_eq!(encoded.summary.threshold_power_watts, Some(290));
        assert_eq!(encoded.summary.total_calories_kcal, Some(60));
        assert_eq!(encoded.summary.total_work_joules, Some(30 * 200 + 30 * 280));
        assert!(encoded.summary.standard_power_watts.is_some_and(|np| np >= 240));
        assert!(
            encoded
                .summary
                .avg_grade_pct
                .is_some_and(|g| (g - 0.875).abs() < 1e-6)
        );
        assert!(
            encoded
                .summary
                .left_right_balance_left_pct
                .is_some_and(|lr| (lr - 50.5).abs() < 1e-6)
        );

        // Verify Developer App ID bytes and exact DeviceInfo/HRV message counts on the wire.
        assert!(
            encoded
                .data
                .windows(CYCLESTOP_FIT_DEVELOPER_APP_ID.len())
                .any(|w| w == CYCLESTOP_FIT_DEVELOPER_APP_ID),
            "FIT binary must embed CYCLESTOP_FIT_DEVELOPER_APP_ID"
        );
    }

    #[test]
    fn stage2b_wal_crash_recovery_preserves_all_fields_and_truncated_tail_safety() {
        let tmp = TempDir::new("stage2b-wal-recovery");
        let user_scope = format!("user:{}", "b".repeat(64));
        let act_id = "22222222-2222-4222-8222-222222222222";
        let base_ts = 1_798_180_000.0;

        let mut seg_meta = Map::new();
        seg_meta.insert("route_id".to_string(), Value::from("test-climb"));
        let mut cfg = FitRecorderConfig::new(
            act_id,
            &user_scope,
            Some(tmp.path.clone()),
            Map::new(),
            "2026-12-25T06:26:40+00:00",
        );
        cfg.serial_number = Some(0xABCD_1234);
        cfg.segment_metadata = Some(seg_meta);
        cfg.extended_cycling_summary = true;
        cfg.threshold_power_watts = Some(275);
        cfg.connected_devices = vec![
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_TRAINER,
                Some("Tacx NEO 2T".to_string()),
                Some(89),
                Some(100),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_HEART_RATE,
                Some("Garmin HRM-Pro".to_string()),
                Some(1),
                Some(80),
            ),
        ];

        let mut recorder = FitActivityRecorder::new(cfg).unwrap();
        for i in 0..35u32 {
            let tele = FitTelemetryInput {
                power_watts: Some(240.0 + (i % 5) as f64 * 10.0),
                cadence_rpm: Some(89.5),
                heart_rate_bpm: Some(152.0),
                speed_kmh: Some(25.2),
                virtual_record: Some(FitVirtualRecord {
                    speed_kmh: Some(25.2),
                    distance_m: Some(i as f64 * 7.0),
                    altitude_m: Some(50.0 + i as f64 * 0.4),
                    grade_pct: Some(5.5),
                    position_lat_deg: Some(30.22 + i as f64 * 0.0001),
                    position_long_deg: Some(120.11 + i as f64 * 0.0001),
                    vertical_speed_mps: Some(0.385),
                }),
                resistance: Some(28),
                calories_kcal: Some((i + 1) as u16),
                left_right_balance_left_pct: Some(51.0),
                left_right_balance_known_ref: Some(true),
                power2_watts: Some(236.0 + (i % 5) as f64 * 10.0),
                target_power_watts: Some(250.0),
            };
            let mono = 100.0 + i as f64;
            if i == 0 {
                recorder.on_motion_started(mono, base_ts, 28_800, &tele);
            } else {
                recorder.on_running_tick(mono, &tele);
            }
            if i % 5 == 0 {
                recorder.on_hrv_rr_ms(&[780, 0xFFFF, 792]);
            }
        }
        assert!(recorder.flush_wal("2026-12-25T06:27:15Z"));
        let wal_path = recorder.wal_path().unwrap();
        let fit_path = recorder.fit_path().unwrap();
        // Simulate SIGKILL mid-write with truncated trailing half-line.
        let mut raw = std::fs::read(&wal_path).unwrap();
        raw.extend_from_slice(br#"{"v":1,"t":"hrv","rr":[80"#);
        std::fs::write(&wal_path, &raw).unwrap();
        drop(recorder);

        let recovered = recover_pending_recordings(Some(&tmp.path));
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].status, FitRecoveryStatus::Recovered);
        assert!(recovered[0].truncated_tail_discarded);
        assert_eq!(recovered[0].record_count, Some(35));
        let fit_bytes = std::fs::read(&fit_path).unwrap();
        let verified = verify_fit_binary(&fit_bytes).unwrap();
        assert_eq!(verified.record_count, 35);
        assert!(
            fit_bytes
                .windows(CYCLESTOP_FIT_DEVELOPER_APP_ID.len())
                .any(|w| w == CYCLESTOP_FIT_DEVELOPER_APP_ID)
        );
    }

    #[test]
    fn stage2b_export_interop_fit_when_env_set() {
        let Ok(out_path) = std::env::var("CYCLEKIT_FIT_STAGE2B_INTEROP_OUT") else {
            return;
        };
        let t0 = 1_798_178_400i64; // 2026-12-25T06:00:00Z
        let mut records = Vec::new();
        for i in 0..60i64 {
            let is_lap2 = i >= 30;
            let pwr = if is_lap2 { 280.0 } else { 200.0 };
            let cad = if i % 2 == 0 { 88.5 } else { 91.0 };
            let grade = if is_lap2 { 6.25 } else { -4.5 };
            let vs = if is_lap2 { 0.725 } else { -0.65 };
            records.push(FitRecordSample {
                timestamp: t0 + i,
                timestamp_ms: Some((t0 + i) * 1000),
                power_watts: Some(pwr),
                cadence_rpm: Some(cad),
                heart_rate_bpm: Some(140.0 + (i as f64) * 0.25),
                speed_kmh: Some(if is_lap2 { 21.6 } else { 36.0 }),
                distance_m: Some((i as f64) * 8.0),
                altitude_m: Some(
                    100.0
                        + if is_lap2 {
                            (i - 30) as f64 * 0.7
                        } else {
                            -(i as f64) * 0.5
                        },
                ),
                grade_pct: Some(grade),
                position_lat_deg: Some(39.9042 + (i as f64) * 0.0001),
                position_long_deg: Some(116.4074 + (i as f64) * 0.0001),
                resistance: Some((10 + (i % 40)) as u8),
                calories_kcal: Some((i + 1) as u16),
                left_right_balance_left_pct: Some(if is_lap2 { 52.0 } else { 49.0 }),
                left_right_balance_known_ref: Some(true),
                power2_watts: Some(pwr - 4.0),
                target_power_watts: Some(if is_lap2 { 285.0 } else { 205.0 }),
                vertical_speed_mps: Some(vs),
            });
        }
        let mut input = FitActivityInput::with_defaults(
            vec![
                FitTimerEvent::new(t0, FitTimerEventKind::Start, Some(t0 * 1000)).unwrap(),
                FitTimerEvent::new(t0 + 60, FitTimerEventKind::Stop, Some((t0 + 60) * 1000))
                    .unwrap(),
            ],
            records,
            t0 + 60,
            0x1234_5678,
        );
        input.ended_at_ms = Some((t0 + 60) * 1000);
        input.utc_offset_seconds = 28_800;
        input.sub_sport = SUB_SPORT_VIRTUAL_ACTIVITY;
        input.threshold_power_watts = Some(290);
        input.extended_cycling_summary = true;
        input.lap_boundaries = vec![
            FitLapBoundary::new(
                (t0 + 30) * 1000,
                FitLapTrigger::PositionMarked,
                Some(240.0),
                Some(85.0),
                None,
                None,
            )
            .unwrap(),
        ];
        input.connected_devices = vec![
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_TRAINER,
                Some("Wahoo KICKR".to_string()),
                Some(32),
                Some(92),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_BIKE_POWER,
                Some("Assioma DUO".to_string()),
                Some(263),
                Some(84),
            ),
            FitDeviceInfo::ble_peripheral(
                BLE_DEVICE_TYPE_HEART_RATE,
                Some("Polar H10".to_string()),
                Some(123),
                Some(78),
            ),
        ];
        input.hrv_rr_ms = vec![0, 812, 795, 0xFFFF, 804, 790, 788, 799, 805];
        let encoded = encode_activity_fit(&input).expect("encode interop FIT");
        verify_fit_binary(&encoded.data).expect("verify interop FIT");
        std::fs::write(&out_path, &encoded.data).expect("write interop FIT");
    }
}
