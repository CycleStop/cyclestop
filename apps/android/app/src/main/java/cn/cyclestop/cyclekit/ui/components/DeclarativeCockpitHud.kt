package cn.cyclestop.cyclekit.ui.components

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.packs.HudPackEntry
import cn.cyclestop.cyclekit.packs.HudWidgetDescriptor
import cn.cyclestop.cyclekit.packs.OpenPackValidator
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.ThemeSkinCompiler
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Explicit read-only state for every projected HUD metric field.
 * Strictly distinguishes live values, true zero values, missing values, expired/stale values,
 * and disconnected sensors (`spec/asset-packs/v0.1` §4.4).
 */
enum class TelemetryFieldState {
    LIVE,
    ZERO,
    MISSING,
    STALE,
    DISCONNECTED,
}

@Immutable
data class ProjectedMetricValue(
    val state: TelemetryFieldState,
    val numericValue: Double? = null,
    val formattedText: String,
    val unit: String = "",
)

/**
 * Strictly immutable read-only telemetry projection consumed by declarative Cockpit HUD packs.
 * Contains ONLY the 7 whitelisted read-only fields (`elapsedSec` required + `powerW`,
 * `heartRateBpm`, `cadenceRpm`, `gradePct`, `progress01`, optional `speedKmh`).
 * Zero BLE write handles, zero control commands, zero device/user IDs.
 */
@Immutable
data class HudTelemetryProjection(
    val seq: Long,
    val projectedAtMonoMs: Long,
    val elapsedSec: ProjectedMetricValue,
    val powerW: ProjectedMetricValue,
    val heartRateBpm: ProjectedMetricValue,
    val cadenceRpm: ProjectedMetricValue,
    val gradePct: ProjectedMetricValue,
    val progress01: ProjectedMetricValue,
    val speedKmh: ProjectedMetricValue,
) {
    fun fieldByBind(bind: String?): ProjectedMetricValue? = when (bind) {
        "elapsedSec" -> elapsedSec
        "powerW" -> powerW
        "heartRateBpm" -> heartRateBpm
        "cadenceRpm" -> cadenceRpm
        "gradePct" -> gradePct
        "progress01" -> progress01
        "speedKmh" -> speedKmh
        else -> null
    }
}

@Immutable
data class HudRectDp(
    val left: Double,
    val top: Double,
    val right: Double,
    val bottom: Double,
) {
    val width: Double get() = (right - left).coerceAtLeast(0.0)
    val height: Double get() = (bottom - top).coerceAtLeast(0.0)

    fun overlaps(other: HudRectDp): Boolean =
        left < other.right && right > other.left && top < other.bottom && bottom > other.top
}

@Immutable
data class DeclarativeHudLayoutPlan(
    val topOffsetDp: Double,
    val startOffsetDp: Double,
    val endReservedDp: Double,
    val bottomReservedDp: Double,
    val maxWidthDp: Double,
    val maxHeightDp: Double,
    val compactFallback: Boolean,
    val hiddenByNarrowDrawer: Boolean = false,
    val hudRect: HudRectDp,
)

/**
 * Pure JVM-testable layout resolver computing the guaranteed non-overlapping safe region for
 * [DeclarativeHudOverlay] relative to:
 * - Top-right 4-button toolbar (`246dp x 60dp`)
 * - 3-tier A2+A1 `InRideSettingsDrawer` (when open)
 * - Zero-blur bottom-left `CockpitFpsPill` (when visible)
 * - Host-locked top safety alert / paused banner & bottom `CockpitControlDock`
 *
 * Automatically falls back to compact narrow-screen geometry when available width or height is tight.
 */
object DeclarativeHudViewportMath {
    const val SIDE_INSET_DP: Double = 12.0
    const val TOP_TOOLBAR_WIDTH_DP: Double = 246.0
    const val TOP_TOOLBAR_HEIGHT_DP: Double = 60.0
    const val FPS_PILL_HEIGHT_DP: Double = 24.0
    const val SAFETY_ALERT_HEIGHT_DP: Double = 58.0
    const val GAP_DP: Double = 10.0

