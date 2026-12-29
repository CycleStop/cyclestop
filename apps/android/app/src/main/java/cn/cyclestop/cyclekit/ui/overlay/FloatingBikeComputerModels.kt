package cn.cyclestop.cyclekit.ui.overlay

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Serializable step descriptor passed across the `:ride` AIDL boundary so the
 * isolated-process floating bike computer can render the proportional 7-zone progress bar
 * without holding any Activity or ViewModel reference.
 */
data class FloatingWorkoutStepSpec(
    val durationSeconds: Int,
    val startFtpRatio: Double?,
    val endFtpRatio: Double?
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("durationSeconds", durationSeconds)
        if (startFtpRatio != null) put("startFtpRatio", startFtpRatio)
        if (endFtpRatio != null) put("endFtpRatio", endFtpRatio)
    }

    companion object {
        fun fromJson(obj: JSONObject): FloatingWorkoutStepSpec? {
            val dur = obj.optInt("durationSeconds", 0)
            if (dur <= 0) return null
            val start = if (obj.has("startFtpRatio") && !obj.isNull("startFtpRatio")) {
                obj.optDouble("startFtpRatio", Double.NaN).takeIf { it.isFinite() }
            } else {
                null
            }
            val end = if (obj.has("endFtpRatio") && !obj.isNull("endFtpRatio")) {
                obj.optDouble("endFtpRatio", Double.NaN).takeIf { it.isFinite() }
            } else {
                null
            }
            return FloatingWorkoutStepSpec(dur, start, end)
        }
    }
}

/**
 * Immutable session context sent once when entering floating bike computer mode.
 * Zero Activity / ViewModel / Context references.
 */
data class FloatingOverlayLaunchConfig(
    val title: String,
    val isSimMode: Boolean,
    val isFreeRide: Boolean,
    val ftpWatts: Int,
    val intensityPercent: Int,
    val trainerDifficultyPercent: Int,
    val workoutTotalSeconds: Int,
    val segmentLengthMeters: Double,
    val workoutSteps: List<FloatingWorkoutStepSpec> = emptyList()
) {
    fun toJsonString(): String = JSONObject().apply {
        put("title", title)
        put("isSimMode", isSimMode)
        put("isFreeRide", isFreeRide)
        put("ftpWatts", ftpWatts.coerceAtLeast(80))
        put("intensityPercent", intensityPercent.coerceIn(50, 125))
        put("trainerDifficultyPercent", trainerDifficultyPercent.coerceIn(30, 100))
        put("workoutTotalSeconds", workoutTotalSeconds.coerceAtLeast(0))
        put("segmentLengthMeters", segmentLengthMeters.coerceAtLeast(0.0))
        val arr = JSONArray()
        workoutSteps.forEach { arr.put(it.toJson()) }
        put("workoutSteps", arr)
    }.toString()

    companion object {
        fun fromJsonString(raw: String?): FloatingOverlayLaunchConfig {
            val obj = runCatching { JSONObject(raw.orEmpty()) }.getOrNull() ?: JSONObject()
            val stepsArr = obj.optJSONArray("workoutSteps")
            val steps = buildList {
                if (stepsArr != null) {
                    for (i in 0 until stepsArr.length()) {
                        val item = stepsArr.optJSONObject(i) ?: continue
                        FloatingWorkoutStepSpec.fromJson(item)?.let(::add)
                    }
                }
            }
            return FloatingOverlayLaunchConfig(
                title = obj.optString("title", "骑行训练").ifBlank { "骑行训练" },
                isSimMode = obj.optBoolean("isSimMode", false),
                isFreeRide = obj.optBoolean("isFreeRide", false),
                ftpWatts = obj.optInt("ftpWatts", 250).coerceAtLeast(80),
                intensityPercent = obj.optInt("intensityPercent", 100).coerceIn(50, 125),
                trainerDifficultyPercent = obj.optInt("trainerDifficultyPercent", 100).coerceIn(30, 100),
                workoutTotalSeconds = obj.optInt("workoutTotalSeconds", 0).coerceAtLeast(0),
                segmentLengthMeters = obj.optDouble("segmentLengthMeters", 0.0)
                    .takeIf { it.isFinite() && it >= 0.0 } ?: 0.0,
                workoutSteps = steps
            )
        }
    }
}

/**
 * Live read-only state emitted by `RideForegroundService` into the floating overlay `ComposeView`.
 * Follows Diana D2 data honesty: stale/disconnected sensors are represented as `null` (`—`).
 */
