package cn.cyclestop.cyclekit.ui

import android.os.SystemClock
import cn.cyclestop.cyclekit.Distribution

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.packs.HudPackEntry
import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.squad.SquadActivityState
import cn.cyclestop.cyclekit.squad.SquadConnectionState
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.squad.SquadPhase
import cn.cyclestop.cyclekit.squad.SquadRideKind
import cn.cyclestop.cyclekit.squad.SquadRoomPhase
import cn.cyclestop.cyclekit.squad.SquadViewSnapshot
import cn.cyclestop.cyclekit.squad.projectSquadPeers3d
import cn.cyclestop.cyclekit.ui.components.CycleKit3dLoadingCover
import cn.cyclestop.cyclekit.ui.components.CockpitFpsPill
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.CollapsibleSectorRail
import cn.cyclestop.cyclekit.ui.components.CollapsibleWorkoutStepRail
import cn.cyclestop.cyclekit.ui.components.CompletedSectorMetrics
import cn.cyclestop.cyclekit.ui.components.CompletedStepMetrics
import cn.cyclestop.cyclekit.ui.components.CourseHeaderCapsule
import cn.cyclestop.cyclekit.ui.components.DeclarativeHudLayoutPlan
import cn.cyclestop.cyclekit.ui.components.DeclarativeHudOverlay
import cn.cyclestop.cyclekit.ui.components.DeclarativeHudViewportMath
import cn.cyclestop.cyclekit.ui.components.DualRingPowerCadenceGauge
import cn.cyclestop.cyclekit.ui.components.FullWorkoutOverviewBar
import cn.cyclestop.cyclekit.ui.components.HoldToEndButton
import cn.cyclestop.cyclekit.ui.components.LiveTelemetrySample
import cn.cyclestop.cyclekit.ui.components.MicroWorkoutProgressStrip
import cn.cyclestop.cyclekit.ui.components.MinimalBikeComputerHud
import cn.cyclestop.cyclekit.ui.components.SectorSplitItem
import cn.cyclestop.cyclekit.ui.components.SegmentElevationDockCanvas
import cn.cyclestop.cyclekit.ui.components.SegmentHeaderCapsule
import cn.cyclestop.cyclekit.ui.components.SquadCard
import cn.cyclestop.cyclekit.ui.components.SquadStartCountdownOverlay
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.WorkoutProfileStep
import cn.cyclestop.cyclekit.ui.components.formatRideDuration
import cn.cyclestop.cyclekit.ui.components.formatSegmentClock
import cn.cyclestop.cyclekit.ui.components.isCadenceFresh
import cn.cyclestop.cyclekit.ui.components.isHrFresh
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayDecisionEngine
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayLaunchConfig
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayPermissionDecision
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayPermissionDialog
import cn.cyclestop.cyclekit.ui.overlay.FloatingOverlayPermissionHelper
import cn.cyclestop.cyclekit.ui.overlay.FloatingWorkoutStepSpec
import cn.cyclestop.cyclekit.ui.components.isPowerFresh
import cn.cyclestop.cyclekit.ui.components.isSpeedFresh
import cn.cyclestop.cyclekit.ui.components.resolveActiveWorkoutStep
import cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.FtpZoneSpec
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerLayoutMath
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import cn.cyclestop.cyclekit.viewport.DisplayRefreshAndThermalController
import cn.cyclestop.cyclekit.viewport.CycleKit3dQualityTier
import cn.cyclestop.cyclekit.viewport.CycleKit3dViewportStats
import cn.cyclestop.cyclekit.viewport.CycleKit3dCacheWarmth
import cn.cyclestop.cyclekit.viewport.CycleKit3dGatePlanMessage
import cn.cyclestop.cyclekit.viewport.CycleKit3dGateProtocolBuilder
import cn.cyclestop.cyclekit.viewport.CycleKit3dGateStepMessage
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingFoundation
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingHistoryStore
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingStatus
import cn.cyclestop.cyclekit.viewport.CycleKit3dViewportSurface
import cn.cyclestop.cyclekit.ui.components.AtmosphereVectorIcon
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import cn.cyclestop.cyclekit.viewport.ThermalGuardState
import cn.cyclestop.cyclekit.viewport.WorldWeatherSpec
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToInt

private val MANUAL_CAMERA_MODES = listOf(
    "chase" to "跟拍视角",
    "cockpit" to "车把视角",
    "scenic" to "远景视角"
)

private val COASTAL_FORWARD_CAMERA_MODES = listOf(
    "auto" to "自动跟拍",
    "chase" to "跟拍视角",
    "cockpit" to "车把视角",
    "scenic" to "远景视角"
)

private val QUALITY_TIERS = listOf(
    CycleKit3dQualityTier.TIER_1_LIGHT to "省电",
    CycleKit3dQualityTier.TIER_2_STANDARD to "标准",
    CycleKit3dQualityTier.TIER_3_HIGH to "高画质"
)

private val COCKPIT_GOLD_ACTIVE_BG = Color(0x24FFE39A)
private val COCKPIT_GOLD_ACTIVE_BORDER = Color(0x7AFFE39A)
private val COCKPIT_GLASS_LIGHT = Color(0xCC0F151E)
private val SAFETY_ALERT_BG = Color(0xF0522619)
private val SAFETY_ALERT_BORDER = Color(0xA6E03A2D)
private val SAFETY_ALERT_INK = Color(0xFFFFE5C1)

/**
 * Maps raw FTMS/runtime protocol warnings into user-friendly Chinese safety copy
 * (Item 5: never expose raw enum names or hex opcodes such as `FTMS_STOPPED_BY_USER` / `0x2ADA`).
 */
internal fun formatFriendlySafetyAlert(raw: String): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return ""
    val upper = trimmed.uppercase(Locale.ROOT)
    return when {
        upper.contains("FTMS_STOPPED_BY_USER") ||
            upper.contains("0X2ADA: 0X02") ||
            upper.contains("STOPPED OR PAUSED BY USER") ->
            "骑行台已停止或暂停控阻，请恢复踩踏或点右侧紧急卸阻"
        upper.contains("FTMS_CONTROL_LOST") ||
            upper.contains("0X2ADA: 0XFF") ||
            upper.contains("CONTROL_LOST") ->
            "骑行台控阻权被重置，请稍候恢复或重连骑行台"
        upper.contains("RELEASE_UNCONFIRMED") ->
            "骑行台阻力释放未完全确认，请点右侧紧急卸阻重试"
        upper.contains("ENGINE_SHUTDOWN_COMPLETED") || upper.contains("CONTROL_DISABLED") ->
            "骑行台控阻暂不可用，请检查设备连接或重连"
        upper.contains("CONTROLLABLE_DISABLED") ->
            "已关闭骑行台控阻开关，当前仅记录骑行数据"
        upper.contains("START_RIDE_FAILED") ->
            "发车初始化未完成，请检查骑行台后重试"
        upper.contains("COMMAND_FAILED") ||
            upper.contains("ERG_SET_") ||
            upper.contains("SIM_SET_") ||
            upper.contains("MANUAL_SET_") ->
            "控阻指令未获骑行台确认，请检查设备连接"
        upper.contains("CONNECT_TRAINER_FAILED") || upper.contains("SERVICES_DISCOVERY_ERROR") ->
            "骑行台蓝牙连接异常，请在设置中检查并重连"
        else -> {
            val cleaned = trimmed
                .replace(Regex("^[A-Z][A-Z0-9_]{2,}:\\s*"), "")
                .replace(Regex("\\s*\\(0x[0-9A-Fa-f]+(?::\\s*0x[0-9A-Fa-f]+)?\\)"), "")
                .trim()
            cleaned.ifEmpty { "骑行台状态异常，请检查设备连接或点右侧紧急卸阻" }
        }
    }
}

private fun isStalePreMotionStopWarning(rawWarning: String, activityState: String): Boolean {
    val state = activityState.lowercase(Locale.ROOT)
    val isPreMotion = state.isEmpty() || state == "idle" || state == "created" || state == "waiting_for_motion"
    if (!isPreMotion) return false
    val upper = rawWarning.uppercase(Locale.ROOT)
    return upper.contains("FTMS_STOPPED_BY_USER") ||
        upper.contains("0X2ADA: 0X02") ||
        upper.contains("STOPPED OR PAUSED BY USER")
}

@Immutable
data class RideEndAggregates(
    val peakPowerW: Int,
    val avgPowerW: Int,
    val avgHrBpm: Int,
    val avgCadenceRpm: Int,
    val maxCadenceRpm: Int,
    val normalizedPowerW: Int,
    val recordedEfforts: List<RideSegmentEffortSummary>
)

internal fun resolveCameraModes(
    worldId: String,
    segmentId: String?,
    title: String
): List<Pair<String, String>> {
    val isCoastalWorld = worldId.contains(Distribution.CAMERA_WORLD, ignoreCase = true) ||
        segmentId?.contains(Distribution.CAMERA_WORLD, ignoreCase = true) == true
    val isReverse = segmentId?.contains("reverse", ignoreCase = true) == true ||
        segmentId?.endsWith("-rev", ignoreCase = true) == true ||
        segmentId?.contains("pishikou", ignoreCase = true) == true ||
        title.contains("反向")
    return if (isCoastalWorld && !isReverse) COASTAL_FORWARD_CAMERA_MODES else MANUAL_CAMERA_MODES
}

private class RunningMetricBucket {
    var powerSum: Double = 0.0
    var powerCount: Int = 0
    var hrSum: Double = 0.0
    var hrCount: Int = 0
    var cadenceSum: Double = 0.0
    var cadenceCount: Int = 0
    var lastTimerS: Double = 0.0
    var lastVam: Double = 0.0
}

/**
 * Plain state holder for session telemetry aggregation, 1Hz chart ring buffer,
 * and completed step/sector/effort splits — keeps Compose IR register count low.
 */
@Stable
private class CockpitTelemetryTracker {
    private var peakPowerW: Int = 0
    private var powerSum: Double = 0.0
    private var powerSamples: Int = 0
    private var hrSum: Double = 0.0
    private var hrSamples: Int = 0
    private var cadenceSum: Double = 0.0
    private var cadenceSamples: Int = 0
    private var maxCadenceRpm: Int = 0
    private var npFourthSum: Double = 0.0
    private var npWindowCount: Int = 0
    private val rolling30Power = ArrayDeque<Double>(32)
    private var lastHistorySecond: Int = -1
    private val stepBuckets = HashMap<Int, RunningMetricBucket>()
    private val sectorBuckets = HashMap<Int, RunningMetricBucket>()
    private var lastRecordedEffortKey: String? = null
    private var recordedEffortsList: List<RideSegmentEffortSummary> = emptyList()

    var telemetryHistory by mutableStateOf<List<LiveTelemetrySample>>(emptyList())
        private set
    var completedStepMetrics by mutableStateOf<Map<Int, CompletedStepMetrics>>(emptyMap())
        private set
    var completedSectorMetrics by mutableStateOf<Map<Int, CompletedSectorMetrics>>(emptyMap())
        private set

    fun onTelemetryTick(
        rideState: RideUiSnapshot,
        isSimMode: Boolean,
        isPaused: Boolean,
        isFreeRide: Boolean,
        elapsedS: Double,
        activeStepIndex: Int,
        hasWorkoutSteps: Boolean,
        segmentTitle: String
    ) {
        val powerLive = isPowerFresh(rideState)
        val cadenceLive = isCadenceFresh(rideState)
        val hrLive = isHrFresh(rideState)
        val running = rideState.activityState.equals("running", ignoreCase = true) && !isPaused

        if (powerLive && rideState.powerW > peakPowerW) peakPowerW = rideState.powerW
        if (running && powerLive && rideState.powerW > 0) {
            powerSum += rideState.powerW
            powerSamples += 1
        }
        if (running && hrLive && rideState.heartRateBpm > 0) {
            hrSum += rideState.heartRateBpm
            hrSamples += 1
        }
        if (running && cadenceLive && rideState.cadenceRpm > 0) {
            cadenceSum += rideState.cadenceRpm
            cadenceSamples += 1
            if (rideState.cadenceRpm > maxCadenceRpm) maxCadenceRpm = rideState.cadenceRpm
        }

        val wholeSec = elapsedS.toInt()
        if (wholeSec != lastHistorySecond && rideState.seq > 0L) {
            lastHistorySecond = wholeSec
            if (running && powerLive) {
                if (rolling30Power.size >= 30) rolling30Power.removeFirst()
                rolling30Power.addLast(rideState.powerW.toDouble())
                if (rolling30Power.isNotEmpty()) {
                    val avg30 = rolling30Power.sum() / rolling30Power.size
                    npFourthSum += avg30.pow(4.0)
                    npWindowCount += 1
                }
            }
            val nextSample = LiveTelemetrySample(
                elapsedS = elapsedS,
                powerW = if (powerLive) rideState.powerW else null,
                targetWatts = rideState.targetWatts.takeIf { !isSimMode && !isFreeRide && it > 0 },
                cadenceRpm = if (cadenceLive) rideState.cadenceRpm else null,
                heartRateBpm = if (hrLive) rideState.heartRateBpm else null
            )
            telemetryHistory = (telemetryHistory + nextSample).takeLast(120)
        }

        if (!isSimMode && running && hasWorkoutSteps) {
            val bucket = stepBuckets.getOrPut(activeStepIndex) { RunningMetricBucket() }
            if (powerLive && rideState.powerW >= 0) {
                bucket.powerSum += rideState.powerW
                bucket.powerCount += 1
            }
            if (hrLive && rideState.heartRateBpm > 0) {
                bucket.hrSum += rideState.heartRateBpm
                bucket.hrCount += 1
            }
            if (cadenceLive && rideState.cadenceRpm >= 0) {
                bucket.cadenceSum += rideState.cadenceRpm
                bucket.cadenceCount += 1
            }
            val updated = HashMap<Int, CompletedStepMetrics>()
            for ((k, b) in stepBuckets) {
                if (k < activeStepIndex) {
                    updated[k] = CompletedStepMetrics(
                        avgPowerW = if (b.powerCount > 0) (b.powerSum / b.powerCount).roundToInt() else null,
                        avgHrBpm = if (b.hrCount > 0) (b.hrSum / b.hrCount).roundToInt() else null,
                        avgCadenceRpm = if (b.cadenceCount > 0) (b.cadenceSum / b.cadenceCount).roundToInt() else null
                    )
                }
            }
            if (updated.size != completedStepMetrics.size) {
                completedStepMetrics = updated
            }
        }

        if (isSimMode && running) {
            val secIdx = rideState.activeSectorIndex
            if (secIdx != null) {
                val bucket = sectorBuckets.getOrPut(secIdx) { RunningMetricBucket() }
                if (powerLive && rideState.powerW >= 0) {
                    bucket.powerSum += rideState.powerW
                    bucket.powerCount += 1
                }
                if (hrLive && rideState.heartRateBpm > 0) {
                    bucket.hrSum += rideState.heartRateBpm
                    bucket.hrCount += 1
                }
                if (rideState.activeSectorTimerS > 0.0) bucket.lastTimerS = rideState.activeSectorTimerS
                if (rideState.activeSectorVam > 0.0) bucket.lastVam = rideState.activeSectorVam
            }
            val updatedSec = HashMap<Int, CompletedSectorMetrics>()
            for ((k, b) in sectorBuckets) {
                if (secIdx == null || k < secIdx) {
                    updatedSec[k] = CompletedSectorMetrics(
                        timerSeconds = b.lastTimerS.takeIf { it > 0.0 },
                        avgPowerW = if (b.powerCount > 0) (b.powerSum / b.powerCount).roundToInt() else null,
                        avgHrBpm = if (b.hrCount > 0) (b.hrSum / b.hrCount).roundToInt() else null,
                        vamMPerH = b.lastVam.takeIf { it > 0.0 }
                    )
                }
            }
            if (updatedSec.size != completedSectorMetrics.size) {
                completedSectorMetrics = updatedSec
            }

            val finTimer = rideState.lastFinishTimerS
            if (finTimer != null && finTimer > 0.0) {
                val effIdx = rideState.lastFinishEffortIndex ?: max(1, rideState.activeEffortNumber)
                val effKey = "$effIdx:${finTimer.roundToInt()}"
                if (effKey != lastRecordedEffortKey) {
                    lastRecordedEffortKey = effKey
                    val item = RideSegmentEffortSummary(
                        effortIndex = effIdx,
                        segmentName = segmentTitle,
                        timerSeconds = finTimer,
                        avgPowerW = rideState.lastFinishAvgPowerW?.roundToInt(),
                        avgHrBpm = rideState.lastFinishAvgHrBpm?.roundToInt(),
                        vamMPerH = rideState.lastFinishVamMPerH ?: rideState.vamMPerH,
                        ascentM = rideState.totalAscentM,
                        cleanEffort = rideState.lastFinishCleanEffort ?: (rideState.cleanEffort && !isFreeRide)
                    )
                    recordedEffortsList = recordedEffortsList.filterNot { it.effortIndex == effIdx } + item
                }
            }
        }
    }

    fun buildEndAggregates(rideState: RideUiSnapshot): RideEndAggregates {
        val powerLive = isPowerFresh(rideState)
        val cadenceLive = isCadenceFresh(rideState)
        val hrLive = isHrFresh(rideState)
        val avgP = if (powerSamples > 0) (powerSum / powerSamples).roundToInt() else (if (powerLive) rideState.powerW else 0)
        val avgH = if (hrSamples > 0) (hrSum / hrSamples).roundToInt() else (if (hrLive) rideState.heartRateBpm else 0)
        val avgCad = if (cadenceSamples > 0) (cadenceSum / cadenceSamples).roundToInt() else (if (cadenceLive) rideState.cadenceRpm else 0)
        val npW = if (npWindowCount > 0) (npFourthSum / npWindowCount).pow(0.25).roundToInt() else 0
        val finalPeak = max(peakPowerW, if (powerLive) rideState.powerW else 0)
        return RideEndAggregates(
            peakPowerW = finalPeak,
            avgPowerW = avgP,
            avgHrBpm = avgH,
            avgCadenceRpm = avgCad,
            maxCadenceRpm = max(maxCadenceRpm, avgCad),
            normalizedPowerW = npW,
            recordedEfforts = recordedEffortsList
        )
    }
}