    fun resolve(
        viewportWidthDp: Double,
        viewportHeightDp: Double,
        settingsDrawerOpen: Boolean,
        drawerWidthDp: Double = 0.0,
        drawerTrailingOffsetDp: Double = 12.0,
        drawerTopOffsetDp: Double = TOP_TOOLBAR_HEIGHT_DP + GAP_DP,
        drawerHeightDp: Double = 0.0,
        showFpsPill: Boolean = false,
        bottomSafetyDockHeightDp: Double = 96.0,
        safetyAlertOrPausedVisible: Boolean = false,
        drawerOverlaysHud: Boolean = false,
    ): DeclarativeHudLayoutPlan {
        val safeW = viewportWidthDp.coerceAtLeast(320.0)
        val safeH = viewportHeightDp.coerceAtLeast(320.0)

        // Top clearance: always below top toolbar / safety alert band so HUD never collides with
        // top-right toolbar or top-center safety alert/paused banner.
        val topBandHeight = if (safetyAlertOrPausedVisible) {
            TOP_TOOLBAR_HEIGHT_DP + SAFETY_ALERT_HEIGHT_DP + GAP_DP
        } else {
            TOP_TOOLBAR_HEIGHT_DP + GAP_DP
        }

        // Bottom clearance: strictly above host safety dock + optional zero-blur FPS pill
        val fpsReservation = if (showFpsPill) FPS_PILL_HEIGHT_DP + GAP_DP else 0.0
        val bottomReserved = bottomSafetyDockHeightDp + fpsReservation + GAP_DP

        // When settings drawer enters narrow overlay mode at TopEnd, yield the TopEnd HUD cleanly
        // so the drawer never overlaps telemetry cards (Codex P1-2).
        if (settingsDrawerOpen && drawerOverlaysHud) {
            return DeclarativeHudLayoutPlan(
                topOffsetDp = topBandHeight,
                startOffsetDp = SIDE_INSET_DP,
                endReservedDp = SIDE_INSET_DP,
                bottomReservedDp = bottomReserved,
                maxWidthDp = 0.0,
                maxHeightDp = 0.0,
                compactFallback = true,
                hiddenByNarrowDrawer = true,
                hudRect = HudRectDp(0.0, 0.0, 0.0, 0.0),
            )
        }

        // Trailing clearance: when A2+A1 settings drawer is open, reserve full drawer width + trailing inset + gap
        val endReserved = if (settingsDrawerOpen && drawerWidthDp > 0.0) {
            drawerWidthDp + drawerTrailingOffsetDp + GAP_DP
        } else {
            SIDE_INSET_DP
        }

        val rawAvailableW = safeW - SIDE_INSET_DP - endReserved
        val rawAvailableH = safeH - topBandHeight - bottomReserved

        // Narrow-screen fallback when A2+A1 settings drawer leaves < 160dp beside it:
        // Try stacking below the drawer; if still too tight, yield viewport to the drawer cleanly
        // (host safety top layer stays locked & visible) so HUD NEVER collides with the drawer.
        if (settingsDrawerOpen && rawAvailableW < 160.0) {
            val belowDrawerTop = max(topBandHeight, drawerTopOffsetDp + drawerHeightDp + GAP_DP)
            val belowDrawerH = safeH - belowDrawerTop - bottomReserved
            val fullWidth = (safeW - SIDE_INSET_DP * 2.0).coerceAtLeast(160.0)
            if (drawerHeightDp > 0.0 && belowDrawerH >= 96.0) {
                val clampedW = min(fullWidth, 280.0)
                return DeclarativeHudLayoutPlan(
                    topOffsetDp = belowDrawerTop,
                    startOffsetDp = SIDE_INSET_DP,
                    endReservedDp = SIDE_INSET_DP,
                    bottomReservedDp = bottomReserved,
                    maxWidthDp = clampedW,
                    maxHeightDp = belowDrawerH,
                    compactFallback = true,
                    hiddenByNarrowDrawer = false,
                    hudRect = HudRectDp(
                        left = SIDE_INSET_DP,
                        top = belowDrawerTop,
                        right = SIDE_INSET_DP + clampedW,
                        bottom = belowDrawerTop + belowDrawerH,
                    ),
                )
            }
            return DeclarativeHudLayoutPlan(
                topOffsetDp = topBandHeight,
                startOffsetDp = SIDE_INSET_DP,
                endReservedDp = endReserved,
                bottomReservedDp = bottomReserved,
                maxWidthDp = 0.0,
                maxHeightDp = 0.0,
                compactFallback = true,
                hiddenByNarrowDrawer = true,
                hudRect = HudRectDp(0.0, 0.0, 0.0, 0.0),
            )
        }

        val availableW = rawAvailableW.coerceAtLeast(160.0)
        val availableH = rawAvailableH.coerceAtLeast(96.0)
        val compact = availableW < 280.0 || safeW < 600.0 || availableH < 150.0
        val targetMaxW = if (compact) {
            min(availableW, 280.0)
        } else {
            min(availableW, 440.0)
        }

        val rect = HudRectDp(
            left = SIDE_INSET_DP,
            top = topBandHeight,
            right = SIDE_INSET_DP + targetMaxW,
            bottom = topBandHeight + availableH,
        )
        return DeclarativeHudLayoutPlan(
            topOffsetDp = topBandHeight,
            startOffsetDp = SIDE_INSET_DP,
            endReservedDp = endReserved,
            bottomReservedDp = bottomReserved,
            maxWidthDp = targetMaxW,
            maxHeightDp = availableH,
            compactFallback = compact,
            hiddenByNarrowDrawer = false,
            hudRect = rect,
        )
    }
}

/**
 * Pure read-only projector and <=10Hz monotonic-clock rate limiter with:
 * 1. Monotonic sequence & monotonic timestamp guard (never uses wall clock).
 * 2. Trailing-frame pending buffer so the final throttled state is flushed as soon as `minIntervalMs`
 *    elapses and is never lost.
 * 3. Active staleness/disconnect aging on [tick] even when upstream `seq` stops advancing entirely.
 *
 * Never mutates [RideUiSnapshot] or upstream telemetry state.
 */
