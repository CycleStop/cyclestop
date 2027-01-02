package cn.cyclestop.cyclekit.ui.components

import android.os.SystemClock
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.LoadingCoverExitPolicy
import cn.cyclestop.cyclekit.viewport.CycleKit3dCacheWarmth
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadExpectationSignal
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingFoundation
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingStatus
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import java.util.Locale
import kotlin.math.min
import kotlin.math.roundToInt

private val LOADING_GOLD = Color(0xFFFFE39A)
private val LOADING_CRIMSON = Color(0xFFE03A2D)
private val LOADING_BAR_BG = Color(0xFF06090F)
private val EMBEDDED_PCT_REGEX = Regex("\\s*[·•]\\s*\\d+%\\s*$")

/**
 * Locked Build 904 Option A Native Jetpack Compose Layer 0.5 3D Loading Cover:
 * 「东方宽银幕 · 画卷破雾推镜」（Cinema Letterbox & Dawn Veil）.
 *
 * Strict iron-law compliance (Build 904 + Diana P1-3/P1-4/P2-1):
 * - Zero `<video>`, zero `RenderEffect` blur, zero layout animation keyframes.
 * - 2.39:1 top/bottom cinema letterbox bars driven purely by `graphicsLayer`.
 * - Dual-track: Official single verified scene still (<= 14 MB) + Ken Burns slow zoom;
 *   Public (`demo`) mode renders 100% pure procedural Compose Canvas East Asian ink-wash
 *   layered mountains + vermilion rising sun (< 4 MB, zero external photos).
 * - Bottom-left foreground typography plate so upper sky & crimson sun breathe cleanly.
 * - Single canonical overall percentage (strips any embedded per-stage `%` from stage label).
 * - Zero internal engineering jargon in user-facing copy.
 * - 4-stage transition: 0-2s calm veil -> 2-8s hairline `scaleX` -> >8s/cold_heavy route/workout
 *   filmstrip -> >=15s highlighted minimal-view escape hatch + optional return-to-prep.
 */
