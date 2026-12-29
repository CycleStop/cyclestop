//! Bidirectional golden parity tests pairing `rigsim-core` (BLE peripheral)
//! directly against `cyclekit-core` (real BLE central codecs and `TrainerControlSession`).

use std::collections::HashSet;

use cyclekit_core::control_session::{
    ControlCommandOutcome, ControlIoEffect, ControlIoEvent, ReleaseConfirmationLevel,
    TrainerControlCapabilities, TrainerControlSession,
};
use cyclekit_core::domain::DeviceProtocol;
use cyclekit_core::protocols::{cps, csc, fec, ftms, hr};

use rigsim_core::advertising::{MAX_ADV_NAME_BYTES, sanitize_advertising_name};
use rigsim_core::backpressure::{
    BleBackpressureQueue, DEFAULT_MAX_CRITICAL_DEPTH, DEFAULT_MAX_NON_CRITICAL_DEPTH,
    QueuedBleUpdate,
};
use rigsim_core::engine::{
    EngineConfig, PeripheralEffect, PeripheralEngine, ReadOutcome, SimCommand,
};
use rigsim_core::physics::TrainerControlMode;
use rigsim_core::profiles::{DeviceRole, SimProfile};
use rigsim_core::script::ScriptPreset;
use rigsim_core::uniffi_api::RigSimSession;
use rigsim_core::uuids::{
    CPS_FEATURE_UUID, CPS_MEASUREMENT_UUID, CSC_FEATURE_UUID, CSC_MEASUREMENT_UUID,
    DIS_FIRMWARE_REVISION_UUID, DIS_MANUFACTURER_NAME_UUID, DIS_MODEL_NUMBER_UUID, FEC_RX_UUID,
    FEC_SERVICE_SHORT, FEC_TX_SHORT, FEC_TX_UUID, FTMS_CONTROL_POINT_UUID, FTMS_FEATURE_UUID,
    FTMS_INDOOR_BIKE_DATA_UUID, FTMS_STATUS_UUID, FTMS_SUPPORTED_POWER_RANGE_UUID,
    FTMS_SUPPORTED_RESISTANCE_RANGE_UUID, HR_MEASUREMENT_UUID, short_uuid,
};

const CENTRAL_ID: &str = "central-test-1";

/// Runs a `TrainerControlSession` effect batch synchronously against `PeripheralEngine`,
/// returning all `CommandSettled` records, `0x2ADA` status frames, and scheduled timer IDs.
struct BridgeOutcome {
    settled: Vec<(u64, u8, ControlCommandOutcome, Option<u8>)>,
    status_frames: Vec<Vec<u8>>,
    pending_timers: Vec<(u64, u64)>,
}

fn drive_bridge(
    session: &mut TrainerControlSession,
    engine: &mut PeripheralEngine,
    initial_effects: Vec<ControlIoEffect>,
    now_ms: &mut u64,
) -> BridgeOutcome {
    let mut queue: Vec<ControlIoEffect> = initial_effects;
    let mut settled = Vec::new();
    let mut status_frames = Vec::new();
    let mut pending_timers = Vec::new();

    let mut idx = 0usize;
    while idx < queue.len() {
        let effect = queue[idx].clone();
        idx += 1;
        match effect {
            ControlIoEffect::WriteCharacteristic {
                op_id,
                char_uuid,
                payload,
                ..
            } => {
                *now_ms += 10;
                // 1. GATT write completion starts the central's response timeout timer.
                let after_write = session.handle_event(ControlIoEvent::WriteCompleted {
                    op_id,
                    ok: true,
                    error: None,
                    monotonic_ms: *now_ms,
                });
                queue.extend(after_write);

                // 2. Deliver write payload to the peripheral engine.
                let periph_effects = engine.on_write_request(CENTRAL_ID, &char_uuid, &payload);
                for pe in periph_effects {
                    if let PeripheralEffect::NotifyOrIndicate {
                        char_uuid: tx_uuid,
                        payload: tx_payload,
                        ..
                    } = pe
                    {
                        if short_uuid(&tx_uuid) == "2AD9" {
                            // Verify cyclekit-core parser accepts every 0x2AD9 indication we emit.
                            ftms::parse_control_point_response(&tx_payload)
                                .expect("rigsim 0x2AD9 response must parse in cyclekit-core");
                            *now_ms += 15;
                            let after_ind =
                                session.handle_event(ControlIoEvent::CharacteristicValue {
                                    char_uuid: tx_uuid,
                                    payload: tx_payload,
                                    monotonic_ms: *now_ms,
                                });
                            queue.extend(after_ind);
                        } else if short_uuid(&tx_uuid) == "2ADA" {
                            ftms::parse_fitness_machine_status(&tx_payload)
                                .expect("rigsim 0x2ADA status must parse in cyclekit-core");
                            status_frames.push(tx_payload);
                        } else if short_uuid(&tx_uuid) == FEC_TX_SHORT {
                            *now_ms += 15;
                            let after_fec =
                                session.handle_event(ControlIoEvent::CharacteristicValue {
                                    char_uuid: tx_uuid,
                                    payload: tx_payload,
                                    monotonic_ms: *now_ms,
                                });
                            queue.extend(after_fec);
                        }
                    }
                }
            }
            ControlIoEffect::ScheduleTimer {
                timer_id, delay_ms, ..
            } => {
                pending_timers.push((timer_id, delay_ms));
            }
            ControlIoEffect::CancelTimer { timer_id } => {
                pending_timers.retain(|(tid, _)| *tid != timer_id);
            }
            ControlIoEffect::CommandSettled {
                op_id,
                opcode_or_page,
                outcome,
                result_code,
            } => {
                settled.push((op_id, opcode_or_page, outcome, result_code));
            }
            ControlIoEffect::DisconnectDevice { .. } => {}
        }
    }

    BridgeOutcome {
        settled,
        status_frames,
        pending_timers,
    }
}