class HudTelemetryProjector(
    requestedRefreshHz: Double = 10.0,
) {
    val effectiveRefreshHz: Double = requestedRefreshHz.coerceIn(1.0, 10.0)
    val minIntervalMs: Long = max(100L, (1000.0 / effectiveRefreshHz).roundToInt().toLong())

    private data class PendingFrame(
        val snapshot: RideUiSnapshot,
        val progressFraction01: Double?,
    )

    private var lastSeq: Long = -1L
    private var lastObservedMonoMs: Long = Long.MIN_VALUE
    private var lastProjectedMonoMs: Long = Long.MIN_VALUE
    private var lastProjected: HudTelemetryProjection? = null
    private var lastReceived: PendingFrame? = null
    private var pendingTrailing: PendingFrame? = null

    private var lastLivePowerMonoMs: Long = -1L
    private var lastLiveCadenceMonoMs: Long = -1L
    private var lastLiveHrMonoMs: Long = -1L
    private var lastLiveSpeedMonoMs: Long = -1L

    fun current(): HudTelemetryProjection? = lastProjected

    fun hasPendingTrailingFrame(): Boolean = pendingTrailing != null

    /**
     * Offers a new telemetry snapshot at monotonic timestamp [nowMonoMs].
     * - Drops backward monotonic timestamps or regressed `seq`.
     * - If throttled within [minIntervalMs], buffers as trailing frame for [tick] flush.
     */
    fun offer(
        snapshot: RideUiSnapshot,
        progressFraction01: Double?,
        nowMonoMs: Long,
        forceImmediate: Boolean = false,
    ): HudTelemetryProjection {
        val prev = lastProjected
        if (prev != null) {
            if (nowMonoMs < lastObservedMonoMs || (snapshot.seq > 0L && lastSeq > 0L && snapshot.seq < lastSeq)) {
                return prev
            }
        }
        val seqAdvanced = snapshot.seq > lastSeq || lastSeq < 0L
        lastObservedMonoMs = nowMonoMs
        if (snapshot.seq > lastSeq) {
            lastSeq = snapshot.seq
        }
        if (seqAdvanced) {
            recordFreshMetricTimestamps(snapshot, nowMonoMs)
        }
        val frame = PendingFrame(snapshot, progressFraction01)
        lastReceived = frame

        if (prev != null && !forceImmediate && (nowMonoMs - lastProjectedMonoMs) < minIntervalMs) {
            pendingTrailing = frame
            return prev
        }

        pendingTrailing = null
        val next = projectWithMonotonicAging(frame.snapshot, frame.progressFraction01, nowMonoMs)
        lastProjectedMonoMs = nowMonoMs
        lastProjected = next
        return next
    }

    /**
     * Periodic monotonic wakeup (e.g., every 100ms–250ms) that:
     * 1. Flushes any buffered trailing frame once [minIntervalMs] has elapsed.
     * 2. Re-evaluates staleness/disconnect even if upstream `seq` stopped completely.
     */
    fun tick(nowMonoMs: Long): HudTelemetryProjection? {
        val prev = lastProjected
        if (prev != null && nowMonoMs < lastObservedMonoMs) {
            return prev
        }
        if (nowMonoMs > lastObservedMonoMs) {
            lastObservedMonoMs = nowMonoMs
        }
        val trailing = pendingTrailing
        if (trailing != null && (prev == null || (nowMonoMs - lastProjectedMonoMs) >= minIntervalMs)) {
            pendingTrailing = null
            val flushed = projectWithMonotonicAging(trailing.snapshot, trailing.progressFraction01, nowMonoMs)
            lastProjectedMonoMs = nowMonoMs
            lastProjected = flushed
            return flushed
        }
        val latest = lastReceived ?: return prev
        if (prev != null && (nowMonoMs - lastProjectedMonoMs) < minIntervalMs) {
            return prev
        }
        val aged = projectWithMonotonicAging(latest.snapshot, latest.progressFraction01, nowMonoMs)
        val stateChanged = prev == null ||
            aged.powerW != prev.powerW ||
            aged.heartRateBpm != prev.heartRateBpm ||
            aged.cadenceRpm != prev.cadenceRpm ||
            aged.speedKmh != prev.speedKmh ||
            aged.elapsedSec != prev.elapsedSec ||
            aged.gradePct != prev.gradePct ||
            aged.progress01 != prev.progress01
        if (stateChanged) {
            lastProjectedMonoMs = nowMonoMs
            lastProjected = aged
            return aged
        }
        return prev
    }

    private fun recordFreshMetricTimestamps(snapshot: RideUiSnapshot, nowMonoMs: Long) {
        if (snapshot.powerCurrent && (snapshot.powerAgeSec ?: 0.0) <= POWER_CADENCE_STALE_SEC) {
            lastLivePowerMonoMs = nowMonoMs
        }
        if (snapshot.cadenceCurrent && (snapshot.cadenceAgeSec ?: 0.0) <= POWER_CADENCE_STALE_SEC) {
            lastLiveCadenceMonoMs = nowMonoMs
        }
        if (snapshot.hrCurrent && (snapshot.hrAgeSec ?: 0.0) <= HR_STALE_SEC) {
            lastLiveHrMonoMs = nowMonoMs
        }
        if (snapshot.speedCurrent || (snapshot.powerCurrent && (snapshot.powerAgeSec ?: 0.0) <= POWER_CADENCE_STALE_SEC)) {
            lastLiveSpeedMonoMs = nowMonoMs
        }
    }

    private fun effectiveAgeSec(reportedAgeSec: Double?, lastLiveMonoMs: Long, nowMonoMs: Long): Double? {
        val silenceSec = if (lastLiveMonoMs >= 0L && nowMonoMs >= lastLiveMonoMs) {
            (nowMonoMs - lastLiveMonoMs) / 1000.0
        } else null
        return when {
            reportedAgeSec != null && silenceSec != null -> max(reportedAgeSec, silenceSec)
            reportedAgeSec != null -> reportedAgeSec
            else -> silenceSec
        }
    }

    private fun projectWithMonotonicAging(
        snapshot: RideUiSnapshot,
        progressFraction01: Double?,
        nowMonoMs: Long,
    ): HudTelemetryProjection = projectImmutable(
        snapshot = snapshot,
        progressFraction01 = progressFraction01,
        nowMonoMs = nowMonoMs,
        powerAgeOverrideSec = effectiveAgeSec(snapshot.powerAgeSec, lastLivePowerMonoMs, nowMonoMs),
        cadenceAgeOverrideSec = effectiveAgeSec(snapshot.cadenceAgeSec, lastLiveCadenceMonoMs, nowMonoMs),
        hrAgeOverrideSec = effectiveAgeSec(snapshot.hrAgeSec, lastLiveHrMonoMs, nowMonoMs),
        speedSilenceAgeSec = effectiveAgeSec(null, lastLiveSpeedMonoMs, nowMonoMs),
    )

    companion object {
        const val MISSING_PLACEHOLDER = "--"
        const val POWER_CADENCE_STALE_SEC = 2.5
        const val HR_STALE_SEC = 5.0

        fun projectImmutable(
            snapshot: RideUiSnapshot,
            progressFraction01: Double?,
            nowMonoMs: Long,
            powerAgeOverrideSec: Double? = snapshot.powerAgeSec,
            cadenceAgeOverrideSec: Double? = snapshot.cadenceAgeSec,
            hrAgeOverrideSec: Double? = snapshot.hrAgeSec,
            speedSilenceAgeSec: Double? = null,
        ): HudTelemetryProjection {
            val elapsed = max(snapshot.elapsedSeconds, snapshot.elapsedS)
            val elapsedMetric = when {
                !elapsed.isFinite() || elapsed < 0.0 ->
                    ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER)
                elapsed == 0.0 ->
                    ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "00:00")
                else ->
                    ProjectedMetricValue(TelemetryFieldState.LIVE, elapsed, formatHudClock(elapsed))
            }

            val hasPowerSource = !snapshot.trainerAddress.isNullOrBlank() || !snapshot.cpsAddress.isNullOrBlank()
            val powerMetric = projectSensorInt(
                hasDevice = hasPowerSource,
                seq = snapshot.seq,
                isCurrent = snapshot.powerCurrent,
                ageSec = powerAgeOverrideSec,
                staleLimitSec = POWER_CADENCE_STALE_SEC,
                value = snapshot.powerW,
                unit = "W",
            )

            val hasHrSource = !snapshot.hrAddress.isNullOrBlank()
            val hrMetric = projectHrInt(
                hasDevice = hasHrSource,
                seq = snapshot.seq,
                isCurrent = snapshot.hrCurrent,
                ageSec = hrAgeOverrideSec,
                value = snapshot.heartRateBpm,
            )

            val hasCadenceSource = hasPowerSource || !snapshot.cscAddress.isNullOrBlank()
            val cadenceMetric = projectSensorInt(
                hasDevice = hasCadenceSource,
                seq = snapshot.seq,
                isCurrent = snapshot.cadenceCurrent,
                ageSec = cadenceAgeOverrideSec,
                staleLimitSec = POWER_CADENCE_STALE_SEC,
                value = snapshot.cadenceRpm,
                unit = "rpm",
            )

            val rawGrade = snapshot.manualSimGradePct ?: snapshot.gradePct
            val gradeMetric = when {
                !rawGrade.isFinite() ->
                    ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER, "%")
                rawGrade == 0.0 ->
                    ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "0.0%", "%")
                else ->
                    ProjectedMetricValue(
                        TelemetryFieldState.LIVE,
                        rawGrade,
                        String.format(Locale.US, "%+.1f%%", rawGrade),
                        "%",
                    )
            }

            val progressMetric = when {
                progressFraction01 == null || !progressFraction01.isFinite() ->
                    ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER, "%")
                progressFraction01 <= 0.0 ->
                    ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "0%", "%")
                else -> {
                    val clamped = progressFraction01.coerceIn(0.0, 1.0)
                    ProjectedMetricValue(
                        TelemetryFieldState.LIVE,
                        clamped,
                        "${(clamped * 100.0).roundToInt()}%",
                        "%",
                    )
                }
            }

            val speedKmhVal = snapshot.speedMps * 3.6
            val speedTimedOut = speedSilenceAgeSec != null && speedSilenceAgeSec > POWER_CADENCE_STALE_SEC
            val speedMetric = when {
                !hasPowerSource && snapshot.seq == 0L ->
                    ProjectedMetricValue(TelemetryFieldState.DISCONNECTED, null, MISSING_PLACEHOLDER, "km/h")
                snapshot.seq == 0L || !speedKmhVal.isFinite() ->
                    ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER, "km/h")
                speedTimedOut || (!snapshot.speedCurrent && !snapshot.powerCurrent) ->
                    ProjectedMetricValue(TelemetryFieldState.STALE, null, MISSING_PLACEHOLDER, "km/h")
                speedKmhVal <= 0.0 ->
                    ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "0.0", "km/h")
                else ->
                    ProjectedMetricValue(
                        TelemetryFieldState.LIVE,
                        speedKmhVal,
                        String.format(Locale.US, "%.1f", speedKmhVal),
                        "km/h",
                    )
            }

            return HudTelemetryProjection(
                seq = snapshot.seq,
                projectedAtMonoMs = nowMonoMs,
                elapsedSec = elapsedMetric,
                powerW = powerMetric,
                heartRateBpm = hrMetric,
                cadenceRpm = cadenceMetric,
                gradePct = gradeMetric,
                progress01 = progressMetric,
                speedKmh = speedMetric,
            )
        }

        private fun projectSensorInt(
            hasDevice: Boolean,
            seq: Long,
            isCurrent: Boolean,
            ageSec: Double?,
            staleLimitSec: Double,
            value: Int,
            unit: String,
        ): ProjectedMetricValue {
            if (!hasDevice && seq == 0L) {
                return ProjectedMetricValue(TelemetryFieldState.DISCONNECTED, null, MISSING_PLACEHOLDER, unit)
            }
            if (ageSec != null && ageSec > staleLimitSec) {
                return ProjectedMetricValue(TelemetryFieldState.STALE, null, MISSING_PLACEHOLDER, unit)
            }
            if (!isCurrent) {
                return ProjectedMetricValue(
                    state = if (!hasDevice) TelemetryFieldState.DISCONNECTED else TelemetryFieldState.STALE,
                    numericValue = null,
                    formattedText = MISSING_PLACEHOLDER,
                    unit = unit,
                )
            }
            if (value < 0) {
                return ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER, unit)
            }
            return if (value == 0) {
                ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "0", unit)
            } else {
                ProjectedMetricValue(TelemetryFieldState.LIVE, value.toDouble(), value.toString(), unit)
            }
        }

        private fun projectHrInt(
            hasDevice: Boolean,
            seq: Long,
            isCurrent: Boolean,
            ageSec: Double?,
            value: Int,
        ): ProjectedMetricValue {
            if (!hasDevice && !isCurrent && value <= 0) {
                return ProjectedMetricValue(TelemetryFieldState.DISCONNECTED, null, MISSING_PLACEHOLDER, "bpm")
            }
            if (ageSec != null && ageSec > HR_STALE_SEC) {
                return ProjectedMetricValue(TelemetryFieldState.STALE, null, MISSING_PLACEHOLDER, "bpm")
            }
            if (!isCurrent) {
                return ProjectedMetricValue(
                    state = if (seq == 0L && !hasDevice) TelemetryFieldState.DISCONNECTED else TelemetryFieldState.STALE,
                    numericValue = null,
                    formattedText = MISSING_PLACEHOLDER,
                    unit = "bpm",
                )
            }
            if (value < 0) {
                return ProjectedMetricValue(TelemetryFieldState.MISSING, null, MISSING_PLACEHOLDER, "bpm")
            }
            return if (value == 0) {
                ProjectedMetricValue(TelemetryFieldState.ZERO, 0.0, "0", "bpm")
            } else {
                ProjectedMetricValue(TelemetryFieldState.LIVE, value.toDouble(), value.toString(), "bpm")
            }
        }

        private fun formatHudClock(seconds: Double): String {
            val whole = seconds.roundToInt().coerceAtLeast(0)
            val h = whole / 3600
            val m = (whole % 3600) / 60
            val s = whole % 60
            return if (h > 0) {
                String.format(Locale.US, "%d:%02d:%02d", h, m, s)
            } else {
                String.format(Locale.US, "%02d:%02d", m, s)
            }
        }

        fun normalizeRingFraction(bind: String?, metric: ProjectedMetricValue?): Float {
            if (metric == null || metric.numericValue == null || metric.state == TelemetryFieldState.MISSING ||
                metric.state == TelemetryFieldState.STALE || metric.state == TelemetryFieldState.DISCONNECTED
            ) {
                return 0f
            }
            val v = metric.numericValue
            val frac = when (bind) {
                "powerW" -> v / 400.0
                "heartRateBpm" -> (v - 60.0) / 140.0
                "cadenceRpm" -> v / 120.0
                "speedKmh" -> v / 60.0
                "gradePct" -> (v + 5.0) / 20.0
                "progress01" -> v
                "elapsedSec" -> (v % 3600.0) / 3600.0
                else -> 0.0
            }
            return frac.toFloat().coerceIn(0f, 1f)
        }
    }
}