@Composable
fun CycleKit3dLoadingCover(
    sceneArtAssetPath: String?,
    isLocalArtFile: Boolean = false,
    sceneTitle: String,
    routeBriefLine: String?,
    loadingStatus: CycleKit3dLoadingStatus?,
    loadExpectation: CycleKit3dLoadExpectationSignal,
    loadingStartedAtMs: Long,
    escapeLabel: String = "切换极简视图",
    onEscapeAction: (() -> Unit)? = null,
    isOfficialPackMode: Boolean = true,
    isOutdoorMode: Boolean = true,
    coordinateSeal: String? = null,
    settingsOpen: Boolean = false,
    onReturnToPrep: (() -> Unit)? = null,
    isActivityActive: Boolean = false,
    isInSquadRoom: Boolean = false,
    modifier: Modifier = Modifier,
) {
    var kenBurnsStarted by remember(loadingStartedAtMs) { mutableStateOf(false) }
    var elapsedMs by remember(loadingStartedAtMs) { mutableLongStateOf(0L) }
    var displayProgress by remember(loadingStartedAtMs) {
        mutableDoubleStateOf(maxOf(0.03, loadingStatus?.overallProgress ?: 0.03))
    }
    var pendingExitConfirm by remember(loadingStartedAtMs) { mutableStateOf(false) }
    val exitPresentation = remember(isActivityActive, isInSquadRoom) {
        LoadingCoverExitPolicy.resolve(
            isActivityActive = isActivityActive,
            isInSquadRoom = isInSquadRoom,
        )
    }

    LaunchedEffect(loadingStartedAtMs) {
        kenBurnsStarted = true
        while (isActive) {
            elapsedMs = (SystemClock.elapsedRealtime() - loadingStartedAtMs).coerceAtLeast(0L)
            displayProgress = CycleKit3dLoadingFoundation.stepAsymptoticDisplayProgress(
                currentDisplay = displayProgress,
                realStatus = loadingStatus,
                isReady = false,
            )
            delay(100L)
        }
    }

    LaunchedEffect(loadingStatus) {
        val status = loadingStatus ?: return@LaunchedEffect
        displayProgress = maxOf(displayProgress, status.overallProgress)
    }

    val kenBurnsScale by animateFloatAsState(
        targetValue = if (kenBurnsStarted) 1.055f else 1.0f,
        animationSpec = tween(durationMillis = 12_000, easing = FastOutSlowInEasing),
        label = "loadingKenBurnsScale",
    )

    val animatedProgress by animateFloatAsState(
        targetValue = displayProgress.toFloat().coerceIn(0.02f, 1.0f),
        animationSpec = tween(durationMillis = 180),
        label = "loadingProgressScaleX",
    )

    val state = CycleKit3dLoadingFoundation.resolveStateMachine(
        elapsedMs = elapsedMs,
        expectedLoadTier = loadExpectation.expectedLoadTier,
        isReady = false,
    )

    val useOfficialStill = isOfficialPackMode && !sceneArtAssetPath.isNullOrBlank()
    // P1-3: Strip any embedded per-stage percentage so ONLY ONE canonical overall percentage appears
    val cleanStageLabel = (loadingStatus?.labelZh ?: "正在准备 3D 骑行场景")
        .replace(EMBEDDED_PCT_REGEX, "")
        .trim()
    val pct = (displayProgress.coerceIn(0.0, 1.0) * 100.0).roundToInt()
    val elapsedText = String.format(Locale.US, "已预热 %.1fs", elapsedMs / 1000.0)
    val eyebrowText = when {
        !useOfficialStill -> "OPEN TRACK · 晨雾山谷"
        isOutdoorMode -> "OUTDOOR SEGMENT · 山野赛道"
        else -> "INDOOR WORKOUT · 结构化课程"
    }
    val subtitleText = when {
        !useOfficialStill -> "东方水墨层峦 · 晨光渐启"
        isOutdoorMode -> "晨露薄雾微光 · 沿途光影预热中"
        else -> "正在准备结构化训练座舱视口"
    }
    val topSeal = coordinateSeal?.takeIf { it.isNotBlank() } ?: when {
        !useOfficialStill -> "OPEN TRACK · VALLEY"
        isOutdoorMode -> "30.21°N · 120.11°E"
        else -> "CYCLESTOP · STUDIO"
    }
    val briefPills = remember(routeBriefLine) {
        routeBriefLine
            ?.split("·")
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            .orEmpty()
    }
    val warmupNote = if (loadExpectation.cacheWarmth == CycleKit3dCacheWarmth.COLD) {
        "首次进入当前画质与场景，正在为设备编译高清光影缓存，后续进入将显著提速。"
    } else {
        "正在完成沿途光影与首帧预热，以确保进入赛道后全程流畅。"
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF080C13)),
    ) {
        // 2.39:1 Stage Backdrop: Official single still OR Public pure procedural East Asian ink mountains
        if (useOfficialStill) {
            DesignV2AssetImage(
                assetPath = sceneArtAssetPath,
                contentDescription = null,
                isLocalFile = isLocalArtFile,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = kenBurnsScale
                        scaleY = kenBurnsScale
                    },
            )
        } else {
            ProceduralInkMountainBackdrop(
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = kenBurnsScale
                        scaleY = kenBurnsScale
                    },
            )
        }

        // Zero-blur directional cinema scrim (preserves upper sky & darkens bottom-left foreground)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color(0xFF080C13).copy(alpha = if (state.showRouteBriefing) 0.34f else 0.22f),
                            Color(0xFF080C13).copy(alpha = if (state.showRouteBriefing) 0.42f else 0.26f),
                            Color(0xFF080C13).copy(alpha = if (state.showRouteBriefing) 0.84f else 0.72f),
                        ),
                    ),
                ),
        )

        Column(modifier = Modifier.fillMaxSize()) {
            // Top 2.39:1 Cinema Letterbox Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .background(LOADING_BAR_BG)
                    .padding(horizontal = 24.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(LOADING_CRIMSON),
                    )
                    Text(
                        text = topSeal,
                        color = Color(0xFFF4F2EC).copy(alpha = 0.78f),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.4.sp,
                    )
                }
                Text(
                    text = if (useOfficialStill) "CINEMA · 2.39:1" else "OPEN TRACK · 2.39:1",
                    color = LOADING_GOLD.copy(alpha = 0.78f),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.2.sp,
                )
            }
            Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(Color.White.copy(alpha = 0.08f)))

            // Middle 2.39:1 Open Stage — P2-1: Bottom-left dark foreground typography plate
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 28.dp, vertical = 20.dp)
                    .graphicsLayer { alpha = if (settingsOpen) 0.14f else 1.0f },
                contentAlignment = Alignment.BottomStart,
            ) {
                Column(
                    modifier = Modifier.widthIn(max = 580.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text(
                        text = eyebrowText,
                        color = LOADING_GOLD,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 1.6.sp,
                    )
                    Text(
                        text = sceneTitle,
                        color = Color(0xFFF8F6F0),
                        fontSize = 30.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = subtitleText,
                        color = Color(0xFFEBF0F8).copy(alpha = 0.86f),
                        fontSize = 13.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (briefPills.isNotEmpty()) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            briefPills.take(4).forEach { pill ->
                                Text(
                                    text = pill,
                                    color = Color(0xFFF4F2EC).copy(alpha = 0.92f),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(Color(0xB8080C13))
                                        .border(1.dp, Color.White.copy(alpha = 0.16f), RoundedCornerShape(999.dp))
                                        .padding(horizontal = 10.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                }
            }

            // Bottom 2.39:1 Cinema Letterbox Bar + Stage 2 Hairline + Stage 3 Filmstrip + Stage 4 Escape
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(LOADING_BAR_BG),
            ) {
                if (state.showProgressBar) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(2.5.dp)
                            .background(Color.White.copy(alpha = 0.10f)),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer {
                                    scaleX = animatedProgress
                                    transformOrigin = TransformOrigin(0f, 0.5f)
                                }
                                .background(
                                    Brush.horizontalGradient(
                                        colors = listOf(LOADING_GOLD, LOADING_CRIMSON),
                                    ),
                                ),
                        )
                    }
                } else {
                    Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(Color.White.copy(alpha = 0.08f)))
                }

                if (state.showRouteBriefing) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp, vertical = 10.dp)
                            .graphicsLayer { alpha = if (settingsOpen) 0.14f else 1.0f },
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        FilmstripElevationMiniGraphic(
                            isOutdoorMode = isOutdoorMode,
                            modifier = Modifier.width(210.dp).height(34.dp),
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = if (isOutdoorMode) "赛前路线预热胶片条 · 正在预热" else "赛前课程预热胶片条 · 正在预热",
                                color = LOADING_GOLD,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = warmupNote,
                                color = CycleStopCockpitColors.muted,
                                fontSize = 11.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 58.dp)
                        .padding(horizontal = 24.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (state.showProgressBar) cleanStageLabel else "画卷破雾 · 正在准备起点视口",
                            color = Color(0xFFF4F2EC).copy(alpha = 0.92f),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (state.showProgressBar) {
                            Text(
                                text = "$pct%",
                                color = LOADING_GOLD,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (state.showProgressBar || state.showMinimalEscape) {
                            Text(
                                text = elapsedText,
                                color = CycleStopCockpitColors.muted,
                                fontSize = 11.sp,
                            )
                        }
                        if (state.showMinimalEscape && onReturnToPrep != null) {
                            OutlinedButton(
                                onClick = {
                                    if (exitPresentation.requiresConfirmation) {
                                        pendingExitConfirm = true
                                    } else {
                                        onReturnToPrep()
                                    }
                                },
                                border = BorderStroke(1.dp, Color.White.copy(alpha = 0.22f)),
                                shape = RoundedCornerShape(999.dp),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text(
                                    text = exitPresentation.buttonLabelZh,
                                    color = Color(0xFFF4F2EC),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                        if (state.showMinimalEscape && onEscapeAction != null) {
                            Button(
                                onClick = onEscapeAction,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = LOADING_GOLD,
                                    contentColor = Color(0xFF0B111B),
                                ),
                                shape = RoundedCornerShape(999.dp),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text(
                                    text = escapeLabel,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                }
            }
        }

        if (pendingExitConfirm && onReturnToPrep != null) {
            AlertDialog(
                onDismissRequest = { pendingExitConfirm = false },
                containerColor = Color(0xFF131923),
                titleContentColor = Color(0xFFF8FAFC),
                textContentColor = Color(0xFFCBD5E1),
                title = {
                    Text(
                        text = exitPresentation.dialogTitleZh,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                    )
                },
                text = {
                    Text(
                        text = exitPresentation.dialogBodyZh,
                        fontSize = 13.sp,
                        lineHeight = 19.sp,
                    )
                },
                dismissButton = {
                    TextButton(
                        onClick = { pendingExitConfirm = false },
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text("继续等待", color = Color(0xFFCBD5E1), fontWeight = FontWeight.SemiBold)
                    }
                },
                confirmButton = {
                    Button(
                        onClick = {
                            pendingExitConfirm = false
                            onReturnToPrep()
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFFDC2626),
                            contentColor = Color.White,
                        ),
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(exitPresentation.confirmLabelZh, fontWeight = FontWeight.Bold)
                    }
                },
            )
        }
    }
}

/**
 * Public-First 100% pure procedural Jetpack Compose Canvas East Asian ink-wash mountain layers + vermilion rising sun.
 */
@Composable
private fun ProceduralInkMountainBackdrop(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        drawRect(
            brush = Brush.verticalGradient(
                colors = listOf(Color(0xFF121C2C), Color(0xFF1D2C3F), Color(0xFF2A3848), Color(0xFF0C121B)),
            ),
        )
        val sunCenter = Offset(w * 0.74f, h * 0.34f)
        val sunR = min(w, h) * 0.072f
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(Color(0x47E03A2D), Color(0x1AF3B664), Color.Transparent),
                center = sunCenter,
                radius = sunR * 3.2f,
            ),
            radius = sunR * 3.2f,
            center = sunCenter,
        )
        drawCircle(color = Color(0xE6D93829), radius = sunR, center = sunCenter)
        drawCircle(
            color = Color(0x2EFFE39A),
            radius = sunR * 1.38f,
            center = sunCenter,
            style = Stroke(width = 1.5.dp.toPx()),
        )

        val far = Path().apply {
            moveTo(0f, h * 0.58f)
            quadraticTo(w * 0.14f, h * 0.45f, w * 0.28f, h * 0.52f)
            quadraticTo(w * 0.46f, h * 0.57f, w * 0.62f, h * 0.49f)
            quadraticTo(w * 0.82f, h * 0.41f, w, h * 0.50f)
            lineTo(w, h)
            lineTo(0f, h)
            close()
        }
        drawPath(far, color = Color(0xE6253548))

        val mid = Path().apply {
            moveTo(0f, h * 0.67f)
            quadraticTo(w * 0.18f, h * 0.55f, w * 0.36f, h * 0.62f)
            quadraticTo(w * 0.56f, h * 0.68f, w * 0.74f, h * 0.58f)
            quadraticTo(w * 0.88f, h * 0.54f, w, h * 0.60f)
            lineTo(w, h)
            lineTo(0f, h)
            close()
        }
        drawPath(mid, color = Color(0xF2172230))

        val near = Path().apply {
            moveTo(0f, h * 0.77f)
            quadraticTo(w * 0.24f, h * 0.68f, w * 0.48f, h * 0.73f)
            quadraticTo(w * 0.76f, h * 0.78f, w, h * 0.72f)
            lineTo(w, h)
            lineTo(0f, h)
            close()
        }
        drawPath(near, color = Color(0xFF0E1520))

        val road = Path().apply {
            moveTo(w * 0.12f, h * 0.86f)
            cubicTo(w * 0.36f, h * 0.79f, w * 0.60f, h * 0.71f, w * 0.82f, h * 0.61f)
        }
        drawPath(
            path = road,
            color = Color(0x47FFE39A),
            style = Stroke(
                width = 2.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 16f)),
            ),
        )
    }
}