/**
 * UI state holder for RideCockpitScreen — replaces 18 inline `mutableStateOf` delegates
 * inside the root Composable so D8 debug register count stays well below the 255 ART limit.
 */
@Stable
private class CockpitUiState(
    initialViewport: RideViewportMode,
    initialQuality: CycleKit3dQualityTier,
    initialFreeRide: Boolean,
    initialIntensity: Int,
    initialDifficulty: Int
) {
    var requestedViewport by mutableStateOf(initialViewport)
    var hudMinimalMode by mutableStateOf(initialViewport == RideViewportMode.TWO_D_HUD)
    var minimalDockExpanded by mutableStateOf(false)
    var minimalDockActivityNonce by mutableIntStateOf(0)
    var viewModeToastText by mutableStateOf<String?>(null)
    var downgradedByThermalOrCrash by mutableStateOf<String?>(null)
    var cameraIdx by mutableIntStateOf(0)
    var cameraToastVisible by mutableStateOf(false)
    var settingsOpen by mutableStateOf(false)
    var overlayPermissionDialogOpen by mutableStateOf(false)
    var selectedQualityTier by mutableStateOf(initialQuality)
    var isPaused by mutableStateOf(false)
    var isEnding by mutableStateOf(false)
    var skipCooling by mutableStateOf(false)
    var isFreeRide by mutableStateOf(initialFreeRide)
    var intensityPercent by mutableIntStateOf(initialIntensity)
    var trainerDifficulty by mutableIntStateOf(initialDifficulty)
    var viewportStats by mutableStateOf(CycleKit3dViewportStats())
    var thermalState by mutableStateOf(ThermalGuardState())
    var statusNotice by mutableStateOf("")
    var viewport3dReady by mutableStateOf(false)
    var loadingStatus by mutableStateOf<CycleKit3dLoadingStatus?>(null)
    var loadingStartedAtMs by mutableLongStateOf(SystemClock.elapsedRealtime())
    var hostSceneReadySentForRoom by mutableStateOf<String?>(null)
    var flushSummaryTrigger by mutableIntStateOf(0)
    var sessionForceLowBudget by mutableStateOf(false)
    var squadCollapsed by mutableStateOf(false)
    var liveRuntimeSnapshot by mutableStateOf<GraphicsRuntimeSnapshot?>(null)
}

@Immutable
private data class CockpitDerivedMetrics(
    val screenWidthDp: Int,
    val screenHeightDp: Int,
    val splitScreenForcedMinimal: Boolean,
    val effectiveMinimalMode: Boolean,
    val railDefaultExpanded: Boolean,
    val leftRailWidthDp: Dp,
    val effectiveMode: RideViewportMode,
    val effectiveQualityTier: CycleKit3dQualityTier,
    val isSimMode: Boolean,
    val isPureFreeRide: Boolean,
    val safeFtp: Int,
    val displayedGradePct: Double,
    val effectiveSelfS: Double,
    val localSegmentId: String?,
    val availableCameras: List<Pair<String, String>>,
    val cameraPair: Pair<String, String>,
    val workoutTotalSeconds: Int,
    val elapsedS: Double,
    val workoutTimelineS: Double,
    val activeStepIndex: Int,
    val currentStep: CatalogWorkoutStep?,
    val currentStepIsRamp: Boolean,
    val currentCadenceTarget: Pair<Int, Int>?,
    val modeLabel: String,
    val trainerConnected: Boolean,
    val hrConnected: Boolean,
    val sensorsHealthy: Boolean,
    val canControl: Boolean,
    val simSupported: Boolean,
    val isSquadStartGateActive: Boolean,
    val isLastWorkoutStep: Boolean,
    val safetyAlertText: String?,
    val gaugeSizeDp: Dp,
    val liveWatts: Int?,
    val liveCadence: Int?,
    val liveHr: Int?,
    val liveSpeedKmh: Double?,
    val targetWatts: Int?,
    val gaugeActiveZone: FtpZoneSpec
)

@Immutable
private data class CockpitDockCallbacks(
    val onToggleFreeRide: (Boolean) -> Unit,
    val onTogglePause: (Boolean) -> Unit,
    val onSetActivityIntensity: (Int) -> Unit,
    val onSetTrainerDifficulty: (Int) -> Unit,
    val onSkipWorkoutStep: () -> Unit,
    val onLeaveSquad: () -> Unit,
    val onTriggerEndRide: () -> Unit,
    val onResumeFromPill: () -> Unit,
    val onSafetyAlertAction: () -> Unit
)

private fun computeCockpitDerivedMetrics(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    squadView: SquadViewSnapshot,
    uiState: CockpitUiState,
    screenWidthDp: Int,
    screenHeightDp: Int
): CockpitDerivedMetrics {
    val splitScreenForcedMinimal = SplitScreenPolicy.shouldAutoDowngradeTo2d(screenWidthDp)
    val modeDecision = CockpitLoadingEscapePolicy.resolve(
        splitScreenForcedMinimal = splitScreenForcedMinimal,
        hudMinimalMode = uiState.hudMinimalMode,
        requested2dFallback = uiState.requestedViewport == RideViewportMode.TWO_D_HUD,
        downgradedByThermalOrCrash = uiState.downgradedByThermalOrCrash != null,
        viewport3dReady = uiState.viewport3dReady,
        settingsOpen = uiState.settingsOpen,
    )
    val effectiveMinimalMode = modeDecision.effectiveMinimalMode
    val railDefaultExpanded = screenWidthDp >= 1080
    val leftRailWidthDp = if (screenWidthDp < 1080) 236.dp else 252.dp
    // 2D fallback activates on thermal/crash downgrade OR user 15s loading escape ("切换极简视图").
    val effectiveMode = if (modeDecision.use2dHudFallback) {
        RideViewportMode.TWO_D_HUD
    } else {
        RideViewportMode.THREE_D
    }
    val effectiveQualityTier = if (uiState.thermalState.recommendDowngrade) {
        CycleKit3dQualityTier.TIER_1_LIGHT
    } else {
        uiState.selectedQualityTier
    }
    val isSimMode = config.kind == RideLaunchKind.ROUTE_SIM
    val isPureFreeRide = config.kind == RideLaunchKind.FREE_RIDE
    val safeFtp = config.ftpWatts.coerceAtLeast(80)
    val displayedGradePct = rideState.manualSimGradePct ?: rideState.gradePct
    val effectiveSelfS = if (rideState.routeSMeters > 0.0) rideState.routeSMeters else rideState.distanceM
    val localSegmentId = rideState.activeRouteId?.takeIf { it.isNotBlank() }
        ?: config.segmentId?.takeIf { it.isNotBlank() }
        ?: config.route?.segmentId?.takeIf { it.isNotBlank() }
        ?: squadView.routeId?.takeIf { it.isNotBlank() }
    val availableCameras = resolveCameraModes(config.worldId, localSegmentId, config.title)
    val cameraPair = availableCameras[uiState.cameraIdx % availableCameras.size]
    val rawWorkoutSteps = config.workout?.steps.orEmpty()
    val workoutTotalSeconds = config.workout?.durationSeconds ?: 0
    val elapsedS = max(rideState.elapsedSeconds, rideState.elapsedS)
    val workoutTimelineS = max(rideState.timelineS, elapsedS)
    val activeStepInfo = resolveActiveWorkoutStep(rawWorkoutSteps, workoutTimelineS, rideState.lapLabel)
    val currentStep = rawWorkoutSteps.getOrNull(activeStepInfo.index)
    val currentStepIsRamp = currentStep != null &&
        currentStep.rampStartFraction != null &&
        currentStep.rampEndFraction != null &&
        currentStep.rampStartFraction != currentStep.rampEndFraction
    val currentCadenceTarget = currentStep?.let { st ->
        val minRpm = st.cadenceMinRpm
        val maxRpm = st.cadenceMaxRpm ?: minRpm
        if (minRpm != null && maxRpm != null && minRpm > 0) minRpm to maxRpm else null
    }
    val modeLabel = when {
        uiState.isPaused -> "已暂停"
        uiState.isFreeRide -> "自由骑"
        isSimMode -> "SIM ${uiState.trainerDifficulty}%"
        else -> "ERG"
    }
    val trainerConnected = !rideState.trainerAddress.isNullOrBlank()
    val hrConnected = !rideState.hrAddress.isNullOrBlank()
    val powerLive = isPowerFresh(rideState)
    val cadenceLive = isCadenceFresh(rideState)
    val hrLive = isHrFresh(rideState)
    val speedLive = isSpeedFresh(rideState)
    val sensorsHealthy = trainerConnected && powerLive && (!hrConnected || hrLive)
    val canControl = rideState.controlEnabled && rideState.controllableEnabled
    val simSupported = !rideState.trainerSimFeatureKnown || rideState.trainerSimSupported
    val isSquadStartGateActive = squadView.isInRoom &&
        (squadView.roomPhase == SquadRoomPhase.LAUNCHING || squadView.goAtServerMs != null)
    val isLastWorkoutStep = rawWorkoutSteps.isEmpty() || activeStepInfo.index >= rawWorkoutSteps.lastIndex
    val safetyAlertText = when {
        !rideState.controlDisabledReason.isNullOrBlank() ->
            formatFriendlySafetyAlert(rideState.controlDisabledReason)
        !trainerConnected && !isSquadStartGateActive && rideState.seq > 0L ->
            "骑行台连接已断开，训练控制不可用"
        rideState.lastWarning.isNotBlank() && !isStalePreMotionStopWarning(rideState.lastWarning, rideState.activityState) ->
            formatFriendlySafetyAlert(rideState.lastWarning)
        else -> null
    }
    // Diana delta spec v2 Section 2.1: OPPO Pad Mini 196–212dp (+ ~36dp top pill + 10dp gap)
    val gaugeSizeDp = when {
        screenHeightDp < 620 -> 196.dp
        screenHeightDp < 720 -> 212.dp
        else -> 228.dp
    }
    val liveWatts = if (powerLive) rideState.powerW else null
    val liveCadence = if (cadenceLive) rideState.cadenceRpm else null
    val liveHr = if (hrLive) rideState.heartRateBpm else null
    val liveSpeedKmh = if (speedLive) (rideState.speedMps * 3.6).coerceAtLeast(0.0) else null
    val targetWatts = rideState.targetWatts.takeIf { !isSimMode && !uiState.isFreeRide && it > 0 }
    val gaugeZoneRatio = when {
        liveWatts != null -> liveWatts.toDouble() / safeFtp.toDouble()
        targetWatts != null -> targetWatts.toDouble() / safeFtp.toDouble()
        else -> 0.50
    }
    val gaugeActiveZone = CycleStopZones.zoneForFtpRatio(gaugeZoneRatio)

    return CockpitDerivedMetrics(
        screenWidthDp = screenWidthDp,
        screenHeightDp = screenHeightDp,
        splitScreenForcedMinimal = splitScreenForcedMinimal,
        effectiveMinimalMode = effectiveMinimalMode,
        railDefaultExpanded = railDefaultExpanded,
        leftRailWidthDp = leftRailWidthDp,
        effectiveMode = effectiveMode,
        effectiveQualityTier = effectiveQualityTier,
        isSimMode = isSimMode,
        isPureFreeRide = isPureFreeRide,
        safeFtp = safeFtp,
        displayedGradePct = displayedGradePct,
        effectiveSelfS = effectiveSelfS,
        localSegmentId = localSegmentId,
        availableCameras = availableCameras,
        cameraPair = cameraPair,
        workoutTotalSeconds = workoutTotalSeconds,
        elapsedS = elapsedS,
        workoutTimelineS = workoutTimelineS,
        activeStepIndex = activeStepInfo.index,
        currentStep = currentStep,
        currentStepIsRamp = currentStepIsRamp,
        currentCadenceTarget = currentCadenceTarget,
        modeLabel = modeLabel,
        trainerConnected = trainerConnected,
        hrConnected = hrConnected,
        sensorsHealthy = sensorsHealthy,
        canControl = canControl,
        simSupported = simSupported,
        isSquadStartGateActive = isSquadStartGateActive,
        isLastWorkoutStep = isLastWorkoutStep,
        safetyAlertText = safetyAlertText,
        gaugeSizeDp = gaugeSizeDp,
        liveWatts = liveWatts,
        liveCadence = liveCadence,
        liveHr = liveHr,
        liveSpeedKmh = liveSpeedKmh,
        targetWatts = targetWatts,
        gaugeActiveZone = gaugeActiveZone
    )
}

/**
 * Always-Dark (`#0A0E14`) Desktop-isomorphic 5-zone Ride Cockpit hosting either full-bleed
 * `CycleKit3dViewportSurface` (3D) or `MinimalBikeComputerHud` (2D Pro Bike Computer).
 *
 * Dual-layer safe-area invariant (Redline 2):
 * - 3D WebView fills 100% edge-to-edge without black bars.
 * - Only the HUD overlay container applies `WindowInsets.safeDrawing`.
 */
