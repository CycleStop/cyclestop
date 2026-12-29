package cn.cyclestop.cyclekit.ui.components

import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.Gravity
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Configures the underlying Android Dialog window for true edge-to-edge full-screen rendering
 * on Android 10–15 & ColorOS tablets:
 * - `MATCH_PARENT × MATCH_PARENT` eliminates system Dialog frame cropping / centering offset.
 * - `WindowCompat.setDecorFitsSystemWindows(window, false)` ensures Compose receives authentic
 *   `statusBars`, `navigationBars`, `displayCutout`, and `ime` insets.
 * - `dimAmount = 0f` & `windowAnimations = 0` delegate backdrop fading and spring motion 100%
 *   to Compose so dragging tracks the finger 1:1 with zero double-dim or pop-in flash.
 */
@Composable
internal fun ConfigureEdgeToEdgeDialogWindow(gravity: Int) {
    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        window.setLayout(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
        )
        window.setGravity(gravity)
        window.setBackgroundDrawable(ColorDrawable(android.graphics.Color.TRANSPARENT))
        window.setDimAmount(0f)
        window.setWindowAnimations(0)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            if (lp.layoutInDisplayCutoutMode != WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES) {
                lp.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                window.attributes = lp
            }
        }
    }
}

/**
 * Measured safe-area height budget for a bottom sheet:
 * - [contentMaxHeightDp] is the real content height above the navigation bar (or IME).
 * - [surfaceMaxHeightDp] includes the flush bottom navigation bar extension (`contentMaxHeightDp + navBarBottomDp`).
 */
@Immutable
data class SheetHeightBudget(
    val contentMaxHeightDp: Float,
    val surfaceMaxHeightDp: Float,
    val safeContentHeightDp: Float,
)

/**
 * Scope passed to [CycleStopBottomSheet] content, extending [ColumnScope] while exposing the live
 * measured viewport heights so children never guess screen height via `LocalConfiguration`.
 */
interface CycleStopSheetContentScope : ColumnScope {
    val contentMaxHeight: Dp
    val safeViewportHeight: Dp
}

private class CycleStopSheetContentScopeImpl(
    private val columnScope: ColumnScope,
    override val contentMaxHeight: Dp,
    override val safeViewportHeight: Dp,
) : CycleStopSheetContentScope, ColumnScope by columnScope

/**
 * Pure JVM viewport math computing percentage-first + clamped (`fraction + coerceIn`) sheet and
 * modal height ceilings across all tablet sizes (8" 480dp, OPPO Pad Mini 593dp, 11" 720dp,
 * 13" 880dp, and split-screen 360dp).
 */
object SheetViewportMath {
    fun resolveBottomSheetBudgetDp(
        availableHeightDp: Float,
        navBarBottomDp: Float = 0f,
        maxHeightFraction: Float = 0.88f,
        minHeightDp: Float = 320f,
        maxHeightCapDp: Float = 740f,
        topBreathingMarginDp: Float = 24f,
    ): SheetHeightBudget {
        val safeNav = navBarBottomDp.coerceAtLeast(0f)
        val safeContentH = (availableHeightDp - safeNav).coerceAtLeast(0f)
        val safeCeiling = (safeContentH - topBreathingMarginDp).coerceAtLeast(0f)
        val effectiveMin = minHeightDp.coerceAtMost(safeCeiling)
        val effectiveCap = maxHeightCapDp.coerceAtLeast(effectiveMin)
        val pctHeight = safeContentH * maxHeightFraction.coerceIn(0.40f, 0.96f)
        val contentMaxH = pctHeight
            .coerceIn(effectiveMin, effectiveCap)
            .coerceAtMost(safeCeiling)
        return SheetHeightBudget(
            contentMaxHeightDp = contentMaxH,
            surfaceMaxHeightDp = contentMaxH + safeNav,
            safeContentHeightDp = safeContentH,
        )
    }

    fun resolveCenteredModalMaxHeightDp(
        availableHeightDp: Float,
        maxHeightFraction: Float = 0.84f,
        minHeightDp: Float = 340f,
        maxHeightCapDp: Float = 720f,
        verticalMarginDp: Float = 24f,
    ): Float {
        val safeH = availableHeightDp.coerceAtLeast(0f)
        val safeCeiling = (safeH - verticalMarginDp).coerceAtLeast(0f)
        val effectiveMin = minHeightDp.coerceAtMost(safeCeiling)
        val effectiveCap = maxHeightCapDp.coerceAtLeast(effectiveMin)
        return (safeH * maxHeightFraction.coerceIn(0.40f, 0.94f))
            .coerceIn(effectiveMin, effectiveCap)
            .coerceAtMost(safeCeiling)
    }

