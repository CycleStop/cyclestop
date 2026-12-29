package cn.cyclestop.cyclekit.viewport

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class ThermalAndDisplaySnapshot(
    val targetRefreshRateHz: Float = 60f,
    val thermalStatusCode: Int = 0,
    val thermalStatusLabel: String = "NONE",
    val thermalHeadroom: Float = Float.NaN,
    val recommendDowngrade: Boolean = false
)

/**
 * Requests a target window refresh rate via Android's `WindowManager.LayoutParams.preferredRefreshRate`
 * compositor hint (and optional `Surface.setFrameRate` when a valid `Surface` is provided) so high-refresh
 * displays can prefer 60Hz while the 3D WebView is active, and restores the original window preference
 * on exit (P2-5). Also monitors `PowerManager` thermal headroom (API 30+) and `ThermalStatus` so 3D can
 * gracefully step down before OS thermal throttling hits.
 */
class DisplayRefreshAndThermalController(
    private val context: Context
) {
    private val powerManager: PowerManager? =
        context.getSystemService(Context.POWER_SERVICE) as? PowerManager

    private val _snapshot = MutableStateFlow(ThermalAndDisplaySnapshot())
    val snapshot: StateFlow<ThermalAndDisplaySnapshot> = _snapshot.asStateFlow()

    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null
    private var savedOriginalRefreshRate: Float? = null

    fun applyTargetFrameRate(activity: Activity?, surface: Surface? = null, targetFps: Float = 60f) {
        if (activity != null) {
            val params = activity.window.attributes
            if (savedOriginalRefreshRate == null) {
                savedOriginalRefreshRate = params.preferredRefreshRate
            }
            if (params.preferredRefreshRate != targetFps) {
                params.preferredRefreshRate = targetFps
                activity.window.attributes = params
            }
        }
        if (surface != null && surface.isValid && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    surface.setFrameRate(
                        targetFps,
                        Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE,
                        Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS
                    )
                } else {
                    surface.setFrameRate(
                        targetFps,
                        Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE
                    )
                }
            }
        }
        refreshThermalSnapshot(targetFps)
    }

    /**
     * Restores the window's original `preferredRefreshRate` saved before entering the 3D viewport
     * (defaults to `0f` = system default if none was recorded).
     */
    fun restoreOriginalFrameRate(activity: Activity?) {
        val original = savedOriginalRefreshRate ?: 0f
        savedOriginalRefreshRate = null
        if (activity != null) {
            runCatching {
                val params = activity.window.attributes
                if (params.preferredRefreshRate != original) {
                    params.preferredRefreshRate = original
                    activity.window.attributes = params
                }
            }
        }
    }

    fun applyViewFrameRate(view: View?, targetFps: Float = 60f) {
        if (view is SurfaceView) {
            applyTargetFrameRate(activity = null, surface = view.holder.surface, targetFps = targetFps)
        }
    }

    fun startThermalMonitoring() {
        val pm = powerManager ?: return
        refreshThermalSnapshot()
        if (thermalListener == null) {
            val listener = PowerManager.OnThermalStatusChangedListener { status ->
                updateThermalState(status, _snapshot.value.targetRefreshRateHz)
            }
            thermalListener = listener
            runCatching { pm.addThermalStatusListener(listener) }
        }
    }

    fun stopThermalMonitoring() {
        val pm = powerManager ?: return
        thermalListener?.let { listener ->
            runCatching { pm.removeThermalStatusListener(listener) }
        }
        thermalListener = null
    }

    fun refreshThermalSnapshot(targetFps: Float = _snapshot.value.targetRefreshRateHz) {
        val pm = powerManager ?: return
        val status = runCatching { pm.currentThermalStatus }.getOrDefault(PowerManager.THERMAL_STATUS_NONE)
        updateThermalState(status, targetFps)
    }

    private fun updateThermalState(status: Int, targetFps: Float) {
        val pm = powerManager
        val headroom = if (pm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { pm.getThermalHeadroom(10) }.getOrDefault(Float.NaN)
        } else {
            Float.NaN
        }
        val shouldDowngrade = status >= PowerManager.THERMAL_STATUS_MODERATE ||
            (!headroom.isNaN() && headroom >= 0.85f)

        _snapshot.value = ThermalAndDisplaySnapshot(
            targetRefreshRateHz = targetFps,
            thermalStatusCode = status,
            thermalStatusLabel = thermalStatusName(status),
            thermalHeadroom = headroom,
            recommendDowngrade = shouldDowngrade
        )
    }

    companion object {
        fun thermalStatusName(status: Int): String = when (status) {
            PowerManager.THERMAL_STATUS_NONE -> "NONE"
            PowerManager.THERMAL_STATUS_LIGHT -> "LIGHT"
            PowerManager.THERMAL_STATUS_MODERATE -> "MODERATE"
            PowerManager.THERMAL_STATUS_SEVERE -> "SEVERE"
            PowerManager.THERMAL_STATUS_CRITICAL -> "CRITICAL"
            PowerManager.THERMAL_STATUS_EMERGENCY -> "EMERGENCY"
            PowerManager.THERMAL_STATUS_SHUTDOWN -> "SHUTDOWN"
            else -> "UNKNOWN($status)"
        }
    }
}