fn read_bytes(engine: &mut PeripheralEngine, uuid: &str) -> Vec<u8> {
    match engine.on_read_request(uuid) {
        ReadOutcome::Value { data } => data,
        ReadOutcome::AttError { code, reason } => {
            panic!("unexpected ATT error 0x{code:02x} reading {uuid}: {reason}")
        }
    }
}

fn configure_session_from_peripheral(
    session: &mut TrainerControlSession,
    engine: &mut PeripheralEngine,
) {
    let feat_raw = read_bytes(engine, FTMS_FEATURE_UUID);
    let pr_raw = read_bytes(engine, FTMS_SUPPORTED_POWER_RANGE_UUID);
    let rr_raw = read_bytes(engine, FTMS_SUPPORTED_RESISTANCE_RANGE_UUID);

    let features = ftms::parse_ftms_features(&feat_raw).expect("parse 0x2ACC");
    let power_range = ftms::parse_supported_power_range(&pr_raw).expect("parse 0x2AD8");
    let resistance_range = ftms::parse_supported_resistance_range(&rr_raw).expect("parse 0x2AD6");
    let summary = ftms::ftms_capability_summary(&features, power_range, Some(resistance_range));

    assert!(summary.erg);
    assert!(summary.sim);
    assert!(summary.manual);

    session.set_capabilities(TrainerControlCapabilities {
        supports_erg: summary.erg,
        supports_sim: summary.sim,
        supports_manual: summary.manual,
        power_range,
        minimum_resistance: Some(resistance_range.minimum as i16),
    });
}

#[test]
fn standard_ftms_full_closed_loop_erg_sim_manual_and_3step_release_confirmed() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::TrainerOnly,
        profile: SimProfile::Standard,
        is_pedaling: true,
        cadence_rpm: 88.0,
        ..EngineConfig::default()
    });
    engine.on_subscription_changed(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, true);
    engine.on_subscription_changed(CENTRAL_ID, FTMS_INDOOR_BIKE_DATA_UUID, true);
    engine.on_subscription_changed(CENTRAL_ID, FTMS_STATUS_UUID, true);

    let mut session =
        TrainerControlSession::new("sim-std".to_string(), DeviceProtocol::Ftms, 1, 2_500);
    configure_session_from_peripheral(&mut session, &mut engine);
    let mut now_ms = 1_000u64;

    // 1. Request control
    let fx = session.request_control().expect("request_control");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled.len(), 1);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert!(session.is_control_acquired());

    // 2. ERG 240W + 4Hz IBD convergence verified by cyclekit-core decoder
    let fx = session.set_erg(240).expect("set_erg(240)");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert_eq!(out.status_frames.len(), 1);
    assert_eq!(
        ftms::parse_fitness_machine_status(&out.status_frames[0]).unwrap(),
        ftms::FtmsMachineStatus::TargetPowerChanged { power_watts: 240 }
    );

    let mut last_ibd = None;
    for _ in 0..16 {
        for pe in engine.on_tick(250) {
            if let PeripheralEffect::NotifyOrIndicate {
                char_uuid, payload, ..
            } = pe
                && short_uuid(&char_uuid) == "2AD2"
            {
                let parsed =
                    ftms::parse_indoor_bike_data(&payload).expect("cyclekit-core must decode 0x2AD2");
                last_ibd = Some(parsed);
            }
        }
    }
    let ibd = last_ibd.expect("must have received 0x2AD2 frames");
    assert!(
        (i32::from(ibd.instant_power.unwrap()) - 240).abs() <= 2,
        "ERG power did not converge: {:?}",
        ibd.instant_power
    );
    assert!((ibd.instant_cadence.unwrap() - 88.0).abs() <= 1.0);
    assert!(ibd.instant_speed.unwrap() > 25.0);
    assert!(ibd.total_distance.unwrap() > 20);

    // 3. SIM mode + signed status round-trip
    let fx = session.set_sim(-1.25, 6.50, 0.0045, 0.51).expect("set_sim");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    let sim_status = ftms::parse_fitness_machine_status(&out.status_frames[0]).unwrap();
    match sim_status {
        ftms::FtmsMachineStatus::IndoorBikeSimulationParametersChanged {
            wind_speed_mps,
            grade_percent,
            crr,
            cw,
        } => {
            assert!((wind_speed_mps - (-1.25)).abs() < 1e-6);
            assert!((grade_percent - 6.50).abs() < 1e-6);
            assert!((crr - 0.0045).abs() < 1e-6);
            assert!((cw - 0.51).abs() < 1e-6);
        }
        other => panic!("unexpected SIM status: {other:?}"),
    }

    // 4. Manual resistance (strict 3B sint16 LE)
    let fx = session.set_manual(350).expect("set_manual(350)");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert_eq!(
        ftms::parse_fitness_machine_status(&out.status_frames[0]).unwrap(),
        ftms::FtmsMachineStatus::TargetResistanceLevelChanged {
            resistance_level: 35.0
        }
    );

    // 5. Full 3-step release (`Neutral -> Stop -> Reset`) -> `Confirmed`
    let fx = session
        .begin_release(false, Some(3_800), now_ms)
        .expect("begin_release");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert!(out.pending_timers.is_empty());
    assert_eq!(
        session.release_confirmation(),
        ReleaseConfirmationLevel::Confirmed
    );
    let summary = session.last_release_summary().expect("release summary");
    assert!(!summary.pruned_for_budget);
    assert_eq!(summary.steps.len(), 3);
    assert!(summary.steps.iter().all(|s| s.response_code == "SUCCESS"));
}

