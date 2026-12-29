package cn.cyclestop.cyclekit.ride

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TelemetryDeltaParserTest {

    @Test
    fun parsesAuthoritativeRustTelemetryDeltaJson() {
        // Real Rust TelemetryDelta structure from native/cyclekit-core/src/domain.rs
        val rustDeltaJson = """
            {
              "seq": 42,
              "baseStateSeq": 5,
              "monotonicMs": 123456,
              "telemetry": {
                "power": {
                  "value": 236.6,
                  "source": "ftms",
                  "received_at": "2026-12-19T12:00:00Z",
                  "received_age_seconds": 0.12,
                  "current": true
                },
                "cadence": {
                  "value": 91.4,
                  "source": "ftms",
                  "received_at": "2026-12-19T12:00:00Z",
                  "received_age_seconds": 0.12,
                  "current": true
                },
                "heart_rate": {
                  "value": 154.0,
                  "source": "hr",
                  "received_at": "2026-12-19T12:00:00Z",
                  "received_age_seconds": 0.2,
                  "current": true
                },
                "speed": {
                  "value": 36.0,
                  "source": "virtual",
                  "received_at": "2026-12-19T12:00:00Z",
                  "received_age_seconds": 0.12,
                  "current": true
                }
              },
              "virtual_kinematics": {
                "enabled": true,
                "route_id": "featured-climb",
                "motion_state": "pedaling",
                "speed_mps": 9.85,
                "speed_kmh": 35.46,
                "distance_meters": 4821.5,
                "route_s_meters": 4821.5,
                "altitude_meters": 182.0,
                "grade_ratio": 0.045,
                "grade_percent": 4.5,
                "total_ascent_meters": 140.0,
                "total_descent_meters": 12.0
              },
              "current_lap": {
                "lap_index": 1,
                "label": "Main",
                "phase": "workout_step",
                "timer_seconds": 612.0,
                "distance_meters": 4821.5,
                "ascent_meters": 140.0,
                "load_points": 28.4
              },
              "activity_clock": {
                "elapsed_seconds": 615.5,
                "timeline_seconds": 615.5,
                "resolved_intent_target_watts": 240
              }
            }
        """.trimIndent()

        val parsed = TelemetryDeltaParser.parse(rustDeltaJson)
        assertEquals(42L, parsed.seq)
        assertEquals(237, parsed.powerW)
        assertEquals(91, parsed.cadenceRpm)
        assertEquals(154, parsed.heartRateBpm)
        assertEquals(9.85, parsed.speedMps, 0.001)
        assertEquals(4.5, parsed.gradePct, 0.001)
        assertEquals(4821.5, parsed.distanceM, 0.001)
        assertEquals(615.5, parsed.elapsedS, 0.001)
        assertEquals(240, parsed.targetWatts)
        assertEquals(28.4, parsed.loadPoints, 0.001)
        assertEquals(140.0, parsed.totalAscentM, 0.001)
        assertEquals(4821.5, parsed.routeSMeters, 0.001)
        assertEquals("featured-climb", parsed.activeRouteId)

        // Partial delta with omitted optional fields preserves previous metrics
        val partialDelta = """
            {
              "seq": 43,
              "baseStateSeq": 5,
              "monotonicMs": 123506,
              "telemetry": {
                "power": { "value": 241.0, "current": true }
              },
              "segment_clock": {
                "route_s_meters": 4850.0,
                "turnaround_progress": 0.45
              },
              "activity": {
                "state": "running",
                "workout_id": "wk-m1-test"
              }
            }
        """.trimIndent()
        val updated = TelemetryDeltaParser.parse(partialDelta, parsed)
        assertEquals(43L, updated.seq)
        assertEquals(241, updated.powerW)
        assertEquals(154, updated.heartRateBpm)
        assertEquals(91, updated.cadenceRpm)
        assertEquals(4821.5, updated.distanceM, 0.001)
        assertEquals(140.0, updated.totalAscentM, 0.001)
        assertEquals(4850.0, updated.routeSMeters, 0.001)
        assertEquals("turning", updated.turnaroundState)
        assertEquals("running", updated.activityState)
        assertEquals("featured-climb", updated.activeRouteId)
        assertEquals("wk-m1-test", updated.activeWorkoutId)
    }

    @Test
    fun parsesSegmentPhaseAndLeadInToClimbGradeProgression() {
        val leadInDelta = """
            {
              "seq": 10,
              "virtual_kinematics": {
                "route_id": "csp-synth-short-climb",
                "speed_mps": 8.0,
                "distance_meters": 65.0,
                "route_s_meters": 65.0,
                "grade_percent": 0.0,
                "total_ascent_meters": 0.0
              },
              "current_lap": {
                "phase": "lead_in",
                "ascent_meters": 0.0
              },
              "segment_clock": {
                "route_s_meters": 65.0,
                "distance_to_start_meters": 135.0,
                "segment_distance_remaining_meters": 2355.0
              }
            }
        """.trimIndent()
        val p1 = TelemetryDeltaParser.parse(leadInDelta)
        assertEquals("lead_in", p1.lapPhase)
        assertEquals(0.0, p1.gradePct, 0.001)
        assertEquals(135.0, p1.distanceToStartM!!, 0.001)
        assertEquals(2355.0, p1.segmentRemainingM!!, 0.001)

        val climbDelta = """
            {
              "seq": 80,
              "virtual_kinematics": {
                "route_id": "csp-synth-short-climb",
                "speed_mps": 4.9,
                "distance_meters": 680.0,
                "route_s_meters": 680.0,
                "grade_percent": 6.4,
                "total_ascent_meters": 24.5
              },
              "current_lap": {
                "phase": "in_segment",
                "ascent_meters": 24.5
              },
              "segment_clock": {
                "route_s_meters": 680.0,
                "distance_to_start_meters": null,
                "segment_distance_remaining_meters": 1875.0
              }
            }
        """.trimIndent()
        val p2 = TelemetryDeltaParser.parse(climbDelta, p1)
        assertEquals("in_segment", p2.lapPhase)
        assertEquals(6.4, p2.gradePct, 0.001)
        assertEquals(24.5, p2.totalAscentM, 0.001)
        assertEquals(null, p2.distanceToStartM)
        assertEquals(1875.0, p2.segmentRemainingM!!, 0.001)
        assertEquals("", p2.turnaroundState)
    }

    @Test
    fun parsesErgSettlementConfirmedVsRejected() {
        val ok = TelemetryDeltaParser.parseErgSettlement(
            """{"target_watts":220,"outcome":"confirmed","opcode":5,"result_code":1}""",
            requestedWatts = 220
        )
        assertTrue(ok.ok)
        assertEquals(220, ok.targetWatts)
        assertEquals("confirmed", ok.outcome)
        assertEquals(1, ok.resultCode)

        val rejected = TelemetryDeltaParser.parseErgSettlement(
            """{"target_watts":350,"outcome":"rejected","opcode":5,"result_code":4,"error":"control_not_permitted"}""",
            requestedWatts = 350
        )
        assertFalse(rejected.ok)
        assertEquals("rejected", rejected.outcome)
        assertEquals(4, rejected.resultCode)
        assertEquals("control_not_permitted", rejected.error)
    }

    @Test
    fun parsesRichCurrentLapSegmentClockActivityClockAndAltitude() {
        val richDeltaJson = """
            {
              "seq": 205,
              "baseStateSeq": 12,
              "monotonicMs": 554433,
              "virtual_kinematics": {
                "enabled": true,
                "route_id": "csp-synth-short-climb",
                "motion_state": "pedaling",
                "speed_mps": 5.2,
                "speed_kmh": 18.72,
                "distance_meters": 1420.0,
                "route_s_meters": 1420.0,
                "altitude_meters": 134.8,
                "grade_percent": 7.2,
                "total_ascent_meters": 82.4,
                "total_descent_meters": 0.0
              },
              "current_lap": {
                "lap_index": 2,
                "label": "Featured Climb",
                "phase": "in_segment",
                "timer_seconds": 312.4,
                "distance_meters": 1220.0,
                "ascent_meters": 82.4,
                "avg_power_watts": 268.5,
                "avg_heart_rate_bpm": 162.0,
                "avg_speed_kmh": 17.8
              },
              "segment_clock": {
                "route_s_meters": 1420.0,
                "distance_to_start_meters": null,
                "segment_distance_covered_meters": 1220.0,
                "segment_distance_remaining_meters": 1335.0,
                "segment_timer_seconds": 284.6,
                "segment_elapsed_seconds": 284.6,
                "segment_avg_power_watts": 274.2,
                "segment_avg_heart_rate_bpm": 165.4,
                "vam_rolling_10s_m_per_h": 1042.5,
                "distance_to_turnaround_meters": 3890.0,
                "turnaround_progress": null,
                "active_sector": {
                  "index": 1,
                  "timer_seconds": 96.3,
                  "elapsed_seconds": 96.3,
                  "avg_power_watts": 280.0,
                  "avg_heart_rate_bpm": 168.0,
                  "avg_speed_kmh": 16.5,
                  "vam_m_per_h": 1120.0
                }
              },
              "activity_clock": {
                "elapsed_seconds": 340.0,
                "timeline_seconds": 335.5,
                "remaining_seconds": 1464.5,
                "step_elapsed_seconds": 115.5,
                "step_remaining_seconds": 184.5,
                "resolved_intent_target_watts": 275
              }
            }
        """.trimIndent()

        val parsed = TelemetryDeltaParser.parse(richDeltaJson)
        assertEquals(205L, parsed.seq)
        assertEquals(2, parsed.lapIndex)
        assertEquals("Featured Climb", parsed.lapLabel)
        assertEquals(312.4, parsed.lapTimerS, 0.001)
        assertEquals(1220.0, parsed.lapDistanceM, 0.001)
        assertEquals(268.5, parsed.lapAvgPowerW!!, 0.001)
        assertEquals(162.0, parsed.lapAvgHrBpm!!, 0.001)
        assertEquals(17.8, parsed.lapAvgSpeedKmh!!, 0.001)

        assertEquals(284.6, parsed.segmentTimerS, 0.001)
        assertEquals(1220.0, parsed.segmentCoveredM, 0.001)
        assertEquals(274.2, parsed.segmentAvgPowerW!!, 0.001)
        assertEquals(165.4, parsed.segmentAvgHrBpm!!, 0.001)
        assertEquals(1042.5, parsed.vamMPerH, 0.001)
        assertEquals(3890.0, parsed.distanceToTurnaroundM!!, 0.001)
        assertEquals(1, parsed.activeSectorIndex)
        assertEquals(96.3, parsed.activeSectorTimerS, 0.001)
        assertEquals(1120.0, parsed.activeSectorVam, 0.001)

        assertEquals(115.5, parsed.stepElapsedS!!, 0.001)
        assertEquals(184.5, parsed.stepRemainingS!!, 0.001)
        assertEquals(335.5, parsed.timelineS, 0.001)
        assertEquals(1464.5, parsed.remainingS!!, 0.001)
        assertEquals(134.8, parsed.altitudeM!!, 0.001)

        // Explicit null active_sector clears previous active sector
        val clearSectorDelta = """
            {
              "seq": 206,
              "segment_clock": {
                "route_s_meters": 2600.0,
                "active_sector": null
              }
            }
        """.trimIndent()
        val cleared = TelemetryDeltaParser.parse(clearSectorDelta, parsed)
        assertEquals(null, cleared.activeSectorIndex)
        assertEquals(0.0, cleared.activeSectorTimerS, 0.001)
        assertEquals(0.0, cleared.activeSectorVam, 0.001)
        assertEquals(134.8, cleared.altitudeM!!, 0.001)
    }
}
