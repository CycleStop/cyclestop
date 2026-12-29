package cn.cyclestop.cyclekit.ui

import androidx.compose.runtime.Immutable
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.squad.SquadActivityState
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.squad.SquadPhase
import cn.cyclestop.cyclekit.squad.SquadRideKind
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Pure UI-layer specification for a solo segment local pacer (0..5 pacers, 1.5..6.0 W/kg).
 * Persisted inside [ActiveRideConfig.localPacers] and driven strictly in the UI process so
 * `:ride` BLE/FTMS control and `native/` Rust core remain 100% untouched (Blueprint §3.4).
 */
@Immutable
data class LocalPacerSpec(
    val id: String,
    val slot: Int,
    val targetWkg: Double,
    val colorHex: String,
) {
    val label: String
        get() = "配速兔 #$slot"
}

object LocalPacerDefaults {
    const val MAX_LOCAL_PACERS = 5
    const val MIN_WKG = 1.5
    const val MAX_WKG = 6.0
    const val DEFAULT_STEP_WKG = 0.1

    val PALETTE_HEX = listOf(
        "#06B6D4", // Cyan
        "#F59E0B", // Amber
        "#10B981", // Emerald
        "#8B5CF6", // Violet
        "#EC4899", // Rose
    )

    private val PRESET_WKG_LADDER = listOf(2.5, 3.0, 3.5, 4.0, 4.5)

    fun clampWkg(raw: Double): Double {
        if (!raw.isFinite()) return 3.0
        val stepped = (raw * 10.0).roundToInt() / 10.0
        return stepped.coerceIn(MIN_WKG, MAX_WKG)
    }

    fun nextDefaultPacer(existing: List<LocalPacerSpec>): LocalPacerSpec? {
        if (existing.size >= MAX_LOCAL_PACERS) return null
        val usedSlots = existing.map { it.slot }.toSet()
        val nextSlot = (1..MAX_LOCAL_PACERS).firstOrNull { it !in usedSlots } ?: return null
        val wkg = PRESET_WKG_LADDER.getOrElse(existing.size) { 3.0 }
        val color = PALETTE_HEX[(nextSlot - 1) % PALETTE_HEX.size]
        return LocalPacerSpec(
            id = "local-pacer-$nextSlot",
            slot = nextSlot,
            targetWkg = clampWkg(wkg),
            colorHex = color,
        )
    }
}

/**
 * Pure JVM cycling climb physics & local pacer kinematics engine (zero Android dependencies).
 *
 * Uses the standard outdoor cycling power balance:
 * `P_wheel = P_rider * eta = (F_gravity + F_rolling + F_aero) * v`
 * where:
 * - `F_gravity = m * g * sin(atan(grade))`
 * - `F_rolling = Crr * m * g * cos(atan(grade))`
 * - `F_aero    = 0.5 * rho * CdA * v^2`
 */
object LocalPacerPhysics {
    private const val GRAVITY_MPS2 = 9.80665
    private const val DRIVETRAIN_EFFICIENCY = 0.97
    private const val ROLLING_RESISTANCE_CRR = 0.004
    private const val AIR_DENSITY_RHO = 1.225
    private const val CDA_M2 = 0.32
    private const val BIKE_AND_GEAR_MASS_KG = 8.5
    private const val MIN_SPEED_MPS = 1.0
    private const val MAX_SPEED_MPS = 22.0

    /**
     * Solves steady-state road speed (m/s) for a rider sustaining [watts] on [gradePct] slope.
     */
    fun solveSteadySpeedMps(
        watts: Double,
        gradePct: Double,
        riderWeightKg: Double = 70.0,
    ): Double {
        val safeWatts = watts.coerceIn(30.0, 2000.0) * DRIVETRAIN_EFFICIENCY
        val totalMassKg = riderWeightKg.coerceIn(35.0, 150.0) + BIKE_AND_GEAR_MASS_KG
        val slope = gradePct.coerceIn(-15.0, 25.0) / 100.0
        val theta = atan(slope)
        val fGravity = totalMassKg * GRAVITY_MPS2 * sin(theta)
        val fRolling = ROLLING_RESISTANCE_CRR * totalMassKg * GRAVITY_MPS2 * cos(theta)
        val fConst = fGravity + fRolling
        val aeroK = 0.5 * AIR_DENSITY_RHO * CDA_M2

        // Monotonic power(v) = fConst * v + aeroK * v^3 for v >= 0.5 (even on descents, clamp lower bound).
        var lo = MIN_SPEED_MPS
        var hi = MAX_SPEED_MPS
        fun powerAt(v: Double): Double = fConst * v + aeroK * v * v * v
        if (powerAt(lo) >= safeWatts) return lo
        if (powerAt(hi) <= safeWatts) return hi
        repeat(24) {
            val mid = (lo + hi) * 0.5
            if (powerAt(mid) < safeWatts) lo = mid else hi = mid
        }
        return ((lo + hi) * 0.5).coerceIn(MIN_SPEED_MPS, MAX_SPEED_MPS)
    }

    fun sampleRouteGradePct(route: CatalogRoute?, distanceMeters: Double): Double {
        if (route == null) return 0.0
        val profile = route.profileGrade
        if (profile.isEmpty()) return route.avgGradePct
        val step = route.stepMeters.coerceAtLeast(1.0)
        val clamped = distanceMeters.coerceIn(0.0, route.totalTrackMeters.coerceAtLeast(1.0))
        val exactIdx = clamped / step
        val lo = exactIdx.toInt().coerceIn(0, profile.lastIndex)
        val hi = (lo + 1).coerceIn(0, profile.lastIndex)
        val frac = (exactIdx - lo).coerceIn(0.0, 1.0)
        return profile[lo] + (profile[hi] - profile[lo]) * frac
    }
}