    fun resolveTopSheetMaxHeightDp(
        availableHeightDp: Float,
        maxHeightFraction: Float = 0.80f,
        minHeightDp: Float = 300f,
        maxHeightCapDp: Float = 660f,
        bottomBreathingMarginDp: Float = 24f,
    ): Float {
        val safeH = availableHeightDp.coerceAtLeast(0f)
        val safeCeiling = (safeH - bottomBreathingMarginDp).coerceAtLeast(0f)
        val effectiveMin = minHeightDp.coerceAtMost(safeCeiling)
        val effectiveCap = maxHeightCapDp.coerceAtLeast(effectiveMin)
        return (safeH * maxHeightFraction.coerceIn(0.40f, 0.94f))
            .coerceIn(effectiveMin, effectiveCap)
            .coerceAtMost(safeCeiling)
    }

    fun shouldDismissOnDragRelease(
        offsetPx: Float,
        sheetHeightPx: Float,
        velocityPxPerSec: Float,
        velocityThresholdPxPerSec: Float,
        dismissFraction: Float = 0.24f,
    ): Boolean {
        if (sheetHeightPx <= 0f) return offsetPx > 120f || velocityPxPerSec > velocityThresholdPxPerSec
        return offsetPx > sheetHeightPx * dismissFraction || velocityPxPerSec > velocityThresholdPxPerSec
    }

    /**
     * Percentage-first + row-snapped 38% peek grid viewport height for 「赛段探索」:
     * - Computes percentage target `(safeContentHeightDp * 0.60f).coerceIn(260f, 540f)`.
     * - Snaps to closest `N ∈ [2, 4]` full rows + `38%` peek of row `N+1`:
     *   - 8" (`480dp`) & OPPO Pad Mini (`593dp`) -> 2 full rows + 38% row 3 (`314.08dp`)
     *   - 11" (`720dp`) -> 3 full rows + 38% row 4 (`442.08dp`)
     *   - 13" (`880dp`) -> 4 full rows + 38% row 5 (`570.08dp`)
     * - Clamps strictly inside `contentMaxHeightDp - chromeReserveDp` so split-screen (`360dp`) never clips.
     */
    fun resolveSegmentExploreGridHeightDp(
        safeContentHeightDp: Float,
        contentMaxHeightDp: Float = safeContentHeightDp,
        cardHeightDp: Float = 116f,
        verticalGapDp: Float = 12f,
        topPaddingDp: Float = 14f,
        thirdRowPeekFraction: Float = 0.38f,
        targetFraction: Float = 0.60f,
        minTargetDp: Float = 260f,
        maxTargetDp: Float = 540f,
        minFullRows: Int = 2,
        maxFullRows: Int = 4,
        chromeReserveDp: Float = 76f,
    ): Float {
        val safeH = safeContentHeightDp.coerceAtLeast(0f)
        val targetGridH = (safeH * targetFraction).coerceIn(minTargetDp, maxTargetDp)
        val peekH = cardHeightDp * thirdRowPeekFraction
        val rowPitch = (cardHeightDp + verticalGapDp).coerceAtLeast(1f)
        val fullRows = ((targetGridH - topPaddingDp - peekH) / rowPitch)
            .roundToInt()
            .coerceIn(minFullRows, maxFullRows)
        val snapped = topPaddingDp + fullRows * rowPitch + peekH
        val maxFit = (contentMaxHeightDp - chromeReserveDp)
            .coerceAtLeast(180f.coerceAtMost(contentMaxHeightDp.coerceAtLeast(0f)))
        return snapped.coerceAtMost(maxFit)
    }
}

/**
 * Authoritative Vaul-style Bottom Sheet for CycleStop Android:
 * - True full-screen edge-to-edge `DialogWindowProvider` (`MATCH_PARENT`, `Gravity.BOTTOM`).
 * - Percentage-first + clamped (`fraction + coerceIn`) height & width budgets across 8"–13" tablets
 *   with exact deduction of real navigation bar / IME bottom insets.
 * - Smooth spring slide-in on open (using dynamic window-derived off-screen start) and slide-down on dismiss.
 * - 1:1 finger-tracking drag on the top handle (with upward rubber-band resistance) + seamless
 *   `NestedScrollConnection` handoff when inner scrollable content reaches top offset 0.
 */
