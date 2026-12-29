package cn.cyclestop.cyclekit.ui.overlay

import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.WindowInsets
import android.view.WindowManager
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import cn.cyclestop.cyclekit.MainActivity
import cn.cyclestop.cyclekit.R
import cn.cyclestop.cyclekit.ride.RideNotificationHelper
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlin.math.roundToInt

/**
 * Service-owned `WindowManager` controller hosting the Jetpack Compose floating bike computer.
 *
 * Isolation & leak-prevention invariants:
 * - Lives strictly inside `RideForegroundService` (`:ride` process); NEVER holds an Activity or
 *   Activity ViewModel reference.
 * - Attaches a dedicated [OverlayLifecycleOwner] (`LifecycleOwner` + `SavedStateRegistryOwner`)
 *   with `ViewCompositionStrategy.DisposeOnDetachedFromWindow`, advancing to `RESUMED` after
 *   `addView` and tearing down with `removeViewImmediate` + `DESTROYED` on dismiss.
 * - Uses `TYPE_APPLICATION_OVERLAY` + `FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCH_MODAL | FLAG_LAYOUT_IN_SCREEN`
 *   so underlying video / chat apps keep normal touch, IME, and back-gesture handling.
 * - Sends restore `PendingIntent` with Android 14+ `MODE_BACKGROUND_ACTIVITY_START_ALLOWED`
 *   WHILE the visible overlay window is still attached (maximizing Android 15-17 / ColorOS BAL
 *   success) before dismissing the overlay window.
 */