@Composable
fun RideCockpitScreen(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    thermalController: DisplayRefreshAndThermalController,
    onSetErgWatts: (Int) -> Unit,
    onSetSimGradePercent: (Double) -> Unit,
    onToggleFreeRide: (Boolean) -> Unit,
    onTogglePause: (Boolean) -> Unit,
    onEnterSegment: () -> Unit = {},
    onSetActivityIntensity: (Int) -> Unit = {},
    onSetTrainerDifficulty: (Int) -> Unit = {},
    onSkipWorkoutStep: () -> Unit = {},
    onReleaseGraceful: () -> Unit,
    onEndRideAndRelease: (peakPowerW: Int, avgPowerW: Int, avgHrBpm: Int) -> Unit,
    onEndRideWithDetails: ((RideEndAggregates) -> Unit)? = null,
    squadView: SquadViewSnapshot = SquadViewSnapshot.IDLE,
    onSquadHostSceneReady: () -> Unit = {},
    onSquadHostSceneReadyAsync: (suspend () -> Boolean)? = null,
    onLeaveSquad: () -> Unit = {},
    initialQualityTier: CycleKit3dQualityTier = CycleKit3dQualityTier.TIER_2_STANDARD,
    riderAppearance: RiderAppearanceState? = null,
    activeRiderPack: RiderPackRuntimeBinding? = null,
    floatingOverlayActive: Boolean = false,
    onEnterFloatingOverlay: (FloatingOverlayLaunchConfig) -> Boolean = { false },
    graphics: GraphicsPreferences = GraphicsSettingsResolver.defaultPreferences(),
    graphicsRuntime: GraphicsRuntimeSnapshot = GraphicsRuntimeSnapshot(),
    deviceMaxPixels: Int = GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS,
    onUpdateGraphics: (GraphicsPreferences) -> Unit = {},
    onRuntimeSnapshotChanged: (GraphicsRuntimeSnapshot) -> Unit = {},
    onRecordRenderSummary: (String) -> Unit = {},
    onPersistAtmosphere: ((String, String) -> Unit)? = null,
    activeHudPack: HudPackEntry? = null,
    activeHudPackId: String? = null,
    availableHudPacks: List<cn.cyclestop.cyclekit.packs.LoadedPack<HudPackEntry>> = emptyList(),
    onSelectHudPack: ((cn.cyclestop.cyclekit.packs.PackSelectionKey) -> Unit)? = null,
    onReconnectTrainer: (() -> Unit)? = null,
    onStartHrScan: (() -> Unit)? = null,
    onStopHrScan: (() -> Unit)? = null,
    onHotConnectHr: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current.density.toDouble()
    val uiState = remember(config.title, config.worldId) {
        CockpitUiState(
            initialViewport = config.initialViewportMode,
            initialQuality = initialQualityTier,
            initialFreeRide = config.kind == RideLaunchKind.FREE_RIDE ||
                config.controlMode.equals("free_ride", ignoreCase = true),
            initialIntensity = config.intensityPercent.coerceIn(50, 125),
            initialDifficulty = config.trainerDifficultyPercent.coerceIn(30, 100)
        )
    }
    val tracker = remember(config.title) { CockpitTelemetryTracker() }
    val workoutSteps = remember(config.workout?.id) {
        config.workout?.steps?.map { it.toProfileStep() }.orEmpty()
    }
    val sectorSplitItems = remember(config.route?.segmentId, config.route?.sectors) {
        config.route?.sectors?.map { sec ->
            SectorSplitItem(
                index = sec.index,
                id = sec.id,
                name = sec.name,
                startMeters = sec.startMeters,
                endMeters = sec.endMeters,
                distanceMeters = sec.distanceMeters,
                avgGradePct = sec.avgGradePercent,
                maxGradePct = sec.maxGradePercent
            )
        }.orEmpty()
    }

    val metrics = computeCockpitDerivedMetrics(
        config = config,
        rideState = rideState,
        squadView = squadView,
        uiState = uiState,
        screenWidthDp = configuration.screenWidthDp,
        screenHeightDp = configuration.screenHeightDp
    )

    // P1-03: Lock session graphics plan at ride start so mid-ride preset toggles only persist next-ride intent.
    val lockedSessionGraphics = remember(config.title, config.worldId) { graphics }
    val deviceAutoPreset = remember(deviceMaxPixels) {
        GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
    }
    val effectiveLiveRuntime = uiState.liveRuntimeSnapshot ?: GraphicsRuntimeSnapshot(resolvedAutoPreset = deviceAutoPreset)
    val effectiveSessionGraphics = remember(lockedSessionGraphics, uiState.sessionForceLowBudget, deviceAutoPreset) {
        if (uiState.sessionForceLowBudget) {
            GraphicsSettingsResolver.applyPresetSelection(
                current = lockedSessionGraphics,
                next = GraphicsPreset.LOW,
                resolvedAutoPreset = deviceAutoPreset
            )
        } else {
            lockedSessionGraphics
        }
    }
    val effectiveSessionDeviceMaxPixels = if (uiState.sessionForceLowBudget) {
        GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
    } else {
        deviceMaxPixels
    }

    val resolvedGraphicsPlan = remember(
        effectiveSessionGraphics,
        deviceAutoPreset,
        effectiveLiveRuntime.effectiveEngine,
        effectiveLiveRuntime.engineCapabilities,
        configuration.screenWidthDp,
        configuration.screenHeightDp,
        density,
        effectiveSessionDeviceMaxPixels,
        uiState.thermalState.recommendDowngrade,
        uiState.sessionForceLowBudget
    ) {
        GraphicsSettingsResolver.resolveEffectivePlan(
            graphics = effectiveSessionGraphics,
            runtime = effectiveLiveRuntime.copy(resolvedAutoPreset = deviceAutoPreset),
            viewportWidthDp = configuration.screenWidthDp.toDouble(),
            viewportHeightDp = configuration.screenHeightDp.toDouble(),
            density = density,
            deviceMaxPixels = effectiveSessionDeviceMaxPixels,
            thermalDowngradeActive = uiState.thermalState.recommendDowngrade,
            memoryPressureActive = uiState.sessionForceLowBudget
        )
    }

    val effectivePlanQualityTier = when (resolvedGraphicsPlan.qualityTier) {
        1 -> CycleKit3dQualityTier.TIER_1_LIGHT
        3 -> CycleKit3dQualityTier.TIER_3_HIGH
        else -> CycleKit3dQualityTier.TIER_2_STANDARD
    }

    CockpitStateEffects(
        config = config,
        rideState = rideState,
        metrics = metrics,
        uiState = uiState,
        tracker = tracker
    )

    val (effectivePeers3d, effectiveAllRiders) = rememberCockpitPeersAndHostSync(
        config = config,
        rideState = rideState,
        squadView = squadView,
        metrics = metrics,
        uiState = uiState,
        onSquadHostSceneReady = onSquadHostSceneReady,
        onSquadHostSceneReadyAsync = onSquadHostSceneReadyAsync
    )

    val callbacks = CockpitDockCallbacks(
        onToggleFreeRide = onToggleFreeRide,
        onTogglePause = onTogglePause,
        onSetActivityIntensity = onSetActivityIntensity,
        onSetTrainerDifficulty = onSetTrainerDifficulty,
        onSkipWorkoutStep = onSkipWorkoutStep,
        onLeaveSquad = onLeaveSquad,
        onTriggerEndRide = {
            if (!uiState.isEnding) {
                uiState.isEnding = true
                uiState.flushSummaryTrigger += 1
                val details = tracker.buildEndAggregates(rideState)
                if (onEndRideWithDetails != null) {
                    onEndRideWithDetails(details)
                } else {
                    onEndRideAndRelease(details.peakPowerW, details.avgPowerW, details.avgHrBpm)
                }
            }
        },
        onResumeFromPill = {
            if (uiState.isPaused && !uiState.isEnding && !metrics.isSquadStartGateActive) {
                uiState.isPaused = false
                onTogglePause(false)
            }
        },
        onSafetyAlertAction = {
            if (!metrics.trainerConnected) uiState.settingsOpen = true else onReleaseGraceful()
        }
    )

    // Ephemeral session-only scene weather selection (initialised from launch config, never persisted)
    val activeWeatherWorldId = config.worldId.ifBlank { config.segmentId.orEmpty() }
    var activeSceneWeatherId by remember(activeWeatherWorldId, config.sceneWeatherId) {
        mutableStateOf(
            SceneWeatherCatalog.resolveWeatherIdForWorld(activeWeatherWorldId, config.sceneWeatherId)
        )
    }

    // Authoritative gatesV1 plan & step state for 3D Folded Peak four-gate family
    val gateSessionEpoch = remember(config.worldId, config.route?.segmentId, config.workout?.id) {
        java.util.UUID.randomUUID().toString()
    }
    var gatePlanSeq by remember(gateSessionEpoch) { mutableIntStateOf(0) }
    val activeGatePlan: CycleKit3dGatePlanMessage? = remember(
        gateSessionEpoch,
        metrics.isSimMode,
        config.route?.segmentId,
        rideState.activeEffortNumber
    ) {
        val route = config.route
        if (!metrics.isSimMode || route == null) {
            null
        } else {
            gatePlanSeq += 1
            CycleKit3dGateProtocolBuilder.buildGatePlan(
                sessionEpoch = gateSessionEpoch,
                seq = gatePlanSeq,
                route = route,
                leg = 0,
                effort = rideState.activeEffortNumber.coerceAtLeast(1)
            )
        }
    }
    var gateStepSeq by remember(gateSessionEpoch) { mutableIntStateOf(0) }
    var lastGateStepIdx by remember(gateSessionEpoch) { mutableStateOf<Int?>(null) }
    val gateStepTickBucket = (rideState.seq / 4L) // ~5 Hz at 20 Hz telemetry
    val activeGateStep: CycleKit3dGateStepMessage? = remember(
        gateSessionEpoch,
        config.workout?.id,
        metrics.activeStepIndex,
        uiState.isPaused,
        rideState.activityState,
        uiState.intensityPercent,
        gateStepTickBucket
    ) {
        val workout = config.workout
        val currentStep = metrics.currentStep
        if (workout == null || workout.steps.isEmpty() || currentStep == null) {
            null
        } else {
            val stepIdx = metrics.activeStepIndex.coerceIn(0, workout.steps.lastIndex)
            val prevIdx = lastGateStepIdx
            val stepChanged = prevIdx != null && prevIdx != stepIdx
            lastGateStepIdx = stepIdx
            gateStepSeq += 1
            val running = !uiState.isPaused && rideState.activityState.equals("running", ignoreCase = true)
            val remainingS = rideState.stepRemainingS
                ?: (currentStep.durationSeconds - (rideState.stepElapsedS ?: 0.0)).coerceAtLeast(0.0)
            val transitionId = if (stepChanged) "$gateSessionEpoch:$stepIdx:$gateStepSeq" else null
            val cause = if (stepChanged) {
                if (stepIdx == (prevIdx ?: -2) + 1) "advance" else "skip"
            } else {
                null
            }
            CycleKit3dGateProtocolBuilder.buildGateStep(
                sessionEpoch = gateSessionEpoch,
                seq = gateStepSeq,
                poseSeq = rideState.seq.coerceAtLeast(1L),
                workoutId = workout.id,
                steps = workout.steps,
                stepIndex = stepIdx,
                remainingS = remainingS,
                running = running,
                intensityPercent = uiState.intensityPercent,
                ageMs = 0,
                transitionId = transitionId,
                transitionRideM = if (stepChanged) rideState.distanceM.coerceAtLeast(0.0) else null,
                cause = cause
            )
        }
    }

    // Root container: 100% edge-to-edge full-bleed (NO safeDrawing on 3D surface — Redline 2)
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(CycleStopCockpitColors.bg)
    ) {
        if (metrics.effectiveMode == RideViewportMode.THREE_D) {
            CycleKit3dViewportSurface(
                worldId = config.worldId,
                qualityTier = effectivePlanQualityTier,
                rideState = rideState,
                thermalController = thermalController,
                cameraMode = metrics.cameraPair.first,
                paused = uiState.isPaused || floatingOverlayActive,
                useAuthoritativeRouteS = metrics.isSimMode,
                onStatsChanged = { uiState.viewportStats = it },
                onThermalChanged = { uiState.thermalState = it },
                onStatusChanged = { uiState.statusNotice = it },
                onDowngradeToTier0 = { reason -> uiState.downgradedByThermalOrCrash = reason },
                onRetryLight = {
                    // P1-06: Session-only fallback to 960k low budget — NEVER mutate persisted user preferences!
                    uiState.sessionForceLowBudget = true
                    uiState.selectedQualityTier = CycleKit3dQualityTier.TIER_1_LIGHT
                },
                squadSelfSlot = squadView.selfSlot,
                squadActive = squadView.isInRoom || effectivePeers3d.isNotEmpty(),
                squadPeers = effectivePeers3d,
                squadLocalSegmentId = metrics.localSegmentId,
                riderAppearance = riderAppearance,
                activeRiderPack = activeRiderPack,
                onViewportReady = { uiState.viewport3dReady = true },
                onLoadingStatusChanged = { uiState.loadingStatus = it },
                onRebuilding = {
                    uiState.viewport3dReady = false
                    uiState.loadingStartedAtMs = SystemClock.elapsedRealtime()
                },
                graphics = effectiveSessionGraphics,
                resolvedPlan = resolvedGraphicsPlan,
                resolvedAutoPreset = deviceAutoPreset,
                onRuntimeSnapshotChanged = { snap ->
                    uiState.liveRuntimeSnapshot = snap
                    onRuntimeSnapshotChanged(snap)
                },
                onRenderSummary = { summaryJson -> onRecordRenderSummary(summaryJson.toString()) },
                flushSummaryTrigger = uiState.flushSummaryTrigger,
                sceneWeatherId = activeSceneWeatherId,
                gatePlan = activeGatePlan,
                gateStep = activeGateStep,
                modifier = Modifier.fillMaxSize()
            )

            // Layer 0.5 (Build 904 + Diana P1-3 + Codex P1-1): Option A loading cover owns the foreground
            // cleanly while 3D is loading and rider has not escaped to minimal/2D view.
            val loadingCoverDecision = CockpitLoadingEscapePolicy.resolve(
                splitScreenForcedMinimal = metrics.splitScreenForcedMinimal,
                hudMinimalMode = uiState.hudMinimalMode,
                requested2dFallback = uiState.requestedViewport == RideViewportMode.TWO_D_HUD,
                downgradedByThermalOrCrash = uiState.downgradedByThermalOrCrash != null,
                viewport3dReady = uiState.viewport3dReady,
                settingsOpen = uiState.settingsOpen,
            )
            if (loadingCoverDecision.isLoadingCoverActive) {
                val loadContext = LocalContext.current
                val loadExpectation = remember(config.worldId, resolvedGraphicsPlan, deviceMaxPixels) {
                    val qualityKey = effectiveSessionGraphics.preset.storageValue
                    val history = CycleKit3dLoadingHistoryStore.read(loadContext)
                    val warmKey = CycleKit3dLoadingFoundation.buildShaderWarmKey(
                        appBuild = cn.cyclestop.cyclekit.BuildConfig.VERSION_CODE.toString(),
                        osVersion = "android_${android.os.Build.VERSION.SDK_INT}",
                        gpuTier = resolvedGraphicsPlan.requestedEngine.normalized,
                        worldId = config.worldId,
                        qualityKey = qualityKey,
                    )
                    val warmth = if (history.warmKeys.contains(warmKey)) {
                        CycleKit3dCacheWarmth.WARM
                    } else {
                        CycleKit3dCacheWarmth.COLD
                    }
                    val hasHeavyVisuals = resolvedGraphicsPlan.basePreset == BaseGraphicsPreset.HIGH &&
                        resolvedGraphicsPlan.maxPixels > GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
                    val complexity = CycleKit3dLoadingFoundation.inferSceneComplexity(
                        totalTrackMeters = config.route?.totalTrackMeters,
                        hasHeavyVisuals = hasHeavyVisuals,
                    )
                    CycleKit3dLoadingFoundation.predictExpectation(
                        sceneComplexity = complexity,
                        cacheWarmth = warmth,
                        isLowRamDevice = deviceMaxPixels <= GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS,
                        isMobile = true,
                        hasHeavyVisuals = hasHeavyVisuals,
                        effectiveEngine = resolvedGraphicsPlan.requestedEngine.normalized,
                        emaStartupMs = history.emaBySceneKey[
                            CycleKit3dLoadingFoundation.buildSceneQualityKey(config.worldId, qualityKey)
                        ],
                    )
                }
                val sceneArtPath = remember(config.worldId, config.route) {
                    SceneVisualRegistry.resolvePackAwareSceneArtPath(
                        worldOrSceneId = config.worldId,
                        packPreviewPath = null,
                    )
                }
                val routeBrief = remember(config.route) {
                    config.route?.let { r ->
                        String.format(
                            Locale.US,
                            "%.1f km · 爬升 %.0f m · 均坡 %.1f%%",
                            r.distanceMeters / 1000.0,
                            r.elevationGainMeters,
                            r.avgGradePct,
                        )
                    }
                }
                CycleKit3dLoadingCover(
                    sceneArtAssetPath = sceneArtPath,
                    sceneTitle = config.route?.title ?: config.title,
                    routeBriefLine = routeBrief,
                    loadingStatus = uiState.loadingStatus,
                    loadExpectation = loadExpectation,
                    loadingStartedAtMs = uiState.loadingStartedAtMs,
                    escapeLabel = "切换极简视图",
                    onEscapeAction = {
                        uiState.hudMinimalMode = true
                        uiState.requestedViewport = RideViewportMode.TWO_D_HUD
                    },
                    onReturnToPrep = callbacks.onTriggerEndRide,
                    isActivityActive = true,
                    isInSquadRoom = squadView.isInRoom,
                    isOfficialPackMode = !cn.cyclestop.cyclekit.BuildConfig.IS_DEMO_PACK_MODE,
                    isOutdoorMode = metrics.isSimMode,
                    settingsOpen = uiState.settingsOpen,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }

        // Compute A2+A1 3-tier settings drawer layout upfront using the ACTUAL active TopEnd HUD width
        // and unified top-right anchor so the drawer and HUD strictly have 0dp overlap (Codex P1-2).
        val hudCompositionMode = activeHudPack?.let {
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(it)
        }
        val topRightHudWidthDp = InRideSettingsDrawerLayoutMath.resolveTopRightHudMaxWidthDp(
            compositionModeName = hudCompositionMode?.name,
            hasActiveHudPack = activeHudPack != null,
            fallbackGaugeWidthDp = metrics.gaugeSizeDp.value.toDouble(),
        )
        val timelineReservedDp = if (!metrics.isSimMode && workoutSteps.isNotEmpty()) 172.0 else 78.0
        val gaugeHeightDp = topRightHudWidthDp + 46.0
        val bottomDockReservedDp = if (metrics.isSimMode) 124.0 else 96.0
        val drawerLayout = InRideSettingsDrawerLayoutMath.resolve(
            viewportWidthDp = metrics.screenWidthDp.toDouble(),
            viewportHeightDp = metrics.screenHeightDp.toDouble(),
            topToolbarBottomDp = 60.0,
            topToolbarHeightDp = 56.0,
            middleBandHeightDp = max(240.0, metrics.screenHeightDp.toDouble() - timelineReservedDp),
            gaugeWidthDp = topRightHudWidthDp,
            gaugeTotalHeightDp = gaugeHeightDp,
            sideInsetDp = 12.0,
            isSegmentMode = metrics.isSimMode,
            isMinimalMode = metrics.effectiveMinimalMode,
            bottomDockReservedHeightDp = bottomDockReservedDp,
            unifiedTopRightHud = activeHudPack != null,
        )

        // Layer 1+: Safe-area-aware HUD Overlay (ONLY HUD consumes WindowInsets.safeDrawing)
        // P1-3 + Codex P1-1: Single source of truth for loading-cover exclusivity.
        val is3dLoadingCoverOwningForeground = CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = metrics.splitScreenForcedMinimal,
            hudMinimalMode = uiState.hudMinimalMode,
            requested2dFallback = uiState.requestedViewport == RideViewportMode.TWO_D_HUD,
            downgradedByThermalOrCrash = uiState.downgradedByThermalOrCrash != null,
            viewport3dReady = uiState.viewport3dReady,
            settingsOpen = uiState.settingsOpen,
        ).isLoadingCoverActive
        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            if (!is3dLoadingCoverOwningForeground) {
            if (metrics.effectiveMode == RideViewportMode.THREE_D) {
                val hudProgress01: Double? = when {
                    metrics.isSimMode && (config.route?.distanceMeters ?: 0.0) > 0.0 ->
                        (rideState.routeSMeters / config.route!!.distanceMeters).coerceIn(0.0, 1.0)
                    metrics.workoutTotalSeconds > 0 ->
                        (metrics.workoutTimelineS / metrics.workoutTotalSeconds.toDouble()).coerceIn(0.0, 1.0)
                    else -> null
                }
                val hudLayoutPlan = if (activeHudPack != null) {
                    DeclarativeHudViewportMath.resolve(
                        viewportWidthDp = metrics.screenWidthDp.toDouble(),
                        viewportHeightDp = metrics.screenHeightDp.toDouble(),
                        settingsDrawerOpen = uiState.settingsOpen,
                        drawerWidthDp = drawerLayout.widthDp,
                        drawerTrailingOffsetDp = drawerLayout.trailingOffsetDp,
                        drawerTopOffsetDp = drawerLayout.topOffsetDp,
                        drawerHeightDp = drawerLayout.maxHeightDp,
                        showFpsPill = graphics.showFps,
                        bottomSafetyDockHeightDp = bottomDockReservedDp,
                        safetyAlertOrPausedVisible = metrics.safetyAlertText != null || uiState.isPaused,
                        drawerOverlaysHud = drawerLayout.overlaysGauge,
                    )
                } else {
                    null
                }

                if (metrics.effectiveMinimalMode) {
                    Cockpit3dMinimalHud(
                        config = config,
                        rideState = rideState,
                        metrics = metrics,
                        uiState = uiState,
                        workoutSteps = workoutSteps,
                        showFpsPill = graphics.showFps,
                        graphicsRuntime = effectiveLiveRuntime,
                        effectiveFpsCap = resolvedGraphicsPlan.effectiveFpsCap,
                        callbacks = callbacks
                    )
                } else if (activeHudPack != null && hudLayoutPlan != null &&
                    hudCompositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.GENERIC_GRID &&
                    !activeHudPack.schemaVersion.startsWith("0.2")
                ) {
                    Cockpit3dDeclarativeHudHost(
                        hudPack = activeHudPack,
                        hudLayoutPlan = hudLayoutPlan,
                        hudProgress01 = hudProgress01,
                        config = config,
                        rideState = rideState,
                        metrics = metrics,
                        uiState = uiState,
                        showFpsPill = graphics.showFps,
                        graphicsRuntime = effectiveLiveRuntime,
                        effectiveFpsCap = resolvedGraphicsPlan.effectiveFpsCap,
                        callbacks = callbacks,
                    )
                } else if (metrics.isSimMode) {
                    Cockpit3dSegmentHud(
                        config = config,
                        rideState = rideState,
                        squadView = squadView,
                        metrics = metrics,
                        uiState = uiState,
                        tracker = tracker,
                        sectorSplitItems = sectorSplitItems,
                        effectivePeers3d = effectivePeers3d,
                        effectiveAllRiders = effectiveAllRiders,
                        onEnterSegment = onEnterSegment,
                        showFpsPill = graphics.showFps,
                        graphicsRuntime = effectiveLiveRuntime,
                        effectiveFpsCap = resolvedGraphicsPlan.effectiveFpsCap,
                        callbacks = callbacks,
                        activeHudPack = activeHudPack,
                        hudLayoutPlan = hudLayoutPlan,
                        hudProgress01 = hudProgress01,
                    )
                } else {
                    Cockpit3dCourseHud(
                        config = config,
                        rideState = rideState,
                        squadView = squadView,
                        metrics = metrics,
                        uiState = uiState,
                        tracker = tracker,
                        workoutSteps = workoutSteps,
                        effectiveAllRiders = effectiveAllRiders,
                        showFpsPill = graphics.showFps,
                        graphicsRuntime = effectiveLiveRuntime,
                        effectiveFpsCap = resolvedGraphicsPlan.effectiveFpsCap,
                        callbacks = callbacks,
                        activeHudPack = activeHudPack,
                        hudLayoutPlan = hudLayoutPlan,
                        hudProgress01 = hudProgress01,
                    )
                }
            } else {
                Cockpit2dHudOverlay(
                    config = config,
                    rideState = rideState,
                    metrics = metrics,
                    uiState = uiState,
                    tracker = tracker,
                    workoutSteps = workoutSteps,
                    effectivePeers3d = effectivePeers3d,
                    callbacks = callbacks
                )
            }

            Box(modifier = Modifier.fillMaxSize().zIndex(4f)) {
                CockpitTopRightToolbarAndNotices(
                    config = config,
                    metrics = metrics,
                    uiState = uiState,
                    workoutSteps = workoutSteps,
                    floatingOverlayActive = floatingOverlayActive,
                    onEnterFloatingOverlay = onEnterFloatingOverlay
                )
            }
            }

            if (uiState.settingsOpen) {
                val drawerWeatherSpec = remember(activeWeatherWorldId, metrics.effectiveMode) {
                    if (metrics.effectiveMode == RideViewportMode.THREE_D) {
                        SceneWeatherCatalog.specForWorld(activeWeatherWorldId)
                    } else {
                        null
                    }
                }
                InRideSettingsDrawer(
                    graphics = graphics,
                    graphicsRuntime = effectiveLiveRuntime,
                    effectiveFpsCap = resolvedGraphicsPlan.effectiveFpsCap,
                    thermalState = uiState.thermalState,
                    viewportStats = uiState.viewportStats,
                    ftpWatts = metrics.safeFtp,
                    riderWeightKg = config.riderWeightKg,
                    rideState = rideState,
                    trainerConnected = metrics.trainerConnected,
                    hrConnected = metrics.hrConnected,
                    weatherSpec = drawerWeatherSpec,
                    selectedWeatherId = activeSceneWeatherId,
                    onSelectWeather = { nextWeatherId ->
                        activeSceneWeatherId = nextWeatherId
                        if (!activeWeatherWorldId.isNullOrBlank()) {
                            onPersistAtmosphere?.invoke(activeWeatherWorldId, nextWeatherId)
                        }
                    },
                    availableHudPacks = availableHudPacks,
                    activeHudPackId = activeHudPackId,
                    onSelectHudPack = onSelectHudPack,
                    squadPeerCount = if (squadView?.isInRoom == true) maxOf(1, squadView.members.size) else 0,
                    onReconnectTrainer = onReconnectTrainer,
                    onStartHrScan = onStartHrScan,
                    onStopHrScan = onStopHrScan,
                    onHotConnectHr = onHotConnectHr,
                    onSelectPreset = { preset ->
                        // P1-03: Persist next-ride preset intent without destroying/rebuilding live 3D WebView.
                        val next = GraphicsSettingsResolver.applyPresetSelection(
                            current = graphics,
                            next = preset,
                            resolvedAutoPreset = deviceAutoPreset
                        )
                        onUpdateGraphics(next)
                        uiState.viewModeToastText = "已保存「${preset.labelZh}」，下次骑行生效"
                    },
                    onToggleShowFps = { enabled ->
                        onUpdateGraphics(graphics.copy(showFps = enabled))
                    },
                    onReleaseGraceful = {
                        onReleaseGraceful()
                        uiState.settingsOpen = false
                    },
                    onClose = { uiState.settingsOpen = false },
                    maxHeightDp = drawerLayout.maxHeightDp.dp,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .zIndex(5f)
                        .padding(
                            top = drawerLayout.topOffsetDp.dp,
                            end = drawerLayout.trailingOffsetDp.dp
                        )
                        .width(drawerLayout.widthDp.dp)
                )
            }
        }

        if (metrics.isSquadStartGateActive) {
            SquadStartCountdownOverlay(
                view = squadView,
                onGo = {},
                onCancel = onLeaveSquad,
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}

@Composable
private fun CockpitStateEffects(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    tracker: CockpitTelemetryTracker
) {
    LaunchedEffect(rideState.activityState) {
        when (rideState.activityState.lowercase(Locale.ROOT)) {
            "paused" -> uiState.isPaused = true
            "running", "waiting_for_motion" -> uiState.isPaused = false
        }
    }

    LaunchedEffect(rideState.seq) {
        tracker.onTelemetryTick(
            rideState = rideState,
            isSimMode = metrics.isSimMode,
            isPaused = uiState.isPaused,
            isFreeRide = uiState.isFreeRide,
            elapsedS = metrics.elapsedS,
            activeStepIndex = metrics.activeStepIndex,
            hasWorkoutSteps = config.workout?.steps?.isNotEmpty() == true,
            segmentTitle = config.route?.title ?: config.title
        )
    }

    LaunchedEffect(uiState.cameraIdx, uiState.cameraToastVisible) {
        if (uiState.cameraToastVisible) {
            delay(1500L)
            uiState.cameraToastVisible = false
        }
    }

    LaunchedEffect(uiState.viewModeToastText) {
        if (uiState.viewModeToastText != null) {
            delay(1500L)
            uiState.viewModeToastText = null
        }
    }

    LaunchedEffect(uiState.minimalDockExpanded, uiState.minimalDockActivityNonce, uiState.isPaused, metrics.safetyAlertText) {
        if (uiState.minimalDockExpanded && !uiState.isPaused && metrics.safetyAlertText == null) {
            delay(4000L)
            uiState.minimalDockExpanded = false
        }
    }
}

@Composable
private fun rememberCockpitPeersAndHostSync(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    squadView: SquadViewSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    onSquadHostSceneReady: () -> Unit,
    onSquadHostSceneReadyAsync: (suspend () -> Boolean)?
): Pair<List<SquadPeer3d>, List<SquadPeer3d>> {
    val squadPeers3d = remember(squadView, metrics.effectiveSelfS, metrics.localSegmentId, config.riderWeightKg) {
        projectSquadPeers3d(
            view = squadView,
            includeSelf = false,
            selfSMeters = metrics.effectiveSelfS,
            activeSegmentId = metrics.localSegmentId,
            riderWeightKg = config.riderWeightKg
        )
    }
    val allSquadRiders = remember(squadView, metrics.effectiveSelfS, metrics.localSegmentId, config.riderWeightKg) {
        projectSquadPeers3d(
            view = squadView,
            includeSelf = true,
            selfSMeters = metrics.effectiveSelfS,
            activeSegmentId = metrics.localSegmentId,
            riderWeightKg = config.riderWeightKg
        )
    }

    val soloLocalPacersEnabled = metrics.isSimMode && !squadView.isInRoom && config.localPacers.isNotEmpty()
    val localPacerEngine = remember(soloLocalPacersEnabled, config.localPacers, config.route?.segmentId, config.riderWeightKg) {
        if (soloLocalPacersEnabled) {
            LocalPacerKinematicsEngine(
                specs = config.localPacers,
                route = config.route,
                riderWeightKg = config.riderWeightKg,
            )
        } else {
            null
        }
    }
    var localPacerPeers by remember(localPacerEngine) {
        mutableStateOf(localPacerEngine?.toPeers3d().orEmpty())
    }
    val latestRideActivityState by rememberUpdatedState(rideState.activityState)
    val latestIsPaused by rememberUpdatedState(uiState.isPaused)
    val latestSegmentTimerS by rememberUpdatedState(rideState.segmentTimerS)
    val latestRouteSMeters by rememberUpdatedState(metrics.effectiveSelfS)

    LaunchedEffect(localPacerEngine) {
        val engine = localPacerEngine ?: return@LaunchedEffect
        var lastTickMs = System.currentTimeMillis()
        val startGate = config.route?.segmentStartMeters ?: 0.0
        while (true) {
            delay(200L)
            val nowMs = System.currentTimeMillis()
            val dtSec = ((nowMs - lastTickMs).coerceIn(50L, 1000L)) / 1000.0
            lastTickMs = nowMs
            val running = latestRideActivityState.equals("running", ignoreCase = true) && !latestIsPaused
            val inWarmup = config.warmupEnabled && latestSegmentTimerS <= 0.0 && latestRouteSMeters < startGate - 1.5
            engine.step(dtSeconds = dtSec, active = running && !inWarmup)
            localPacerPeers = engine.toPeers3d(nowMs)
        }
    }

    LaunchedEffect(
        squadView.roomCode,
        squadView.roomPhase,
        squadView.isSelfHost,
        squadView.connectionState,
        uiState.viewport3dReady,
        metrics.effectiveMode
    ) {
        val code = squadView.roomCode
        if (code == null || !squadView.isSelfHost || squadView.roomPhase != SquadRoomPhase.LAUNCHING) {
            uiState.hostSceneReadySentForRoom = null
            return@LaunchedEffect
        }
        val sceneReady = metrics.effectiveMode == RideViewportMode.TWO_D_HUD || uiState.viewport3dReady
        if (
            !squadView.isInRoom ||
            squadView.connectionState != SquadConnectionState.CONNECTED ||
            !sceneReady ||
            uiState.hostSceneReadySentForRoom == code
        ) {
            return@LaunchedEffect
        }
        if (onSquadHostSceneReadyAsync != null) {
            repeat(8) { attempt ->
                val ok = runCatching { onSquadHostSceneReadyAsync() }.getOrDefault(false)
                if (ok) {
                    uiState.hostSceneReadySentForRoom = code
                    return@LaunchedEffect
                }
                if (attempt < 7) delay(1000L)
            }
        } else {
            uiState.hostSceneReadySentForRoom = code
            onSquadHostSceneReady()
        }
    }

    val effectivePeers3d = if (squadView.isInRoom) squadPeers3d else localPacerPeers
    val effectiveAllRiders = if (squadView.isInRoom) {
        allSquadRiders
    } else if (localPacerPeers.isEmpty()) {
        emptyList()
    } else {
        val safeWeight = config.riderWeightKg.coerceIn(35.0, 150.0)
        val selfEntry = SquadPeer3d(
            peerId = "self",
            userId = "self",
            displayName = "我",
            slot = 0,
            online = true,
            stale = false,
            rideKind = SquadRideKind.SEGMENT_SIM,
            activeSegmentId = metrics.localSegmentId.orEmpty(),
            sMeters = metrics.effectiveSelfS,
            speedMps = rideState.speedMps,
            powerWatts = rideState.powerW,
            wkg = rideState.powerW / safeWeight,
            cadenceRpm = rideState.cadenceRpm,
            phase = SquadPhase.IN_SEGMENT,
            activityState = SquadActivityState.RUNNING,
            isSelf = true,
            isLocalPacer = false,
            color = "#E11D48",
        )
        listOf(selfEntry) + localPacerPeers
    }
    return effectivePeers3d to effectiveAllRiders
}

@Composable
private fun BoxScope.Cockpit3dDeclarativeHudHost(
    hudPack: HudPackEntry,
    hudLayoutPlan: DeclarativeHudLayoutPlan,
    hudProgress01: Double?,
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    showFpsPill: Boolean,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    effectiveFpsCap: Int,
    callbacks: CockpitDockCallbacks,
) {
    // Layer 1: Build 904 Unified TOP-RIGHT Declarative 6-HUD Anchor in BOTH Segment & Course Modes
    if (!hudLayoutPlan.hiddenByNarrowDrawer) {
        DeclarativeHudOverlay(
            hudPack = hudPack,
            rideState = rideState,
            progressFraction01 = hudProgress01,
            layoutPlan = hudLayoutPlan,
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(
                    top = 66.dp,
                    end = 12.dp,
                    bottom = hudLayoutPlan.bottomReservedDp.dp,
                )
                .widthIn(min = 240.dp, max = 328.dp)
                .zIndex(1f)
        )
    }

    // Layer 10: Host-locked safety alert & paused pill (never hidden/scaled/rebound/covered)
    CockpitAlertAndPauseStack(
        safetyAlertText = metrics.safetyAlertText,
        trainerConnected = metrics.trainerConnected,
        isPaused = uiState.isPaused,
        onAlertAction = callbacks.onSafetyAlertAction,
        onResume = callbacks.onResumeFromPill,
        modifier = Modifier
            .align(Alignment.TopCenter)
            .padding(top = 8.dp, start = 12.dp, end = 258.dp)
            .zIndex(10f)
    )

    // Layer 10: Host-locked bottom safety control dock + zero-blur FPS pill
    Column(
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = 12.dp, end = 12.dp, bottom = 10.dp)
            .zIndex(10f),
        horizontalAlignment = Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (showFpsPill) {
            CockpitFpsPill(
                measuredFps = graphicsRuntime.measuredFps ?: uiState.viewportStats.fps.takeIf { it > 0.0 },
                effectiveFpsCap = graphicsRuntime.effectiveFpsCap ?: effectiveFpsCap,
                effectiveEngine = graphicsRuntime.effectiveEngine ?: uiState.viewportStats.effectiveEngine,
            )
        }
        CockpitControlDock(
            config = config,
            rideState = rideState,
            metrics = metrics,
            uiState = uiState,
            callbacks = callbacks,
        )
    }
}

@Composable
private fun BoxScope.Cockpit3dSegmentHud(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    squadView: SquadViewSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    tracker: CockpitTelemetryTracker,
    sectorSplitItems: List<SectorSplitItem>,
    effectivePeers3d: List<SquadPeer3d>,
    effectiveAllRiders: List<SquadPeer3d>,
    onEnterSegment: () -> Unit,
    showFpsPill: Boolean,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    effectiveFpsCap: Int,
    callbacks: CockpitDockCallbacks,
    activeHudPack: HudPackEntry? = null,
    hudLayoutPlan: DeclarativeHudLayoutPlan? = null,
    hudProgress01: Double? = null,
) {
    val compositionMode = activeHudPack?.let { cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(it) }
    val multiCornerFrameAndHistory = if (activeHudPack != null && compositionMode?.isMultiCornerFrameless == true) {
        cn.cyclestop.cyclekit.ui.components.rememberHudV2FrameAndHistory(activeHudPack, rideState, hudProgress01)
    } else {
        null
    }
    val multiCornerCtx = multiCornerFrameAndHistory?.let { (_, hrHist) ->
        cn.cyclestop.cyclekit.hudv2.HudV2RenderContext(
            ftpW = metrics.safeFtp.toDouble(),
            weightKg = config.riderWeightKg,
            isFreeRide = uiState.isFreeRide,
            isCourseMode = false,
            altitudeMeters = rideState.altitudeM,
            totalAscentMeters = rideState.totalAscentM,
            difficultyPercent = uiState.trainerDifficulty,
            intensityPercent = uiState.intensityPercent,
            historyByField = if (hrHist.isNotEmpty()) mapOf("heartRateBpm" to hrHist) else emptyMap(),
        )
    }

    // Top collision-free Row (A-P1-1): Left SectorRail (+ optional frameless wing) | Center SegmentHeader | Right Toolbar Spacer
    Row(
        modifier = Modifier
            .align(Alignment.TopCenter)
            .fillMaxWidth()
            .padding(start = 10.dp, end = 10.dp, top = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top
    ) {
        Column(
            horizontalAlignment = Alignment.Start,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (sectorSplitItems.isNotEmpty()) {
                CollapsibleSectorRail(
                    sectors = sectorSplitItems,
                    activeSectorIndex = rideState.activeSectorIndex,
                    activeSectorTimerS = rideState.activeSectorTimerS,
                    activeSectorVam = rideState.activeSectorVam,
                    routeSMeters = rideState.routeSMeters,
                    activeSectorAvgPowerW = rideState.activeSectorAvgPowerW,
                    activeSectorAvgHrBpm = rideState.activeSectorAvgHrBpm,
                    activeSectorAvgCadenceRpm = rideState.activeSectorAvgCadenceRpm,
                    completedSectorMetrics = tracker.completedSectorMetrics,
                    initialExpanded = metrics.railDefaultExpanded
                )
            }
            if (multiCornerFrameAndHistory != null && multiCornerCtx != null) {
                if (compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING) {
                    cn.cyclestop.cyclekit.hudv2.ActionWingLeftStackCompose(
                        frame = multiCornerFrameAndHistory.first,
                        ctx = multiCornerCtx,
                        widthDp = metrics.leftRailWidthDp,
                    )
                } else if (compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_AERO) {
                    cn.cyclestop.cyclekit.hudv2.ActionAeroLeftWingCompose(
                        frame = multiCornerFrameAndHistory.first,
                        ctx = multiCornerCtx,
                        widthDp = metrics.leftRailWidthDp,
                    )
                }
            }
        }

        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.TopCenter
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                SegmentHeaderCapsule(
                    segmentName = config.route?.title ?: config.title,
                    rideState = rideState,
                    segmentLengthMeters = config.route?.distanceMeters ?: 0.0,
                    segmentStartMeters = config.route?.segmentStartMeters ?: 200.0,
                    totalTrackMeters = config.route?.totalTrackMeters ?: 0.0,
                    isFreeRide = uiState.isFreeRide,
                    onEnterSegment = onEnterSegment,
                    modifier = Modifier
                        .fillMaxWidth()
                        .widthIn(max = if (metrics.screenWidthDp < 1080) 456.dp else 580.dp)
                )
                CockpitAlertAndPauseStack(
                    safetyAlertText = metrics.safetyAlertText,
                    trainerConnected = metrics.trainerConnected,
                    isPaused = uiState.isPaused,
                    onAlertAction = callbacks.onSafetyAlertAction,
                    onResume = callbacks.onResumeFromPill
                )
            }
        }

        // Exact 4-button top-right toolbar width (232dp + 12dp end margin) + 12dp safety clearance
        Spacer(modifier = Modifier.width(246.dp))
    }

    // TopEnd (below toolbar): Declarative 6-HUD (or legacy DualRingGauge) ALWAYS mounted, SquadCard hides while settings open
    Column(
        modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(top = 70.dp, end = 12.dp, bottom = 124.dp),
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (activeHudPack != null && hudLayoutPlan != null) {
            if (!hudLayoutPlan.hiddenByNarrowDrawer) {
                val hudMaxW = InRideSettingsDrawerLayoutMath.resolveTopRightHudMaxWidthDp(
                    compositionModeName = compositionMode?.name,
                    hasActiveHudPack = true,
                    fallbackGaugeWidthDp = metrics.gaugeSizeDp.value.toDouble(),
                ).dp
                DeclarativeHudOverlay(
                    hudPack = activeHudPack,
                    rideState = rideState,
                    progressFraction01 = hudProgress01,
                    layoutPlan = hudLayoutPlan,
                    ftpWatts = metrics.safeFtp,
                    weightKg = config.riderWeightKg,
                    isFreeRide = uiState.isFreeRide,
                    isCourseMode = false,
                    altitudeMeters = rideState.altitudeM,
                    totalAscentMeters = rideState.totalAscentM,
                    difficultyPercent = uiState.trainerDifficulty,
                    intensityPercent = uiState.intensityPercent,
                    modifier = Modifier.widthIn(min = 196.dp, max = hudMaxW),
                )
            }
        } else {
            DualRingPowerCadenceGauge(
                ftpWatts = metrics.safeFtp,
                watts = metrics.liveWatts,
                targetWatts = null,
                cadenceRpm = metrics.liveCadence,
                cadenceTargetRange = null,
                hrBpm = metrics.liveHr,
                speedKmh = metrics.liveSpeedKmh,
                gradePct = metrics.displayedGradePct,
                altitudeM = rideState.altitudeM,
                trainerDifficultyPct = uiState.trainerDifficulty,
                isSimMode = true,
                isFreeRide = uiState.isFreeRide,
                isRamp = false,
                activeZoneLabel = metrics.gaugeActiveZone.code,
                activeZoneColor = metrics.gaugeActiveZone.color,
                compact = metrics.screenHeightDp < 680,
                desktopHudStyle = true,
                modifier = Modifier.width(metrics.gaugeSizeDp)
            )
        }
        if (!uiState.settingsOpen && (squadView.isInRoom || effectiveAllRiders.any { it.isLocalPacer })) {
            Box(
                modifier = Modifier
                    .heightIn(max = 180.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                SquadCard(
                    view = squadView,
                    allRiders = effectiveAllRiders,
                    localSegmentId = metrics.localSegmentId,
                    selfSMeters = metrics.effectiveSelfS,
                    selfSpeedMps = rideState.speedMps,
                    loopLengthMeters = null,
                    onLeaveSquad = callbacks.onLeaveSquad,
                    collapsed = uiState.squadCollapsed,
                    onCollapsedChange = { uiState.squadCollapsed = it }
                )
            }
        }
    }

    // Shared bottom Row: (Optional FPS Pill + ControlDock) + SegmentElevationDockCanvas (960dp zero horizontal collision)
    Row(
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .fillMaxWidth()
            .padding(start = 10.dp, end = 10.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Bottom
    ) {
        Column(
            modifier = Modifier.weight(1f),
            horizontalAlignment = Alignment.Start,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (showFpsPill) {
                CockpitFpsPill(
                    measuredFps = graphicsRuntime.measuredFps ?: uiState.viewportStats.fps.takeIf { it > 0.0 },
                    effectiveFpsCap = graphicsRuntime.effectiveFpsCap ?: effectiveFpsCap,
                    effectiveEngine = graphicsRuntime.effectiveEngine ?: uiState.viewportStats.effectiveEngine
                )
            }
            CockpitControlDock(
                config = config,
                rideState = rideState,
                metrics = metrics,
                uiState = uiState,
                callbacks = callbacks
            )
        }
        Column(
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (multiCornerFrameAndHistory != null &&
                compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING
            ) {
                cn.cyclestop.cyclekit.hudv2.ActionWingVelocityBarCompose(
                    frame = multiCornerFrameAndHistory.first,
                )
            }
            SegmentElevationDockCanvas(
                route = config.route,
                riderMeters = rideState.routeSMeters,
                currentGradePct = metrics.displayedGradePct,
                totalAscentM = rideState.totalAscentM,
                peerMarkers = effectivePeers3d,
                compactWidth = metrics.screenWidthDp < 1080
            )
        }
    }
}

@Composable
private fun BoxScope.Cockpit3dCourseHud(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    squadView: SquadViewSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    tracker: CockpitTelemetryTracker,
    workoutSteps: List<WorkoutProfileStep>,
    effectiveAllRiders: List<SquadPeer3d>,
    showFpsPill: Boolean,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    effectiveFpsCap: Int,
    callbacks: CockpitDockCallbacks,
    activeHudPack: HudPackEntry? = null,
    hudLayoutPlan: DeclarativeHudLayoutPlan? = null,
    hudProgress01: Double? = null,
) {
    val rawWorkoutSteps = config.workout?.steps.orEmpty()
    val compositionMode = activeHudPack?.let { cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(it) }
    val effectiveFreeRide = uiState.isFreeRide || metrics.currentStep?.modePreset.equals("free_ride", ignoreCase = true)
    val multiCornerFrameAndHistory = if (activeHudPack != null && compositionMode?.isMultiCornerFrameless == true) {
        cn.cyclestop.cyclekit.ui.components.rememberHudV2FrameAndHistory(activeHudPack, rideState, hudProgress01)
    } else {
        null
    }
    val multiCornerCtx = multiCornerFrameAndHistory?.let { (_, hrHist) ->
        cn.cyclestop.cyclekit.hudv2.HudV2RenderContext(
            ftpW = metrics.safeFtp.toDouble(),
            weightKg = config.riderWeightKg,
            targetWatts = metrics.targetWatts?.toDouble(),
            cadenceTarget = metrics.currentCadenceTarget?.let { it.first.toDouble()..it.second.toDouble() },
            isFreeRide = effectiveFreeRide,
            isCourseMode = true,
            difficultyPercent = uiState.trainerDifficulty,
            intensityPercent = uiState.intensityPercent,
            historyByField = if (hrHist.isNotEmpty()) mapOf("heartRateBpm" to hrHist) else emptyMap(),
        )
    }

    // TopStart: CourseHeaderCapsule + (optional Action-Wing 0dp-overlap tier) + CollapsibleWorkoutStepRail (+ optional Action-Aero tier)
    Column(
        modifier = Modifier
            .align(Alignment.TopStart)
            .padding(start = 12.dp, top = 8.dp),
        horizontalAlignment = Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        CourseHeaderCapsule(
            title = config.title,
            rideState = rideState,
            workoutSteps = rawWorkoutSteps,
            workoutTotalSeconds = metrics.workoutTotalSeconds,
            ftpWatts = metrics.safeFtp,
            intensityPercent = uiState.intensityPercent,
            isFreeRide = uiState.isFreeRide,
            cardWidthDp = metrics.leftRailWidthDp
        )
        if (multiCornerFrameAndHistory != null && multiCornerCtx != null &&
            compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING
        ) {
            cn.cyclestop.cyclekit.hudv2.ActionWingLeftStackCompose(
                frame = multiCornerFrameAndHistory.first,
                ctx = multiCornerCtx,
                widthDp = metrics.leftRailWidthDp,
            )
        }
        if (rawWorkoutSteps.isNotEmpty()) {
            CollapsibleWorkoutStepRail(
                steps = rawWorkoutSteps,
                elapsedS = metrics.workoutTimelineS,
                ftpWatts = metrics.safeFtp,
                intensityPercent = uiState.intensityPercent,
                lapLabel = rideState.lapLabel,
                stepRemainingOverrideS = rideState.stepRemainingS,
                completedStepMetrics = tracker.completedStepMetrics,
                initialExpanded = metrics.railDefaultExpanded,
                cardWidthDp = metrics.leftRailWidthDp
            )
        }
        if (multiCornerFrameAndHistory != null && multiCornerCtx != null &&
            compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_AERO
        ) {
            cn.cyclestop.cyclekit.hudv2.ActionAeroLeftWingCompose(
                frame = multiCornerFrameAndHistory.first,
                ctx = multiCornerCtx,
                widthDp = metrics.leftRailWidthDp,
            )
        }
    }

    // TopCenter: Safety Alert Strip & Clickable Paused Pill
    CockpitAlertAndPauseStack(
        safetyAlertText = metrics.safetyAlertText,
        trainerConnected = metrics.trainerConnected,
        isPaused = uiState.isPaused,
        onAlertAction = callbacks.onSafetyAlertAction,
        onResume = callbacks.onResumeFromPill,
        modifier = Modifier
            .align(Alignment.TopCenter)
            .padding(top = 10.dp)
    )

    // TopEnd (below toolbar): Unified TOP-RIGHT Declarative 6-HUD (Build 904 parity) + optional SquadCard
    Column(
        modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(top = 70.dp, end = 12.dp),
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (activeHudPack != null && hudLayoutPlan != null && !hudLayoutPlan.hiddenByNarrowDrawer) {
            val hudMaxW = InRideSettingsDrawerLayoutMath.resolveTopRightHudMaxWidthDp(
                compositionModeName = compositionMode?.name,
                hasActiveHudPack = true,
                fallbackGaugeWidthDp = metrics.gaugeSizeDp.value.toDouble(),
            ).dp
            DeclarativeHudOverlay(
                hudPack = activeHudPack,
                rideState = rideState,
                progressFraction01 = hudProgress01,
                layoutPlan = hudLayoutPlan,
                ftpWatts = metrics.safeFtp,
                weightKg = config.riderWeightKg,
                targetWatts = metrics.targetWatts?.toDouble(),
                cadenceTarget = metrics.currentCadenceTarget?.let { it.first.toDouble()..it.second.toDouble() },
                isFreeRide = effectiveFreeRide,
                isCourseMode = true,
                difficultyPercent = uiState.trainerDifficulty,
                intensityPercent = uiState.intensityPercent,
                modifier = Modifier.widthIn(min = 196.dp, max = hudMaxW),
            )
        }
        if (!uiState.settingsOpen && (squadView.isInRoom || effectiveAllRiders.any { it.isLocalPacer })) {
            SquadCard(
                view = squadView,
                allRiders = effectiveAllRiders,
                localSegmentId = metrics.localSegmentId,
                selfSMeters = metrics.effectiveSelfS,
                selfSpeedMps = rideState.speedMps,
                loopLengthMeters = null,
                onLeaveSquad = callbacks.onLeaveSquad,
                collapsed = uiState.squadCollapsed,
                onCollapsedChange = { uiState.squadCollapsed = it }
            )
        }
    }

    // BottomEnd (above full-width 68dp timeline): Action-Wing velocity bar OR legacy DualRingGauge when no HUD pack is active
    val timelineAllowanceDp = if (workoutSteps.isNotEmpty()) 176.dp else 78.dp
    if (activeHudPack == null) {
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = timelineAllowanceDp)
        ) {
            DualRingPowerCadenceGauge(
                ftpWatts = metrics.safeFtp,
                watts = metrics.liveWatts,
                targetWatts = metrics.targetWatts,
                cadenceRpm = metrics.liveCadence,
                cadenceTargetRange = metrics.currentCadenceTarget,
                hrBpm = metrics.liveHr,
                speedKmh = metrics.liveSpeedKmh,
                gradePct = null,
                altitudeM = null,
                trainerDifficultyPct = uiState.trainerDifficulty,
                isSimMode = false,
                isFreeRide = effectiveFreeRide,
                isRamp = metrics.currentStepIsRamp,
                activeZoneLabel = metrics.gaugeActiveZone.code,
                activeZoneColor = metrics.gaugeActiveZone.color,
                compact = metrics.screenHeightDp < 680,
                desktopHudStyle = true,
                modifier = Modifier.width(metrics.gaugeSizeDp)
            )
        }
    } else if (multiCornerFrameAndHistory != null &&
        compositionMode == cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.ACTION_WING
    ) {
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = timelineAllowanceDp)
        ) {
            cn.cyclestop.cyclekit.hudv2.ActionWingVelocityBarCompose(
                frame = multiCornerFrameAndHistory.first,
            )
        }
    }

    // Bottom Full-Width (above ControlDock): 68dp FullWorkoutOverviewBar
    if (workoutSteps.isNotEmpty()) {
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(start = 12.dp, end = 12.dp, bottom = 78.dp)
        ) {
            FullWorkoutOverviewBar(
                steps = workoutSteps,
                elapsedSeconds = metrics.workoutTimelineS,
                totalSeconds = metrics.workoutTotalSeconds,
                activeStepIndex = metrics.activeStepIndex,
                ftpWatts = metrics.safeFtp,
                intensityPercent = uiState.intensityPercent,
                // Codex P2-3: Unified mobile course bar compact breakpoint (`>= 700dp` -> `68dp` inner canvas,
                // `< 700dp` -> `56dp` compact fallback), 1:1 aligned with iPadOS `CockpitWorkoutHudLayout`.
                barHeightDp = if (metrics.screenHeightDp < 700) 56 else 68
            )
        }
    }

    // BottomStart: ControlDock
    CockpitControlDock(
        config = config,
        rideState = rideState,
        metrics = metrics,
        uiState = uiState,
        callbacks = callbacks,
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = 12.dp, end = 12.dp, bottom = 10.dp)
    )

    // BottomEnd: 500ms Zero-Blur FPS Pill (Diana v1.1.1 §4.3)
    if (showFpsPill) {
        CockpitFpsPill(
            measuredFps = graphicsRuntime.measuredFps ?: uiState.viewportStats.fps.takeIf { it > 0.0 },
            effectiveFpsCap = graphicsRuntime.effectiveFpsCap ?: effectiveFpsCap,
            effectiveEngine = graphicsRuntime.effectiveEngine ?: uiState.viewportStats.effectiveEngine,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = 14.dp)
        )
    }
}