data class LocalPacerRuntimeState(
    val spec: LocalPacerSpec,
    val sMeters: Double,
    val speedMps: Double = 0.0,
    val powerWatts: Int = 0,
    val elapsedSec: Double = 0.0,
    val completed: Boolean = false,
    val finalSegmentSec: Double? = null,
)

/**
 * Pure UI-layer stateful simulator advancing 0..5 local pacers along a [CatalogRoute].
 * Pacers hold at `segmentStartMeters` while the rider is in warmup/pre-start, advance smoothly
 * while riding, pause when the rider pauses, and stop cleanly at `segmentEndMeters`.
 */
class LocalPacerKinematicsEngine(
    specs: List<LocalPacerSpec>,
    private val route: CatalogRoute?,
    private val riderWeightKg: Double,
) {
    private val safeWeightKg = riderWeightKg.coerceIn(35.0, 150.0)
    private val startGateMeters: Double = (route?.segmentStartMeters ?: 0.0).coerceAtLeast(0.0)
    private val finishGateMeters: Double = run {
        val rawEnd = route?.segmentEndMeters ?: 0.0
        val fallback = route?.totalTrackMeters ?: route?.distanceMeters ?: 10_000.0
        if (rawEnd > startGateMeters + 10.0) rawEnd else max(startGateMeters + 100.0, fallback)
    }
    private val segmentId: String = route?.segmentId.orEmpty()

    private val states: MutableList<LocalPacerRuntimeState> = specs
        .take(LocalPacerDefaults.MAX_LOCAL_PACERS)
        .map { spec ->
            val watts = (spec.targetWkg * safeWeightKg).roundToInt().coerceAtLeast(60)
            LocalPacerRuntimeState(
                spec = spec,
                sMeters = startGateMeters,
                speedMps = 0.0,
                powerWatts = watts,
            )
        }
        .toMutableList()

    private var seqCounter: Int = 0

    fun isEmpty(): Boolean = states.isEmpty()

    fun snapshotStates(): List<LocalPacerRuntimeState> = states.toList()

    /**
     * Advances all local pacers by [dtSeconds].
     * When [active] is false (paused, waiting_for_motion, or still in warmup before start gate),
     * pacers hold position with zero speed so they never jump ahead prematurely.
     */
    fun step(dtSeconds: Double, active: Boolean) {
        if (states.isEmpty() || !active || !dtSeconds.isFinite() || dtSeconds <= 0.0) return
        val dt = dtSeconds.coerceIn(0.0, 1.0)
        seqCounter += 1
        for (i in states.indices) {
            val cur = states[i]
            if (cur.completed) continue
            val gradePct = LocalPacerPhysics.sampleRouteGradePct(route, cur.sMeters)
            val watts = (cur.spec.targetWkg * safeWeightKg).coerceAtLeast(60.0)
            val speed = LocalPacerPhysics.solveSteadySpeedMps(
                watts = watts,
                gradePct = gradePct,
                riderWeightKg = safeWeightKg,
            )
            val nextS = min(finishGateMeters, cur.sMeters + speed * dt)
            val nextElapsed = cur.elapsedSec + dt
            val finished = nextS >= finishGateMeters - 0.05
            states[i] = cur.copy(
                sMeters = nextS,
                speedMps = if (finished) 0.0 else speed,
                powerWatts = watts.roundToInt(),
                elapsedSec = nextElapsed,
                completed = finished,
                finalSegmentSec = if (finished) nextElapsed else null,
            )
        }
    }

    /**
     * Projects local pacers directly into [SquadPeer3d] so both `CycleKit3dProtocol.buildSquadPeersMessageJson`
     * and `SegmentElevationDockCanvas` / `SquadCard` render them with zero duplicate protocol.
     */
    fun toPeers3d(nowMs: Long = System.currentTimeMillis()): List<SquadPeer3d> {
        return states.map { st ->
            SquadPeer3d(
                peerId = st.spec.id,
                userId = st.spec.id,
                displayName = String.format(java.util.Locale.US, "兔#%d %.1fW/kg", st.spec.slot, st.spec.targetWkg),
                slot = st.spec.slot,
                online = true,
                stale = false,
                ready = true,
                trainerReady = true,
                rideKind = SquadRideKind.SEGMENT_SIM,
                activeSegmentId = segmentId,
                sMeters = st.sMeters,
                speedMps = st.speedMps,
                powerWatts = st.powerWatts,
                wkg = st.spec.targetWkg,
                cadenceRpm = if (st.completed || st.speedMps <= 0.1) 0 else 86,
                isCoasting = st.completed,
                phase = if (st.completed) SquadPhase.COOLDOWN else SquadPhase.IN_SEGMENT,
                activityState = if (st.completed) SquadActivityState.PAUSED else SquadActivityState.RUNNING,
                segmentElapsedSec = st.elapsedSec,
                completed = st.completed,
                finalSegmentSec = st.finalSegmentSec,
                cleanEffort = true,
                seq = seqCounter,
                lastStateAtMs = nowMs,
                isSelf = false,
                isLocalPacer = true,
                color = st.spec.colorHex,
                targetWkg = st.spec.targetWkg,
            )
        }
    }
}