@Composable
fun CycleStopBottomSheet(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    maxWidth: Dp = 860.dp,
    widthFraction: Float = 0.90f,
    maxHeightFraction: Float = 0.88f,
    minHeight: Dp = 320.dp,
    maxHeightCap: Dp = 740.dp,
    topBreathingMargin: Dp = 24.dp,
    surfaceColor: Color = CycleStopTheme.colors.card,
    scrimMaxAlpha: Float = 0.44f,
    showDragHandle: Boolean = true,
    /**
     * Optional interceptor before dismissal (e.g. Squad staging room exit confirmation).
     * Return `true` to allow animated dismissal, or `false` to cancel dismissal and spring back.
     */
    onBeforeDismiss: (() -> Boolean)? = null,
    content: @Composable CycleStopSheetContentScope.(requestDismiss: () -> Unit) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val configScreenHeightDp = LocalConfiguration.current.screenHeightDp.toFloat().coerceAtLeast(360f)

    val latestOnDismiss by rememberUpdatedState(onDismiss)
    val latestOnBeforeDismiss by rememberUpdatedState(onBeforeDismiss)

    // Dynamic off-screen start offset derived from current screen height & height cap (never peeks on 11"-13")
    val initialHiddenPx = remember(configScreenHeightDp, maxHeightFraction, maxHeightCap, density) {
        val estimatedStartDp = (configScreenHeightDp * maxHeightFraction.coerceIn(0.40f, 0.96f))
            .coerceIn(minHeight.value, maxHeightCap.value) + 72f
        with(density) { estimatedStartDp.dp.toPx() }
    }
    val rubberBandMaxPx = with(density) { 18.dp.toPx() }
    val flingVelocityThresholdPx = with(density) { 880.dp.toPx() }

    val sheetOffsetPx = remember { Animatable(initialHiddenPx) }
    var measuredSheetHeightPx by remember { mutableFloatStateOf(initialHiddenPx) }
    var isDismissing by remember { mutableStateOf(false) }

    // Smooth spring slide-in on mount
    LaunchedEffect(Unit) {
        sheetOffsetPx.animateTo(
            targetValue = 0f,
            animationSpec = spring(
                dampingRatio = 0.86f,
                stiffness = 420f,
            ),
        )
    }

    fun springBackToOpen() {
        scope.launch {
            sheetOffsetPx.animateTo(
                targetValue = 0f,
                animationSpec = spring(
                    dampingRatio = 0.78f,
                    stiffness = 460f,
                ),
            )
        }
    }

    fun requestAnimatedDismiss() {
        if (isDismissing) return
        val allowed = latestOnBeforeDismiss?.invoke() ?: true
        if (!allowed) {
            springBackToOpen()
            return
        }
        isDismissing = true
        scope.launch {
            try {
                val targetY = maxOf(measuredSheetHeightPx, initialHiddenPx)
                sheetOffsetPx.animateTo(
                    targetValue = targetY,
                    animationSpec = tween(durationMillis = 200, easing = FastOutSlowInEasing),
                )
            } finally {
                latestOnDismiss()
            }
        }
    }

    fun applyDragDelta(deltaY: Float) {
        if (isDismissing) return
        val current = sheetOffsetPx.value
        val next = if (current + deltaY < 0f) {
            // Subtle upward rubber-band resistance above open position
            (current + deltaY * 0.14f).coerceAtLeast(-rubberBandMaxPx)
        } else {
            (current + deltaY).coerceAtLeast(0f)
        }
        scope.launch { sheetOffsetPx.snapTo(next) }
    }

    fun settleAfterDrag(velocityPxPerSec: Float) {
        if (isDismissing) return
        val shouldDismiss = SheetViewportMath.shouldDismissOnDragRelease(
            offsetPx = sheetOffsetPx.value,
            sheetHeightPx = measuredSheetHeightPx,
            velocityPxPerSec = velocityPxPerSec,
            velocityThresholdPxPerSec = flingVelocityThresholdPx,
        )
        if (shouldDismiss) {
            requestAnimatedDismiss()
        } else {
            springBackToOpen()
        }
    }

    // Seamless handoff with inner LazyVerticalGrid / LazyColumn / verticalScroll
    val nestedScrollConnection = remember {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // If the sheet is currently pulled down and user drags back up, close the gap first
                val deltaY = available.y
                if (deltaY < 0f && sheetOffsetPx.value > 0f && source == NestedScrollSource.UserInput) {
                    val consumedY = deltaY.coerceAtLeast(-sheetOffsetPx.value)
                    scope.launch { sheetOffsetPx.snapTo((sheetOffsetPx.value + consumedY).coerceAtLeast(0f)) }
                    return Offset(0f, consumedY)
                }
                return Offset.Zero
            }

            override fun onPostScroll(
                consumed: Offset,
                available: Offset,
                source: NestedScrollSource,
            ): Offset {
                // Inner scrollable hit top edge and user continues pulling downward -> drag the sheet 1:1
                if (available.y > 0f && source == NestedScrollSource.UserInput) {
                    applyDragDelta(available.y)
                    return Offset(0f, available.y)
                }
                return Offset.Zero
            }

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (sheetOffsetPx.value > 0f) {
                    settleAfterDrag(available.y)
                    return available
                }
                return Velocity.Zero
            }

            override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
                if (sheetOffsetPx.value > 0f) {
                    settleAfterDrag(available.y)
                    return available
                }
                return Velocity.Zero
            }
        }
    }

    val handleDraggableState = rememberDraggableState { deltaY -> applyDragDelta(deltaY) }

    Dialog(
        onDismissRequest = { requestAnimatedDismiss() },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
            dismissOnBackPress = false,
        ),
    ) {
        ConfigureEdgeToEdgeDialogWindow(gravity = Gravity.BOTTOM)

        BackHandler(enabled = true) {
            requestAnimatedDismiss()
        }

        val openProgress = (1f - (sheetOffsetPx.value / measuredSheetHeightPx.coerceAtLeast(1f)))
            .coerceIn(0f, 1f)

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = scrimMaxAlpha * openProgress))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = { requestAnimatedDismiss() },
                ),
            contentAlignment = Alignment.BottomCenter,
        ) {
            // Respect top status bar / cutout & IME while keeping bottom flush behind gesture/3-button bar
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .imePadding(),
                contentAlignment = Alignment.BottomCenter,
            ) {
                val imeBottomPx = WindowInsets.ime.getBottom(density)
                val navBottomPx = WindowInsets.navigationBars.getBottom(density)
                val effectiveNavBottomDp = with(density) {
                    (navBottomPx - imeBottomPx).coerceAtLeast(0).toDp()
                }
                val budget = SheetViewportMath.resolveBottomSheetBudgetDp(
                    availableHeightDp = this.maxHeight.value,
                    navBarBottomDp = effectiveNavBottomDp.value,
                    maxHeightFraction = maxHeightFraction,
                    minHeightDp = minHeight.value,
                    maxHeightCapDp = maxHeightCap.value,
                    topBreathingMarginDp = topBreathingMargin.value,
                )
                val boundedSurfaceMaxHeight = budget.surfaceMaxHeightDp.dp
                val boundedContentMaxHeight = budget.contentMaxHeightDp.dp
                val safeViewportHeight = budget.safeContentHeightDp.dp

                Surface(
                    color = surfaceColor,
                    shape = RoundedCornerShape(
                        topStart = 22.dp,
                        topEnd = 22.dp,
                        bottomStart = 0.dp,
                        bottomEnd = 0.dp,
                    ),
                    border = BorderStroke(1.dp, cs.borderStrong),
                    shadowElevation = 22.dp,
                    modifier = modifier
                        .fillMaxWidth(widthFraction)
                        .widthIn(max = maxWidth)
                        .heightIn(max = boundedSurfaceMaxHeight)
                        .onSizeChanged { sz ->
                            if (sz.height > 0) {
                                measuredSheetHeightPx = sz.height.toFloat()
                            }
                        }
                        .graphicsLayer {
                            translationY = sheetOffsetPx.value
                        }
                        .nestedScroll(nestedScrollConnection)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        ),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = effectiveNavBottomDp),
                    ) {
                        if (showDragHandle) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .draggable(
                                        state = handleDraggableState,
                                        orientation = Orientation.Vertical,
                                        onDragStopped = { velocity -> settleAfterDrag(velocity) },
                                    )
                                    .padding(top = 10.dp, bottom = 6.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(width = 38.dp, height = 4.dp)
                                        .clip(RoundedCornerShape(CycleStopRadii.pill))
                                        .background(cs.borderStrong),
                                )
                            }
                        }

                        val contentScope = remember(this, boundedContentMaxHeight, safeViewportHeight) {
                            CycleStopSheetContentScopeImpl(
                                columnScope = this,
                                contentMaxHeight = boundedContentMaxHeight,
                                safeViewportHeight = safeViewportHeight,
                            )
                        }
                        contentScope.content(::requestAnimatedDismiss)
                    }
                }
            }
        }
    }
}