#[test]
fn magene_strict_enforces_start_5w_step_and_reset_not_supported_still_confirmed() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::TrainerOnly,
        profile: SimProfile::MageneStrict,
        ..EngineConfig::default()
    });
    engine.on_subscription_changed(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, true);

    // Verify Magene DIS fingerprint
    assert_eq!(
        String::from_utf8(read_bytes(&mut engine, DIS_MANUFACTURER_NAME_UUID)).unwrap(),
        "Magene"
    );
    assert_eq!(
        String::from_utf8(read_bytes(&mut engine, DIS_MODEL_NUMBER_UUID)).unwrap(),
        "T300-Sim"
    );
    assert_eq!(
        String::from_utf8(read_bytes(&mut engine, DIS_FIRMWARE_REVISION_UUID)).unwrap(),
        "0.114"
    );

    let mut session =
        TrainerControlSession::new("sim-magene".to_string(), DeviceProtocol::Ftms, 1, 2_500);
    configure_session_from_peripheral(&mut session, &mut engine);
    assert_eq!(session.capabilities().power_range.minimum, 50.0);
    assert_eq!(session.capabilities().power_range.maximum, 1500.0);
    assert_eq!(session.capabilities().power_range.increment, 5.0);

    let mut now_ms = 2_000u64;
    let fx = session.request_control().unwrap();
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);

    // Sending ERG before `0x07 StartOrResume` MUST be rejected with 0x05 CONTROL_NOT_PERMITTED.
    let fx = session.set_erg(200).unwrap();
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Rejected);
    assert_eq!(out.settled[0].3, Some(0x05));

    // Issue `0x07 StartOrResume` -> now ERG works!
    let fx = session.start_or_resume().unwrap();
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert!(session.is_ftms_training_started());

    // Direct off-step write (203W not multiple of 5W) -> rejected with 0x03 INVALID_PARAMETER.
    let bad_erg = ftms::encode_set_target_power(203);
    let periph_out = engine.on_write_request(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, &bad_erg);
    assert_eq!(periph_out.len(), 1);
    match &periph_out[0] {
        PeripheralEffect::NotifyOrIndicate { payload, .. } => {
            let parsed = ftms::parse_control_point_response(payload).unwrap();
            assert_eq!(parsed.result_code_raw, 0x03);
        }
        other => panic!("unexpected effect: {other:?}"),
    }

    // Valid 5W step ERG succeeds.
    let fx = session.set_erg(205).unwrap();
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);

    // 3-step release: Neutral=0x01, Stop=0x01, Reset=0x02 (NOT_SUPPORTED) -> still `Confirmed`!
    let fx = session.begin_release(false, Some(3_800), now_ms).unwrap();
    let _out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert!(session.is_ftms_reset_unsupported());
    assert_eq!(
        session.release_confirmation(),
        ReleaseConfirmationLevel::Confirmed
    );
    let summary = session.last_release_summary().unwrap();
    assert_eq!(summary.steps[0].response_code, "SUCCESS");
    assert_eq!(summary.steps[1].response_code, "SUCCESS");
    assert_eq!(summary.steps[2].response_code, "NOT_SUPPORTED");
}

#[test]
fn timeout_profile_quarantines_opcode_in_cyclekit_core_session() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::TrainerOnly,
        profile: SimProfile::Timeout,
        ..EngineConfig::default()
    });
    let mut session =
        TrainerControlSession::new("sim-timeout".to_string(), DeviceProtocol::Ftms, 1, 2_500);
    configure_session_from_peripheral(&mut session, &mut engine);

    let mut now_ms = 5_000u64;
    let fx = session.request_control().unwrap();
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    // Timeout profile dropped the 0x2AD9 indication -> timer still pending, not settled.
    assert!(out.settled.is_empty());
    assert_eq!(out.pending_timers.len(), 1);
    let (timer_id, delay_ms) = out.pending_timers[0];
    assert_eq!(delay_ms, 2_500);

    // Fire the 2.5s response timeout timer in TrainerControlSession.
    now_ms += delay_ms;
    let after_timeout = session.handle_event(ControlIoEvent::TimerFired {
        timer_id,
        monotonic_ms: now_ms,
    });
    assert!(after_timeout.iter().any(|e| matches!(
        e,
        ControlIoEffect::CommandSettled {
            opcode_or_page: 0x00,
            outcome: ControlCommandOutcome::TimedOut,
            ..
        }
    )));
    assert!(session.is_opcode_quarantined(0x00));
    assert!(session.request_control().is_err());
}