/**
 * Minimal 3D HUD mode (Diana delta spec v2 Section 1.3):
 * Keeps ONLY: top-right toolbar, right DualRingGauge, top single-line mini status capsule,
 * course 7dp micro 7-zone strip, safety alerts/paused pill, and collapsible `[控制]` pill.
 * Hides: left step/sector rail, SquadCard, SegmentElevationDock, full header, full timeline.
 */
@Composable
private fun BoxScope.Cockpit3dMinimalHud(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    workoutSteps: List<WorkoutProfileStep>,
    showFpsPill: Boolean,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    effectiveFpsCap: Int,
    callbacks: CockpitDockCallbacks
) {
    val rawWorkoutSteps = config.workout?.steps.orEmpty()
    val stepInfo = remember(rawWorkoutSteps, metrics.workoutTimelineS, rideState.lapLabel) {
        resolveActiveWorkoutStep(rawWorkoutSteps, metrics.workoutTimelineS, rideState.lapLabel)
    }
    val stepRemainingS = rideState.stepRemainingS ?: stepInfo.stepRemainingS

    CockpitMinimalStatusCapsule(
        isSimMode = metrics.isSimMode,
        rideState = rideState,
        elapsedS = metrics.elapsedS,
        workoutTotalSeconds = metrics.workoutTotalSeconds,
        stepRemainingS = stepRemainingS,
        hasWorkoutSteps = rawWorkoutSteps.isNotEmpty(),
        modifier = Modifier
            .align(Alignment.TopStart)
            .padding(start = 12.dp, top = 12.dp)
    )

    CockpitAlertAndPauseStack(
        safetyAlertText = metrics.safetyAlertText,
        trainerConnected = metrics.trainerConnected,
        isPaused = uiState.isPaused,
        onAlertAction = callbacks.onSafetyAlertAction,
        onResume = callbacks.onResumeFromPill,
        modifier = Modifier
            .align(Alignment.TopCenter)
            .padding(top = 10.dp)
    )

    // DualRingGauge ALWAYS mounted in Minimal mode too (v1.1.1 §1.5.2 coexistence)
    val gaugeAlignment = if (metrics.isSimMode) Alignment.TopEnd else Alignment.BottomEnd
    val gaugePadding = if (metrics.isSimMode) {
        PaddingValues(top = 70.dp, end = 12.dp)
    } else {
        PaddingValues(end = 12.dp, bottom = if (workoutSteps.isNotEmpty()) 96.dp else 74.dp)
    }
    Box(
        modifier = Modifier
            .align(gaugeAlignment)
            .padding(gaugePadding)
    ) {
        DualRingPowerCadenceGauge(
            ftpWatts = metrics.safeFtp,
            watts = metrics.liveWatts,
            targetWatts = if (metrics.isSimMode) null else metrics.targetWatts,
            cadenceRpm = metrics.liveCadence,
            cadenceTargetRange = if (metrics.isSimMode) null else metrics.currentCadenceTarget,
            hrBpm = metrics.liveHr,
            speedKmh = metrics.liveSpeedKmh,
            gradePct = if (metrics.isSimMode) metrics.displayedGradePct else null,
            altitudeM = if (metrics.isSimMode) rideState.altitudeM else null,
            trainerDifficultyPct = uiState.trainerDifficulty,
            isSimMode = metrics.isSimMode,
            isFreeRide = uiState.isFreeRide || (!metrics.isSimMode && metrics.currentStep?.modePreset.equals("free_ride", ignoreCase = true)),
            isRamp = !metrics.isSimMode && metrics.currentStepIsRamp,
            activeZoneLabel = metrics.gaugeActiveZone.code,
            activeZoneColor = metrics.gaugeActiveZone.color,
            compact = metrics.screenHeightDp < 680,
            desktopHudStyle = true,
            modifier = Modifier.width(metrics.gaugeSizeDp)
        )
    }

    if (!metrics.isSimMode && workoutSteps.isNotEmpty()) {
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(start = 12.dp, end = 12.dp, bottom = 74.dp)
        ) {
            MicroWorkoutProgressStrip(
                steps = workoutSteps,
                elapsedSeconds = metrics.workoutTimelineS,
                totalSeconds = metrics.workoutTotalSeconds,
                intensityPercent = uiState.intensityPercent
            )
        }
    }

    val forceExpanded = uiState.isPaused || metrics.safetyAlertText != null || metrics.isSquadStartGateActive
    val dockVisible = forceExpanded || uiState.minimalDockExpanded
    if (dockVisible) {
        CockpitControlDock(
            config = config,
            rideState = rideState,
            metrics = metrics,
            uiState = uiState,
            callbacks = callbacks,
            onUserInteract = { uiState.minimalDockActivityNonce += 1 },
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(start = 12.dp, end = 12.dp, bottom = 10.dp)
        )
    } else {
        CockpitMinimalControlLauncher(
            onExpand = {
                uiState.minimalDockExpanded = true
                uiState.minimalDockActivityNonce += 1
            },
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(start = 12.dp, bottom = 10.dp)
        )
    }

    // BottomEnd FPS Pill in Minimal mode (hide when narrow <500dp and dock expanded to prevent overlap)
    if (showFpsPill && !(metrics.screenWidthDp < 500 && dockVisible)) {
        CockpitFpsPill(
            measuredFps = graphicsRuntime.measuredFps ?: uiState.viewportStats.fps.takeIf { it > 0.0 },
            effectiveFpsCap = graphicsRuntime.effectiveFpsCap ?: effectiveFpsCap,
            effectiveEngine = graphicsRuntime.effectiveEngine ?: uiState.viewportStats.effectiveEngine,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = 14.dp)
        )
    }
}

