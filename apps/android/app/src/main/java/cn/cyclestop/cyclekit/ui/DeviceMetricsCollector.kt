package cn.cyclestop.cyclekit.ui

import android.content.Context
import android.os.Build
import java.util.Locale
import kotlin.math.hypot

data class DeviceDisplayBaseline(
    val model: String,
    val manufacturer: String,
    val androidRelease: String,
    val sdkInt: Int,
    val widthPx: Int,
    val heightPx: Int,
    val widthDp: Float,
    val heightDp: Float,
    val density: Float,
    val densityDpi: Int,
    val estimatedDiagonalInches: Float,
    val aspectRatioText: String,
    val recommendedScaleFactor: Float
)

/**
 * Collects logical dp, density, pixel resolution, and estimated physical screen size
 * to calibrate the 8.8" 3:2 OPPO Pad Mini 1.0x UI baseline during M0.
 */
object DeviceMetricsCollector {
    /**
     * Exact short-side logical dp of the 8.8" 3:2 OPPO Pad Mini landscape baseline
     * (2520x1680 px @ 420 dpi / density 2.625 -> 960x640 dp = 1.00x).
     */
    const val BASELINE_SHORT_SIDE_DP = 640f
    const val MIN_SCALE_FACTOR = 1.0f
    const val MAX_SCALE_FACTOR = 1.28f

    fun computeRecommendedScaleFactor(widthDp: Float, heightDp: Float): Float {
        val minDp = minOf(widthDp, heightDp)
        if (!minDp.isFinite() || minDp <= 0f) return MIN_SCALE_FACTOR
        return (minDp / BASELINE_SHORT_SIDE_DP).coerceIn(MIN_SCALE_FACTOR, MAX_SCALE_FACTOR)
    }

    fun collect(context: Context): DeviceDisplayBaseline {
        val dm = context.resources.displayMetrics
        val widthDp = dm.widthPixels / dm.density
        val heightDp = dm.heightPixels / dm.density
        val xInches = if (dm.xdpi > 0f) dm.widthPixels / dm.xdpi else 0f
        val yInches = if (dm.ydpi > 0f) dm.heightPixels / dm.ydpi else 0f
        val diag = hypot(xInches.toDouble(), yInches.toDouble()).toFloat()

        val longSide = maxOf(dm.widthPixels, dm.heightPixels).toFloat()
        val shortSide = minOf(dm.widthPixels, dm.heightPixels).coerceAtLeast(1).toFloat()
        val ratio = longSide / shortSide
        val scale = computeRecommendedScaleFactor(widthDp, heightDp)

        return DeviceDisplayBaseline(
            model = Build.MODEL.orEmpty(),
            manufacturer = Build.MANUFACTURER.orEmpty(),
            androidRelease = Build.VERSION.RELEASE.orEmpty(),
            sdkInt = Build.VERSION.SDK_INT,
            widthPx = dm.widthPixels,
            heightPx = dm.heightPixels,
            widthDp = widthDp,
            heightDp = heightDp,
            density = dm.density,
            densityDpi = dm.densityDpi,
            estimatedDiagonalInches = diag,
            aspectRatioText = String.format(Locale.US, "%.2f:1", ratio),
            recommendedScaleFactor = scale
        )
    }
}
