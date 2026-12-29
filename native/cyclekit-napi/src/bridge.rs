use cyclekit_core::domain::{CommandSettlement, TelemetryDelta};
use cyclekit_core::engine::EnginePushEvent;
use serde::{Deserialize, Serialize};

/// Outbound push frames emitted from `cyclekit-napi` to the UtilityProcess JS shim,
/// then forwarded over Electron `MessagePort` to Electron Main.
///
/// Serialization shape is strictly aligned 1:1 with `WorkerAnyPushMessage` in
/// `apps/desktop/src/shared/runtimeBridge.ts` & `apps/desktop/src/main/runtimeWorker.ts`:
/// - `state_snapshot`: `{ kind: "state_snapshot", snapshot: RuntimeSnapshot }`
/// - `telemetry_delta`: `{ kind: "telemetry_delta", seq, baseStateSeq, monotonicMs, telemetry: {...}, ... }`
/// - `command_settled`: `{ kind: "command_settled", settlement: {...}, snapshot?: ... }`
/// - `device_event`: `{ kind: "device_event", event: {...} }`
/// - `warning`: `{ kind: "warning", code, message, details?: ... }`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BridgePushEvent {
    StateSnapshot {
        snapshot: serde_json::Value,
    },
    TelemetryDelta(Box<TelemetryDelta>),
    CommandSettled {
        settlement: CommandSettlement,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snapshot: Option<serde_json::Value>,
    },
    DeviceEvent {
        event: serde_json::Value,
    },
    Warning {
        code: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        details: Option<serde_json::Value>,
    },
}

impl From<EnginePushEvent> for BridgePushEvent {
    fn from(event: EnginePushEvent) -> Self {
        match event {
            EnginePushEvent::StateSnapshot(snapshot) => Self::StateSnapshot { snapshot },
            EnginePushEvent::TelemetryDelta(delta) => Self::TelemetryDelta(delta),
            EnginePushEvent::CommandSettled {
                settlement,
                snapshot,
            } => Self::CommandSettled {
                settlement,
                snapshot,
            },
            EnginePushEvent::DeviceEvent(event) => Self::DeviceEvent { event },
            EnginePushEvent::Warning {
                code,
                message,
                details,
            } => Self::Warning {
                code,
                message,
                details,
            },
        }
    }
}