class FloatingBikeComputerOverlayController(
    private val serviceContext: Context,
    private val onStepControlDelta: (deltaPercent: Int) -> Unit,
    private val onTogglePause: () -> Unit,
    private val onOverlayVisibilityChanged: (active: Boolean) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val windowManager: WindowManager? =
        serviceContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager

    private val snapshotFlow = MutableStateFlow(FloatingBikeComputerSnapshot())

    @Volatile
    private var active: Boolean = false

    private var overlayView: ComposeView? = null
    private var lifecycleOwner: OverlayLifecycleOwner? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var dragAccumX: Float = 0f
    private var dragAccumY: Float = 0f

    val isShowing: Boolean
        get() = active

    fun show(initialSnapshot: FloatingBikeComputerSnapshot): Boolean {
        if (!FloatingOverlayPermissionHelper.canDrawOverlays(serviceContext)) {
            Log.w(TAG, "show() skipped: SYSTEM_ALERT_WINDOW permission not granted")
            return false
        }
        snapshotFlow.value = initialSnapshot
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return showOnMainThread()
        }
        var result = false
        val latch = java.util.concurrent.CountDownLatch(1)
        mainHandler.post {
            result = showOnMainThread()
            latch.countDown()
        }
        runCatching { latch.await(2_000L, java.util.concurrent.TimeUnit.MILLISECONDS) }
        return result
    }

    fun updateSnapshot(snapshot: FloatingBikeComputerSnapshot) {
        snapshotFlow.value = snapshot
    }

    fun hide() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            hideOnMainThread()
        } else {
            mainHandler.post { hideOnMainThread() }
        }
    }

    fun onConfigurationChanged() {
        mainHandler.post {
            val view = overlayView ?: return@post
            val params = layoutParams ?: return@post
            val wm = windowManager ?: return@post
            val bounds = readSafeBounds()
            val widthPx = effectiveWindowWidthPx(view)
            val heightPx = effectiveWindowHeightPx(view)
            val marginPx = dpToPx(EDGE_MARGIN_DP)
            val clamped = FloatingOverlayBoundsCalculator.clamp(
                x = params.x,
                y = params.y,
                bounds = bounds,
                windowWidthPx = widthPx,
                windowHeightPx = heightPx,
                marginPx = marginPx
            )
            params.x = clamped.x
            params.y = clamped.y
            runCatching { wm.updateViewLayout(view, params) }
        }
    }

    private fun showOnMainThread(): Boolean {
        val wm = windowManager ?: return false
        if (overlayView != null && active) {
            return true
        }
        hideOnMainThread()

        val bounds = readSafeBounds()
        val widthPx = dpToPx(OVERLAY_CARD_WIDTH_DP)
        val heightPx = dpToPx(OVERLAY_ESTIMATED_HEIGHT_DP)
        val marginPx = dpToPx(EDGE_MARGIN_DP)
        val initialPos = FloatingOverlayBoundsCalculator.defaultPosition(
            bounds = bounds,
            windowWidthPx = widthPx,
            windowHeightPx = heightPx,
            marginPx = marginPx
        )

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initialPos.x
            y = initialPos.y
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        val owner = OverlayLifecycleOwner()
        val themedCtx = ContextThemeWrapper(serviceContext, R.style.Theme_CycleStopCycleKit)
        val composeView = ComposeView(themedCtx).apply {
            setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
            setViewTreeLifecycleOwner(owner)
            setViewTreeSavedStateRegistryOwner(owner)
            setContent {
                val liveSnap by snapshotFlow.collectAsState()
                CycleStopTheme(darkTheme = true) {
                    FloatingBikeComputerCard(
                        snapshot = liveSnap,
                        onDragDeltaPx = { dx, dy -> handleDragDelta(dx, dy) },
                        onDragEnd = { handleDragSnap() },
                        onStepControlDelta = onStepControlDelta,
                        onTogglePause = onTogglePause,
                        onRestoreCockpit = { restoreMainActivityAndDismiss() }
                    )
                }
            }
        }

        return try {
            owner.onCreateBeforeAttach()
            wm.addView(composeView, params)
            owner.onResumeAfterAttach()
            overlayView = composeView
            lifecycleOwner = owner
            layoutParams = params
            dragAccumX = params.x.toFloat()
            dragAccumY = params.y.toFloat()
            active = true
            onOverlayVisibilityChanged(true)
            Log.i(TAG, "Floating bike computer overlay attached at (${params.x}, ${params.y})")
            true
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to attach floating bike computer overlay: ${t.message}", t)
            runCatching { wm.removeViewImmediate(composeView) }
            runCatching { owner.onDestroyAfterDetach() }
            overlayView = null
            lifecycleOwner = null
            layoutParams = null
            active = false
            onOverlayVisibilityChanged(false)
            false
        }
    }

    private fun hideOnMainThread() {
        val view = overlayView
        val owner = lifecycleOwner
        val wasActive = active || view != null
        overlayView = null
        lifecycleOwner = null
        layoutParams = null
        active = false

        if (view != null) {
            runCatching { windowManager?.removeViewImmediate(view) }
                .onFailure { err -> Log.w(TAG, "removeViewImmediate warning: ${err.message}") }
        }
        if (owner != null) {
            runCatching { owner.onDestroyAfterDetach() }
        }
        if (wasActive) {
            onOverlayVisibilityChanged(false)
            Log.i(TAG, "Floating bike computer overlay detached and destroyed")
        }
    }

    private fun handleDragDelta(dx: Float, dy: Float) {
        val view = overlayView ?: return
        val params = layoutParams ?: return
        val wm = windowManager ?: return
        dragAccumX += dx
        dragAccumY += dy
        val bounds = readSafeBounds()
        val clamped = FloatingOverlayBoundsCalculator.clamp(
            x = dragAccumX.roundToInt(),
            y = dragAccumY.roundToInt(),
            bounds = bounds,
            windowWidthPx = effectiveWindowWidthPx(view),
            windowHeightPx = effectiveWindowHeightPx(view),
            marginPx = dpToPx(EDGE_MARGIN_DP)
        )
        dragAccumX = clamped.x.toFloat()
        dragAccumY = clamped.y.toFloat()
        params.x = clamped.x
        params.y = clamped.y
        runCatching { wm.updateViewLayout(view, params) }
    }

    private fun handleDragSnap() {
        val view = overlayView ?: return
        val params = layoutParams ?: return
        val wm = windowManager ?: return
        val bounds = readSafeBounds()
        val snapped = FloatingOverlayBoundsCalculator.snapToNearestHorizontalEdge(
            x = params.x,
            y = params.y,
            bounds = bounds,
            windowWidthPx = effectiveWindowWidthPx(view),
            windowHeightPx = effectiveWindowHeightPx(view),
            marginPx = dpToPx(EDGE_MARGIN_DP)
        )
        dragAccumX = snapped.x.toFloat()
        dragAccumY = snapped.y.toFloat()
        params.x = snapped.x
        params.y = snapped.y
        runCatching { wm.updateViewLayout(view, params) }
    }

    private fun restoreMainActivityAndDismiss() {
        val intent = Intent(serviceContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra(RideNotificationHelper.EXTRA_RESTORE_FROM_OVERLAY, true)
        }

        // Send PendingIntent with BAL_ALLOWED WHILE the visible overlay window is still attached
        // so Android 15-17 / ColorOS grants the visible-overlay BAL exemption cleanly.
        val pending = PendingIntent.getActivity(
            serviceContext,
            RESTORE_PENDING_INTENT_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val launched = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val options = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                    )
                pending.send(serviceContext, 0, null, null, null, null, options.toBundle())
            } else {
                pending.send()
            }
            true
        }.getOrElse { err ->
            Log.w(TAG, "PendingIntent restore failed (${err.message}), trying startActivity fallback")
            runCatching {
                serviceContext.startActivity(intent)
                true
            }.getOrDefault(false)
        }

        if (launched) {
            // Brief 120ms grace window lets WindowManager commit the foreground transition before
            // tearing down the overlay; MainActivity.onResume() also calls hide() idempotently.
            mainHandler.postDelayed({ hideOnMainThread() }, 120L)
        } else {
            snapshotFlow.value = snapshotFlow.value.copy(
                statusHint = "请点击系统通知栏「CycleStop」返回 3D 座舱"
            )
        }
    }

    private fun readSafeBounds(): FloatingOverlaySafeBounds {
        val wm = windowManager
        val subtitleGuardPx = dpToPx(SUBTITLE_SAFE_BOTTOM_DP)
        if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val metrics = wm.currentWindowMetrics
            val rect = metrics.bounds
            val insets = metrics.windowInsets.getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
            )
            return FloatingOverlaySafeBounds(
                screenWidthPx = rect.width().coerceAtLeast(1),
                screenHeightPx = rect.height().coerceAtLeast(1),
                safeLeftPx = insets.left,
                safeTopPx = insets.top,
                safeRightPx = insets.right,
                safeBottomPx = insets.bottom + subtitleGuardPx
            )
        }
        val dm = serviceContext.resources.displayMetrics
        return FloatingOverlaySafeBounds(
            screenWidthPx = dm.widthPixels.coerceAtLeast(1),
            screenHeightPx = dm.heightPixels.coerceAtLeast(1),
            safeLeftPx = 0,
            safeTopPx = dpToPx(24),
            safeRightPx = 0,
            safeBottomPx = dpToPx(24) + subtitleGuardPx
        )
    }

    private fun effectiveWindowWidthPx(view: ComposeView): Int =
        view.width.takeIf { it > 0 } ?: dpToPx(OVERLAY_CARD_WIDTH_DP)

    private fun effectiveWindowHeightPx(view: ComposeView): Int =
        view.height.takeIf { it > 0 } ?: dpToPx(OVERLAY_ESTIMATED_HEIGHT_DP)

    private fun dpToPx(dp: Int): Int =
        (dp * serviceContext.resources.displayMetrics.density).roundToInt()

    companion object {
        private const val TAG = "FloatingBikeOverlay"
        private const val OVERLAY_CARD_WIDTH_DP = 340
        private const val OVERLAY_ESTIMATED_HEIGHT_DP = 64
        private const val EDGE_MARGIN_DP = 12
        private const val SUBTITLE_SAFE_BOTTOM_DP = 44
        private const val RESTORE_PENDING_INTENT_REQUEST_CODE = 109
    }
}