@Composable
private fun CockpitMinimalStatusCapsule(
    isSimMode: Boolean,
    rideState: RideUiSnapshot,
    elapsedS: Double,
    workoutTotalSeconds: Int,
    stepRemainingS: Double,
    hasWorkoutSteps: Boolean,
    modifier: Modifier = Modifier
) {
    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(0.8.dp, Color.White.copy(alpha = 0.12f)),
        modifier = modifier.height(36.dp)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (isSimMode) {
                val phase = rideState.lapPhase
                val climbing = phase == "in_segment"
                val clockS = when {
                    climbing && rideState.segmentTimerS > 0.0 -> rideState.segmentTimerS
                    rideState.lapTimerS > 0.0 -> rideState.lapTimerS
                    else -> elapsedS
                }
                val primary = when (phase) {
                    "warmup" -> "赛前热身 · 0% 平路"
                    "lead_in" -> "距起点门 ${ceil((rideState.distanceToStartM ?: 0.0).coerceAtLeast(0.0)).toInt()} m"
                    "in_segment" -> "距终点 ${ceil((rideState.segmentRemainingM ?: 0.0).coerceAtLeast(0.0)).toInt()} m"
                    "descent" -> "距坡底掉头 ${ceil((rideState.distanceToTurnaroundM ?: 0.0).coerceAtLeast(0.0)).toInt()} m"
                    "turnaround" -> "坡底掉头中"
                    "cooldown" -> "FINISH · 成绩已锁定"
                    else -> "赛段就绪"
                }
                Text(
                    text = primary,
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.cyan, fontSize = 12.sp, fontWeight = FontWeight.Bold)),
                    maxLines = 1
                )
                Text(text = "·", color = CycleStopCockpitColors.muted, fontSize = 12.sp)
                Text(
                    text = "${if (climbing) "赛段" else "本圈"} ${formatSegmentClock(clockS, decimal = true)}",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.gold, fontSize = 12.sp, fontWeight = FontWeight.Bold)),
                    maxLines = 1
                )
            } else {
                if (hasWorkoutSteps) {
                    Text(
                        text = "阶段剩余 ${formatRideDuration(stepRemainingS)}",
                        style = tabularStyle(TextStyle(color = CycleStopCockpitColors.gold, fontSize = 12.sp, fontWeight = FontWeight.Bold)),
                        maxLines = 1
                    )
                    Text(text = "·", color = CycleStopCockpitColors.muted, fontSize = 12.sp)
                }
                val totalStr = if (workoutTotalSeconds > 0) " / ${formatRideDuration(workoutTotalSeconds.toDouble())}" else ""
                Text(
                    text = "已骑 ${formatRideDuration(elapsedS)}$totalStr",
                    style = tabularStyle(TextStyle(color = CycleStopCockpitColors.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)),
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
private fun CockpitMinimalControlLauncher(
    onExpand: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(CycleStopRadii.pill))
            .clickable(onClick = onExpand)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.Sliders,
                contentDescription = "展开训练控制坞",
                tint = CycleStopCockpitColors.gold,
                size = 15.dp
            )
            Text(
                text = "控制",
                color = CycleStopCockpitColors.ink,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
        }
    }
}