#[test]
fn guard4_bad_strips_indicate_and_dynamic_toggle_rebuilds_gatt() {
    let engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::TrainerOnly,
        profile: SimProfile::Guard4Bad,
        ..EngineConfig::default()
    });
    let spec = engine.gatt_spec();
    let ftms_svc = spec
        .services
        .iter()
        .find(|s| s.short_uuid == "1826")
        .expect("FTMS service");
    let cp_char = ftms_svc
        .characteristics
        .iter()
        .find(|c| c.short_uuid == "2AD9")
        .expect("0x2AD9 char");
    assert!(!cp_char.properties.indicate);
    assert!(cp_char.properties.notify);

    // Dynamic toggle on Standard profile emits RebuildGattAndAdvertise.
    let mut std_engine = PeripheralEngine::new(EngineConfig::default());
    assert!(std_engine.control_point_supports_indicate());
    let fx = std_engine.apply_command(SimCommand::SetFaultGuard4 { enabled: true });
    assert!(matches!(
        fx.as_slice(),
        [PeripheralEffect::RebuildGattAndAdvertise { .. }]
    ));
    assert!(!std_engine.control_point_supports_indicate());
}

#[test]
fn zombie_silent_keeps_control_ack_alive_while_suppressing_telemetry() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::Composite,
        profile: SimProfile::ZombieSilent,
        ..EngineConfig::default()
    });
    engine.on_subscription_changed(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, true);
    engine.on_subscription_changed(CENTRAL_ID, FTMS_INDOOR_BIKE_DATA_UUID, true);
    engine.on_subscription_changed(CENTRAL_ID, HR_MEASUREMENT_UUID, true);

    // Control point still responds normally.
    let ack = engine.on_write_request(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, &[0x00]);
    assert_eq!(ack.len(), 1);
    match &ack[0] {
        PeripheralEffect::NotifyOrIndicate { payload, .. } => {
            let resp = ftms::parse_control_point_response(payload).unwrap();
            assert!(resp.result_code.is_success());
        }
        other => panic!("unexpected effect: {other:?}"),
    }

    // Telemetry ticks emit zero 0x2AD2 / 0x2A37 updates while zombie_silent is active.
    for _ in 0..8 {
        assert!(engine.on_tick(250).is_empty());
    }

    // Clearing faults restores 4Hz IBD and 1Hz HR immediately.
    engine.apply_command(SimCommand::ClearFaults);
    let mut ibd_count = 0;
    let mut hr_count = 0;
    for _ in 0..4 {
        for pe in engine.on_tick(250) {
            if let PeripheralEffect::NotifyOrIndicate { char_uuid, .. } = pe {
                match short_uuid(&char_uuid).as_str() {
                    "2AD2" => ibd_count += 1,
                    "2A37" => hr_count += 1,
                    _ => {}
                }
            }
        }
    }
    assert_eq!(ibd_count, 4);
    assert_eq!(hr_count, 1);
}

#[test]
fn hr_8bit_16bit_contact_and_rr_decode_identically_in_cyclekit_core() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::HrOnly,
        profile: SimProfile::PolarH10,
        heart_rate_bpm: 158,
        ..EngineConfig::default()
    });
    engine.on_subscription_changed(CENTRAL_ID, HR_MEASUREMENT_UUID, true);

    // 1. Polar H10 default: 8-bit, contact supported+detected, RR intervals present
    let effects = engine.on_tick(1_000);
    assert_eq!(effects.len(), 1);
    let PeripheralEffect::NotifyOrIndicate { payload, .. } = &effects[0] else {
        panic!("expected HR notify");
    };
    let parsed = hr::parse_heart_rate_measurement(payload).expect("cyclekit-core HR parse");
    assert_eq!(parsed.bpm, 158);
    assert!(!parsed.is_16_bit);
    assert!(parsed.sensor_contact_supported);
    assert_eq!(parsed.sensor_contact_detected, Some(true));
    assert!(!parsed.rr_intervals_1024.is_empty());

    // 2. Contact lost + 16-bit format enabled
    engine.apply_command(SimCommand::SetFaultHrContactLost { enabled: true });
    engine.apply_command(SimCommand::SetFaultHr16Bit { enabled: true });
    engine.apply_command(SimCommand::SetHeartRateManual { bpm: 182 });
    let effects = engine.on_tick(1_000);
    let PeripheralEffect::NotifyOrIndicate { payload, .. } = &effects[0] else {
        panic!("expected HR notify");
    };
    let parsed2 = hr::parse_heart_rate_measurement(payload).expect("cyclekit-core HR parse");
    assert_eq!(parsed2.bpm, 182);
    assert!(parsed2.is_16_bit);
    assert!(parsed2.sensor_contact_supported);
    assert_eq!(parsed2.sensor_contact_detected, Some(false));
    assert!(!parsed2.rr_intervals_1024.is_empty());
}