data class FloatingBikeComputerSnapshot(
    val title: String = "骑行训练",
    val isSimMode: Boolean = false,
    val isFreeRide: Boolean = false,
    val isPaused: Boolean = false,
    val ftpWatts: Int = 250,
    val powerWatts: Int? = null,
    val targetWatts: Int? = null,
    val heartRateBpm: Int? = null,
    val cadenceRpm: Int? = null,
    val gradePct: Double? = null,
    val elapsedSeconds: Double = 0.0,
    val timelineSeconds: Double = 0.0,
    val stepRemainingSeconds: Double? = null,
    val workoutTotalSeconds: Int = 0,
    val segmentRemainingMeters: Double? = null,
    val segmentProgressFraction: Float = 0f,
    val intensityPercent: Int = 100,
    val trainerDifficultyPercent: Int = 100,
    val canAdjustControl: Boolean = true,
    val workoutSteps: List<FloatingWorkoutStepSpec> = emptyList(),
    val statusHint: String? = null
)

/**
 * Pure decision model for the toolbar floating-overlay button click.
 */
enum class FloatingOverlayPermissionDecision {
    SHOW_PERMISSION_DIALOG,
    ENTER_OVERLAY
}

object FloatingOverlayDecisionEngine {
    fun resolveClick(canDrawOverlays: Boolean): FloatingOverlayPermissionDecision =
        if (canDrawOverlays) {
            FloatingOverlayPermissionDecision.ENTER_OVERLAY
        } else {
            FloatingOverlayPermissionDecision.SHOW_PERMISSION_DIALOG
        }
}

/**
 * Pure screen-coordinate bounds clamping and edge-snapping math for the floating overlay window.
 * Keeps the card inside safe insets (cutout, status bar, navigation bar, and bottom subtitle guard).
 */
data class FloatingOverlaySafeBounds(
    val screenWidthPx: Int,
    val screenHeightPx: Int,
    val safeLeftPx: Int,
    val safeTopPx: Int,
    val safeRightPx: Int,
    val safeBottomPx: Int
)

data class FloatingOverlayPosition(
    val x: Int,
    val y: Int
)

object FloatingOverlayBoundsCalculator {

    fun defaultPosition(
        bounds: FloatingOverlaySafeBounds,
        windowWidthPx: Int,
        windowHeightPx: Int,
        marginPx: Int
    ): FloatingOverlayPosition {
        // Default anchor: top-right safe area so subtitles at bottom and center video stay clear.
        val rawX = bounds.screenWidthPx - bounds.safeRightPx - windowWidthPx - marginPx
        val rawY = bounds.safeTopPx + marginPx
        return clamp(rawX, rawY, bounds, windowWidthPx, windowHeightPx, marginPx)
    }

    fun clamp(
        x: Int,
        y: Int,
        bounds: FloatingOverlaySafeBounds,
        windowWidthPx: Int,
        windowHeightPx: Int,
        marginPx: Int
    ): FloatingOverlayPosition {
        val minX = bounds.safeLeftPx + marginPx
        val maxX = (bounds.screenWidthPx - bounds.safeRightPx - windowWidthPx - marginPx)
            .coerceAtLeast(minX)
        val minY = bounds.safeTopPx + marginPx
        val maxY = (bounds.screenHeightPx - bounds.safeBottomPx - windowHeightPx - marginPx)
            .coerceAtLeast(minY)
        return FloatingOverlayPosition(
            x = x.coerceIn(minX, maxX),
            y = y.coerceIn(minY, maxY)
        )
    }

    /**
     * Snaps horizontally to the nearest safe left/right edge upon drag release while preserving Y
     * within safe vertical margins.
     */
    fun snapToNearestHorizontalEdge(
        x: Int,
        y: Int,
        bounds: FloatingOverlaySafeBounds,
        windowWidthPx: Int,
        windowHeightPx: Int,
        marginPx: Int
    ): FloatingOverlayPosition {
        val clamped = clamp(x, y, bounds, windowWidthPx, windowHeightPx, marginPx)
        val minX = bounds.safeLeftPx + marginPx
        val maxX = (bounds.screenWidthPx - bounds.safeRightPx - windowWidthPx - marginPx)
            .coerceAtLeast(minX)
        val distLeft = abs(clamped.x - minX)
        val distRight = abs(maxX - clamped.x)
        val snappedX = if (distLeft <= distRight) minX else maxX
        return FloatingOverlayPosition(x = snappedX, y = clamped.y)
    }

    fun formatDurationMmSs(seconds: Double): String {
        val clamped = seconds.takeIf { it.isFinite() && it > 0.0 }?.roundToInt() ?: 0
        val hrs = clamped / 3600
        val mins = (clamped % 3600) / 60
        val secs = clamped % 60
        return if (hrs > 0) {
            String.format(java.util.Locale.US, "%d:%02d:%02d", hrs, mins, secs)
        } else {
            String.format(java.util.Locale.US, "%02d:%02d", mins, secs)
        }
    }
}