@Composable
private fun BoxScope.Cockpit2dHudOverlay(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    tracker: CockpitTelemetryTracker,
    workoutSteps: List<WorkoutProfileStep>,
    effectivePeers3d: List<SquadPeer3d>,
    callbacks: CockpitDockCallbacks
) {
    MinimalBikeComputerHud(
        rideState = rideState,
        sessionTitle = config.title,
        modeLabel = metrics.modeLabel,
        ftpWatts = metrics.safeFtp,
        isSimMode = metrics.isSimMode,
        isFreeRide = uiState.isFreeRide,
        isRamp = metrics.currentStepIsRamp,
        trainerDifficultyPct = uiState.trainerDifficulty,
        intensityPercent = uiState.intensityPercent,
        activeStepIndex = metrics.activeStepIndex,
        cadenceTargetRange = metrics.currentCadenceTarget,
        route = config.route,
        workoutSteps = workoutSteps,
        workoutTotalSeconds = metrics.workoutTotalSeconds,
        telemetryHistory = tracker.telemetryHistory,
        peerMarkers = effectivePeers3d,
        compactMode = metrics.splitScreenForcedMinimal,
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 64.dp, bottom = 74.dp)
    )

    CockpitAlertAndPauseStack(
        safetyAlertText = metrics.safetyAlertText,
        trainerConnected = metrics.trainerConnected,
        isPaused = uiState.isPaused,
        onAlertAction = callbacks.onSafetyAlertAction,
        onResume = callbacks.onResumeFromPill,
        modifier = Modifier
            .align(Alignment.TopCenter)
            .padding(top = 8.dp)
    )

    CockpitControlDock(
        config = config,
        rideState = rideState,
        metrics = metrics,
        uiState = uiState,
        callbacks = callbacks,
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = 12.dp, end = 12.dp, bottom = 10.dp)
    )
}

@Composable
private fun CockpitAlertAndPauseStack(
    safetyAlertText: String?,
    trainerConnected: Boolean,
    isPaused: Boolean,
    onAlertAction: () -> Unit,
    onResume: () -> Unit,
    modifier: Modifier = Modifier
) {
    if (safetyAlertText == null && !isPaused) return
    // Host-locked safety top layer (zIndex=10f): cannot be hidden, scaled, rebound, or overlapped.
    Column(
        modifier = modifier.zIndex(10f),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        if (safetyAlertText != null) {
            CockpitSafetyAlertStrip(
                message = safetyAlertText,
                actionLabel = if (!trainerConnected) "打开设置" else "紧急卸阻",
                onAction = onAlertAction
            )
        }
        if (isPaused) {
            CockpitPausedPill(onResume = onResume)
        }
    }
}

@Composable
private fun BoxScope.CockpitTopRightToolbarAndNotices(
    config: ActiveRideConfig,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    workoutSteps: List<WorkoutProfileStep>,
    floatingOverlayActive: Boolean,
    onEnterFloatingOverlay: (FloatingOverlayLaunchConfig) -> Boolean
) {
    val context = LocalContext.current
    Row(
        modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(end = 12.dp, top = 8.dp)
            .background(CycleStopCockpitColors.glassStrong, RoundedCornerShape(CycleStopRadii.lg))
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.lg))
            .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(CycleStopRadii.md))
                .background(COCKPIT_GLASS_LIGHT)
                .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
                .padding(2.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            ToolbarIconSegmentButton(
                icon = WorkbenchIcons.HudStandardView,
                contentDescription = "3D 座舱",
                selected = !floatingOverlayActive,
                enabled = true,
                onClick = {
                    // Codex R2 P2: Explicit manual return to 3D clears user minimal-escape flag
                    // while preserving split-screen forced minimal policy in computeCockpitDerivedMetrics.
                    uiState.downgradedByThermalOrCrash = null
                    uiState.hudMinimalMode = false
                    uiState.requestedViewport = RideViewportMode.THREE_D
                }
            )
            ToolbarIconSegmentButton(
                icon = WorkbenchIcons.HudMinimalView,
                contentDescription = "悬浮码表",
                selected = floatingOverlayActive,
                enabled = !uiState.isEnding,
                onClick = {
                    val decision = FloatingOverlayDecisionEngine.resolveClick(
                        FloatingOverlayPermissionHelper.canDrawOverlays(context)
                    )
                    when (decision) {
                        FloatingOverlayPermissionDecision.SHOW_PERMISSION_DIALOG -> {
                            uiState.overlayPermissionDialogOpen = true
                        }
                        FloatingOverlayPermissionDecision.ENTER_OVERLAY -> {
                            val launchCfg = FloatingOverlayLaunchConfig(
                                title = config.route?.title ?: config.title,
                                isSimMode = metrics.isSimMode,
                                isFreeRide = uiState.isFreeRide,
                                ftpWatts = metrics.safeFtp,
                                intensityPercent = uiState.intensityPercent,
                                trainerDifficultyPercent = uiState.trainerDifficulty,
                                workoutTotalSeconds = metrics.workoutTotalSeconds,
                                segmentLengthMeters = config.route?.distanceMeters ?: 0.0,
                                workoutSteps = workoutSteps.map { st ->
                                    FloatingWorkoutStepSpec(
                                        durationSeconds = st.durationSeconds,
                                        startFtpRatio = st.startFtpRatio,
                                        endFtpRatio = st.endFtpRatio
                                    )
                                }
                            )
                            val ok = onEnterFloatingOverlay(launchCfg)
                            if (!ok) {
                                uiState.viewModeToastText = "悬浮码表未能开启，请检查系统悬浮窗权限"
                            }
                        }
                    }
                }
            )
        }

        if (metrics.effectiveMode == RideViewportMode.THREE_D) {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.md))
                    .background(COCKPIT_GLASS_LIGHT)
                    .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
                    .clickable {
                        uiState.cameraIdx = (uiState.cameraIdx + 1) % metrics.availableCameras.size
                        uiState.cameraToastVisible = true
                    },
                contentAlignment = Alignment.Center
            ) {
                WorkbenchIcon(
                    imageVector = WorkbenchIcons.Camera,
                    contentDescription = "切换相机视角",
                    tint = CycleStopCockpitColors.ink,
                    size = 18.dp
                )
            }
        }

        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(CycleStopRadii.md))
                .background(if (uiState.settingsOpen) COCKPIT_GOLD_ACTIVE_BG else COCKPIT_GLASS_LIGHT)
                .border(
                    1.dp,
                    if (uiState.settingsOpen) COCKPIT_GOLD_ACTIVE_BORDER else CycleStopCockpitColors.border,
                    RoundedCornerShape(CycleStopRadii.md)
                )
                .clickable { uiState.settingsOpen = !uiState.settingsOpen },
            contentAlignment = Alignment.Center
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.Settings,
                contentDescription = "骑行设置",
                tint = if (uiState.settingsOpen) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink,
                size = 18.dp
            )
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 6.dp, end = 6.dp)
                    .size(7.dp)
                    .background(
                        if (metrics.sensorsHealthy) CycleStopCockpitColors.green else CycleStopCockpitColors.red,
                        CircleShape
                    )
            )
        }
    }

    Column(
        modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(top = 66.dp, end = 12.dp),
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        if (uiState.viewModeToastText != null) {
            CockpitNoticePill(text = uiState.viewModeToastText.orEmpty(), accent = CycleStopCockpitColors.gold)
        }
        if (uiState.cameraToastVisible && metrics.effectiveMode == RideViewportMode.THREE_D) {
            CockpitNoticePill(text = metrics.cameraPair.second, accent = CycleStopCockpitColors.gold)
        }
        if (uiState.thermalState.recommendDowngrade && metrics.effectiveMode == RideViewportMode.THREE_D) {
            CockpitNoticePill(
                text = "温控保护中（${uiState.thermalState.thermalStatusLabel}）：已切换省电话质",
                accent = CycleStopCockpitColors.gold
            )
        }
        if (metrics.splitScreenForcedMinimal) {
            CockpitNoticePill(text = "窄宽分屏自动切换极简视图", accent = CycleStopCockpitColors.cyan)
        } else if (uiState.downgradedByThermalOrCrash != null) {
            CockpitNoticePill(
                text = "3D 视口暂不可用，已切换应急视图（${uiState.downgradedByThermalOrCrash}）",
                accent = CycleStopCockpitColors.gold
            )
        }
    }

    if (uiState.overlayPermissionDialogOpen) {
        FloatingOverlayPermissionDialog(
            onDismiss = { uiState.overlayPermissionDialogOpen = false },
            onOpenSettings = {
                uiState.overlayPermissionDialogOpen = false
                runCatching {
                    context.startActivity(
                        FloatingOverlayPermissionHelper.buildManageOverlayPermissionIntent(context.packageName)
                    )
                }
            }
        )
    }
}