#[test]
fn backpressure_queue_caps_subscription_gate_and_pruning() {
    let mut q: BleBackpressureQueue<String> = BleBackpressureQueue::default();
    assert_eq!(q.max_non_critical_depth(), DEFAULT_MAX_NON_CRITICAL_DEPTH);
    assert_eq!(q.max_critical_depth(), DEFAULT_MAX_CRITICAL_DEPTH);

    let mut subs = HashSet::new();
    subs.insert("c1".to_string());
    assert!(
        BleBackpressureQueue::<String>::should_enqueue_control_point_indication(
            &"c1".to_string(),
            &subs
        )
    );
    assert!(
        !BleBackpressureQueue::<String>::should_enqueue_control_point_indication(
            &"c2".to_string(),
            &subs
        )
    );

    // Fill beyond non-critical cap (16) and verify oldest eviction.
    for i in 0..20u8 {
        let res = q.enqueue(QueuedBleUpdate::new(
            FTMS_INDOOR_BIKE_DATA_UUID,
            vec![i],
            None,
            false,
            "ibd",
        ));
        if i >= 16 {
            assert_eq!(
                res.dropped_oldest_non_critical.unwrap().payload,
                vec![i - 16]
            );
        }
    }
    assert_eq!(q.len(), 16);

    // Enqueue 65 critical entries and verify oldest critical eviction at 65th.
    for i in 0..65u8 {
        let res = q.enqueue(QueuedBleUpdate::new(
            FTMS_CONTROL_POINT_UUID,
            vec![0x80, 0x05, i],
            Some(vec!["c1".to_string()]),
            true,
            "cp",
        ));
        if i == 64 {
            assert_eq!(
                res.dropped_oldest_critical.unwrap().payload,
                vec![0x80, 0x05, 0]
            );
        }
    }
    assert_eq!(q.len(), 16 + 64);

    // Prune c1 on 2AD9 -> removes all 64 targeted entries; head (which is 2AD2) stays unchanged.
    let prune_cp = q.prune_unsubscribed_id("2AD9", &"c1".to_string(), 0);
    assert_eq!(prune_cp.removed_entries, 64);
    assert_eq!(prune_cp.pruned_targets, 64);
    assert!(!prune_cp.head_changed);

    // Prune remaining broadcast 2AD2 with 0 subscribers -> head changes and queue empties.
    let prune_ibd = q.prune_unsubscribed_id("2AD2", &"c1".to_string(), 0);
    assert_eq!(prune_ibd.removed_entries, 16);
    assert!(prune_ibd.head_changed);
    assert!(q.is_empty());
}

#[test]
fn utf8_advertising_name_truncation_and_uniffi_session_roundtrip() {
    let ascii = sanitize_advertising_name("RigSim-Long-Trainer-Name", MAX_ADV_NAME_BYTES);
    assert_eq!(ascii.name, "RigSim-Long-Trai");
    assert_eq!(ascii.name.len(), 16);
    assert!(ascii.was_truncated);

    let mixed = sanitize_advertising_name("CS-骑行台模拟器测试", MAX_ADV_NAME_BYTES);
    assert!(mixed.name.len() <= MAX_ADV_NAME_BYTES);
    assert!(mixed.was_truncated);
    assert_eq!(mixed.name, "CS-骑行台模"); // 3 + 4*3 = 15 bytes

    // Smoke test UniFFI session handle end-to-end.
    let session = RigSimSession::new_default();
    let spec = session.gatt_spec().unwrap();
    assert_eq!(spec.advertising_name, "CS-RigSim");
    assert_eq!(spec.advertised_service_uuids, vec!["1826".to_string()]);

    session
        .on_subscription_changed(
            CENTRAL_ID.to_string(),
            FTMS_CONTROL_POINT_UUID.to_string(),
            true,
        )
        .unwrap();
    let effects = session
        .on_write_request(
            CENTRAL_ID.to_string(),
            FTMS_CONTROL_POINT_UUID.to_string(),
            vec![0x00],
        )
        .unwrap();
    assert_eq!(effects.len(), 1);

    let cli_fx = session
        .apply_cli_line("fault delay 100".to_string())
        .unwrap();
    assert!(cli_fx.is_empty());
    let snap_json = session.snapshot_json().unwrap();
    assert!(snap_json.contains("\"has_control\":true"));
    let logs_json = session.logs_since_json(0).unwrap();
    assert!(logs_json.contains("REQUEST_CONTROL"));
}