@Composable
private fun FilmstripElevationMiniGraphic(
    isOutdoorMode: Boolean,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        if (isOutdoorMode) {
            val line = Path().apply {
                moveTo(0f, h * 0.90f)
                lineTo(w * 0.18f, h * 0.80f)
                lineTo(w * 0.40f, h * 0.62f)
                lineTo(w * 0.68f, h * 0.36f)
                lineTo(w, h * 0.14f)
            }
            val fill = Path().apply {
                addPath(line)
                lineTo(w, h)
                lineTo(0f, h)
                close()
            }
            val brush = Brush.horizontalGradient(
                colors = listOf(Color(0xFF22A86B), Color(0xFFE5B217), Color(0xFFF06D2F), Color(0xFFE03A2D)),
            )
            drawPath(fill, brush = brush, alpha = 0.24f)
            drawPath(
                line,
                brush = brush,
                style = Stroke(width = 2.4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        } else {
            val bars = listOf(
                0.35f to Color(0xD62B90D9),
                0.50f to Color(0xD622A86B),
                0.82f to Color(0xD6E5B217),
                0.35f to Color(0xD62B90D9),
                0.88f to Color(0xD6F06D2F),
                0.42f to Color(0xD622A86B),
            )
            val gap = 4.dp.toPx()
            val bw = (w - gap * (bars.size - 1)) / bars.size
            bars.forEachIndexed { i, (ratio, col) ->
                val bh = h * ratio
                drawRoundRect(
                    color = col,
                    topLeft = Offset(i * (bw + gap), h - bh),
                    size = Size(bw, bh),
                    cornerRadius = CornerRadius(3.dp.toPx()),
                )
            }
        }
    }
}