@Composable
private fun CockpitControlDock(
    config: ActiveRideConfig,
    rideState: RideUiSnapshot,
    metrics: CockpitDerivedMetrics,
    uiState: CockpitUiState,
    callbacks: CockpitDockCallbacks,
    onUserInteract: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val coroutineScope = rememberCoroutineScope()
    val hasSteps = config.workout?.steps?.isNotEmpty() == true
    val compactSegment = metrics.isSimMode && metrics.screenWidthDp < 1080

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(if (compactSegment) 14.dp else CycleStopRadii.xl),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier.padding(
                horizontal = if (compactSegment) 8.dp else 10.dp,
                vertical = 6.dp
            ),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(if (compactSegment) 6.dp else 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                when {
                    metrics.isSimMode -> {
                        SimDifficultyControlGroup(
                            difficulty = uiState.trainerDifficulty,
                            compactWidth = compactSegment,
                            enabled = metrics.canControl && !uiState.isFreeRide,
                            onChange = { next ->
                                onUserInteract?.invoke()
                                uiState.trainerDifficulty = next
                                callbacks.onSetTrainerDifficulty(next)
                            }
                        )
                        ModeSegmentedPair(
                            primaryLabel = if (compactSegment) "SIM" else "SIM 控阻",
                            secondaryLabel = "自由骑",
                            isSecondarySelected = uiState.isFreeRide,
                            primaryEnabled = !uiState.isEnding && metrics.simSupported,
                            secondaryEnabled = !uiState.isEnding,
                            compactWidth = compactSegment,
                            onSelectPrimary = {
                                onUserInteract?.invoke()
                                if (uiState.isFreeRide) {
                                    uiState.isFreeRide = false
                                    callbacks.onToggleFreeRide(false)
                                }
                            },
                            onSelectSecondary = {
                                onUserInteract?.invoke()
                                if (!uiState.isFreeRide) {
                                    uiState.isFreeRide = true
                                    callbacks.onToggleFreeRide(true)
                                }
                            }
                        )
                    }

                    metrics.isPureFreeRide -> {
                        Text(
                            text = "自由骑行",
                            color = CycleStopCockpitColors.cyan,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 8.dp)
                        )
                    }

                    else -> {
                        CourseIntensityControlGroup(
                            intensityPercent = uiState.intensityPercent,
                            compactStepper = metrics.screenWidthDp < 1080,
                            enabled = metrics.canControl && !uiState.isFreeRide,
                            onChange = { next ->
                                onUserInteract?.invoke()
                                uiState.intensityPercent = next
                                callbacks.onSetActivityIntensity(next)
                            }
                        )
                        ModeSegmentedPair(
                            primaryLabel = "ERG",
                            secondaryLabel = "FreeRide",
                            isSecondarySelected = uiState.isFreeRide,
                            primaryEnabled = !uiState.isEnding,
                            secondaryEnabled = !uiState.isEnding,
                            compactWidth = false,
                            onSelectPrimary = {
                                onUserInteract?.invoke()
                                if (uiState.isFreeRide) {
                                    uiState.isFreeRide = false
                                    callbacks.onToggleFreeRide(false)
                                }
                            },
                            onSelectSecondary = {
                                onUserInteract?.invoke()
                                if (!uiState.isFreeRide) {
                                    uiState.isFreeRide = true
                                    callbacks.onToggleFreeRide(true)
                                }
                            }
                        )
                        if (hasSteps) {
                            DockActionButton(
                                label = "跳步",
                                selected = false,
                                enabled = !uiState.isPaused && !uiState.isEnding && !uiState.skipCooling && !metrics.isLastWorkoutStep,
                                onClick = {
                                    onUserInteract?.invoke()
                                    if (!uiState.skipCooling && !metrics.isLastWorkoutStep) {
                                        uiState.skipCooling = true
                                        callbacks.onSkipWorkoutStep()
                                        coroutineScope.launch {
                                            delay(1000L)
                                            uiState.skipCooling = false
                                        }
                                    }
                                }
                            )
                        }
                    }
                }

                DockActionButton(
                    label = if (uiState.isPaused) "继续" else "暂停",
                    leadingIcon = if (uiState.isPaused) WorkbenchIcons.Play else WorkbenchIcons.Pause,
                    selected = uiState.isPaused,
                    enabled = !uiState.isEnding && !metrics.isSquadStartGateActive,
                    compactWidth = compactSegment,
                    onClick = {
                        onUserInteract?.invoke()
                        uiState.isPaused = !uiState.isPaused
                        callbacks.onTogglePause(uiState.isPaused)
                    }
                )

                // >= 12dp visual isolation between Pause and End (D4: 6dp Row gap + 6dp Spacer = 12dp)
                Spacer(modifier = Modifier.width(6.dp))

                if (metrics.isSquadStartGateActive) {
                    OutlinedButton(
                        onClick = callbacks.onLeaveSquad,
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = CycleStopCockpitColors.dangerSoft,
                            contentColor = Color.White
                        ),
                        border = BorderStroke(1.dp, CycleStopCockpitColors.red.copy(alpha = 0.65f)),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Text("退出起跑线", fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                    }
                } else {
                    HoldToEndButton(
                        enabled = !uiState.isEnding,
                        compactWidth = compactSegment,
                        onEndConfirmed = callbacks.onTriggerEndRide
                    )
                }
            }

            if (metrics.isSimMode && rideState.lapPhase == "in_segment" && !uiState.isFreeRide) {
                Text(
                    text = "切自由骑将失去纯净成绩",
                    color = CycleStopCockpitColors.gold,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(start = 4.dp)
                )
            }
        }
    }
}

@Composable
private fun SimDifficultyControlGroup(
    difficulty: Int,
    compactWidth: Boolean,
    enabled: Boolean,
    onChange: (Int) -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(if (compactWidth) 4.dp else 6.dp)
    ) {
        Text(
            text = if (compactWidth) "坡度" else "坡度感",
            color = CycleStopCockpitColors.muted,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false
        )
        DockStepButton(
            label = "−5%",
            compactWidth = compactWidth,
            enabled = enabled && difficulty > 30,
            onClick = { onChange((difficulty - 5).coerceIn(30, 100)) }
        )
        Text(
            text = "$difficulty%",
            style = tabularStyle(
                TextStyle(
                    color = CycleStopCockpitColors.ink,
                    fontSize = if (compactWidth) 12.sp else 13.sp,
                    fontWeight = FontWeight.ExtraBold
                )
            ),
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.widthIn(min = if (compactWidth) 36.dp else 40.dp)
        )
        DockStepButton(
            label = "+5%",
            compactWidth = compactWidth,
            enabled = enabled && difficulty < 100,
            onClick = { onChange((difficulty + 5).coerceIn(30, 100)) }
        )
    }
}

@Composable
private fun CourseIntensityControlGroup(
    intensityPercent: Int,
    compactStepper: Boolean,
    enabled: Boolean,
    onChange: (Int) -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(
            text = "强度",
            color = CycleStopCockpitColors.muted,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold
        )
        if (compactStepper) {
            IntensityHoldStepButton(
                label = "−",
                enabled = enabled && intensityPercent > 50,
                onShortTap = { onChange((intensityPercent - 1).coerceIn(50, 125)) },
                onHoldRepeat = {
                    val next = (intensityPercent - 5).coerceIn(50, 125)
                    if (next != intensityPercent) onChange(next)
                }
            )
            Text(
                text = "$intensityPercent%",
                style = tabularStyle(
                    TextStyle(
                        color = CycleStopCockpitColors.gold,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.ExtraBold
                    )
                ),
                modifier = Modifier.widthIn(min = 42.dp)
            )
            IntensityHoldStepButton(
                label = "+",
                enabled = enabled && intensityPercent < 125,
                onShortTap = { onChange((intensityPercent + 1).coerceIn(50, 125)) },
                onHoldRepeat = {
                    val next = (intensityPercent + 5).coerceIn(50, 125)
                    if (next != intensityPercent) onChange(next)
                }
            )
        } else {
            DockStepButton(
                label = "−5%",
                enabled = enabled && intensityPercent > 50,
                onClick = { onChange((intensityPercent - 5).coerceIn(50, 125)) }
            )
            DockStepButton(
                label = "−1%",
                enabled = enabled && intensityPercent > 50,
                onClick = { onChange((intensityPercent - 1).coerceIn(50, 125)) }
            )
            Text(
                text = "$intensityPercent%",
                style = tabularStyle(
                    TextStyle(
                        color = CycleStopCockpitColors.gold,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.ExtraBold
                    )
                ),
                modifier = Modifier.widthIn(min = 42.dp)
            )
            DockStepButton(
                label = "+1%",
                enabled = enabled && intensityPercent < 125,
                onClick = { onChange((intensityPercent + 1).coerceIn(50, 125)) }
            )
            DockStepButton(
                label = "+5%",
                enabled = enabled && intensityPercent < 125,
                onClick = { onChange((intensityPercent + 5).coerceIn(50, 125)) }
            )
        }
    }
}

@Composable
private fun CockpitSafetyAlertStrip(
    message: String,
    actionLabel: String,
    onAction: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        color = SAFETY_ALERT_BG,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, SAFETY_ALERT_BORDER),
        modifier = modifier.widthIn(max = 560.dp)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.AlertTriangle,
                contentDescription = null,
                tint = SAFETY_ALERT_INK,
                size = 15.dp
            )
            Text(
                text = message,
                color = SAFETY_ALERT_INK,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            OutlinedButton(
                onClick = onAction,
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = Color(0x33E03A2D),
                    contentColor = SAFETY_ALERT_INK
                ),
                border = BorderStroke(1.dp, SAFETY_ALERT_BORDER),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier.heightIn(min = 48.dp)
            ) {
                Text(actionLabel, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
            }
        }
    }
}

@Composable
private fun CockpitPausedPill(
    onResume: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(1.dp, COCKPIT_GOLD_ACTIVE_BORDER),
        modifier = modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(CycleStopRadii.pill))
            .clickable(onClick = onResume)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.Pause,
                contentDescription = null,
                tint = CycleStopCockpitColors.gold,
                size = 13.dp
            )
            Text(
                text = "已暂停 · 随时点击继续",
                color = CycleStopCockpitColors.gold,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
        }
    }
}

@Composable
private fun ToolbarIconSegmentButton(
    icon: ImageVector,
    contentDescription: String,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .size(48.dp)
            .clip(RoundedCornerShape(CycleStopRadii.sm))
            .background(if (selected) COCKPIT_GOLD_ACTIVE_BG else Color.Transparent)
            .border(
                width = 1.dp,
                color = if (selected) COCKPIT_GOLD_ACTIVE_BORDER else Color.Transparent,
                shape = RoundedCornerShape(CycleStopRadii.sm)
            )
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        WorkbenchIcon(
            imageVector = icon,
            contentDescription = contentDescription,
            tint = when {
                !enabled -> CycleStopCockpitColors.muted.copy(alpha = 0.45f)
                selected -> CycleStopCockpitColors.gold
                else -> CycleStopCockpitColors.muted
            },
            size = 18.dp
        )
    }
}

@Composable
private fun ModeSegmentedPair(
    primaryLabel: String,
    secondaryLabel: String,
    isSecondarySelected: Boolean,
    primaryEnabled: Boolean,
    secondaryEnabled: Boolean,
    compactWidth: Boolean = false,
    onSelectPrimary: () -> Unit,
    onSelectSecondary: () -> Unit
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(CycleStopRadii.md))
            .background(COCKPIT_GLASS_LIGHT)
            .border(1.dp, CycleStopCockpitColors.border, RoundedCornerShape(CycleStopRadii.md))
            .padding(2.dp),
        horizontalArrangement = Arrangement.spacedBy(if (compactWidth) 4.dp else 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ModeSegmentChip(
            label = primaryLabel,
            selected = !isSecondarySelected,
            enabled = primaryEnabled,
            compactWidth = compactWidth,
            onClick = onSelectPrimary
        )
        ModeSegmentChip(
            label = secondaryLabel,
            selected = isSecondarySelected,
            enabled = secondaryEnabled,
            compactWidth = compactWidth,
            onClick = onSelectSecondary
        )
    }
}

@Composable
private fun ModeSegmentChip(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    compactWidth: Boolean = false,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .heightIn(min = 48.dp)
            .widthIn(min = if (compactWidth) 48.dp else 56.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .height(40.dp)
                .widthIn(min = if (compactWidth) 48.dp else 56.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .background(if (selected) COCKPIT_GOLD_ACTIVE_BG else Color.Transparent)
                .border(
                    width = 1.dp,
                    color = if (selected) COCKPIT_GOLD_ACTIVE_BORDER else Color.Transparent,
                    shape = RoundedCornerShape(CycleStopRadii.sm)
                )
                .padding(horizontal = if (compactWidth) 8.dp else 12.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                color = when {
                    !enabled -> CycleStopCockpitColors.muted.copy(alpha = 0.4f)
                    selected -> CycleStopCockpitColors.gold
                    else -> CycleStopCockpitColors.ink
                },
                fontSize = if (compactWidth) 11.sp else 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                softWrap = false
            )
        }
    }
}

/**
 * Compact wet-hand intensity stepper button for `<1080dp` tablets (A-P1-4):
 * - 48dp wet-hand touch target wrapping a sleek 40dp visual pill
 * - Short tap: ±1%
 * - Long press (>= 400ms): repeats ±5% every 220ms with light haptic feedback
 */
@Composable
private fun IntensityHoldStepButton(
    label: String,
    enabled: Boolean,
    onShortTap: () -> Unit,
    onHoldRepeat: () -> Unit
) {
    val haptic = LocalHapticFeedback.current
    val currentEnabled by rememberUpdatedState(enabled)
    val currentShortTap by rememberUpdatedState(onShortTap)
    val currentHoldRepeat by rememberUpdatedState(onHoldRepeat)
    var pressed by remember { mutableStateOf(false) }

    val shape = RoundedCornerShape(CycleStopRadii.sm)
    Box(
        modifier = Modifier
            .size(width = 48.dp, height = 48.dp)
            .pointerInput(Unit) {
                coroutineScope {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        if (!currentEnabled) return@awaitEachGesture
                        down.consume()
                        pressed = true
                        var repeated = false

                        val holdJob = launch {
                            delay(400L)
                            while (pressed && currentEnabled) {
                                repeated = true
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                currentHoldRepeat()
                                delay(220L)
                            }
                        }

                        var inside = true
                        try {
                            while (true) {
                                val event = awaitPointerEvent(PointerEventPass.Main)
                                val change = event.changes.firstOrNull { it.id == down.id }
                                if (change == null || !change.pressed) {
                                    break
                                }
                                val pos = change.position
                                if (pos.x < 0f || pos.y < 0f || pos.x > size.width.toFloat() || pos.y > size.height.toFloat()) {
                                    inside = false
                                    break
                                }
                            }
                        } finally {
                            pressed = false
                            holdJob.cancel()
                        }

                        if (!repeated && inside && currentEnabled) {
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            currentShortTap()
                        }
                    }
                }
            }
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .size(width = 44.dp, height = 40.dp)
                .clip(shape)
                .background(if (pressed && enabled) COCKPIT_GOLD_ACTIVE_BG else COCKPIT_GLASS_LIGHT)
                .border(
                    width = 1.dp,
                    color = when {
                        !enabled -> CycleStopCockpitColors.border.copy(alpha = 0.4f)
                        pressed -> COCKPIT_GOLD_ACTIVE_BORDER
                        else -> CycleStopCockpitColors.border
                    },
                    shape = shape
                ),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                color = when {
                    !enabled -> CycleStopCockpitColors.muted.copy(alpha = 0.4f)
                    pressed -> CycleStopCockpitColors.gold
                    else -> CycleStopCockpitColors.ink
                },
                fontSize = 18.sp,
                fontWeight = FontWeight.ExtraBold
            )
        }
    }
}

@Composable
private fun DockStepButton(
    label: String,
    enabled: Boolean,
    compactWidth: Boolean = false,
    onClick: () -> Unit
) {
    val shape = RoundedCornerShape(CycleStopRadii.sm)
    Box(
        modifier = Modifier
            .heightIn(min = 48.dp)
            .widthIn(min = 48.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .height(40.dp)
                .widthIn(min = 48.dp)
                .clip(shape)
                .background(COCKPIT_GLASS_LIGHT)
                .border(
                    width = 1.dp,
                    color = if (enabled) CycleStopCockpitColors.border else CycleStopCockpitColors.border.copy(alpha = 0.4f),
                    shape = shape
                )
                .padding(horizontal = if (compactWidth) 6.dp else 10.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                color = if (enabled) CycleStopCockpitColors.ink else CycleStopCockpitColors.muted.copy(alpha = 0.4f),
                fontSize = if (compactWidth) 11.sp else 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                softWrap = false
            )
        }
    }
}