/**
 * Pure declarative Cockpit HUD renderer consuming a validated [HudPackEntry] and read-only
 * [HudTelemetryProjection].
 *
 * Hard safety & visual invariants:
 * - Zero blur / zero backdrop-filter / zero shadow blur (`scrim` is solid alpha-composited dark base).
 * - Forced `tabularNums` (`fontFeatureSettings = "tnum"`).
 * - Input passthrough: zero clickable / pointer modifiers.
 * - Zero BLE write interface or control triggers.
 * - Monotonic clock (`SystemClock.elapsedRealtime()`) with trailing-frame flush and periodic
 *   staleness/disconnect refresh even when upstream `seq` stops.
 * - Renders `ring` with real `Canvas` arc geometry (never text-only).
 * - Mutually exclusive with legacy 3D HUD instruments; bounded by [DeclarativeHudLayoutPlan].
 */
fun HudTelemetryProjection.toV2Frame(): cn.cyclestop.cyclekit.hudv2.HudV2TelemetryFrame {
    fun toReading(field: String, m: ProjectedMetricValue): cn.cyclestop.cyclekit.hudv2.HudV2MetricReading {
        val status = when (m.state) {
            TelemetryFieldState.LIVE -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE
            TelemetryFieldState.ZERO -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.ZERO
            TelemetryFieldState.MISSING -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.MISSING
            TelemetryFieldState.STALE -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.STALE
            TelemetryFieldState.DISCONNECTED -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.DISCONNECTED
        }
        return cn.cyclestop.cyclekit.hudv2.HudV2MetricReading(
            field = field,
            value = m.numericValue,
            formatted = m.formattedText,
            unit = m.unit,
            status = status,
        )
    }
    return cn.cyclestop.cyclekit.hudv2.HudV2TelemetryFrame(
        fields = mapOf(
            "elapsedSec" to toReading("elapsedSec", elapsedSec),
            "powerW" to toReading("powerW", powerW),
            "heartRateBpm" to toReading("heartRateBpm", heartRateBpm),
            "cadenceRpm" to toReading("cadenceRpm", cadenceRpm),
            "gradePct" to toReading("gradePct", gradePct),
            "progress01" to toReading("progress01", progress01),
            "speedKmh" to toReading("speedKmh", speedKmh),
        ),
    )
}