#[test]
fn cps_0x2a63_0x2a65_rollover_and_negative_power_drift_match_cyclekit_core() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::PowerMeterOnly,
        profile: SimProfile::Standard,
        is_pedaling: true,
        cadence_rpm: 90.0,
        base_power_watts: 220.0,
        ..EngineConfig::default()
    });

    let spec = engine.gatt_spec();
    assert_eq!(spec.advertised_service_uuids, vec!["1818".to_string()]);

    // 1. Feature bitfield (`0x2A65`) decodes identically in cyclekit-core
    let feat_raw = read_bytes(&mut engine, CPS_FEATURE_UUID);
    let features = cps::parse_cps_features(&feat_raw).expect("cyclekit-core must parse 0x2A65");
    assert_eq!(features.raw_bits, 0x0000_000D);
    assert!(features.pedal_power_balance_supported);
    assert!(features.wheel_revolution_data_supported);
    assert!(features.crank_revolution_data_supported);

    // 2. Enable 16-bit counter rollover seed (65530 revs / 65024 ticks) & subscribe to 0x2A63
    engine.on_subscription_changed(CENTRAL_ID, CPS_MEASUREMENT_UUID, true);
    engine.apply_command(SimCommand::SetFaultCounterRollover { enabled: true });
    assert_eq!(engine.snapshot().cps_crank_revs, 65_530);

    let mut tracker = cps::CpsCadenceTracker::new(2_500);
    let mut now_ms = 1_000u64;
    let mut saw_pre_wrap = false;
    let mut saw_post_wrap = false;
    let mut valid_cadences = Vec::new();

    // Advance 8 seconds at 90 RPM (1.5 rev/s => +12 revs -> wraps 65530 -> 6!)
    for _ in 0..8 {
        now_ms += 1_000;
        let effects = engine.on_tick(1_000);
        let cps_payload = effects
            .iter()
            .find_map(|pe| match pe {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid, payload, ..
                } if short_uuid(char_uuid) == "2A63" => Some(payload.as_slice()),
                _ => None,
            })
            .expect("expected 1Hz CPS 0x2A63 notification");

        let parsed = cps::parse_cps_measurement(cps_payload).expect("cyclekit-core must parse 0x2A63");
        assert!(parsed.instantaneous_power_watts > 150.0);
        assert_eq!(parsed.pedal_power_balance_percent, Some(50.0));
        let crank = parsed
            .crank_revolution_data
            .expect("crank revolution data present");
        if crank.cumulative_crank_revolutions >= 65_530 {
            saw_pre_wrap = true;
        }
        if crank.cumulative_crank_revolutions < 20 {
            saw_post_wrap = true;
        }
        if let Some(rpm) = tracker.update_from_measurement(&parsed, now_ms) {
            valid_cadences.push(rpm);
        }
    }

    assert!(
        saw_pre_wrap,
        "must observe pre-rollover crank count >= 65530"
    );
    assert!(
        saw_post_wrap,
        "must observe post-rollover crank count wrapped past u16::MAX (actual={})",
        engine.snapshot().cps_crank_revs
    );
    assert!(
        engine.snapshot().cps_crank_revs >= 5 && engine.snapshot().cps_crank_revs <= 10,
        "expected wrapped revs around 6, got {}",
        engine.snapshot().cps_crank_revs
    );
    assert!(!valid_cadences.is_empty());
    for rpm in &valid_cadences {
        assert!(
            (*rpm - 90.0).abs() <= 2.0,
            "CPS cadence across 16-bit rollover drifted from 90 RPM: {rpm}"
        );
    }

    // 3. Negative power drift (-8W) when coasting -> raw_instantaneous_power_watts == -8, clamped == 0.0W
    engine.apply_command(SimCommand::SetFaultNegativePowerDrift { watts: Some(-8) });
    engine.apply_command(SimCommand::SetPedaling { enabled: false });

    let mut saw_clamped_negative = false;
    let mut coasted_cadence = None;
    for _ in 0..4 {
        now_ms += 1_000;
        for pe in engine.on_tick(1_000) {
            if let PeripheralEffect::NotifyOrIndicate {
                char_uuid, payload, ..
            } = pe
                && short_uuid(&char_uuid) == "2A63"
            {
                let parsed = cps::parse_cps_measurement(&payload).unwrap();
                assert_eq!(parsed.raw_instantaneous_power_watts, -8);
                assert_eq!(parsed.instantaneous_power_watts, 0.0);
                coasted_cadence = tracker.update_from_measurement(&parsed, now_ms);
                saw_clamped_negative = true;
            }
        }
    }
    assert!(saw_clamped_negative);
    assert_eq!(coasted_cadence, Some(0.0));
}

#[test]
fn csc_0x2a5b_0x2a5c_rollover_and_coast_to_zero_match_cyclekit_core() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::CscOnly,
        profile: SimProfile::Standard,
        is_pedaling: true,
        cadence_rpm: 90.0,
        base_power_watts: 200.0,
        ..EngineConfig::default()
    });

    let spec = engine.gatt_spec();
    assert_eq!(spec.advertised_service_uuids, vec!["1816".to_string()]);

    // 1. Feature bitfield (`0x2A5C`) decodes identically in cyclekit-core
    let feat_raw = read_bytes(&mut engine, CSC_FEATURE_UUID);
    let features = csc::parse_csc_features(&feat_raw).expect("cyclekit-core must parse 0x2A5C");
    assert_eq!(features.raw_bits, 0x0003);
    assert!(features.wheel_revolution_data_supported);
    assert!(features.crank_revolution_data_supported);

    // 2. Enable rollover seed & subscribe to 0x2A5B
    engine.on_subscription_changed(CENTRAL_ID, CSC_MEASUREMENT_UUID, true);
    engine.apply_command(SimCommand::SetFaultCounterRollover { enabled: true });
    assert_eq!(engine.snapshot().csc_wheel_revs, 65_530);

    let mut tracker = csc::CscTracker::default();
    let mut now_ms = 1_000u64;
    let mut saw_crank_wrapped = false;
    let mut last_sample = csc::CscSample::default();

    // Advance 7 seconds -> crank revs wrap past 65535 and wheel revs advance steadily
    for _ in 0..7 {
        now_ms += 1_000;
        let effects = engine.on_tick(1_000);
        let payload = effects
            .iter()
            .find_map(|pe| match pe {
                PeripheralEffect::NotifyOrIndicate {
                    char_uuid, payload, ..
                } if short_uuid(char_uuid) == "2A5B" => Some(payload.as_slice()),
                _ => None,
            })
            .expect("expected 1Hz CSC 0x2A5B notification");
        let parsed = csc::parse_csc_measurement(payload).expect("cyclekit-core must parse 0x2A5B");
        let crank = parsed.crank_revolution_data.expect("crank data present");
        if crank.cumulative_crank_revolutions < 20 {
            saw_crank_wrapped = true;
        }
        last_sample = tracker.update(&parsed, now_ms);
    }

    assert!(
        saw_crank_wrapped,
        "CSC crank revs must wrap across u16::MAX"
    );
    assert!(
        (last_sample.cadence_rpm.unwrap() - 90.0).abs() <= 2.0,
        "CSC cadence drifted: {:?}",
        last_sample.cadence_rpm
    );
    assert!(
        last_sample.raw_wheel_speed_mps.unwrap() > 5.0,
        "CSC wheel speed expected > 5 m/s, got {:?}",
        last_sample.raw_wheel_speed_mps
    );

    // 3. Coast to zero -> crank & wheel counts freeze, CscTracker decays both to 0.0
    engine.apply_command(SimCommand::SetPedaling { enabled: false });
    let mut decayed_sample = csc::CscSample::default();
    for _ in 0..10 {
        now_ms += 1_000;
        for pe in engine.on_tick(1_000) {
            if let PeripheralEffect::NotifyOrIndicate {
                char_uuid, payload, ..
            } = pe
                && short_uuid(&char_uuid) == "2A5B"
            {
                let parsed = csc::parse_csc_measurement(&payload).unwrap();
                decayed_sample = tracker.update(&parsed, now_ms);
            }
        }
    }
    assert_eq!(decayed_sample.cadence_rpm, Some(0.0));
    assert_eq!(decayed_sample.raw_wheel_speed_mps, Some(0.0));
}