@Composable
private fun DockActionButton(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    leadingIcon: ImageVector? = null,
    compactWidth: Boolean = false,
    onClick: () -> Unit
) {
    val shape = RoundedCornerShape(CycleStopRadii.sm)
    Box(
        modifier = Modifier
            .heightIn(min = 48.dp)
            .widthIn(min = if (compactWidth) 66.dp else 72.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier
                .height(40.dp)
                .widthIn(min = if (compactWidth) 66.dp else 72.dp)
                .clip(shape)
                .background(if (selected) COCKPIT_GOLD_ACTIVE_BG else COCKPIT_GLASS_LIGHT)
                .border(
                    width = 1.dp,
                    color = if (selected) COCKPIT_GOLD_ACTIVE_BORDER else CycleStopCockpitColors.border,
                    shape = shape
                )
                .padding(horizontal = if (compactWidth) 8.dp else 12.dp),
            contentAlignment = Alignment.Center
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (leadingIcon != null) {
                    WorkbenchIcon(
                        imageVector = leadingIcon,
                        contentDescription = null,
                        tint = if (!enabled) {
                            CycleStopCockpitColors.muted.copy(alpha = 0.4f)
                        } else if (selected) {
                            CycleStopCockpitColors.gold
                        } else {
                            CycleStopCockpitColors.ink
                        },
                        size = 12.dp
                    )
                }
                Text(
                    text = label,
                    color = when {
                        !enabled -> CycleStopCockpitColors.muted.copy(alpha = 0.4f)
                        selected -> CycleStopCockpitColors.gold
                        else -> CycleStopCockpitColors.ink
                    },
                    fontSize = if (compactWidth) 11.sp else 12.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
    }
}

@Composable
private fun InRideSettingsDrawer(
    graphics: GraphicsPreferences,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    effectiveFpsCap: Int,
    thermalState: ThermalGuardState,
    viewportStats: CycleKit3dViewportStats,
    ftpWatts: Int,
    riderWeightKg: Double,
    rideState: RideUiSnapshot,
    trainerConnected: Boolean,
    hrConnected: Boolean,
    weatherSpec: WorldWeatherSpec? = null,
    selectedWeatherId: String? = null,
    onSelectWeather: ((String) -> Unit)? = null,
    availableHudPacks: List<cn.cyclestop.cyclekit.packs.LoadedPack<HudPackEntry>> = emptyList(),
    activeHudPackId: String? = null,
    onSelectHudPack: ((cn.cyclestop.cyclekit.packs.PackSelectionKey) -> Unit)? = null,
    squadPeerCount: Int = 0,
    onReconnectTrainer: (() -> Unit)? = null,
    onStartHrScan: (() -> Unit)? = null,
    onStopHrScan: (() -> Unit)? = null,
    onHotConnectHr: ((String) -> Unit)? = null,
    onSelectPreset: (GraphicsPreset) -> Unit,
    onToggleShowFps: (Boolean) -> Unit,
    onReleaseGraceful: () -> Unit,
    onClose: () -> Unit,
    maxHeightDp: Dp = 440.dp,
    modifier: Modifier = Modifier
) {
    var selectedTab by remember { mutableStateOf(0) } // 0 = 座舱与画面, 1 = 设备与重连
    var scanningHr by remember { mutableStateOf(false) }
    var deviceNotice by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(scanningHr) {
        if (!scanningHr) return@LaunchedEffect
        delay(12_000L)
        scanningHr = false
        onStopHrScan?.invoke()
    }

    val hrCandidates = remember(rideState.scannedDevices, rideState.hrAddress) {
        rideState.scannedDevices.filter { dev ->
            dev.address != rideState.hrAddress &&
                (dev.serviceUuids.any { it.contains("180d", ignoreCase = true) } ||
                    dev.name.contains("HR", ignoreCase = true) ||
                    dev.name.contains("Polar", ignoreCase = true) ||
                    dev.name.contains("Garmin", ignoreCase = true) ||
                    dev.name.contains("Wahoo", ignoreCase = true) ||
                    dev.name.contains("Magene", ignoreCase = true))
        }
    }

    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, CycleStopCockpitColors.border),
        modifier = modifier.heightIn(max = maxHeightDp)
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            // Sticky Header + 2-Tab Bar (座舱与画面 | 设备与重连)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                SettingsDrawerHeader(onClose = onClose)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    listOf("座舱与画面", "设备与重连").forEachIndexed { idx, label ->
                        val active = selectedTab == idx
                        val showDot = idx == 1 && (!trainerConnected || !hrConnected)
                        Surface(
                            onClick = { selectedTab = idx },
                            color = if (active) COCKPIT_GOLD_ACTIVE_BG else Color.White.copy(alpha = 0.06f),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            border = BorderStroke(
                                1.dp,
                                if (active) COCKPIT_GOLD_ACTIVE_BORDER else Color.White.copy(alpha = 0.08f)
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 38.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = label,
                                    color = if (active) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1
                                )
                                if (showDot) {
                                    Spacer(modifier = Modifier.width(5.dp))
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(if (!trainerConnected) Color(0xFFE03A2D) else Color(0xFFF59E0B))
                                    )
                                }
                            }
                        }
                    }
                }
            }
            HorizontalDivider(color = CycleStopCockpitColors.border)

            // Scrollable Tab Body
            Column(
                modifier = Modifier
                    .weight(1f, fill = false)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (selectedTab == 0) {
                    if (availableHudPacks.isNotEmpty() && onSelectHudPack != null) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = "座舱 HUD（${availableHudPacks.size} 套一键热切）",
                                color = CycleStopCockpitColors.muted,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            availableHudPacks.chunked(2).forEach { rowPacks ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    rowPacks.forEach { pack ->
                                        val isSelected = pack.manifest.id == activeHudPackId
                                        val display = pack.manifest.displayName(preferZh = true)
                                        val parts = display.split("·").map { it.trim() }
                                        val title = if (parts.size >= 2) parts[1] else display
                                        val sub = if (parts.size >= 2) parts[0] else pack.manifest.author.name
                                        Surface(
                                            onClick = { onSelectHudPack(pack.selectionKey) },
                                            color = if (isSelected) COCKPIT_GOLD_ACTIVE_BG else Color.White.copy(alpha = 0.05f),
                                            shape = RoundedCornerShape(CycleStopRadii.sm),
                                            border = BorderStroke(
                                                1.dp,
                                                if (isSelected) COCKPIT_GOLD_ACTIVE_BORDER else Color.White.copy(alpha = 0.08f)
                                            ),
                                            modifier = Modifier
                                                .weight(1f)
                                                .heightIn(min = 48.dp)
                                        ) {
                                            Column(
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                                                verticalArrangement = Arrangement.Center
                                            ) {
                                                Text(
                                                    text = title,
                                                    color = if (isSelected) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                                Text(
                                                    text = sub,
                                                    color = CycleStopCockpitColors.muted,
                                                    fontSize = 10.sp,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                        }
                                    }
                                    if (rowPacks.size == 1) Spacer(modifier = Modifier.weight(1f))
                                }
                            }
                        }
                    }

                    SettingsPresetQuickSelector(
                        graphics = graphics,
                        onSelectPreset = onSelectPreset
                    )
                    if (weatherSpec != null && onSelectWeather != null) {
                        SettingsWeatherQuickSelector(
                            spec = weatherSpec,
                            selectedWeatherId = selectedWeatherId,
                            onSelectWeather = onSelectWeather
                        )
                    }
                    SettingsFpsToggleRow(
                        showFps = graphics.showFps,
                        onToggleShowFps = onToggleShowFps
                    )
                    SettingsRuntimeCompactCard(
                        graphicsRuntime = graphicsRuntime,
                        viewportStats = viewportStats,
                        effectiveFpsCap = effectiveFpsCap,
                        thermalState = thermalState
                    )
                    SettingsBaselineCard(ftpWatts = ftpWatts, riderWeightKg = riderWeightKg)
                    Text(
                        text = "更多画面与渲染选项请于骑行外在「设置 → 画面与渲染」调整",
                        color = CycleStopCockpitColors.muted,
                        fontSize = 10.5.sp,
                        lineHeight = 14.sp
                    )
                } else {
                    if (squadPeerCount > 0) {
                        // P2-2: Concise single-line squad room protection banner
                        Text(
                            text = "当前处于 $squadPeerCount 席小队房，补连重连传感器不会退房",
                            color = CycleStopCockpitColors.green,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(CycleStopRadii.sm))
                                .background(CycleStopCockpitColors.green.copy(alpha = 0.12f))
                                .border(1.dp, CycleStopCockpitColors.green.copy(alpha = 0.32f), RoundedCornerShape(CycleStopRadii.sm))
                                .padding(horizontal = 10.dp, vertical = 7.dp)
                        )
                    }

                    // Trainer Card with one-tap reconnect (3s soft ramp)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .background(Color.White.copy(alpha = 0.05f))
                            .border(
                                1.dp,
                                if (trainerConnected) Color.White.copy(alpha = 0.08f) else Color(0x73E03A2D),
                                RoundedCornerShape(CycleStopRadii.sm)
                            )
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = rideState.trainerQuirkLabel?.takeIf { it.isNotBlank() } ?: "智能骑行台",
                                color = CycleStopCockpitColors.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = if (trainerConnected) "${rideState.powerW} W · ${rideState.cadenceRpm} rpm" else "已断连",
                                color = if (trainerConnected) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false,
                                style = tabularStyle(TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Bold))
                            )
                        }
                        Text(
                            text = if (trainerConnected) "FTMS 控阻在线 · 遥测实时刷新" else "骑行台已断连 · 一键重连后将以 3 秒软爬坡恢复目标阻力",
                            color = CycleStopCockpitColors.muted,
                            fontSize = 11.sp
                        )
                        if (!trainerConnected && onReconnectTrainer != null) {
                            Button(
                                onClick = {
                                    deviceNotice = "正在重连骑行台（恢复后将 3 秒软爬坡恢复阻力）…"
                                    onReconnectTrainer()
                                },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = CycleStopCockpitColors.gold,
                                    contentColor = Color(0xFF0A0E14)
                                ),
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            ) {
                                Text("重新连接骑行台", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }

                    // HR Strap Card with in-ride 12s inline BLE scan & zero-exit hot-connect
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .background(Color.White.copy(alpha = 0.05f))
                            .border(
                                1.dp,
                                if (hrConnected) Color.White.copy(alpha = 0.08f) else Color(0x73F59E0B),
                                RoundedCornerShape(CycleStopRadii.sm)
                            )
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = if (hrConnected) "心率带 · 已连接" else "心率带 · 未连接",
                                color = CycleStopCockpitColors.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = if (hrConnected && rideState.heartRateBpm > 0) "${rideState.heartRateBpm} bpm" else "— bpm",
                                color = if (hrConnected) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false
                            )
                        }
                        Text(
                            text = if (hrConnected) {
                                "只读 BLE 心率信号在线，支持原地扫描更换心率带（不中断控阻与 3D 渲染）"
                            } else {
                                "支持骑行中原地扫描热补连，不中断 3D 画面与控阻，不退出房间，连上后 1 秒内恢复显示。"
                            },
                            color = CycleStopCockpitColors.muted,
                            fontSize = 11.sp
                        )
                        if (onStartHrScan != null) {
                            Button(
                                onClick = {
                                    scanningHr = true
                                    deviceNotice = "正在扫描附近 BLE 心率带（12 秒自动停止）…"
                                    onStartHrScan()
                                },
                                enabled = !scanningHr,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = CycleStopCockpitColors.gold,
                                    contentColor = Color(0xFF0A0E14)
                                ),
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            ) {
                                Text(
                                    text = if (scanningHr) "扫描中 (12s)…" else if (hrConnected) "扫描更换心率带" else "扫描并补连心率带",
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                        if (hrCandidates.isNotEmpty() && onHotConnectHr != null) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                hrCandidates.take(4).forEach { dev ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                                            .background(Color.Black.copy(alpha = 0.25f))
                                            .padding(horizontal = 10.dp, vertical = 6.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = dev.name.ifBlank { dev.address },
                                                color = CycleStopCockpitColors.ink,
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                            Text(
                                                text = "BLE HR · ${dev.rssi} dBm",
                                                color = CycleStopCockpitColors.muted,
                                                fontSize = 10.sp
                                            )
                                        }
                                        Button(
                                            onClick = {
                                                scanningHr = false
                                                deviceNotice = "正在原地热补连 ${dev.name.ifBlank { dev.address }}…"
                                                onHotConnectHr(dev.address)
                                            },
                                            colors = ButtonDefaults.buttonColors(
                                                containerColor = CycleStopCockpitColors.gold,
                                                contentColor = Color(0xFF0A0E14)
                                            ),
                                            shape = RoundedCornerShape(CycleStopRadii.sm),
                                            modifier = Modifier.heightIn(min = 38.dp)
                                        ) {
                                            Text("连接", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (!deviceNotice.isNullOrBlank()) {
                        Text(
                            text = deviceNotice!!,
                            color = CycleStopCockpitColors.gold,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }

            // Sticky Safety Footer (emergency 3-step release NEVER scrolls out of viewport)
            HorizontalDivider(color = CycleStopCockpitColors.border)
            Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                OutlinedButton(
                    onClick = onReleaseGraceful,
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = CycleStopCockpitColors.gold),
                    border = BorderStroke(1.dp, COCKPIT_GOLD_ACTIVE_BORDER),
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                ) {
                    Text("紧急优雅 3 步卸阻", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun SettingsDrawerHeader(onClose: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = "骑行设置",
            color = CycleStopCockpitColors.ink,
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold
        )
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.08f))
                .clickable(onClick = onClose),
            contentAlignment = Alignment.Center
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.X,
                contentDescription = "关闭设置",
                tint = CycleStopCockpitColors.ink,
                size = 14.dp
            )
        }
    }
}

@Composable
private fun SettingsWeatherQuickSelector(
    spec: WorldWeatherSpec,
    selectedWeatherId: String?,
    onSelectWeather: (String) -> Unit
) {
    if (spec.options.size < 2) return
    val effectiveId = SceneWeatherCatalog.resolveWeatherIdForWorld(spec.worldId, selectedWeatherId)
        ?: spec.defaultOptionId
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = spec.dimensionTitleZh,
            color = CycleStopCockpitColors.muted,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            spec.options.forEach { opt ->
                val selected = effectiveId == opt.id
                Surface(
                    color = if (selected) COCKPIT_GOLD_ACTIVE_BG else Color.White.copy(alpha = 0.05f),
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    border = if (selected) BorderStroke(1.dp, COCKPIT_GOLD_ACTIVE_BORDER) else null,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                        .clickable {
                            if (!selected) onSelectWeather(opt.id)
                        }
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 8.dp),
                    ) {
                        AtmosphereVectorIcon(
                            iconId = opt.iconId,
                            tint = if (selected) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                            size = 14.dp,
                        )
                        Text(
                            text = opt.labelZh,
                            color = if (selected) CycleStopCockpitColors.gold else CycleStopCockpitColors.muted,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsPresetQuickSelector(
    graphics: GraphicsPreferences,
    onSelectPreset: (GraphicsPreset) -> Unit
) {
    val quickPresets = listOf(
        GraphicsPreset.AUTO to "自动",
        GraphicsPreset.LOW to "流畅",
        GraphicsPreset.STANDARD to "标准",
        GraphicsPreset.HIGH to "高画质"
    )
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "画质预设",
                color = CycleStopCockpitColors.muted,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold
            )
            if (graphics.preset == GraphicsPreset.CUSTOM) {
                Surface(
                    color = COCKPIT_GOLD_ACTIVE_BG,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    border = BorderStroke(1.dp, COCKPIT_GOLD_ACTIVE_BORDER)
                ) {
                    Text(
                        text = "自定义",
                        color = CycleStopCockpitColors.gold,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            quickPresets.forEach { (preset, label) ->
                val active = graphics.preset == preset
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 38.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                        .background(if (active) COCKPIT_GOLD_ACTIVE_BG else COCKPIT_GLASS_LIGHT)
                        .border(
                            1.dp,
                            if (active) COCKPIT_GOLD_ACTIVE_BORDER else CycleStopCockpitColors.border,
                            RoundedCornerShape(CycleStopRadii.sm)
                        )
                        .clickable { onSelectPreset(preset) },
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = label,
                        color = if (active) CycleStopCockpitColors.gold else CycleStopCockpitColors.ink,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingsFpsToggleRow(
    showFps: Boolean,
    onToggleShowFps: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color.White.copy(alpha = 0.05f), RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text("帧率显示", color = CycleStopCockpitColors.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            Text("在座舱角落显示实时帧率与引擎", color = CycleStopCockpitColors.muted, fontSize = 10.sp)
        }
        Switch(
            checked = showFps,
            onCheckedChange = onToggleShowFps,
            colors = SwitchDefaults.colors(checkedTrackColor = CycleStopCockpitColors.gold)
        )
    }
}

@Composable
private fun SettingsRuntimeCompactCard(
    graphicsRuntime: GraphicsRuntimeSnapshot,
    viewportStats: CycleKit3dViewportStats,
    effectiveFpsCap: Int,
    thermalState: ThermalGuardState
) {
    val engineLabel = GraphicsSettingsResolver.formatEngineLabelZh(
        effectiveEngine = graphicsRuntime.effectiveEngine ?: viewportStats.effectiveEngine,
        fallbackTriggered = graphicsRuntime.engineFallbackTriggered
    )
    val actualW = graphicsRuntime.actualBufferWidth ?: viewportStats.actualBufferWidth
    val actualH = graphicsRuntime.actualBufferHeight ?: viewportStats.actualBufferHeight
    val bufferText = if (actualW != null && actualH != null) "${actualW}×${actualH}" else "采集中…"
    val fps = graphicsRuntime.measuredFps ?: viewportStats.fps.takeIf { it > 0.0 }
    val fpsText = if (fps != null) String.format(Locale.US, "%.0f / %d FPS", fps, effectiveFpsCap) else "-- / $effectiveFpsCap FPS"

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color.White.copy(alpha = 0.05f), RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        DrawerStatusRow(label = "渲染引擎", value = engineLabel, ok = !graphicsRuntime.engineFallbackTriggered)
        DrawerStatusRow(label = "实际画布", value = bufferText, ok = !graphicsRuntime.dynamicScaleActive)
        DrawerStatusRow(
            label = "实测帧率",
            value = if (thermalState.recommendDowngrade) "$fpsText (温控)" else fpsText,
            ok = !thermalState.recommendDowngrade
        )
    }
}

@Composable
private fun SettingsBaselineCard(ftpWatts: Int, riderWeightKg: Double) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color.White.copy(alpha = 0.05f), RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text("当前基准", color = CycleStopCockpitColors.muted, fontSize = 11.sp)
        Text(
            text = String.format(Locale.US, "FTP %d W · %.1f kg", ftpWatts, riderWeightKg),
            style = tabularStyle(
                TextStyle(color = CycleStopCockpitColors.ink, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            )
        )
    }
}

@Composable
private fun SettingsDeviceStatusCard(
    trainerConnected: Boolean,
    trainerQuirkLabel: String,
    hrConnected: Boolean
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color.White.copy(alpha = 0.05f), RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        DrawerStatusRow(
            label = "智能骑行台",
            value = if (trainerConnected) "已连接 ($trainerQuirkLabel)" else "未连接",
            ok = trainerConnected
        )
        DrawerStatusRow(
            label = "心率监测",
            value = if (hrConnected) "已连接" else "未连接",
            ok = hrConnected
        )
    }
}

@Composable
private fun DrawerStatusRow(
    label: String,
    value: String,
    ok: Boolean
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = CycleStopCockpitColors.muted, fontSize = 11.sp)
        Row(
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .background(if (ok) CycleStopCockpitColors.green else CycleStopCockpitColors.red, CircleShape)
            )
            Text(
                text = value,
                color = CycleStopCockpitColors.ink,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold
            )
        }
    }
}

@Composable
private fun CockpitNoticePill(text: String, accent: Color) {
    Surface(
        color = CycleStopCockpitColors.glassStrong,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.55f))
    ) {
        Text(
            text = text,
            color = accent,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
        )
    }
}