@Composable
fun rememberHudV2FrameAndHistory(
    hudPack: HudPackEntry,
    rideState: RideUiSnapshot,
    progressFraction01: Double?,
): Pair<cn.cyclestop.cyclekit.hudv2.HudV2TelemetryFrame, List<Double>> {
    val projector = remember(hudPack.layoutName, hudPack.refreshHz) {
        HudTelemetryProjector(hudPack.refreshHz)
    }
    var projection by remember(projector) {
        mutableStateOf(
            projector.offer(
                snapshot = rideState,
                progressFraction01 = progressFraction01,
                nowMonoMs = SystemClock.elapsedRealtime(),
                forceImmediate = true,
            ),
        )
    }
    val latestRideState by rememberUpdatedState(rideState)
    val latestProgress by rememberUpdatedState(progressFraction01)

    LaunchedEffect(
        rideState.seq,
        rideState.powerW,
        rideState.powerCurrent,
        rideState.heartRateBpm,
        rideState.hrCurrent,
        rideState.cadenceRpm,
        rideState.cadenceCurrent,
        rideState.gradePct,
        rideState.speedMps,
        rideState.speedCurrent,
        rideState.elapsedSeconds,
        rideState.elapsedS,
        rideState.trainerAddress,
        rideState.hrAddress,
        progressFraction01,
    ) {
        projection = projector.offer(
            snapshot = latestRideState,
            progressFraction01 = latestProgress,
            nowMonoMs = SystemClock.elapsedRealtime(),
        )
    }

    LaunchedEffect(projector) {
        val tickDelayMs = max(100L, projector.minIntervalMs)
        while (isActive) {
            delay(tickDelayMs)
            val ticked = projector.tick(SystemClock.elapsedRealtime())
            if (ticked != null && ticked != projection) {
                projection = ticked
            }
        }
    }

    var hrHistory by remember(hudPack.layoutName) { mutableStateOf(emptyList<Double>()) }
    LaunchedEffect(projection.seq, projection.heartRateBpm) {
        val hr = projection.heartRateBpm
        hrHistory = if (hr.state == TelemetryFieldState.LIVE && hr.numericValue != null) {
            (hrHistory + hr.numericValue).takeLast(32)
        } else if (hr.state == TelemetryFieldState.DISCONNECTED || hr.state == TelemetryFieldState.STALE) {
            emptyList()
        } else {
            hrHistory
        }
    }
    return remember(projection) { projection.toV2Frame() } to hrHistory
}