#[test]
fn fec_over_ble_full_loopback_with_cyclekit_core_session_and_stream_framer() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::FecTrainerOnly,
        profile: SimProfile::Standard,
        is_pedaling: true,
        cadence_rpm: 86.0,
        base_power_watts: 150.0,
        ..EngineConfig::default()
    });

    let spec = engine.gatt_spec();
    assert_eq!(
        spec.advertised_service_uuids,
        vec![FEC_SERVICE_SHORT.to_string()]
    );
    engine.on_subscription_changed(CENTRAL_ID, FEC_TX_UUID, true);

    // 1. Page 0x46 Request Data Page (0x36) -> Page 0x36 FE Capabilities decoded by cyclekit-core
    let req_caps = fec::encode_request_data_page(fec::FEC_PAGE_FE_CAPABILITIES);
    let caps_fx = engine.on_write_request(CENTRAL_ID, FEC_RX_UUID, &req_caps);
    assert_eq!(caps_fx.len(), 1);
    let mut framer = fec::FecStreamFramer::new();
    let PeripheralEffect::NotifyOrIndicate {
        char_uuid, payload, ..
    } = &caps_fx[0]
    else {
        panic!("expected FE-C TX capabilities notification");
    };
    assert_eq!(short_uuid(char_uuid), FEC_TX_SHORT);
    let pages = framer.push(payload);
    assert_eq!(pages.len(), 1);
    let caps = fec::parse_fe_capabilities(&pages[0]).expect("cyclekit-core parse Page 0x36");
    assert!(caps.basic_resistance);
    assert!(caps.target_power);
    assert!(caps.simulation);

    let cap_summary = fec::fec_capability_summary(Some(&caps));
    let mut session =
        TrainerControlSession::new("sim-fec".to_string(), DeviceProtocol::Fec, 1, 2_500);
    session.set_capabilities(TrainerControlCapabilities {
        supports_erg: cap_summary.erg,
        supports_sim: cap_summary.sim,
        supports_manual: cap_summary.manual,
        power_range: cap_summary.power_range.unwrap(),
        minimum_resistance: None,
    });

    let mut now_ms = 1_000u64;

    // 2. Request control (local immediate confirmation on FE-C)
    let fx = session.request_control().expect("request_control");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled.len(), 1);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);

    // 3. SetErg(240W) -> Page 0x31 RX -> Page 0x47 SUCCESS TX -> Confirmed
    let fx = session.set_erg(240).expect("set_erg(240)");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled.len(), 1);
    assert_eq!(out.settled[0].1, fec::FEC_PAGE_TARGET_POWER);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert_eq!(
        engine.snapshot().control_mode,
        TrainerControlMode::Erg { target_watts: 240 }
    );

    // Advance 4Hz FE-C TX ticks and decode both Page 0x19 & Page 0x10 via FecStreamFramer
    let mut last_p19: Option<fec::FecTrainerData> = None;
    let mut last_p10: Option<fec::FecGeneralData> = None;
    for _ in 0..16 {
        for pe in engine.on_tick(250) {
            if let PeripheralEffect::NotifyOrIndicate {
                char_uuid, payload, ..
            } = pe
                && short_uuid(&char_uuid) == FEC_TX_SHORT
            {
                for page in framer.push(&payload) {
                    match fec::parse_fec_page(&page).expect("cyclekit-core parse FE-C telemetry") {
                        fec::FecDecodedPage::SpecificTrainerData { data } => last_p19 = Some(data),
                        fec::FecDecodedPage::GeneralFeData { data } => last_p10 = Some(data),
                        _ => {}
                    }
                }
            }
        }
    }
    let p19 = last_p19.expect("must have decoded Page 0x19");
    let p10 = last_p10.expect("must have decoded Page 0x10");
    assert!(
        (p19.instant_power.unwrap() - 240.0).abs() <= 2.0,
        "FE-C ERG power did not converge: {:?}",
        p19.instant_power
    );
    assert!((p19.instant_cadence.unwrap() - 86.0).abs() <= 1.0);
    assert!(p10.speed_kmh.unwrap() > 25.0);

    // 4. SetSim(6.0%) -> Page 0x32 + Page 0x33 -> Confirmed
    let fx = session.set_sim(0.0, 6.0, 0.004, 0.51).expect("set_sim");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled.len(), 2); // Page 0x32 wind + Page 0x33 track
    assert!(
        out.settled
            .iter()
            .all(|(_, _, outcome, _)| *outcome == ControlCommandOutcome::Confirmed)
    );
    match engine.snapshot().control_mode {
        TrainerControlMode::Sim { grade_percent, .. } => {
            assert!((grade_percent - 6.0).abs() < 0.02);
        }
        other => panic!("expected SIM mode, got {other:?}"),
    }

    // 5. SetManual(50) -> Page 0x30 -> Confirmed
    let fx = session.set_manual(50).expect("set_manual(50)");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert_eq!(out.settled.len(), 1);
    assert_eq!(out.settled[0].1, fec::FEC_PAGE_BASIC_RESISTANCE);
    assert_eq!(out.settled[0].2, ControlCommandOutcome::Confirmed);
    assert_eq!(
        engine.snapshot().control_mode,
        TrainerControlMode::Resistance { level: 50 }
    );

    // 6. Release -> Confirmed
    let fx = session
        .begin_release(false, Some(3_800), now_ms)
        .expect("begin_release");
    let out = drive_bridge(&mut session, &mut engine, fx, &mut now_ms);
    assert!(out.pending_timers.is_empty());
    assert_eq!(
        session.release_confirmation(),
        ReleaseConfirmationLevel::Confirmed
    );
}