/// Canonical sample wire frames used by both Rust tests and cross-boundary Node/TS contract tests.
#[cfg(any(test, feature = "fake-adapter"))]
pub fn sample_contract_push_frames() -> Vec<BridgePushEvent> {
    use cyclekit_core::domain::{
        CommandSettlementOutcome, CurrentLapSnapshot, LapPhase, MotionState,
        TelemetryDeltaActiveSector, TelemetryDeltaActivityClock, TelemetryDeltaMetrics,
        TelemetryDeltaSegmentClock, TelemetryMetricSnapshot, VirtualKinematicsSnapshot,
    };

    vec![
        BridgePushEvent::StateSnapshot {
            snapshot: serde_json::json!({
                "runtime": { "ready": true, "sequence": 10 },
                "telemetry": {},
                "activity": null
            }),
        },
        BridgePushEvent::TelemetryDelta(Box::new(TelemetryDelta {
            seq: 11,
            base_state_seq: 10,
            monotonic_ms: 55_050,
            telemetry: TelemetryDeltaMetrics {
                power: Some(TelemetryMetricSnapshot {
                    value: Some(220.0),
                    source: Some("trainer".to_string()),
                    received_at: Some("2026-12-11T00:00:55Z".to_string()),
                    received_age_seconds: Some(0.05),
                    current: true,
                }),
                raw_trainer_speed: Some(TelemetryMetricSnapshot {
                    value: Some(31.5),
                    source: Some("trainer".to_string()),
                    received_at: None,
                    received_age_seconds: Some(0.05),
                    current: true,
                }),
                ..Default::default()
            },
            virtual_kinematics: Some(VirtualKinematicsSnapshot {
                enabled: true,
                route_id: Some("alpine-lakeside".to_string()),
                motion_state: MotionState::Pedaling,
                speed_mps: 8.75,
                speed_kmh: 31.5,
                distance_meters: 420.0,
                route_s_meters: 420.0,
                route_offset_meters: None,
                altitude_meters: Some(125.4),
                grade_ratio: Some(0.045),
                grade_percent: Some(4.5),
                total_ascent_meters: 12.3,
                total_descent_meters: 0.0,
            }),
            current_lap: Some(CurrentLapSnapshot {
                lap_index: 1,
                label: "Sector 1".to_string(),
                phase: LapPhase::InSegment,
                timer_seconds: 48.0,
                distance_meters: 420.0,
                ascent_meters: 12.3,
                avg_power_watts: Some(218.5),
                avg_heart_rate_bpm: Some(152.0),
                avg_cadence_rpm: Some(89.0),
                avg_speed_kmh: Some(31.5),
            }),
            activity_clock: Some(TelemetryDeltaActivityClock {
                elapsed_seconds: 48.0,
                timeline_seconds: 48.0,
                remaining_seconds: Some(552.0),
                step_elapsed_seconds: Some(48.0),
                step_remaining_seconds: Some(252.0),
                ramp_progress: None,
                resolved_intent_target_watts: Some(220),
            }),
            segment_clock: Some(TelemetryDeltaSegmentClock {
                route_s_meters: 420.0,
                distance_to_start_meters: None,
                segment_distance_covered_meters: 420.0,
                segment_distance_remaining_meters: 1580.0,
                segment_timer_seconds: 48.0,
                segment_elapsed_seconds: 48.0,
                segment_avg_power_watts: Some(218.5),
                segment_avg_heart_rate_bpm: Some(152.0),
                vam_rolling_10s_m_per_h: 922.5,
                distance_to_turnaround_meters: None,
                turnaround_progress: None,
                active_sector: Some(TelemetryDeltaActiveSector {
                    index: 0,
                    timer_seconds: 48.0,
                    elapsed_seconds: 48.0,
                    avg_power_watts: Some(218.5),
                    avg_heart_rate_bpm: Some(152.0),
                    avg_speed_kmh: Some(31.5),
                    vam_m_per_h: 922.5,
                }),
            }),
        })),
        BridgePushEvent::CommandSettled {
            settlement: CommandSettlement {
                request_id: "req-100".to_string(),
                outcome: CommandSettlementOutcome::Confirmed,
                error_code: None,
                detail: None,
            },
            snapshot: Some(serde_json::json!({
                "runtime": { "ready": true, "sequence": 12 },
                "telemetry": {},
                "activity": null
            })),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_push_events_match_ts_wire_schema() {
        let frames = sample_contract_push_frames();

        // 1. TelemetryDelta must be flattened with camelCase sequence keys and nested telemetry map.
        let delta_json = serde_json::to_value(&frames[1]).expect("serialize telemetry_delta");
        let delta_obj = delta_json.as_object().expect("json object");
        assert_eq!(
            delta_obj.get("kind").and_then(|v| v.as_str()),
            Some("telemetry_delta")
        );
        assert!(
            !delta_obj.contains_key("delta"),
            "TelemetryDelta must be flat, not nested under `delta`"
        );
        assert_eq!(delta_obj.get("seq").and_then(|v| v.as_u64()), Some(11));
        assert_eq!(
            delta_obj.get("baseStateSeq").and_then(|v| v.as_u64()),
            Some(10)
        );
        assert_eq!(
            delta_obj.get("monotonicMs").and_then(|v| v.as_u64()),
            Some(55_050)
        );
        let telemetry = delta_obj
            .get("telemetry")
            .and_then(|v| v.as_object())
            .expect("telemetry object");
        assert!(telemetry.contains_key("power"));
        assert!(telemetry.contains_key("raw_trainer_speed"));
        assert!(!telemetry.contains_key("cadence"));
        let vk = delta_obj
            .get("virtual_kinematics")
            .and_then(|v| v.as_object())
            .expect("virtual_kinematics");
        assert!(!vk.contains_key("route_offset_meters"));
        assert!(delta_obj.contains_key("current_lap"));
        assert!(delta_obj.contains_key("activity_clock"));
        assert!(delta_obj.contains_key("segment_clock"));

        // 2. CommandSettled must wrap settlement and optionally include snapshot.
        let settled_json = serde_json::to_value(&frames[2]).expect("serialize command_settled");
        let settled_obj = settled_json.as_object().expect("json object");
        assert_eq!(
            settled_obj.get("kind").and_then(|v| v.as_str()),
            Some("command_settled")
        );
        let settlement = settled_obj
            .get("settlement")
            .and_then(|v| v.as_object())
            .expect("nested settlement object");
        assert_eq!(
            settlement.get("request_id").and_then(|v| v.as_str()),
            Some("req-100")
        );
        assert_eq!(
            settlement.get("outcome").and_then(|v| v.as_str()),
            Some("confirmed")
        );
        assert!(!settlement.contains_key("error_code"));
        assert!(settled_obj.contains_key("snapshot"));
    }

    #[test]
    fn diagnostic_push_events_and_engine_conversion_match_wire_schema() {
        let dev_frame = BridgePushEvent::from(EnginePushEvent::DeviceEvent(serde_json::json!({
            "type": "disconnected",
            "kind": "trainer"
        })));
        let dev_json = serde_json::to_value(&dev_frame).expect("serialize device_event");
        assert_eq!(dev_json["kind"], "device_event");
        assert_eq!(dev_json["event"]["type"], "disconnected");
        assert_eq!(dev_json["event"]["kind"], "trainer");

        let warn_frame = BridgePushEvent::from(EnginePushEvent::Warning {
            code: "CONTROL_STATE_UNCERTAIN".to_string(),
            message: "control state uncertain".to_string(),
            details: Some(serde_json::json!({ "opcode": "free_ride" })),
        });
        let warn_json = serde_json::to_value(&warn_frame).expect("serialize warning");
        assert_eq!(warn_json["kind"], "warning");
        assert_eq!(warn_json["code"], "CONTROL_STATE_UNCERTAIN");
        assert_eq!(warn_json["message"], "control state uncertain");
        assert_eq!(warn_json["details"]["opcode"], "free_ride");
    }
}