/**
 * Matching edge-to-edge Top Pull-Down Sheet (for Today Pulse & BLE Devices Top Sheet):
 * - Smooth spring slide-down on open (with dynamic screen-derived start offset) and slide-up on dismiss.
 * - 1:1 upward drag-to-dismiss on bottom drag handle + percentage-first clamped safe-area height cap.
 */
@Composable
fun CycleStopTopSheet(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    maxWidth: Dp = 820.dp,
    widthFraction: Float = 0.78f,
    maxHeightFraction: Float = 0.80f,
    minHeight: Dp = 300.dp,
    maxHeightCap: Dp = 660.dp,
    bottomBreathingMargin: Dp = 24.dp,
    content: @Composable ColumnScope.(requestDismiss: () -> Unit) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val latestOnDismiss by rememberUpdatedState(onDismiss)
    val configScreenHeightDp = LocalConfiguration.current.screenHeightDp.toFloat().coerceAtLeast(360f)

    val initialHiddenPx = remember(configScreenHeightDp, maxHeightFraction, maxHeightCap, density) {
        val estimatedStartDp = (configScreenHeightDp * maxHeightFraction.coerceIn(0.40f, 0.94f))
            .coerceIn(minHeight.value, maxHeightCap.value) + 72f
        with(density) { -estimatedStartDp.dp.toPx() }
    }
    val flingThresholdPx = with(density) { 820.dp.toPx() }

    val sheetOffsetPx = remember { Animatable(initialHiddenPx) }
    var measuredHeightPx by remember { mutableFloatStateOf(-initialHiddenPx) }
    var isDismissing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        sheetOffsetPx.animateTo(
            targetValue = 0f,
            animationSpec = spring(dampingRatio = 0.86f, stiffness = 420f),
        )
    }

    fun requestAnimatedDismiss() {
        if (isDismissing) return
        isDismissing = true
        scope.launch {
            try {
                sheetOffsetPx.animateTo(
                    targetValue = -maxOf(measuredHeightPx, -initialHiddenPx),
                    animationSpec = tween(durationMillis = 190, easing = FastOutSlowInEasing),
                )
            } finally {
                latestOnDismiss()
            }
        }
    }

    val handleDraggable = rememberDraggableState { deltaY ->
        if (isDismissing) return@rememberDraggableState
        val next = (sheetOffsetPx.value + deltaY).coerceAtMost(0f)
        scope.launch { sheetOffsetPx.snapTo(next) }
    }

    Dialog(
        onDismissRequest = { requestAnimatedDismiss() },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
            dismissOnBackPress = false,
        ),
    ) {
        ConfigureEdgeToEdgeDialogWindow(gravity = Gravity.TOP)
        BackHandler(enabled = true) { requestAnimatedDismiss() }

        val openProgress = (1f - (-sheetOffsetPx.value / measuredHeightPx.coerceAtLeast(1f)))
            .coerceIn(0f, 1f)

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.36f * openProgress))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = { requestAnimatedDismiss() },
                ),
            contentAlignment = Alignment.TopCenter,
        ) {
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .imePadding()
                    .padding(start = 20.dp, end = 20.dp, top = 8.dp),
                contentAlignment = Alignment.TopCenter,
            ) {
                val safeMax = SheetViewportMath.resolveTopSheetMaxHeightDp(
                    availableHeightDp = this.maxHeight.value,
                    maxHeightFraction = maxHeightFraction,
                    minHeightDp = minHeight.value,
                    maxHeightCapDp = maxHeightCap.value,
                    bottomBreathingMarginDp = bottomBreathingMargin.value,
                ).dp

                Surface(
                    color = cs.card,
                    shape = RoundedCornerShape(
                        topStart = CycleStopRadii.lg,
                        topEnd = CycleStopRadii.lg,
                        bottomStart = CycleStopRadii.xl,
                        bottomEnd = CycleStopRadii.xl,
                    ),
                    border = BorderStroke(1.dp, cs.borderStrong),
                    shadowElevation = 20.dp,
                    modifier = modifier
                        .fillMaxWidth(widthFraction)
                        .widthIn(max = maxWidth)
                        .heightIn(max = safeMax)
                        .onSizeChanged { sz ->
                            if (sz.height > 0) measuredHeightPx = sz.height.toFloat()
                        }
                        .graphicsLayer { translationY = sheetOffsetPx.value }
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        ),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        content(::requestAnimatedDismiss)

                        // Bottom 1:1 swipe-up handle
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .draggable(
                                    state = handleDraggable,
                                    orientation = Orientation.Vertical,
                                    onDragStopped = { velocity ->
                                        val shouldClose = -sheetOffsetPx.value > measuredHeightPx * 0.22f ||
                                            velocity < -flingThresholdPx
                                        if (shouldClose) {
                                            requestAnimatedDismiss()
                                        } else {
                                            scope.launch {
                                                sheetOffsetPx.animateTo(
                                                    0f,
                                                    spring(dampingRatio = 0.80f, stiffness = 440f),
                                                )
                                            }
                                        }
                                    },
                                )
                                .clickable { requestAnimatedDismiss() }
                                .padding(vertical = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(38.dp)
                                    .height(4.dp)
                                    .clip(RoundedCornerShape(CycleStopRadii.pill))
                                    .background(cs.borderStrong),
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Edge-to-edge Centered Modal (for SettingsModalDialog & HistoryModalDialog):
 * - True full-screen `DialogWindowProvider` + `safeDrawing` + `imePadding()` + percentage-first
 *   clamped (`fraction + coerceIn`) width & height caps across 8"–13" landscape tablets.
 */
@Composable
fun CycleStopCenteredModal(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    maxWidth: Dp = 760.dp,
    widthFraction: Float = 0.84f,
    maxHeightFraction: Float = 0.84f,
    minHeight: Dp = 340.dp,
    maxHeightCap: Dp = 720.dp,
    verticalMargin: Dp = 24.dp,
    surfaceColor: Color = CycleStopTheme.colors.card,
    content: @Composable ColumnScope.(requestDismiss: () -> Unit) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val scope = rememberCoroutineScope()
    val latestOnDismiss by rememberUpdatedState(onDismiss)
    val animProgress = remember { Animatable(0f) }
    var isDismissing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        animProgress.animateTo(
            targetValue = 1f,
            animationSpec = spring(dampingRatio = 0.88f, stiffness = 460f),
        )
    }

    fun requestAnimatedDismiss() {
        if (isDismissing) return
        isDismissing = true
        scope.launch {
            try {
                animProgress.animateTo(0f, tween(durationMillis = 150, easing = FastOutSlowInEasing))
            } finally {
                latestOnDismiss()
            }
        }
    }

    Dialog(
        onDismissRequest = { requestAnimatedDismiss() },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnClickOutside = false,
            dismissOnBackPress = false,
        ),
    ) {
        ConfigureEdgeToEdgeDialogWindow(gravity = Gravity.CENTER)
        BackHandler(enabled = true) { requestAnimatedDismiss() }

        val p = animProgress.value.coerceIn(0f, 1f)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.44f * p))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = { requestAnimatedDismiss() },
                ),
            contentAlignment = Alignment.Center,
        ) {
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .imePadding()
                    .padding(horizontal = 24.dp),
                contentAlignment = Alignment.Center,
            ) {
                val safeMax = SheetViewportMath.resolveCenteredModalMaxHeightDp(
                    availableHeightDp = this.maxHeight.value,
                    maxHeightFraction = maxHeightFraction,
                    minHeightDp = minHeight.value,
                    maxHeightCapDp = maxHeightCap.value,
                    verticalMarginDp = verticalMargin.value,
                ).dp

                Surface(
                    color = surfaceColor,
                    shape = RoundedCornerShape(CycleStopRadii.xl),
                    border = BorderStroke(1.dp, cs.borderStrong),
                    shadowElevation = 18.dp,
                    modifier = modifier
                        .fillMaxWidth(widthFraction)
                        .widthIn(max = maxWidth)
                        .heightIn(max = safeMax)
                        .graphicsLayer {
                            alpha = p
                            val s = 0.95f + 0.05f * p
                            scaleX = s
                            scaleY = s
                        }
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        ),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        content(::requestAnimatedDismiss)
                    }
                }
            }
        }
    }
}