#[test]
fn pedal_script_runner_drives_ramp_and_coast_without_overwriting_erg() {
    let mut engine = PeripheralEngine::new(EngineConfig {
        role: DeviceRole::TrainerOnly,
        profile: SimProfile::Standard,
        ..EngineConfig::default()
    });

    // 1. RampStep transitions across 4 x 20s steps (100W/80rpm -> 150W/85rpm -> 200W/90rpm -> 250W/95rpm)
    engine.apply_command(SimCommand::SetScriptPreset {
        preset: ScriptPreset::RampStep,
    });
    assert_eq!(engine.snapshot().active_script, ScriptPreset::RampStep);
    assert_eq!(engine.snapshot().script_step_index, 0);
    assert_eq!(engine.snapshot().script_step_total, 4);

    // Step through 19s of step 0 -> settles near 100W / 80rpm
    for _ in 0..76 {
        engine.on_tick(250);
    }
    let s0 = engine.snapshot();
    assert_eq!(s0.script_step_index, 0);
    assert!((s0.instant_cadence_rpm - 80.0).abs() <= 1.0);

    // Advance into step 1 (20s..40s) -> 85rpm / 150W
    for _ in 0..40 {
        engine.on_tick(250);
    }
    let s1 = engine.snapshot();
    assert_eq!(s1.script_step_index, 1);
    assert!((s1.instant_cadence_rpm - 85.0).abs() <= 1.0);
    assert!((f64::from(s1.instant_power_watts) - 150.0).abs() <= 3.0);

    // 2. Acquire control and set ERG 260W, then run CoastPauseResume:
    //    ERG mode must remain intact while pedaling/cadence follows the script!
    engine.on_write_request(CENTRAL_ID, FTMS_CONTROL_POINT_UUID, &[0x00]);
    engine.on_write_request(
        CENTRAL_ID,
        FTMS_CONTROL_POINT_UUID,
        &ftms::encode_set_target_power(260),
    );
    engine.apply_command(SimCommand::SetScriptPreset {
        preset: ScriptPreset::CoastPauseResume,
    });
    assert_eq!(
        engine.snapshot().control_mode,
        TrainerControlMode::Erg { target_watts: 260 }
    );

    // Advance 10s (still in step 0: pedaling at 85rpm) -> ERG drives 260W!
    for _ in 0..40 {
        engine.on_tick(250);
    }
    let pedaling_erg = engine.snapshot();
    assert!(pedaling_erg.is_pedaling);
    assert_eq!(
        pedaling_erg.control_mode,
        TrainerControlMode::Erg { target_watts: 260 }
    );
    assert!((i32::from(pedaling_erg.instant_power_watts) - 260).abs() <= 3);

    // Advance 10s more (into step 1: 15s..25s coasting) -> stops pedaling, power drops to 0W, ERG still armed!
    for _ in 0..40 {
        engine.on_tick(250);
    }
    let coasting = engine.snapshot();
    assert_eq!(coasting.script_step_index, 1);
    assert!(!coasting.is_pedaling);
    assert_eq!(coasting.instant_power_watts, 0);
    assert_eq!(
        coasting.control_mode,
        TrainerControlMode::Erg { target_watts: 260 }
    );

    // Advance 10s more (into step 2: 25s..40s resume at 90rpm) -> resumes pedaling & hits ERG 260W!
    for _ in 0..40 {
        engine.on_tick(250);
    }
    let resumed = engine.snapshot();
    assert_eq!(resumed.script_step_index, 2);
    assert!(resumed.is_pedaling);
    assert!((resumed.instant_cadence_rpm - 90.0).abs() <= 1.0);
    assert!((i32::from(resumed.instant_power_watts) - 260).abs() <= 3);
}