@Composable
fun DeclarativeHudOverlay(
    hudPack: HudPackEntry,
    rideState: RideUiSnapshot,
    progressFraction01: Double?,
    layoutPlan: DeclarativeHudLayoutPlan,
    modifier: Modifier = Modifier,
    ftpWatts: Int = 260,
    weightKg: Double = 70.0,
    targetWatts: Double? = null,
    cadenceTarget: ClosedFloatingPointRange<Double>? = null,
    isFreeRide: Boolean = false,
    isCourseMode: Boolean = false,
    altitudeMeters: Double? = null,
    totalAscentMeters: Double? = null,
    difficultyPercent: Int = 100,
    intensityPercent: Int = 100,
) {
    val compositionMode = remember(hudPack) {
        cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(hudPack)
    }
    if (compositionMode != cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.GENERIC_GRID) {
        val (v2Frame, hrHistory) = rememberHudV2FrameAndHistory(hudPack, rideState, progressFraction01)
        val v2Context = remember(
            ftpWatts,
            weightKg,
            targetWatts,
            cadenceTarget,
            isFreeRide,
            isCourseMode,
            altitudeMeters,
            totalAscentMeters,
            difficultyPercent,
            intensityPercent,
            hrHistory,
        ) {
            cn.cyclestop.cyclekit.hudv2.HudV2RenderContext(
                ftpW = ftpWatts.toDouble().coerceAtLeast(80.0),
                maxHrBpm = 190.0,
                weightKg = weightKg.coerceAtLeast(35.0),
                targetWatts = targetWatts,
                cadenceTarget = cadenceTarget,
                isFreeRide = isFreeRide,
                isCourseMode = isCourseMode,
                altitudeMeters = altitudeMeters,
                totalAscentMeters = totalAscentMeters,
                difficultyPercent = difficultyPercent,
                intensityPercent = intensityPercent,
                historyByField = if (hrHistory.isNotEmpty()) mapOf("heartRateBpm" to hrHistory) else emptyMap(),
            )
        }
        when (compositionMode) {
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.WATCHMAKER_DUAL_RING ->
                cn.cyclestop.cyclekit.hudv2.DualRingSportHudCompose(
                    isChrono = false,
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.CHRONO_DUAL_RING ->
                cn.cyclestop.cyclekit.hudv2.DualRingSportHudCompose(
                    isChrono = true,
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.DIGITS_STEALTH ->
                cn.cyclestop.cyclekit.hudv2.KineticDigitsHudCompose(
                    isProBlock = false,
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.DIGITS_PROBLOCK ->
                cn.cyclestop.cyclekit.hudv2.KineticDigitsHudCompose(
                    isProBlock = true,
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING ->
                cn.cyclestop.cyclekit.hudv2.ActionWingRightGaugeCompose(
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_AERO ->
                cn.cyclestop.cyclekit.hudv2.ActionAeroRightGaugeCompose(
                    frame = v2Frame,
                    ctx = v2Context,
                    compact = layoutPlan.compactFallback,
                    modifier = modifier,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.GENERIC_GRID -> Unit
        }
        return
    }

    val projector = remember(hudPack.layoutName, hudPack.refreshHz) {
        HudTelemetryProjector(hudPack.refreshHz)
    }
    var projection by remember(projector) {
        mutableStateOf(
            projector.offer(
                snapshot = rideState,
                progressFraction01 = progressFraction01,
                nowMonoMs = SystemClock.elapsedRealtime(),
                forceImmediate = true,
            )
        )
    }

    val latestRideState by rememberUpdatedState(rideState)
    val latestProgress by rememberUpdatedState(progressFraction01)

    // Offer updates using monotonic clock (never wall clock)
    LaunchedEffect(
        rideState.seq,
        rideState.powerW,
        rideState.powerCurrent,
        rideState.heartRateBpm,
        rideState.hrCurrent,
        rideState.cadenceRpm,
        rideState.cadenceCurrent,
        rideState.gradePct,
        rideState.speedMps,
        rideState.speedCurrent,
        rideState.elapsedSeconds,
        rideState.elapsedS,
        rideState.trainerAddress,
        rideState.hrAddress,
        progressFraction01,
    ) {
        projection = projector.offer(
            snapshot = latestRideState,
            progressFraction01 = latestProgress,
            nowMonoMs = SystemClock.elapsedRealtime(),
        )
    }

    // Periodic monotonic wakeup: flushes buffered trailing frames AND refreshes STALE/DISCONNECTED
    // transitions even when upstream `seq` completely stops advancing.
    LaunchedEffect(projector) {
        val tickDelayMs = max(100L, projector.minIntervalMs)
        while (isActive) {
            delay(tickDelayMs)
            val ticked = projector.tick(SystemClock.elapsedRealtime())
            if (ticked != null && ticked != projection) {
                projection = ticked
            }
        }
    }

    val scrimRgb = remember(hudPack.scrim.color) {
        ThemeSkinCompiler.parseComposeColor(hudPack.scrim.color) ?: Color(0xFF0F172A)
    }
    val scrimColor = scrimRgb.copy(alpha = hudPack.scrim.opacity.toFloat().coerceIn(0.35f, 0.95f))
    val textColor = remember(hudPack.typography.textColor) {
        ThemeSkinCompiler.parseComposeColor(hudPack.typography.textColor) ?: CycleStopCockpitColors.ink
    }
    val accentColor = remember(hudPack.typography.accentColor) {
        ThemeSkinCompiler.parseComposeColor(hudPack.typography.accentColor) ?: CycleStopCockpitColors.cyan
    }
    val trackColor = remember(hudPack.typography.trackColor) {
        ThemeSkinCompiler.parseComposeColor(hudPack.typography.trackColor) ?: CycleStopCockpitColors.muted
    }

    val isV2Pack = hudPack.schemaVersion.startsWith("0.2")
    val v2Rows = remember(hudPack) {
        if (isV2Pack) cn.cyclestop.cyclekit.hudv2.CockpitHudGridProjection.resolveRows(hudPack) else emptyList()
    }
    val widgetsByRow = remember(hudPack.widgets) {
        hudPack.widgets.groupBy { it.grid.row }.toSortedMap()
    }

    // Maintain bounded rolling HR history for v0.2 sparklines; clear immediately on disconnect/stale.
    var hrHistory by remember(hudPack.layoutName) { mutableStateOf(emptyList<Double>()) }
    LaunchedEffect(projection.seq, projection.heartRateBpm) {
        val hr = projection.heartRateBpm
        hrHistory = if (hr.state == TelemetryFieldState.LIVE && hr.numericValue != null) {
            (hrHistory + hr.numericValue).takeLast(32)
        } else if (hr.state == TelemetryFieldState.DISCONNECTED || hr.state == TelemetryFieldState.STALE) {
            emptyList()
        } else {
            hrHistory
        }
    }

    // Zero-blur translucent dark scrim container, input-passthrough (zero pointer modifiers),
    // strictly bounded by `layoutPlan` so zero collision with toolbar / A2+A1 drawer / FPS / safety layer.
    Column(
        modifier = modifier
            .widthIn(min = 160.dp, max = layoutPlan.maxWidthDp.dp)
            .heightIn(max = layoutPlan.maxHeightDp.dp)
            .clip(RoundedCornerShape(CycleStopRadii.lg))
            .background(scrimColor)
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.lg))
            .padding(
                horizontal = if (layoutPlan.compactFallback) 8.dp else 10.dp,
                vertical = if (layoutPlan.compactFallback) 6.dp else 8.dp,
            ),
        verticalArrangement = Arrangement.spacedBy(if (layoutPlan.compactFallback) 4.dp else 6.dp),
    ) {
        if (isV2Pack) {
            val v2Frame = remember(projection) {
                fun toReading(field: String, m: ProjectedMetricValue): cn.cyclestop.cyclekit.hudv2.HudV2MetricReading {
                    val status = when (m.state) {
                        TelemetryFieldState.LIVE -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE
                        TelemetryFieldState.ZERO -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.ZERO
                        TelemetryFieldState.MISSING -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.MISSING
                        TelemetryFieldState.STALE -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.STALE
                        TelemetryFieldState.DISCONNECTED -> cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.DISCONNECTED
                    }
                    return cn.cyclestop.cyclekit.hudv2.HudV2MetricReading(
                        field = field,
                        value = m.numericValue,
                        formatted = m.formattedText,
                        unit = m.unit,
                        status = status,
                    )
                }
                cn.cyclestop.cyclekit.hudv2.HudV2TelemetryFrame(
                    fields = mapOf(
                        "elapsedSec" to toReading("elapsedSec", projection.elapsedSec),
                        "powerW" to toReading("powerW", projection.powerW),
                        "heartRateBpm" to toReading("heartRateBpm", projection.heartRateBpm),
                        "cadenceRpm" to toReading("cadenceRpm", projection.cadenceRpm),
                        "gradePct" to toReading("gradePct", projection.gradePct),
                        "progress01" to toReading("progress01", projection.progress01),
                        "speedKmh" to toReading("speedKmh", projection.speedKmh),
                    ),
                )
            }
            val v2Context = remember(hrHistory) {
                cn.cyclestop.cyclekit.hudv2.HudV2RenderContext(
                    ftpW = 260.0,
                    maxHrBpm = 190.0,
                    historyByField = if (hrHistory.isNotEmpty()) mapOf("heartRateBpm" to hrHistory) else emptyMap(),
                )
            }
            for (row in v2Rows) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(if (layoutPlan.compactFallback) 4.dp else 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (widget in row.widgets) {
                        cn.cyclestop.cyclekit.hudv2.HudV2PrimitiveRenderer(
                            widget = widget,
                            frame = v2Frame,
                            context = v2Context,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        } else {
            for ((_, rowWidgets) in widgetsByRow) {
                val ordered = rowWidgets.sortedBy { it.grid.col }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(if (layoutPlan.compactFallback) 6.dp else 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (widget in ordered) {
                        val weight = widget.grid.colSpan.coerceAtLeast(1).toFloat()
                        DeclarativeHudWidgetCell(
                            widget = widget,
                            projection = projection,
                            textColor = textColor,
                            accentColor = accentColor,
                            trackColor = trackColor,
                            compact = layoutPlan.compactFallback,
                            modifier = Modifier.weight(weight),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DeclarativeHudWidgetCell(
    widget: HudWidgetDescriptor,
    projection: HudTelemetryProjection,
    textColor: Color,
    accentColor: Color,
    trackColor: Color,
    compact: Boolean,
    modifier: Modifier = Modifier,
) {
    val fg = widget.foregroundColor?.let { ThemeSkinCompiler.parseComposeColor(it) } ?: textColor
    when (widget.kind) {
        "label" -> {
            val safeText = widget.text?.takeIf { it.isNotBlank() && !OpenPackValidator.containsForbiddenLegacyTerm(it) }
                ?: widget.emptyFallback
                ?: "--"
            val labelFontSize = when {
                compact && safeText.length <= 6 -> 9.5.sp
                compact -> 9.sp
                else -> 11.sp
            }
            Text(
                text = safeText,
                style = tabularStyle(
                    TextStyle(
                        color = fg,
                        fontSize = labelFontSize,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 0.sp,
                    )
                ),
                maxLines = 1,
                softWrap = false,
                overflow = if (widget.hostTruncate) TextOverflow.Ellipsis else TextOverflow.Clip,
                modifier = modifier.widthIn(min = if (safeText.length <= 6) 36.dp else 28.dp),
            )
        }
        "bar" -> {
            val metric = projection.fieldByBind(widget.bind)
            val fraction = (metric?.numericValue?.toFloat() ?: 0f).coerceIn(0f, 1f)
            Column(
                modifier = modifier,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = hudBindLabelZh(widget.bind),
                        color = trackColor,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                    Text(
                        text = metric?.formattedText ?: "--",
                        style = tabularStyle(TextStyle(color = fg, fontSize = 11.sp, fontWeight = FontWeight.Bold)),
                        maxLines = 1,
                    )
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.pill))
                        .background(trackColor.copy(alpha = 0.35f)),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(fraction)
                            .fillMaxHeight()
                            .background(accentColor),
                    )
                }
            }
        }
        "ring" -> {
            val metric = projection.fieldByBind(widget.bind)
            val fraction = HudTelemetryProjector.normalizeRingFraction(widget.bind, metric)
            val stateHint = when (metric?.state) {
                TelemetryFieldState.DISCONNECTED -> "断连"
                TelemetryFieldState.STALE -> "过期"
                TelemetryFieldState.MISSING -> "缺测"
                else -> metric?.unit.orEmpty()
            }
            val ringSizeDp = if (compact) 46.dp else 60.dp
            Column(
                modifier = modifier,
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Box(
                    modifier = Modifier.size(ringSizeDp),
                    contentAlignment = Alignment.Center,
                ) {
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        val strokePx = if (compact) 4.dp.toPx() else 5.dp.toPx()
                        val inset = strokePx / 2f
                        val arcSize = Size(size.width - strokePx, size.height - strokePx)
                        val topLeft = Offset(inset, inset)
                        drawArc(
                            color = trackColor.copy(alpha = 0.35f),
                            startAngle = 135f,
                            sweepAngle = 270f,
                            useCenter = false,
                            topLeft = topLeft,
                            size = arcSize,
                            style = Stroke(width = strokePx, cap = StrokeCap.Round),
                        )
                        if (fraction > 0f) {
                            drawArc(
                                color = accentColor,
                                startAngle = 135f,
                                sweepAngle = 270f * fraction,
                                useCenter = false,
                                topLeft = topLeft,
                                size = arcSize,
                                style = Stroke(width = strokePx, cap = StrokeCap.Round),
                            )
                        }
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = metric?.formattedText ?: "--",
                            style = tabularStyle(
                                TextStyle(
                                    color = if (metric?.state == TelemetryFieldState.LIVE) fg else trackColor,
                                    fontSize = if (compact) 11.sp else 13.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                )
                            ),
                            maxLines = 1,
                            softWrap = false,
                        )
                        if (stateHint.isNotBlank()) {
                            Text(
                                text = stateHint,
                                color = trackColor,
                                fontSize = 8.5.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                            )
                        }
                    }
                }
                Text(
                    text = hudBindLabelZh(widget.bind),
                    color = trackColor,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        else -> {
            // "number" numeric telemetry display
            val metric = projection.fieldByBind(widget.bind)
            val stateHint = when (metric?.state) {
                TelemetryFieldState.DISCONNECTED -> "断连"
                TelemetryFieldState.STALE -> "过期"
                TelemetryFieldState.MISSING -> "缺测"
                else -> metric?.unit.orEmpty()
            }
            val valueColor = when (metric?.state) {
                TelemetryFieldState.LIVE -> if (widget.slot == "primary") accentColor else fg
                TelemetryFieldState.ZERO -> fg
                else -> trackColor
            }
            Column(
                modifier = modifier,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = hudBindLabelZh(widget.bind),
                    color = trackColor,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    Text(
                        text = metric?.formattedText ?: "--",
                        style = tabularStyle(
                            TextStyle(
                                color = valueColor,
                                fontSize = when {
                                    compact -> 13.sp
                                    widget.slot == "primary" -> 22.sp
                                    else -> 15.sp
                                },
                                fontWeight = FontWeight.ExtraBold,
                            )
                        ),
                        maxLines = 1,
                        softWrap = false,
                    )
                    if (stateHint.isNotBlank()) {
                        Text(
                            text = stateHint,
                            color = trackColor,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            modifier = Modifier.padding(bottom = 2.dp),
                        )
                    }
                }
            }
        }
    }
}

private fun hudBindLabelZh(bind: String?): String = when (bind) {
    "elapsedSec" -> "用时"
    "powerW" -> "功率"
    "heartRateBpm" -> "心率"
    "cadenceRpm" -> "踏频"
    "gradePct" -> "坡度"
    "progress01" -> "进度"
    "speedKmh" -> "速度"
    else -> "指标"
}

/**
 * Deterministic read-only HUD mini preview card for Android Settings (Codex P1-4),
 * 1:1 aligned with iPadOS `HudPackMiniPreviewView`: renders the exact declarative `HudV2`
 * composition inside a fixed dark `#0D1117` zero-blur container so Light & Dark Settings
 * themes both show crisp, high-contrast dial ticks and tabular numbers.
 */
@Composable
fun HudPackMiniPreviewCompose(
    hudPack: cn.cyclestop.cyclekit.packs.LoadedPack<HudPackEntry>,
    modifier: Modifier = Modifier,
) {
    val compositionMode = remember(hudPack.entry) {
        cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(hudPack.entry)
    }
    val previewFrame = remember {
        cn.cyclestop.cyclekit.hudv2.HudV2TelemetryFrame(
            fields = mapOf(
                "elapsedSec" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("elapsedSec", 742.0, "12:22", "", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "powerW" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("powerW", 228.0, "228", "W", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "heartRateBpm" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("heartRateBpm", 154.0, "154", "bpm", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "cadenceRpm" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("cadenceRpm", 89.0, "89", "rpm", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "gradePct" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("gradePct", 5.8, "+5.8%", "%", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "progress01" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("progress01", 0.62, "62%", "%", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
                "speedKmh" to cn.cyclestop.cyclekit.hudv2.HudV2MetricReading("speedKmh", 26.4, "26.4", "km/h", cn.cyclestop.cyclekit.hudv2.HudV2FieldStatus.LIVE),
            ),
        )
    }
    val previewCtx = remember {
        cn.cyclestop.cyclekit.hudv2.HudV2RenderContext(
            ftpW = 260.0,
            maxHrBpm = 190.0,
            weightKg = 70.0,
            targetWatts = 230.0,
            isFreeRide = false,
            isCourseMode = false,
            altitudeMeters = 186.0,
            difficultyPercent = 100,
            intensityPercent = 100,
            historyByField = mapOf("heartRateBpm" to listOf(142.0, 146.0, 149.0, 152.0, 155.0, 154.0)),
        )
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color(0xFF0D1117))
            .border(1.dp, Color(0x1AFFFFFF), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        when (compositionMode) {
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.WATCHMAKER_DUAL_RING ->
                cn.cyclestop.cyclekit.hudv2.DualRingSportHudCompose(
                    isChrono = false,
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.CHRONO_DUAL_RING ->
                cn.cyclestop.cyclekit.hudv2.DualRingSportHudCompose(
                    isChrono = true,
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.DIGITS_STEALTH ->
                cn.cyclestop.cyclekit.hudv2.KineticDigitsHudCompose(
                    isProBlock = false,
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.DIGITS_PROBLOCK ->
                cn.cyclestop.cyclekit.hudv2.KineticDigitsHudCompose(
                    isProBlock = true,
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING ->
                cn.cyclestop.cyclekit.hudv2.ActionWingRightGaugeCompose(
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_AERO ->
                cn.cyclestop.cyclekit.hudv2.ActionAeroRightGaugeCompose(
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.GENERIC_GRID ->
                cn.cyclestop.cyclekit.hudv2.KineticDigitsHudCompose(
                    isProBlock = false,
                    frame = previewFrame,
                    ctx = previewCtx,
                    compact = true,
                )
        }
    }
}
