package cn.cyclestop.cyclekit.ui.components

import cn.cyclestop.cyclekit.Distribution

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.squad.ALPINE_LAKESIDE_ROUTE_IDENTITY
import cn.cyclestop.cyclekit.squad.SquadCreateRequest
import cn.cyclestop.cyclekit.squad.SquadErrorCode
import cn.cyclestop.cyclekit.squad.SquadInspectResult
import cn.cyclestop.cyclekit.squad.SquadJoinRequest
import cn.cyclestop.cyclekit.squad.SquadKickRequest
import cn.cyclestop.cyclekit.squad.SquadPacerUpsertRequest
import cn.cyclestop.cyclekit.squad.SquadProtocolError
import cn.cyclestop.cyclekit.squad.SquadRideKind
import cn.cyclestop.cyclekit.squad.SquadRoomPhase
import cn.cyclestop.cyclekit.squad.SquadRouteIdentity
import cn.cyclestop.cyclekit.squad.SquadSetReadyRequest
import cn.cyclestop.cyclekit.squad.SquadViewSnapshot
import cn.cyclestop.cyclekit.squad.formatSquadErrorMessage
import cn.cyclestop.cyclekit.squad.formatSquadRoomCode
import cn.cyclestop.cyclekit.squad.isValidSquadRoomCode
import cn.cyclestop.cyclekit.squad.normalizeSquadRoomCode
import cn.cyclestop.cyclekit.squad.resolveRouteIdentity
import cn.cyclestop.cyclekit.ui.ActiveRideConfig
import cn.cyclestop.cyclekit.ui.LaunchTarget
import cn.cyclestop.cyclekit.ui.LocalPacerDefaults
import cn.cyclestop.cyclekit.ui.LocalPacerSpec
import cn.cyclestop.cyclekit.ui.PendingLaunchRequest
import cn.cyclestop.cyclekit.ui.RideLaunchKind
import cn.cyclestop.cyclekit.ui.RideViewportMode
import cn.cyclestop.cyclekit.ui.SquadStagingView
import cn.cyclestop.cyclekit.ui.estimateSegmentLoad
import cn.cyclestop.cyclekit.ui.parseHexColorOrDefault
import cn.cyclestop.cyclekit.ui.toProfileStep
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.CycleStopZones
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import cn.cyclestop.cyclekit.viewport.CycleKit3dProtocol
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.pow
import kotlin.math.roundToInt

private const val DEFAULT_COMPANION_SCENE_LABEL = "阿尔卑斯湖山环线"

private val LOCKED_BADGE_FILTER = ColorFilter.colorMatrix(
    ColorMatrix().apply { setToSaturation(0.15f) },
)

/**
 * Pure JVM calculations & validation bounds for the unified Launch Preparation Bottom Sheet
 * (Blueprint §3.4: FTP 80–500 W, Intensity 50–150%, Difficulty 0–100%, Load exponent 2.0).
 */
object LaunchPreparationMath {
    const val MIN_FTP_WATTS = 80
    const val MAX_FTP_WATTS = 500
    const val MIN_INTENSITY_PERCENT = 50
    const val MAX_INTENSITY_PERCENT = 150
    const val MIN_DIFFICULTY_PERCENT = 0
    const val MAX_DIFFICULTY_PERCENT = 100

    fun clampFtpWatts(raw: Int): Int = raw.coerceIn(MIN_FTP_WATTS, MAX_FTP_WATTS)

    fun clampIntensityPercent(raw: Int): Int = raw.coerceIn(MIN_INTENSITY_PERCENT, MAX_INTENSITY_PERCENT)

    fun clampDifficultyPercent(raw: Int): Int = raw.coerceIn(MIN_DIFFICULTY_PERCENT, MAX_DIFFICULTY_PERCENT)

    fun computeScaledLoad(baseEstimatedLoad: Int, intensityPercent: Int): Int {
        val scale = clampIntensityPercent(intensityPercent) / 100.0
        return (baseEstimatedLoad.coerceAtLeast(0) * scale.pow(2.0)).roundToInt().coerceAtLeast(0)
    }

    fun computeTargetAvgWatts(workout: CatalogWorkout, ftpWatts: Int, intensityPercent: Int): Int {
        val ftp = clampFtpWatts(ftpWatts)
        val scale = clampIntensityPercent(intensityPercent) / 100.0
        var weightedSum = 0.0
        var totalDur = 0
        for (step in workout.steps) {
            val dur = step.durationSeconds.coerceAtLeast(1)
            val ratio = if (step.rampStartFraction != null && step.rampEndFraction != null) {
                (step.rampStartFraction + step.rampEndFraction) / 2.0
            } else {
                step.targetPowerFraction
            }
            if (ratio > 0.0) {
                weightedSum += ratio * ftp * scale * dur
                totalDur += dur
            }
        }
        if (totalDur <= 0) {
            return (workout.intensityFactor.coerceAtLeast(0.5) * ftp * scale).roundToInt()
        }
        return (weightedSum / totalDur).roundToInt()
    }

    fun isJoinCodeActionEnabled(
        rawCode: String,
        isOnline: Boolean,
        isAuthenticated: Boolean,
        busy: Boolean,
    ): Boolean = isOnline && isAuthenticated && !busy && isValidSquadRoomCode(normalizeSquadRoomCode(rawCode))
}

/**
 * Standalone entry descriptor for "口令进房" without pre-selecting a workout or segment.
 */
data class SquadJoinOnlyTarget(
    val initialRoomCode: String = "",
)

/**
 * Convenience overload for opening `LaunchModalDialog` directly into the 6-digit Squad Room Code
 * join flow without a pre-selected solo target.
 */
@Composable
fun LaunchModalDialog(
    squadJoinOnly: SquadJoinOnlyTarget,
    sceneGroups: List<SceneGroup>,
    earnedSceneIds: Set<String> = emptySet(),
    defaultFtpWatts: Int = 250,
    defaultRiderWeightKg: Double = 70.0,
    trainerConnected: Boolean = false,
    trainerName: String = "智能骑行台",
    hrConnected: Boolean = false,
    simSupported: Boolean = true,
    isOnline: Boolean = true,
    isAuthenticated: Boolean = false,
    squadView: SquadViewSnapshot = SquadViewSnapshot.IDLE,
    squadError: String? = null,
    squadBusy: Boolean = false,
    workouts: List<CatalogWorkout> = emptyList(),
    onCreateSquadRoom: (SquadCreateRequest) -> Unit = {},
    onInspectSquadRoom: (suspend (String) -> Result<SquadInspectResult>)? = null,
    onJoinSquadRoom: (SquadJoinRequest) -> Unit = {},
    onJoinSquadRoomWithConfig: ((SquadJoinRequest, ActiveRideConfig?) -> Unit)? = null,
    onSquadSetReady: (SquadSetReadyRequest) -> Unit = {},
    onSquadUpsertPacer: (SquadPacerUpsertRequest) -> Unit = {},
    onSquadKick: (SquadKickRequest) -> Unit = {},
    onSquadStartRide: () -> Unit = {},
    onSquadLeaveRoom: () -> Unit = {},
    onSquadRequestLogin: () -> Unit = {},
    onSquadLaunchConfigChange: ((ActiveRideConfig?) -> Unit)? = null,
    resolveRouteIdentityOverride: ((CatalogRoute?) -> SquadRouteIdentity)? = null,
    onDismiss: () -> Unit,
    onOpenDevicesForPendingLaunch: (PendingLaunchRequest) -> Unit,
    onOpenDevices: () -> Unit,
    onStartRide: (ActiveRideConfig) -> Unit,
) {
    LaunchModalDialog(
        target = null,
        sceneGroups = sceneGroups,
        earnedSceneIds = earnedSceneIds,
        defaultFtpWatts = defaultFtpWatts,
        defaultRiderWeightKg = defaultRiderWeightKg,
        trainerConnected = trainerConnected,
        trainerName = trainerName,
        hrConnected = hrConnected,
        simSupported = simSupported,
        initialSquadMode = true,
        initialRoomCode = squadJoinOnly.initialRoomCode,
        isOnline = isOnline,
        isAuthenticated = isAuthenticated,
        squadView = squadView,
        squadError = squadError,
        squadBusy = squadBusy,
        workouts = workouts,
        onCreateSquadRoom = onCreateSquadRoom,
        onInspectSquadRoom = onInspectSquadRoom,
        onJoinSquadRoom = onJoinSquadRoom,
        onJoinSquadRoomWithConfig = onJoinSquadRoomWithConfig,
        onSquadSetReady = onSquadSetReady,
        onSquadUpsertPacer = onSquadUpsertPacer,
        onSquadKick = onSquadKick,
        onSquadStartRide = onSquadStartRide,
        onSquadLeaveRoom = onSquadLeaveRoom,
        onSquadRequestLogin = onSquadRequestLogin,
        onSquadLaunchConfigChange = onSquadLaunchConfigChange,
        resolveRouteIdentityOverride = resolveRouteIdentityOverride,
        onDismiss = onDismiss,
        onOpenDevicesForPendingLaunch = onOpenDevicesForPendingLaunch,
        onOpenDevices = onOpenDevices,
        onStartRide = onStartRide,
    )
}

/**
 * Authoritative Site-Wide Unified Launch Preparation Vaul Bottom Sheet (Blueprint §3.4):
 * - Centered bottom-docked Vaul sheet (`maxWidth = 720.dp`, `36×4.dp` drag handle, swipe-down dismiss)
 * - Removes legacy top `单人骑行 | 多人小队` capsule; exposes fixed side-by-side dual CTAs
 *   (`▶ 单人发车` + `创建房间`) with collapsible single-row `6 位口令加入房间 ▾` underneath.
 * - Workout mode: `ERG | FreeRide`, keyboard-editable + `±5` steppers for Intensity (`50–150%`)
 *   & FTP (`80–500 W`), exponent `2.0` live load (`负荷 <数值>`), in-flow companion scenery rail.
 * - Segment mode: sub-route chips + 5-grade profile, keyboard-editable + `±5%` Difficulty (`0–100%`),
 *   compact `Switch` warmup toggle, collapsible `本地配速兔子 (0/5) ▾`, strict SIM hard gate.
 * - Reuses 100% of `SquadStagingView` once in room with full leave confirmation protection.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LaunchModalDialog(
    target: LaunchTarget?,
    sceneGroups: List<SceneGroup>,
    earnedSceneIds: Set<String> = emptySet(),
    defaultFtpWatts: Int = 250,
    defaultRiderWeightKg: Double = 70.0,
    trainerConnected: Boolean = false,
    trainerName: String = "智能骑行台",
    hrConnected: Boolean = false,
    simSupported: Boolean = true,
    isFavorite: Boolean = false,
    onToggleFavorite: ((String) -> Unit)? = null,
    onDismiss: () -> Unit,
    onOpenDevicesForPendingLaunch: (PendingLaunchRequest) -> Unit,
    onOpenDevices: () -> Unit,
    onStartRide: (ActiveRideConfig) -> Unit,
    onRoamSegment: ((SceneGroup, String, String?) -> Unit)? = null,
    initialSquadMode: Boolean = (target == null),
    initialRoomCode: String = "",
    isOnline: Boolean = true,
    isAuthenticated: Boolean = false,
    squadView: SquadViewSnapshot = SquadViewSnapshot.IDLE,
    squadError: String? = null,
    squadBusy: Boolean = false,
    workouts: List<CatalogWorkout> = emptyList(),
    onCreateSquadRoom: (SquadCreateRequest) -> Unit = {},
    onInspectSquadRoom: (suspend (String) -> Result<SquadInspectResult>)? = null,
    onJoinSquadRoom: (SquadJoinRequest) -> Unit = {},
    onJoinSquadRoomWithConfig: ((SquadJoinRequest, ActiveRideConfig?) -> Unit)? = null,
    onSquadSetReady: (SquadSetReadyRequest) -> Unit = {},
    onSquadUpsertPacer: (SquadPacerUpsertRequest) -> Unit = {},
    onSquadKick: (SquadKickRequest) -> Unit = {},
    onSquadStartRide: () -> Unit = {},
    onSquadLeaveRoom: () -> Unit = {},
    onSquadRequestLogin: () -> Unit = {},
    onSquadLaunchConfigChange: ((ActiveRideConfig?) -> Unit)? = null,
    resolveRouteIdentityOverride: ((CatalogRoute?) -> SquadRouteIdentity)? = null,
    atmospherePreferences: Map<String, String> = emptyMap(),
    onPersistAtmosphere: ((String, String) -> Unit)? = null,
    isLowQuality: Boolean = false,
    backLabel: String? = null,
    onBackToPicker: (() -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    val coroutineScope = rememberCoroutineScope()
    val targetKey = when (target) {
        is LaunchTarget.Workout -> "w:${target.workout.id}:${target.initialSceneId.orEmpty()}"
        is LaunchTarget.Segment -> "s:${target.sceneGroup.sceneId}:${target.initialSegmentId.orEmpty()}"
        null -> "squad_join:${normalizeSquadRoomCode(initialRoomCode)}"
    }

    val inStagingRoom = squadView.isInStagingOrLaunching

    var userEditedFtp by rememberSaveable(targetKey) { mutableStateOf(false) }
    var ftpWatts by rememberSaveable(targetKey) {
        mutableIntStateOf(LaunchPreparationMath.clampFtpWatts(defaultFtpWatts))
    }
    LaunchedEffect(defaultFtpWatts) {
        if (!userEditedFtp) {
            ftpWatts = LaunchPreparationMath.clampFtpWatts(defaultFtpWatts)
        }
    }
    var intensityPercent by rememberSaveable(targetKey) { mutableIntStateOf(100) }
    var controlMode by rememberSaveable(targetKey) { mutableStateOf("erg") }
    var viewportMode by rememberSaveable(targetKey) { mutableStateOf(RideViewportMode.THREE_D) }
    var pickingCompanionScene by rememberSaveable(targetKey) { mutableStateOf(false) }

    var companionSceneId by rememberSaveable(targetKey) {
        val initial = (target as? LaunchTarget.Workout)?.initialSceneId
            ?.let { SceneCatalogMetadata.resolveSceneId(it) }
            ?.takeIf { it != "default-loop" }
            ?: Distribution.FIRST_SCENE
        mutableStateOf<String?>(initial)
    }

    var selectedSegmentId by rememberSaveable(targetKey) {
        val segTarget = target as? LaunchTarget.Segment
        val initialSeg = segTarget?.initialSegmentId
            ?.takeIf { id -> segTarget.sceneGroup.segments.any { it.segmentId == id } }
            ?: segTarget?.sceneGroup?.defaultSegment?.segmentId
        mutableStateOf(initialSeg)
    }
    var difficultyPercent by rememberSaveable(targetKey) { mutableIntStateOf(100) }
    var warmupEnabled by rememberSaveable(targetKey) { mutableStateOf(false) }

    // Segment solo local pacers (0..5, UI-layer kinematics only)
    var localPacers by remember(targetKey) { mutableStateOf<List<LocalPacerSpec>>(emptyList()) }
    var localPacersExpanded by rememberSaveable(targetKey) { mutableStateOf(false) }

    // Collapsible 6-digit squad join section (expanded by default when target == null)
    var joinCodeExpanded by rememberSaveable(targetKey) {
        mutableStateOf(target == null || initialSquadMode || initialRoomCode.isNotBlank())
    }
    var roomCodeInput by rememberSaveable(targetKey) { mutableStateOf(normalizeSquadRoomCode(initialRoomCode)) }
    var inspectedResult by remember(targetKey) { mutableStateOf<SquadInspectResult?>(null) }
    var inspecting by remember(targetKey) { mutableStateOf(false) }
    var localSquadError by remember(targetKey) { mutableStateOf<String?>(null) }
    var squadRideKind by rememberSaveable(targetKey) {
        mutableStateOf(
            if (target is LaunchTarget.Workout) SquadRideKind.WORKOUT else SquadRideKind.SEGMENT_SIM,
        )
    }
    var squadSelectedWorkoutId by rememberSaveable(targetKey) {
        mutableStateOf((target as? LaunchTarget.Workout)?.workout?.id ?: workouts.firstOrNull()?.id)
    }
    var confirmLeaveDialogOpen by remember { mutableStateOf(false) }
    var cumulativeDownDrag by remember { mutableFloatStateOf(0f) }

    val allCatalogRoutes = remember(sceneGroups) { sceneGroups.flatMap { it.segments } }
    val selectedSquadWorkout = remember(squadSelectedWorkoutId, workouts, target) {
        workouts.firstOrNull { it.id == squadSelectedWorkoutId }
            ?: (target as? LaunchTarget.Workout)?.workout
            ?: workouts.firstOrNull()
    }
    val companionGroup = remember(companionSceneId, sceneGroups) {
        companionSceneId?.let { id -> sceneGroups.firstOrNull { it.sceneId == id } }
    }
    val activeSegmentGroup = (target as? LaunchTarget.Segment)?.sceneGroup ?: sceneGroups.firstOrNull()
    val activeSegmentRoute = remember(activeSegmentGroup, selectedSegmentId) {
        activeSegmentGroup?.segments?.firstOrNull { it.segmentId == selectedSegmentId }
            ?: activeSegmentGroup?.defaultSegment
    }
    val createRoomRoute: CatalogRoute? = when (target) {
        is LaunchTarget.Workout -> companionGroup?.defaultSegment
        is LaunchTarget.Segment -> activeSegmentRoute
        null -> activeSegmentRoute
    }
    val createRoomLabel = createRoomRoute?.title ?: DEFAULT_COMPANION_SCENE_LABEL
    val stagingRoomRoute = remember(squadView.routeId, allCatalogRoutes) {
        val rid = squadView.routeId ?: return@remember null
        if (rid == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) null
        else allCatalogRoutes.firstOrNull { it.segmentId == rid || it.id == rid || it.worldId == rid }
    }
    val stagingRoomRouteLabel = stagingRoomRoute?.title
        ?: if (squadView.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) DEFAULT_COMPANION_SCENE_LABEL
        else squadView.routeId ?: DEFAULT_COMPANION_SCENE_LABEL

    // Ephemeral scene weather selection (never persisted; auto-resets on dialog open or world/segment switch)
    val inspectedRoute = remember(inspectedResult, allCatalogRoutes) {
        val info = inspectedResult ?: return@remember null
        if (info.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) null
        else allCatalogRoutes.firstOrNull {
            it.segmentId == info.routeId || it.id == info.routeId || it.worldId == info.routeId
        }
    }
    val activeWeatherWorldId: String? = when {
        inStagingRoom -> stagingRoomRoute?.worldId ?: stagingRoomRoute?.segmentId ?: squadView.routeId
        inspectedResult != null -> inspectedRoute?.worldId ?: inspectedRoute?.segmentId ?: inspectedResult?.routeId
        target is LaunchTarget.Workout -> companionGroup?.defaultSegment?.worldId ?: companionSceneId
        target is LaunchTarget.Segment -> activeSegmentRoute?.worldId ?: activeSegmentGroup?.sceneId
        else -> null
    }
    val activeAtmosphereWorldKey: String = remember(activeWeatherWorldId) {
        SceneWeatherCatalog.canonicalWorldKey(activeWeatherWorldId) ?: activeWeatherWorldId.orEmpty()
    }
    var selectedWeatherId by remember(targetKey, activeAtmosphereWorldKey) {
        mutableStateOf(
            SceneWeatherCatalog.resolveWeatherIdForWorld(
                activeWeatherWorldId,
                if (inStagingRoom) squadView.sceneAtmosphereId else null,
                atmospherePreferences,
            ),
        )
    }
    LaunchedEffect(activeAtmosphereWorldKey, squadView.sceneAtmosphereId, atmospherePreferences) {
        selectedWeatherId = SceneWeatherCatalog.resolveWeatherIdForWorld(
            activeWeatherWorldId,
            if (inStagingRoom) squadView.sceneAtmosphereId else null,
            atmospherePreferences,
        )
    }
    val effectiveWeatherId = remember(activeWeatherWorldId, selectedWeatherId, atmospherePreferences) {
        SceneWeatherCatalog.resolveWeatherIdForWorld(
            activeWeatherWorldId,
            selectedWeatherId,
            atmospherePreferences,
        )
    }
    val handleSelectAtmosphere: (String) -> Unit = { nextId ->
        selectedWeatherId = nextId
        if (!activeWeatherWorldId.isNullOrBlank()) {
            onPersistAtmosphere?.invoke(activeWeatherWorldId, nextId)
        }
    }

    fun resolveIdentity(route: CatalogRoute?): SquadRouteIdentity {
        if (resolveRouteIdentityOverride != null) return resolveRouteIdentityOverride(route)
        return resolveRouteIdentity(route?.segmentId)
    }

    // Only push updated launch config while in staging/launching; never wipe on transition to RIDING
    LaunchedEffect(
        inStagingRoom,
        squadView.routeId,
        squadRideKind,
        stagingRoomRoute,
        selectedSquadWorkout,
        ftpWatts,
        intensityPercent,
        difficultyPercent,
        controlMode,
        viewportMode,
        effectiveWeatherId,
    ) {
        val callback = onSquadLaunchConfigChange ?: return@LaunchedEffect
        if (!inStagingRoom) return@LaunchedEffect
        val isAlpine = squadView.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
        val effectiveKind = if (isAlpine) SquadRideKind.WORKOUT else squadRideKind
        if (effectiveKind == SquadRideKind.SEGMENT_SIM && stagingRoomRoute != null) {
            callback(
                ActiveRideConfig(
                    title = stagingRoomRoute.title,
                    kind = RideLaunchKind.ROUTE_SIM,
                    worldId = stagingRoomRoute.worldId,
                    segmentId = stagingRoomRoute.segmentId,
                    route = stagingRoomRoute,
                    initialViewportMode = viewportMode,
                    ftpWatts = ftpWatts,
                    intensityPercent = 100,
                    riderWeightKg = defaultRiderWeightKg,
                    trainerDifficultyPercent = difficultyPercent,
                    warmupEnabled = false,
                    controlMode = "sim",
                    sceneWeatherId = effectiveWeatherId,
                ),
            )
        } else {
            val wk = selectedSquadWorkout
            callback(
                ActiveRideConfig(
                    title = wk?.title ?: stagingRoomRouteLabel,
                    kind = if (wk != null) RideLaunchKind.WORKOUT_ERG else RideLaunchKind.FREE_RIDE,
                    worldId = stagingRoomRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID,
                    segmentId = stagingRoomRoute?.segmentId,
                    workout = wk,
                    route = stagingRoomRoute,
                    initialViewportMode = viewportMode,
                    ftpWatts = ftpWatts,
                    intensityPercent = intensityPercent,
                    riderWeightKg = defaultRiderWeightKg,
                    trainerDifficultyPercent = 100,
                    warmupEnabled = false,
                    controlMode = controlMode,
                    sceneWeatherId = effectiveWeatherId,
                ),
            )
        }
    }

    val requestModalDismiss = {
        if (inStagingRoom) {
            confirmLeaveDialogOpen = true
        } else {
            onDismiss()
        }
    }

    fun triggerCreateRoom() {
        localSquadError = null
        if (!isOnline) {
            localSquadError = "当前处于离线状态，联网后才能创建小队房间。"
            return
        }
        if (!isAuthenticated) {
            onSquadRequestLogin()
            return
        }
        val initialKind = if (target is LaunchTarget.Workout || createRoomRoute == null) {
            SquadRideKind.WORKOUT
        } else {
            SquadRideKind.SEGMENT_SIM
        }
        squadRideKind = initialKind
        val identity = resolveIdentity(createRoomRoute)
        val readyHw = if (initialKind == SquadRideKind.SEGMENT_SIM) {
            trainerConnected && simSupported
        } else {
            trainerConnected
        }
        onCreateSquadRoom(
            SquadCreateRequest(
                routeId = identity.routeId,
                routeRevision = identity.routeRevision,
                contentHash = identity.contentHash,
                trainerReady = readyHw,
                rideKind = initialKind,
            ),
        )
    }

    fun triggerInspectRoom() {
        val code = normalizeSquadRoomCode(roomCodeInput)
        if (!isValidSquadRoomCode(code)) {
            localSquadError = "请输入 6 位数字房间口令。"
            return
        }
        val inspector = onInspectSquadRoom
        if (inspector == null) {
            localSquadError = formatSquadErrorMessage(SquadErrorCode.SQUAD_UNAVAILABLE)
            return
        }
        inspecting = true
        localSquadError = null
        coroutineScope.launch {
            val res = inspector(code)
            inspecting = false
            res.onSuccess { info ->
                inspectedResult = info
                if (info.memberCount >= info.maxMembers && !info.alreadyJoined) {
                    localSquadError = formatSquadErrorMessage(SquadErrorCode.ROOM_FULL)
                }
            }.onFailure { err ->
                inspectedResult = null
                localSquadError = when (err) {
                    is SquadProtocolError -> formatSquadErrorMessage(err.code, err.retryAfterSec)
                    else -> formatSquadErrorMessage(SquadErrorCode.CONNECTION_FAILED)
                }
            }
        }
    }

    fun triggerConfirmJoin(info: SquadInspectResult) {
        localSquadError = null
        val isAlpine = info.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
        val effectiveKind = if (isAlpine) SquadRideKind.WORKOUT else squadRideKind
        val readyHw = if (effectiveKind == SquadRideKind.SEGMENT_SIM) {
            trainerConnected && simSupported
        } else {
            trainerConnected
        }
        if (info.roomPhase == SquadRoomPhase.RIDING) {
            val matchedRoute = if (isAlpine) {
                null
            } else {
                allCatalogRoutes.firstOrNull {
                    it.segmentId == info.routeId || it.id == info.routeId || it.worldId == info.routeId
                }
            }
            val matchedWeather = SceneWeatherCatalog.resolveWeatherIdForWorld(
                matchedRoute?.worldId ?: matchedRoute?.segmentId,
                effectiveWeatherId,
            )
            val wk = selectedSquadWorkout
            val config = if (effectiveKind == SquadRideKind.SEGMENT_SIM && matchedRoute != null) {
                ActiveRideConfig(
                    title = matchedRoute.title,
                    kind = RideLaunchKind.ROUTE_SIM,
                    worldId = matchedRoute.worldId,
                    segmentId = matchedRoute.segmentId,
                    route = matchedRoute,
                    initialViewportMode = viewportMode,
                    ftpWatts = ftpWatts,
                    intensityPercent = 100,
                    riderWeightKg = defaultRiderWeightKg,
                    trainerDifficultyPercent = difficultyPercent,
                    warmupEnabled = false,
                    controlMode = "sim",
                    sceneWeatherId = matchedWeather,
                )
            } else {
                ActiveRideConfig(
                    title = wk?.title ?: (matchedRoute?.title ?: DEFAULT_COMPANION_SCENE_LABEL),
                    kind = if (wk != null) RideLaunchKind.WORKOUT_ERG else RideLaunchKind.FREE_RIDE,
                    worldId = matchedRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID,
                    segmentId = matchedRoute?.segmentId,
                    workout = wk,
                    route = matchedRoute,
                    initialViewportMode = viewportMode,
                    ftpWatts = ftpWatts,
                    intensityPercent = intensityPercent,
                    riderWeightKg = defaultRiderWeightKg,
                    trainerDifficultyPercent = 100,
                    warmupEnabled = false,
                    controlMode = controlMode,
                    sceneWeatherId = matchedWeather,
                )
            }
            if (!readyHw) {
                onOpenDevices()
                return
            }
            val joinReq = SquadJoinRequest(
                roomCode = info.roomCode,
                contentHash = info.contentHash,
                trainerReady = true,
                rideKind = effectiveKind,
            )
            onSquadLaunchConfigChange?.invoke(config)
            if (onJoinSquadRoomWithConfig != null) {
                onJoinSquadRoomWithConfig(joinReq, config)
            } else {
                onJoinSquadRoom(joinReq)
            }
        } else {
            val joinReq = SquadJoinRequest(
                roomCode = info.roomCode,
                contentHash = info.contentHash,
                trainerReady = readyHw,
                rideKind = effectiveKind,
            )
            if (onJoinSquadRoomWithConfig != null) {
                onJoinSquadRoomWithConfig(joinReq, null)
            } else {
                onJoinSquadRoom(joinReq)
            }
        }
    }

    val displayedSquadError = localSquadError ?: squadError

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 860.dp,
        widthFraction = 0.90f,
        maxHeightFraction = 0.88f,
        onBeforeDismiss = {
            if (inStagingRoom) {
                confirmLeaveDialogOpen = true
                false
            } else {
                true
            }
        },
    ) { dismissSheet ->
        val closeModal: () -> Unit = { dismissSheet() }
        when {
                        inStagingRoom -> {
                            SquadStagingView(
                                view = squadView,
                                roomRoute = stagingRoomRoute,
                                roomRouteLabel = stagingRoomRouteLabel,
                                weightKg = defaultRiderWeightKg,
                                trainerConnected = trainerConnected,
                                trainerName = trainerName,
                                hrConnected = hrConnected,
                                simSupported = simSupported,
                                rideKind = squadRideKind,
                                onRideKindChange = { squadRideKind = it },
                                difficultyPercent = difficultyPercent,
                                onDifficultyChange = {
                                    difficultyPercent = LaunchPreparationMath.clampDifficultyPercent(it)
                                },
                                workouts = workouts,
                                selectedWorkout = selectedSquadWorkout,
                                onSelectWorkout = { squadSelectedWorkoutId = it.id },
                                ftpWatts = ftpWatts,
                                intensityPercent = intensityPercent,
                                onIntensityChange = {
                                    intensityPercent = LaunchPreparationMath.clampIntensityPercent(it)
                                },
                                workoutControlMode = controlMode,
                                onWorkoutControlModeChange = { controlMode = it },
                                selectedWeatherId = effectiveWeatherId,
                                onSelectWeatherId = handleSelectAtmosphere,
                                squadError = displayedSquadError,
                                squadBusy = squadBusy,
                                onSetReady = onSquadSetReady,
                                onUpsertPacer = onSquadUpsertPacer,
                                onKick = onSquadKick,
                                onStartRide = onSquadStartRide,
                                onRequestLeave = { confirmLeaveDialogOpen = true },
                                onOpenDevices = onOpenDevices,
                            )
                        }

                        target is LaunchTarget.Workout && pickingCompanionScene -> {
                            CompanionScenePickerContent(
                                sceneGroups = sceneGroups,
                                selectedSceneId = companionSceneId,
                                onSelect = { chosen ->
                                    companionSceneId = chosen
                                    pickingCompanionScene = false
                                },
                                onBack = { pickingCompanionScene = false },
                                onClose = closeModal,
                            )
                        }

                        target is LaunchTarget.Workout -> {
                            val workout = target.workout
                            WorkoutLaunchContent(
                                workout = workout,
                                sceneGroups = sceneGroups,
                                companionSceneId = companionSceneId,
                                onSelectCompanionSceneId = { companionSceneId = it },
                                onOpenFullCompanionGrid = { pickingCompanionScene = true },
                                selectedWeatherId = effectiveWeatherId,
                                onSelectWeatherId = handleSelectAtmosphere,
                                ftpWatts = ftpWatts,
                                onFtpChange = {
                                    userEditedFtp = true
                                    ftpWatts = LaunchPreparationMath.clampFtpWatts(it)
                                },
                                intensityPercent = intensityPercent,
                                onIntensityChange = {
                                    intensityPercent = LaunchPreparationMath.clampIntensityPercent(it)
                                },
                                controlMode = controlMode,
                                onControlModeChange = { controlMode = it },
                                viewportMode = viewportMode,
                                onViewportModeChange = { viewportMode = it },
                                trainerConnected = trainerConnected,
                                trainerName = trainerName,
                                hrConnected = hrConnected,
                                isFavorite = isFavorite,
                                onToggleFavorite = onToggleFavorite?.let { cb -> { cb(workout.id) } },
                                backLabel = backLabel,
                                onBackToPicker = onBackToPicker,
                                onOpenDevices = onOpenDevices,
                                onClose = closeModal,
                                isOnline = isOnline,
                                isAuthenticated = isAuthenticated,
                                squadBusy = squadBusy,
                                displayedSquadError = displayedSquadError,
                                joinCodeExpanded = joinCodeExpanded,
                                onToggleJoinCodeExpanded = { joinCodeExpanded = !joinCodeExpanded },
                                roomCodeInput = roomCodeInput,
                                onRoomCodeChange = {
                                    roomCodeInput = normalizeSquadRoomCode(it)
                                    localSquadError = null
                                    if (inspectedResult?.roomCode != roomCodeInput) inspectedResult = null
                                },
                                inspectedResult = inspectedResult,
                                inspecting = inspecting,
                                allCatalogRoutes = allCatalogRoutes,
                                squadRideKind = squadRideKind,
                                onSquadRideKindChange = { squadRideKind = it },
                                onSquadRequestLogin = onSquadRequestLogin,
                                onInspectRoom = ::triggerInspectRoom,
                                onConfirmJoin = ::triggerConfirmJoin,
                                onCreateRoom = ::triggerCreateRoom,
                                onSoloLaunch = {
                                    val resolvedWorldId = companionGroup?.defaultSegment?.worldId
                                        ?: CycleKit3dProtocol.DEFAULT_WORLD_ID
                                    val config = ActiveRideConfig(
                                        title = workout.title,
                                        kind = RideLaunchKind.WORKOUT_ERG,
                                        worldId = resolvedWorldId,
                                        segmentId = companionGroup?.defaultSegment?.segmentId,
                                        workout = workout,
                                        route = companionGroup?.defaultSegment,
                                        initialViewportMode = viewportMode,
                                        ftpWatts = ftpWatts,
                                        intensityPercent = intensityPercent,
                                        riderWeightKg = defaultRiderWeightKg,
                                        trainerDifficultyPercent = 100,
                                        warmupEnabled = false,
                                        controlMode = controlMode,
                                        sceneWeatherId = effectiveWeatherId,
                                    )
                                    if (!trainerConnected) {
                                        onOpenDevicesForPendingLaunch(
                                            PendingLaunchRequest(
                                                kind = RideLaunchKind.WORKOUT_ERG,
                                                title = workout.title,
                                                sceneLabel = companionGroup?.fullName ?: DEFAULT_COMPANION_SCENE_LABEL,
                                                config = config,
                                            ),
                                        )
                                    } else {
                                        onStartRide(config)
                                    }
                                },
                            )
                        }

                        target is LaunchTarget.Segment -> {
                            val group = target.sceneGroup
                            val activeRoute = remember(group, selectedSegmentId) {
                                group.segments.firstOrNull { it.segmentId == selectedSegmentId } ?: group.defaultSegment
                            }
                            SegmentLaunchContent(
                                group = group,
                                activeRoute = activeRoute,
                                earned = earnedSceneIds.contains(group.sceneId),
                                riderWeightKg = defaultRiderWeightKg,
                                difficultyPercent = difficultyPercent,
                                onDifficultyChange = {
                                    difficultyPercent = LaunchPreparationMath.clampDifficultyPercent(it)
                                },
                                warmupEnabled = warmupEnabled,
                                onWarmupChange = { warmupEnabled = it },
                                viewportMode = viewportMode,
                                onViewportModeChange = { viewportMode = it },
                                localPacers = localPacers,
                                localPacersExpanded = localPacersExpanded,
                                onToggleLocalPacersExpanded = { localPacersExpanded = !localPacersExpanded },
                                onAddLocalPacer = {
                                    val next = LocalPacerDefaults.nextDefaultPacer(localPacers)
                                    if (next != null) {
                                        localPacers = localPacers + next
                                    }
                                },
                                onRemoveLocalPacer = { pacerId ->
                                    localPacers = localPacers.filterNot { it.id == pacerId }
                                },
                                onStepLocalPacerWkg = { pacerId, delta ->
                                    localPacers = localPacers.map { p ->
                                        if (p.id == pacerId) {
                                            p.copy(targetWkg = LocalPacerDefaults.clampWkg(p.targetWkg + delta))
                                        } else {
                                            p
                                        }
                                    }
                                },
                                onSelectSegment = { selectedSegmentId = it.segmentId },
                                selectedWeatherId = effectiveWeatherId,
                                onSelectWeatherId = handleSelectAtmosphere,
                                trainerConnected = trainerConnected,
                                trainerName = trainerName,
                                hrConnected = hrConnected,
                                simSupported = simSupported,
                                backLabel = backLabel,
                                onBackToPicker = onBackToPicker,
                                onOpenDevices = onOpenDevices,
                                onRoamSegment = onRoamSegment?.let { roam ->
                                    { roam(group, activeRoute.segmentId, effectiveWeatherId) }
                                },
                                onClose = closeModal,
                                isOnline = isOnline,
                                isAuthenticated = isAuthenticated,
                                squadBusy = squadBusy,
                                displayedSquadError = displayedSquadError,
                                joinCodeExpanded = joinCodeExpanded,
                                onToggleJoinCodeExpanded = { joinCodeExpanded = !joinCodeExpanded },
                                roomCodeInput = roomCodeInput,
                                onRoomCodeChange = {
                                    roomCodeInput = normalizeSquadRoomCode(it)
                                    localSquadError = null
                                    if (inspectedResult?.roomCode != roomCodeInput) inspectedResult = null
                                },
                                inspectedResult = inspectedResult,
                                inspecting = inspecting,
                                allCatalogRoutes = allCatalogRoutes,
                                squadRideKind = squadRideKind,
                                onSquadRideKindChange = { squadRideKind = it },
                                onSquadRequestLogin = onSquadRequestLogin,
                                onInspectRoom = ::triggerInspectRoom,
                                onConfirmJoin = ::triggerConfirmJoin,
                                onCreateRoom = ::triggerCreateRoom,
                                onSoloLaunch = {
                                    val config = ActiveRideConfig(
                                        title = activeRoute.title,
                                        kind = RideLaunchKind.ROUTE_SIM,
                                        worldId = activeRoute.worldId,
                                        segmentId = activeRoute.segmentId,
                                        route = activeRoute,
                                        initialViewportMode = viewportMode,
                                        ftpWatts = ftpWatts,
                                        intensityPercent = 100,
                                        riderWeightKg = defaultRiderWeightKg,
                                        trainerDifficultyPercent = difficultyPercent,
                                        warmupEnabled = warmupEnabled,
                                        controlMode = "sim",
                                        localPacers = localPacers,
                                        sceneWeatherId = effectiveWeatherId,
                                    )
                                    if (!trainerConnected || !simSupported) {
                                        onOpenDevicesForPendingLaunch(
                                            PendingLaunchRequest(
                                                kind = RideLaunchKind.ROUTE_SIM,
                                                title = activeRoute.title,
                                                sceneLabel = group.fullName,
                                                config = config,
                                            ),
                                        )
                                    } else {
                                        onStartRide(config)
                                    }
                                },
                            )
                        }

                        else -> {
                            // Standalone 6-digit Squad Room Code Join sheet (target == null)
                            StandaloneSquadJoinContent(
                                createRoomLabel = createRoomLabel,
                                isOnline = isOnline,
                                isAuthenticated = isAuthenticated,
                                squadBusy = squadBusy,
                                inspecting = inspecting,
                                roomCodeInput = roomCodeInput,
                                onRoomCodeChange = {
                                    roomCodeInput = normalizeSquadRoomCode(it)
                                    localSquadError = null
                                    if (inspectedResult?.roomCode != roomCodeInput) inspectedResult = null
                                },
                                inspectedResult = inspectedResult,
                                displayedError = displayedSquadError,
                                allCatalogRoutes = allCatalogRoutes,
                                selectedWeatherId = effectiveWeatherId,
                                onSelectWeatherId = handleSelectAtmosphere,
                                trainerConnected = trainerConnected,
                                trainerName = trainerName,
                                hrConnected = hrConnected,
                                squadRideKind = squadRideKind,
                                onSquadRideKindChange = { squadRideKind = it },
                                onSquadRequestLogin = onSquadRequestLogin,
                                onOpenDevices = onOpenDevices,
                                onCreateRoom = ::triggerCreateRoom,
                                onInspectRoom = ::triggerInspectRoom,
                                onConfirmJoin = ::triggerConfirmJoin,
                                onClose = closeModal,
                            )
                        }
                    }
    }

    if (confirmLeaveDialogOpen) {
        AlertDialog(
            onDismissRequest = { confirmLeaveDialogOpen = false },
            title = { Text("确认退出当前团骑房间？", fontWeight = FontWeight.Bold) },
            text = { Text("退出后将离开当前 6 席集结室，如需重新加入请再次输入 6 位口令。") },
            dismissButton = {
                TextButton(onClick = { confirmLeaveDialogOpen = false }) {
                    Text("留在房间")
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        confirmLeaveDialogOpen = false
                        onSquadLaunchConfigChange?.invoke(null)
                        onSquadLeaveRoom()
                        onDismiss()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                ) {
                    Text("确认退出", fontWeight = FontWeight.Bold)
                }
            },
        )
    }
}

@Composable
private fun WorkoutLaunchContent(
    workout: CatalogWorkout,
    sceneGroups: List<SceneGroup>,
    companionSceneId: String?,
    onSelectCompanionSceneId: (String?) -> Unit,
    onOpenFullCompanionGrid: () -> Unit,
    selectedWeatherId: String?,
    onSelectWeatherId: (String) -> Unit,
    ftpWatts: Int,
    onFtpChange: (Int) -> Unit,
    intensityPercent: Int,
    onIntensityChange: (Int) -> Unit,
    controlMode: String,
    onControlModeChange: (String) -> Unit,
    viewportMode: RideViewportMode,
    onViewportModeChange: (RideViewportMode) -> Unit,
    trainerConnected: Boolean,
    trainerName: String,
    hrConnected: Boolean,
    isFavorite: Boolean,
    onToggleFavorite: (() -> Unit)?,
    backLabel: String?,
    onBackToPicker: (() -> Unit)?,
    onOpenDevices: () -> Unit,
    onClose: () -> Unit,
    isOnline: Boolean,
    isAuthenticated: Boolean,
    squadBusy: Boolean,
    displayedSquadError: String?,
    joinCodeExpanded: Boolean,
    onToggleJoinCodeExpanded: () -> Unit,
    roomCodeInput: String,
    onRoomCodeChange: (String) -> Unit,
    inspectedResult: SquadInspectResult?,
    inspecting: Boolean,
    allCatalogRoutes: List<CatalogRoute>,
    squadRideKind: SquadRideKind,
    onSquadRideKindChange: (SquadRideKind) -> Unit,
    onSquadRequestLogin: () -> Unit,
    onInspectRoom: () -> Unit,
    onConfirmJoin: (SquadInspectResult) -> Unit,
    onCreateRoom: () -> Unit,
    onSoloLaunch: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val zoneSpec = CycleStopZones.zoneForId(workout.primaryZone)
    val steps = remember(workout.id) { workout.steps.map { it.toProfileStep() } }
    val scaledLoad = LaunchPreparationMath.computeScaledLoad(workout.estimatedLoadPoints, intensityPercent)
    val targetAvgWatts = remember(workout.id, ftpWatts, intensityPercent) {
        LaunchPreparationMath.computeTargetAvgWatts(workout, ftpWatts, intensityPercent)
    }
    val durationMin = (workout.durationSeconds / 60).coerceAtLeast(1)
    val selectedCompanionGroup = remember(companionSceneId, sceneGroups) {
        companionSceneId?.let { id -> sceneGroups.firstOrNull { it.sceneId == id } }
    }
    val companionLabel = selectedCompanionGroup?.fullName ?: DEFAULT_COMPANION_SCENE_LABEL
    val companionArtPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(
        worldOrSceneId = companionSceneId ?: "default-loop",
        packPreviewPath = selectedCompanionGroup?.previewAssetPath,
    )

    var sceneShelfOpen by rememberSaveable(workout.id) { mutableStateOf(false) }
    var scrubbedStepIdx by remember(workout.id) { mutableStateOf<Int?>(null) }
    var scrubFraction by remember(workout.id) { mutableStateOf<Float?>(null) }
    val totalStepSec = remember(workout.id) { workout.steps.sumOf { it.durationSeconds.coerceAtLeast(1) }.coerceAtLeast(1) }

    Column(modifier = Modifier.fillMaxWidth()) {
        // Sheet Header (clean title + badge + fav + subtle close)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (!backLabel.isNullOrBlank() && onBackToPicker != null) {
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable(onClick = onBackToPicker),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = cs.ink, size = 13.dp)
                            Text(backLabel, color = cs.ink, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                Text(
                    text = workout.title,
                    style = CycleStopTypography.cardTitle,
                    color = cs.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Surface(
                    color = cs.anchor,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = zoneSpec.code,
                        color = cs.anchorInk,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onToggleFavorite != null) {
                    Surface(
                        color = if (isFavorite) cs.warnSoft else cs.subtle,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(onClick = onToggleFavorite),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            WorkbenchIcon(
                                imageVector = if (isFavorite) WorkbenchIcons.StarFilled else WorkbenchIcons.Star,
                                contentDescription = if (isFavorite) "取消收藏" else "收藏课程",
                                tint = if (isFavorite) Color(0xFFE5B217) else cs.ink2,
                                size = 16.dp,
                            )
                        }
                    }
                }
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, cs.border),
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .clickable(onClick = onClose),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.X,
                            contentDescription = "关闭发车准备",
                            tint = cs.ink2,
                            size = 16.dp,
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = cs.divider)

        // Scrollable Body
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            // Signature Dark Charcoal Scrubbable Chart Card (.cd-chart-card)
            val scrubbedStep = scrubbedStepIdx?.let { workout.steps.getOrNull(it) }
            val hudLeftText = if (scrubbedStep != null) {
                val mins = (scrubbedStep.durationSeconds / 60).coerceAtLeast(1)
                "${scrubbedStep.name} · ${mins}分"
            } else {
                "${workout.steps.size} 段 · 滑动扫频查看目标功率与踏频"
            }
            val hudRightText = if (scrubbedStep != null) {
                val ratio = when {
                    scrubbedStep.rampStartFraction != null && scrubbedStep.rampEndFraction != null ->
                        (scrubbedStep.rampStartFraction + scrubbedStep.rampEndFraction) / 2.0
                    scrubbedStep.targetPowerFraction > 0.0 -> scrubbedStep.targetPowerFraction
                    else -> 0.0
                }
                if (ratio > 0.0) {
                    val w = (ratio * ftpWatts * (intensityPercent / 100.0)).roundToInt()
                    val cad = scrubbedStep.cadenceMinRpm?.let { " · ${it} rpm" }.orEmpty()
                    "${w} W$cad"
                } else {
                    "自由发力"
                }
            } else {
                "FTP $ftpWatts W"
            }

            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, cs.anchorLine),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = hudLeftText,
                            color = if (scrubbedStep != null) cs.anchorInk else cs.anchorMuted,
                            fontSize = 11.5.sp,
                            fontWeight = if (scrubbedStep != null) FontWeight.Bold else FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = hudRightText,
                            style = tabularStyle(
                                TextStyle(
                                    color = Color(0xFFFCD34D),
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                ),
                            ),
                        )
                    }

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(60.dp)
                            .pointerInput(workout.id) {
                                awaitEachGesture {
                                    val down = awaitFirstDown(requireUnconsumed = false)
                                    val widthPx = size.width.toFloat().coerceAtLeast(1f)
                                    fun pick(px: Float) {
                                        val frac = (px / widthPx).coerceIn(0f, 1f)
                                        scrubFraction = frac
                                        val targetSec = frac * totalStepSec
                                        var acc = 0f
                                        var hit = workout.steps.lastIndex.coerceAtLeast(0)
                                        for (i in workout.steps.indices) {
                                            acc += workout.steps[i].durationSeconds.coerceAtLeast(1)
                                            if (targetSec <= acc) {
                                                hit = i
                                                break
                                            }
                                        }
                                        scrubbedStepIdx = hit
                                    }
                                    pick(down.position.x)
                                    while (true) {
                                        val ev = awaitPointerEvent()
                                        val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                        if (!ch.pressed) break
                                        pick(ch.position.x)
                                    }
                                    scrubFraction = null
                                    scrubbedStepIdx = null
                                }
                            },
                    ) {
                        WorkoutThumbnailCanvas(
                            steps = steps,
                            progressFraction = scrubFraction,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${durationMin}分 · 负荷 $scaledLoad",
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.anchorInk,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                        )
                        Text(
                            text = "均功 $targetAvgWatts W",
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.anchorInk,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                        )
                    }
                }
            }

            // Sleek 2×2 Controls Grid matching .cd-controls-grid
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CompactControlRowCard(
                    label = "强度调节",
                    modifier = Modifier.weight(1f),
                ) {
                    CompactInlineStepper(
                        value = intensityPercent,
                        unitSuffix = "%",
                        minValue = LaunchPreparationMath.MIN_INTENSITY_PERCENT,
                        maxValue = LaunchPreparationMath.MAX_INTENSITY_PERCENT,
                        step = 5,
                        onValueChange = onIntensityChange,
                    )
                }

                CompactControlRowCard(
                    label = "基准 FTP",
                    modifier = Modifier.weight(1f),
                ) {
                    CompactInlineStepper(
                        value = ftpWatts,
                        unitSuffix = "W",
                        minValue = LaunchPreparationMath.MIN_FTP_WATTS,
                        maxValue = LaunchPreparationMath.MAX_FTP_WATTS,
                        step = 5,
                        onValueChange = onFtpChange,
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CompactControlRowCard(
                    label = "控台模式",
                    modifier = Modifier.weight(1f),
                ) {
                    SegmentedTwoChoice(
                        leftLabel = "ERG",
                        rightLabel = "FreeRide",
                        leftSelected = controlMode == "erg",
                        onSelectLeft = { onControlModeChange("erg") },
                        onSelectRight = { onControlModeChange("free_ride") },
                        compact = true,
                    )
                }

                CompactControlRowCard(
                    label = "伴骑场景",
                    modifier = Modifier.weight(1f),
                ) {
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, if (sceneShelfOpen) cs.redBorder else cs.borderStrong),
                        modifier = Modifier
                            .height(28.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable { sceneShelfOpen = !sceneShelfOpen },
                    ) {
                        Row(
                            modifier = Modifier.padding(start = 3.dp, end = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            DesignV2AssetImage(
                                assetPath = companionArtPath,
                                contentDescription = companionLabel,
                                contentScale = ContentScale.Crop,
                                maxDimensionPx = 96,
                                modifier = Modifier
                                    .size(21.dp)
                                    .clip(CircleShape),
                            )
                            Text(
                                text = companionLabel,
                                color = cs.ink,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 88.dp),
                            )
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.ChevronDown,
                                size = 11.dp,
                                tint = cs.ink2,
                            )
                        }
                    }
                }
            }

            // FreeRide info hint if selected
            if (controlMode != "erg") {
                Surface(
                    color = cs.infoSoft,
                    shape = RoundedCornerShape(9.dp),
                    border = BorderStroke(1.dp, cs.infoBorder.copy(alpha = 0.30f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "自由踩踏控阻（仅作功率区间参考，不锁骑行台阻力）",
                        color = cs.info,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                    )
                }
            }

            // In-Flow Smoothly Expandable Companion Scene Shelf (Zero Occlusion!)
            AnimatedVisibility(visible = sceneShelfOpen) {
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, cs.border),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("选择伴骑风景", color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            Text(
                                text = "全部风景 ↗",
                                color = cs.red,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                                    .clickable(onClick = onOpenFullCompanionGrid)
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                        LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            item(key = "default-loop") {
                                InlineCompanionSceneChip(
                                    title = DEFAULT_COMPANION_SCENE_LABEL,
                                    artPath = SceneVisualRegistry.resolvePackAwareSceneArtPath("default-loop"),
                                    selected = companionSceneId == null,
                                    onClick = { onSelectCompanionSceneId(null) },
                                )
                            }
                            items(sceneGroups, key = { it.sceneId }) { sc ->
                                InlineCompanionSceneChip(
                                    title = sc.fullName,
                                    artPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(sc),
                                    selected = companionSceneId == sc.sceneId,
                                    onClick = { onSelectCompanionSceneId(sc.sceneId) },
                                )
                            }
                        }

                        // In-flow 8dp below world gallery (zero occlusion of device strip / dual CTAs)
                        val companionWorldId = selectedCompanionGroup?.defaultSegment?.worldId ?: companionSceneId
                        val companionSpec = SceneWeatherCatalog.specForWorld(companionWorldId)
                        if (companionSpec != null && companionSpec.options.size >= 2) {
                            Spacer(modifier = Modifier.height(2.dp))
                            SceneAtmospherePicker(
                                spec = companionSpec,
                                selectedId = selectedWeatherId,
                                variant = SceneAtmospherePickerVariant.COMPACT,
                                showMemoryHint = true,
                                onSelect = { opt -> onSelectWeatherId(opt.id) },
                            )
                        }
                    }
                }
            }

            // Show compact atmosphere picker when shelf is collapsed for multi-atmosphere worlds
            if (!sceneShelfOpen) {
                LaunchWeatherSelectorRow(
                    worldId = selectedCompanionGroup?.defaultSegment?.worldId ?: companionSceneId,
                    selectedWeatherId = selectedWeatherId,
                    onSelectWeather = onSelectWeatherId,
                )
            }

            // Viewport + Device Connection Row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CompactControlRowCard(
                    label = "启动视图",
                    modifier = Modifier.weight(0.85f),
                ) {
                    SegmentedTwoChoice(
                        leftLabel = "3D",
                        rightLabel = "2D",
                        leftSelected = viewportMode == RideViewportMode.THREE_D,
                        onSelectLeft = { onViewportModeChange(RideViewportMode.THREE_D) },
                        onSelectRight = { onViewportModeChange(RideViewportMode.TWO_D_HUD) },
                        compact = true,
                    )
                }

                DeviceConnectionRowCard(
                    trainerConnected = trainerConnected,
                    trainerName = trainerName,
                    hrConnected = hrConnected,
                    simSupported = true,
                    requireSim = false,
                    onClick = onOpenDevices,
                    modifier = Modifier.weight(1.15f),
                )
            }

            // Expanded 6-digit Squad Room Join form stays cleanly scrollable above the fixed CTA footer
            if (joinCodeExpanded) {
                CollapsibleSquadJoinStrip(
                    expanded = true,
                    onToggleExpanded = onToggleJoinCodeExpanded,
                    showToggleHeader = false,
                    isOnline = isOnline,
                    isAuthenticated = isAuthenticated,
                    squadBusy = squadBusy,
                    inspecting = inspecting,
                    roomCodeInput = roomCodeInput,
                    onRoomCodeChange = onRoomCodeChange,
                    inspectedResult = inspectedResult,
                    displayedError = displayedSquadError,
                    allCatalogRoutes = allCatalogRoutes,
                    selectedWeatherId = selectedWeatherId,
                    onSelectWeatherId = onSelectWeatherId,
                    squadRideKind = squadRideKind,
                    onSquadRideKindChange = onSquadRideKindChange,
                    onSquadRequestLogin = onSquadRequestLogin,
                    onInspectRoom = onInspectRoom,
                    onConfirmJoin = onConfirmJoin,
                )
            }
        }

        HorizontalDivider(color = cs.divider)

        // Fixed Dual Primary CTA Footer: ▶ 单人发车 | 创建房间 + compact 6-digit code toggle link underneath
        UnifiedLaunchDualFooter(
            soloLabel = if (trainerConnected) "单人发车" else "连接骑行台并发车",
            squadBusy = squadBusy,
            joinCodeExpanded = joinCodeExpanded,
            onToggleJoinCodeExpanded = onToggleJoinCodeExpanded,
            onSoloLaunch = onSoloLaunch,
            onCreateRoom = onCreateRoom,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SegmentLaunchContent(
    group: SceneGroup,
    activeRoute: CatalogRoute,
    earned: Boolean,
    riderWeightKg: Double,
    difficultyPercent: Int,
    onDifficultyChange: (Int) -> Unit,
    warmupEnabled: Boolean,
    onWarmupChange: (Boolean) -> Unit,
    viewportMode: RideViewportMode,
    onViewportModeChange: (RideViewportMode) -> Unit,
    localPacers: List<LocalPacerSpec>,
    localPacersExpanded: Boolean,
    onToggleLocalPacersExpanded: () -> Unit,
    onAddLocalPacer: () -> Unit,
    onRemoveLocalPacer: (String) -> Unit,
    onStepLocalPacerWkg: (String, Double) -> Unit,
    onSelectSegment: (CatalogRoute) -> Unit,
    selectedWeatherId: String?,
    onSelectWeatherId: (String) -> Unit,
    trainerConnected: Boolean,
    trainerName: String,
    hrConnected: Boolean,
    simSupported: Boolean,
    backLabel: String?,
    onBackToPicker: (() -> Unit)?,
    onOpenDevices: () -> Unit,
    onRoamSegment: (() -> Unit)? = null,
    onClose: () -> Unit,
    isOnline: Boolean,
    isAuthenticated: Boolean,
    squadBusy: Boolean,
    displayedSquadError: String?,
    joinCodeExpanded: Boolean,
    onToggleJoinCodeExpanded: () -> Unit,
    roomCodeInput: String,
    onRoomCodeChange: (String) -> Unit,
    inspectedResult: SquadInspectResult?,
    inspecting: Boolean,
    allCatalogRoutes: List<CatalogRoute>,
    squadRideKind: SquadRideKind,
    onSquadRideKindChange: (SquadRideKind) -> Unit,
    onSquadRequestLogin: () -> Unit,
    onInspectRoom: () -> Unit,
    onConfirmJoin: (SquadInspectResult) -> Unit,
    onCreateRoom: () -> Unit,
    onSoloLaunch: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val distKm = String.format(Locale.US, "%.1f", activeRoute.distanceMeters / 1000.0)
    val ascentM = activeRoute.elevationGainMeters.roundToInt()
    val avgGrade = String.format(Locale.US, "%.1f", activeRoute.avgGradePct)
    val maxGrade = String.format(Locale.US, "%.1f", activeRoute.maxGradePct)
    val estLoad = estimateSegmentLoad(activeRoute.distanceMeters, activeRoute.elevationGainMeters)
    var scrubSample by remember(activeRoute.segmentId) { mutableStateOf<SceneScrubSample?>(null) }

    Column(modifier = Modifier.fillMaxWidth()) {
        // Header matching 04-tablet-960x640-segments-l2-and-launch.png (`精选短坡  [4 级坡]      [✕]`)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (!backLabel.isNullOrBlank() && onBackToPicker != null) {
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable(onClick = onBackToPicker),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = cs.ink, size = 13.dp)
                            Text(backLabel, color = cs.ink, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                Text(
                    text = group.fullName,
                    style = CycleStopTypography.cardTitle,
                    color = cs.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Surface(
                    color = cs.anchor,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = activeRoute.climbCategoryLabel,
                        color = cs.anchorInk,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
                if (earned) {
                    Surface(
                        color = cs.okSoft,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                    ) {
                        Text(
                            text = "✦ 已完赛",
                            color = cs.ok,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                }
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onRoamSegment != null) {
                    Surface(
                        color = cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, cs.borderStrong),
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable(onClick = onRoamSegment),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Sparkles, tint = cs.ink, size = 13.dp)
                            Text(
                                text = "3D 漫游",
                                color = cs.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                }
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, cs.border),
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .clickable(onClick = onClose),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        WorkbenchIcon(
                            imageVector = WorkbenchIcons.X,
                            contentDescription = "关闭发车准备",
                            tint = cs.ink2,
                            size = 16.dp,
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = cs.divider)

        // Scrollable Body
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            // Warm Subtle Segment Hero Card (.seg-launch-hero)
            Surface(
                color = cs.subtle,
                shape = RoundedCornerShape(13.dp),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    DesignV2AssetImage(
                        assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                        contentDescription = group.fullName,
                        contentScale = ContentScale.Crop,
                        maxDimensionPx = 256,
                        isLocalFile = group.previewIsLocalFile,
                        modifier = Modifier
                            .size(width = 78.dp, height = 54.dp)
                            .clip(RoundedCornerShape(10.dp)),
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Text(
                            text = activeRoute.title,
                            color = cs.ink,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "$distKm km · 爬升 +${ascentM} m · 均坡 $avgGrade%${if (warmupEnabled) " · 含热身" else ""}",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Surface(
                        color = cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, cs.borderStrong),
                    ) {
                        Text(
                            text = "沿坡控阻",
                            color = cs.ink,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
            }

            // Signature Dark Charcoal Scrubbable Elevation Card (.cd-chart-card)
            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, cs.anchorLine),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    val sample = scrubSample
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (sample != null) {
                                String.format(Locale.US, "%.1f km · 海拔 %d m", sample.distanceKm, sample.elevationMeters.roundToInt())
                            } else {
                                "滑动扫频查看逐公里海拔与坡度"
                            },
                            color = if (sample != null) cs.anchorInk else cs.anchorMuted,
                            fontSize = 11.5.sp,
                            fontWeight = if (sample != null) FontWeight.Bold else FontWeight.SemiBold,
                        )
                        Text(
                            text = if (sample != null) {
                                String.format(Locale.US, "瞬时坡度 %.1f%%", sample.gradePercent)
                            } else {
                                "最大坡度 $maxGrade%"
                            },
                            style = tabularStyle(
                                TextStyle(
                                    color = Color(0xFFFCD34D),
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                ),
                            ),
                        )
                    }

                    SegmentLaunchProfileCanvas(
                        route = activeRoute,
                        height = 84.dp,
                        onScrubSampleChanged = { scrubSample = it },
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "$distKm km · +${ascentM} m",
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.anchorInk,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                        )
                        Text(
                            text = "预计 负荷 $estLoad",
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.anchorInk,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                        )
                    }
                }
            }

            // Sub-route selector chips
            if (group.segments.size > 1) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    group.segments.forEach { seg ->
                        val selected = seg.segmentId == activeRoute.segmentId
                        val segKm = String.format(Locale.US, "%.1f", seg.distanceMeters / 1000.0)
                        Surface(
                            color = if (selected) cs.anchor else cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                            border = BorderStroke(1.dp, if (selected) cs.anchor else cs.border),
                            modifier = Modifier
                                .heightIn(min = 36.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.pill))
                                .clickable { onSelectSegment(seg) },
                        ) {
                            Box(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "${seg.title} · $segKm km",
                                    color = if (selected) cs.anchorInk else cs.ink,
                                    fontSize = 11.5.sp,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                )
                            }
                        }
                    }
                }
            }

            // Sleek Controls Row: Difficulty + Warmup Switch + Viewport
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CompactControlRowCard(
                    label = "坡度难度",
                    modifier = Modifier.weight(1f),
                ) {
                    CompactInlineStepper(
                        value = difficultyPercent,
                        unitSuffix = "%",
                        minValue = LaunchPreparationMath.MIN_DIFFICULTY_PERCENT,
                        maxValue = LaunchPreparationMath.MAX_DIFFICULTY_PERCENT,
                        step = 5,
                        onValueChange = onDifficultyChange,
                    )
                }

                CompactControlRowCard(
                    label = "赛段前热身",
                    modifier = Modifier.weight(0.95f),
                ) {
                    Switch(
                        checked = warmupEnabled,
                        onCheckedChange = onWarmupChange,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color.White,
                            checkedTrackColor = cs.red,
                        ),
                    )
                }

                CompactControlRowCard(
                    label = "视图",
                    modifier = Modifier.weight(0.75f),
                ) {
                    SegmentedTwoChoice(
                        leftLabel = "3D",
                        rightLabel = "2D",
                        leftSelected = viewportMode == RideViewportMode.THREE_D,
                        onSelectLeft = { onViewportModeChange(RideViewportMode.THREE_D) },
                        onSelectRight = { onViewportModeChange(RideViewportMode.TWO_D_HUD) },
                        compact = true,
                    )
                }
            }

            // World-driven weather selector (automatically hidden for single-weather worlds)
            LaunchWeatherSelectorRow(
                worldId = activeRoute.worldId,
                selectedWeatherId = selectedWeatherId,
                onSelectWeather = onSelectWeatherId,
            )

            // Collapsible Single-Row Local Pacers (0..5) for Solo SIM Segment
            Surface(
                color = cs.bg,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                            .clickable(onClick = onToggleLocalPacersExpanded)
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "本地配速兔子 (${localPacers.size}/${LocalPacerDefaults.MAX_LOCAL_PACERS})",
                                color = cs.ink,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = if (localPacers.isEmpty()) "单人离线陪骑" else "3D 与海拔图同步领骑",
                                color = cs.ink3,
                                fontSize = 11.sp,
                            )
                        }
                        Text(
                            text = if (localPacersExpanded) "收起 ▴" else "展开 ▾",
                            color = cs.ink2,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    AnimatedVisibility(visible = localPacersExpanded) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            localPacers.forEach { pacer ->
                                val pColor = parseHexColorOrDefault(pacer.colorHex, cs.info)
                                val estWatts = (pacer.targetWkg * riderWeightKg.coerceIn(35.0, 150.0)).roundToInt()
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                                        .background(cs.card)
                                        .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.sm))
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(10.dp)
                                                .background(pColor, CircleShape),
                                        )
                                        Text(
                                            text = pacer.label,
                                            color = cs.ink,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                        Text(
                                            text = "约 ${estWatts}W",
                                            style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 11.sp)),
                                        )
                                    }

                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        SmallStepChip(
                                            label = "−",
                                            enabled = pacer.targetWkg > LocalPacerDefaults.MIN_WKG + 0.01,
                                            onClick = { onStepLocalPacerWkg(pacer.id, -LocalPacerDefaults.DEFAULT_STEP_WKG) },
                                        )
                                        Text(
                                            text = String.format(Locale.US, "%.1f W/kg", pacer.targetWkg),
                                            style = tabularStyle(
                                                TextStyle(color = cs.ink, fontSize = 12.5.sp, fontWeight = FontWeight.ExtraBold),
                                            ),
                                            modifier = Modifier.widthIn(min = 66.dp),
                                            textAlign = TextAlign.Center,
                                        )
                                        SmallStepChip(
                                            label = "+",
                                            enabled = pacer.targetWkg < LocalPacerDefaults.MAX_WKG - 0.01,
                                            onClick = { onStepLocalPacerWkg(pacer.id, LocalPacerDefaults.DEFAULT_STEP_WKG) },
                                        )
                                        SmallStepChip(
                                            label = "移除",
                                            enabled = true,
                                            danger = true,
                                            onClick = { onRemoveLocalPacer(pacer.id) },
                                        )
                                    }
                                }
                            }

                            OutlinedButton(
                                onClick = onAddLocalPacer,
                                enabled = localPacers.size < LocalPacerDefaults.MAX_LOCAL_PACERS,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                modifier = Modifier.heightIn(min = 38.dp),
                            ) {
                                Text(
                                    text = if (localPacers.size >= LocalPacerDefaults.MAX_LOCAL_PACERS) {
                                        "已达上限（5/5）"
                                    } else {
                                        "+ 添加本地配速兔子（1.5–6.0 W/kg）"
                                    },
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                }
            }

            // Clean Device Connection Row matching 04-tablet-960x640-segments-l2-and-launch.png
            DeviceConnectionRowCard(
                trainerConnected = trainerConnected,
                trainerName = trainerName,
                hrConnected = hrConnected,
                simSupported = simSupported,
                requireSim = true,
                onClick = onOpenDevices,
                modifier = Modifier.fillMaxWidth(),
            )

            // Expanded 6-digit Squad Room Join form stays cleanly scrollable above the fixed CTA footer
            if (joinCodeExpanded) {
                CollapsibleSquadJoinStrip(
                    expanded = true,
                    onToggleExpanded = onToggleJoinCodeExpanded,
                    showToggleHeader = false,
                    isOnline = isOnline,
                    isAuthenticated = isAuthenticated,
                    squadBusy = squadBusy,
                    inspecting = inspecting,
                    roomCodeInput = roomCodeInput,
                    onRoomCodeChange = onRoomCodeChange,
                    inspectedResult = inspectedResult,
                    displayedError = displayedSquadError,
                    allCatalogRoutes = allCatalogRoutes,
                    selectedWeatherId = selectedWeatherId,
                    onSelectWeatherId = onSelectWeatherId,
                    squadRideKind = squadRideKind,
                    onSquadRideKindChange = onSquadRideKindChange,
                    onSquadRequestLogin = onSquadRequestLogin,
                    onInspectRoom = onInspectRoom,
                    onConfirmJoin = onConfirmJoin,
                )
            }
        }

        HorizontalDivider(color = cs.divider)

        // Fixed Dual Primary CTA Footer: ▶ 单人发车 | 创建房间 + compact 6-digit code toggle link underneath
        UnifiedLaunchDualFooter(
            soloLabel = when {
                !trainerConnected -> "连接骑行台并发车"
                !simSupported -> "检查 SIM 变坡设备"
                else -> "单人发车"
            },
            squadBusy = squadBusy,
            joinCodeExpanded = joinCodeExpanded,
            onToggleJoinCodeExpanded = onToggleJoinCodeExpanded,
            onSoloLaunch = onSoloLaunch,
            onCreateRoom = onCreateRoom,
        )
    }
}

@Composable
private fun StandaloneSquadJoinContent(
    createRoomLabel: String,
    isOnline: Boolean,
    isAuthenticated: Boolean,
    squadBusy: Boolean,
    inspecting: Boolean,
    roomCodeInput: String,
    onRoomCodeChange: (String) -> Unit,
    inspectedResult: SquadInspectResult?,
    displayedError: String?,
    allCatalogRoutes: List<CatalogRoute>,
    selectedWeatherId: String? = null,
    onSelectWeatherId: ((String) -> Unit)? = null,
    trainerConnected: Boolean,
    trainerName: String,
    hrConnected: Boolean,
    squadRideKind: SquadRideKind,
    onSquadRideKindChange: (SquadRideKind) -> Unit,
    onSquadRequestLogin: () -> Unit,
    onOpenDevices: () -> Unit,
    onCreateRoom: () -> Unit,
    onInspectRoom: () -> Unit,
    onConfirmJoin: (SquadInspectResult) -> Unit,
    onClose: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("6 位口令加入团骑房间", style = CycleStopTypography.cardTitle, color = cs.ink)
                Text("默认创建路线：$createRoomLabel", color = cs.ink3, fontSize = 11.5.sp)
            }
            IconButton(onClick = onClose, modifier = Modifier.size(44.dp)) {
                WorkbenchIcon(WorkbenchIcons.X, contentDescription = "关闭", tint = cs.ink2, size = 18.dp)
            }
        }
        HorizontalDivider(color = cs.divider)

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CollapsibleSquadJoinStrip(
                expanded = true,
                onToggleExpanded = {},
                showToggleHeader = false,
                isOnline = isOnline,
                isAuthenticated = isAuthenticated,
                squadBusy = squadBusy,
                inspecting = inspecting,
                roomCodeInput = roomCodeInput,
                onRoomCodeChange = onRoomCodeChange,
                inspectedResult = inspectedResult,
                displayedError = displayedError,
                allCatalogRoutes = allCatalogRoutes,
                selectedWeatherId = selectedWeatherId,
                onSelectWeatherId = onSelectWeatherId,
                squadRideKind = squadRideKind,
                onSquadRideKindChange = onSquadRideKindChange,
                onSquadRequestLogin = onSquadRequestLogin,
                onInspectRoom = onInspectRoom,
                onConfirmJoin = onConfirmJoin,
            )

            HardwareGateStrip(
                ready = trainerConnected,
                message = if (trainerConnected) {
                    "骑行台已就绪 · $trainerName${if (hrConnected) " · 心率已连" else ""}"
                } else {
                    "智能骑行台未连接（可先建房或进房，发车前连接即可）"
                },
                onClick = onOpenDevices,
            )
        }

        HorizontalDivider(color = cs.divider)

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            OutlinedButton(
                onClick = onCreateRoom,
                enabled = !squadBusy && !inspecting,
                shape = RoundedCornerShape(CycleStopRadii.md),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp),
            ) {
                Text(
                    text = if (squadBusy) "正在创建集结室…" else "改为创建新房间（$createRoomLabel）",
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun UnifiedLaunchDualFooter(
    soloLabel: String,
    squadBusy: Boolean,
    joinCodeExpanded: Boolean,
    onToggleJoinCodeExpanded: () -> Unit,
    onSoloLaunch: () -> Unit,
    onCreateRoom: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = onSoloLaunch,
                colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .weight(1.45f)
                    .heightIn(min = 46.dp),
            ) {
                WorkbenchIcon(WorkbenchIcons.Play, tint = cs.redInk, size = 14.dp)
                Spacer(modifier = Modifier.width(6.dp))
                Text(text = soloLabel, fontSize = 14.5.sp, fontWeight = FontWeight.Bold)
            }

            Button(
                onClick = onCreateRoom,
                enabled = !squadBusy,
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (cs.isDark) Color.White.copy(alpha = 0.10f) else cs.anchor,
                    contentColor = if (cs.isDark) cs.ink else cs.anchorInk,
                ),
                border = BorderStroke(1.dp, if (cs.isDark) Color.White.copy(alpha = 0.22f) else cs.anchor),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 46.dp),
            ) {
                Text(
                    text = if (squadBusy) "建房中…" else "创建房间",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .clickable(onClick = onToggleJoinCodeExpanded)
                .padding(vertical = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = if (joinCodeExpanded) "收起 6 位房间口令输入 ▴" else "已有朋友房间口令？输入 6 位口令加入 ▾",
                color = cs.ink2,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun CollapsibleSquadJoinStrip(
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    isOnline: Boolean,
    isAuthenticated: Boolean,
    squadBusy: Boolean,
    inspecting: Boolean,
    roomCodeInput: String,
    onRoomCodeChange: (String) -> Unit,
    inspectedResult: SquadInspectResult?,
    displayedError: String?,
    allCatalogRoutes: List<CatalogRoute>,
    selectedWeatherId: String? = null,
    onSelectWeatherId: ((String) -> Unit)? = null,
    squadRideKind: SquadRideKind,
    onSquadRideKindChange: (SquadRideKind) -> Unit,
    onSquadRequestLogin: () -> Unit,
    onInspectRoom: () -> Unit,
    onConfirmJoin: (SquadInspectResult) -> Unit,
    showToggleHeader: Boolean = true,
) {
    val cs = CycleStopTheme.colors
    val normalizedCode = normalizeSquadRoomCode(roomCodeInput)
    val canVerify = LaunchPreparationMath.isJoinCodeActionEnabled(
        rawCode = normalizedCode,
        isOnline = isOnline,
        isAuthenticated = isAuthenticated,
        busy = squadBusy || inspecting,
    )

    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, cs.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            if (showToggleHeader) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 42.dp)
                        .clickable(onClick = onToggleExpanded)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "已有朋友房间口令？输入 6 位口令加入",
                        color = cs.ink2,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = if (expanded) "收起 ▴" else "展开 ▾",
                        color = cs.ink2,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }

            AnimatedVisibility(visible = expanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(
                            start = 12.dp,
                            end = 12.dp,
                            top = if (showToggleHeader) 2.dp else 10.dp,
                            bottom = 12.dp,
                        ),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (!isOnline) {
                        Text(
                            text = "当前离线，联网后可使用 6 位口令加入或创建房间。",
                            color = cs.warn,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    } else if (!isAuthenticated) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "请先登录 CycleStop 账号后再加入多人小队。",
                                color = cs.info,
                                fontSize = 11.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = onSquadRequestLogin) {
                                Text("前往登录", color = cs.red, fontWeight = FontWeight.Bold)
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = normalizedCode,
                            onValueChange = onRoomCodeChange,
                            singleLine = true,
                            enabled = isOnline && isAuthenticated && !squadBusy && !inspecting,
                            placeholder = { Text("输入 6 位数字口令", color = cs.ink4, fontSize = 13.sp) },
                            textStyle = tabularStyle(
                                TextStyle(
                                    color = cs.ink,
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Black,
                                    letterSpacing = 2.sp,
                                ),
                            ),
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Number,
                                imeAction = ImeAction.Done,
                            ),
                            keyboardActions = KeyboardActions(
                                onDone = { if (canVerify) onInspectRoom() },
                            ),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = cs.red,
                                unfocusedBorderColor = cs.borderStrong,
                                focusedContainerColor = cs.inputBg,
                                unfocusedContainerColor = cs.inputBg,
                            ),
                            modifier = Modifier.weight(1f),
                        )

                        Button(
                            onClick = onInspectRoom,
                            enabled = canVerify,
                            colors = ButtonDefaults.buttonColors(containerColor = cs.anchor, contentColor = cs.anchorInk),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(
                                text = if (inspecting) "核验中…" else "核验进房",
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }

                    if (normalizedCode.isNotEmpty() && !isValidSquadRoomCode(normalizedCode)) {
                        Text(
                            text = "已输入 ${normalizedCode.length}/6 位（${formatSquadRoomCode(normalizedCode)}）",
                            style = tabularStyle(TextStyle(color = cs.ink3, fontSize = 11.sp)),
                        )
                    }

                    if (inspectedResult != null) {
                        val routeTitle = if (inspectedResult.routeId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) {
                            DEFAULT_COMPANION_SCENE_LABEL
                        } else {
                            allCatalogRoutes.firstOrNull {
                                it.segmentId == inspectedResult.routeId ||
                                    it.id == inspectedResult.routeId ||
                                    it.worldId == inspectedResult.routeId
                            }?.title ?: inspectedResult.routeId
                        }
                        val isLateJoin = inspectedResult.roomPhase == SquadRoomPhase.RIDING
                        val isFull = inspectedResult.memberCount >= inspectedResult.maxMembers && !inspectedResult.alreadyJoined

                        Surface(
                            color = cs.card,
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            border = BorderStroke(1.dp, if (isLateJoin) cs.infoBorder else cs.ok.copy(alpha = 0.5f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "房主：${inspectedResult.hostDisplayName} · $routeTitle",
                                        color = cs.ink,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = "${inspectedResult.memberCount}/${inspectedResult.maxMembers} 人",
                                        style = tabularStyle(
                                            TextStyle(
                                                color = if (isLateJoin) cs.info else cs.ok,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                            ),
                                        ),
                                    )
                                }
                                if (isLateJoin && inspectedResult.routeId != ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId) {
                                    SegmentedTwoChoice(
                                        leftLabel = "SIM 赛段",
                                        rightLabel = "训练课",
                                        leftSelected = squadRideKind == SquadRideKind.SEGMENT_SIM,
                                        onSelectLeft = { onSquadRideKindChange(SquadRideKind.SEGMENT_SIM) },
                                        onSelectRight = { onSquadRideKindChange(SquadRideKind.WORKOUT) },
                                    )
                                }
                                if (isLateJoin && onSelectWeatherId != null) {
                                    val lateJoinWorldId = allCatalogRoutes.firstOrNull {
                                        it.segmentId == inspectedResult.routeId ||
                                            it.id == inspectedResult.routeId ||
                                            it.worldId == inspectedResult.routeId
                                    }?.let { it.worldId.ifBlank { it.segmentId } } ?: inspectedResult.routeId
                                    LaunchWeatherSelectorRow(
                                        worldId = lateJoinWorldId,
                                        selectedWeatherId = selectedWeatherId,
                                        onSelectWeather = onSelectWeatherId,
                                    )
                                }
                                Button(
                                    onClick = { onConfirmJoin(inspectedResult) },
                                    enabled = isOnline && isAuthenticated && !squadBusy && !isFull,
                                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 42.dp),
                                ) {
                                    Text(
                                        text = when {
                                            isFull -> "房间已满"
                                            squadBusy -> "正在加入…"
                                            isLateJoin -> "中途加入赛道并开始"
                                            else -> "确认加入集结室"
                                        },
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                        }
                    }

                    if (!displayedError.isNullOrBlank()) {
                        Text(
                            text = displayedError,
                            color = cs.red,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun InlineCompanionSceneChip(
    title: String,
    artPath: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.sm),
        border = BorderStroke(if (selected) 2.dp else 1.dp, if (selected) cs.red else cs.border),
        modifier = Modifier
            .width(108.dp)
            .clip(RoundedCornerShape(CycleStopRadii.sm))
            .clickable(onClick = onClick),
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(46.dp),
            ) {
                DesignV2AssetImage(
                    assetPath = artPath,
                    contentDescription = title,
                    contentScale = ContentScale.Crop,
                    maxDimensionPx = 256,
                    modifier = Modifier.fillMaxSize(),
                )
                if (selected) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(4.dp)
                            .size(16.dp)
                            .background(cs.red, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        WorkbenchIcon(WorkbenchIcons.Check, tint = Color.White, size = 10.dp)
                    }
                }
            }
            Text(
                text = title,
                color = if (selected) cs.ink else cs.ink2,
                fontSize = 10.5.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun EditableNumberStepper(
    value: Int,
    unitSuffix: String,
    minValue: Int,
    maxValue: Int,
    step: Int,
    onValueChange: (Int) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val focusManager = LocalFocusManager.current
    var textValue by remember(value) { mutableStateOf(value.toString()) }

    fun commitText() {
        val parsed = textValue.trim().toIntOrNull()
        val resolved = (parsed ?: value).coerceIn(minValue, maxValue)
        textValue = resolved.toString()
        if (resolved != value) {
            onValueChange(resolved)
        }
    }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.sm),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .clickable(enabled = value > minValue) {
                    val next = (value - step).coerceIn(minValue, maxValue)
                    textValue = next.toString()
                    onValueChange(next)
                },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    text = "−",
                    color = if (value > minValue) cs.ink else cs.ink4,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        Surface(
            color = cs.inputBg,
            shape = RoundedCornerShape(CycleStopRadii.sm),
            border = BorderStroke(1.dp, cs.borderStrong),
            modifier = Modifier
                .weight(1f)
                .height(40.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                BasicTextField(
                    value = textValue,
                    onValueChange = { raw ->
                        val digits = raw.filter { it.isDigit() }.take(3)
                        textValue = digits
                        digits.toIntOrNull()?.let { n ->
                            if (n in minValue..maxValue) {
                                onValueChange(n)
                            }
                        }
                    },
                    singleLine = true,
                    textStyle = tabularStyle(
                        TextStyle(
                            color = cs.ink,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.ExtraBold,
                            textAlign = TextAlign.Center,
                        ),
                    ),
                    cursorBrush = SolidColor(cs.red),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Number,
                        imeAction = ImeAction.Done,
                    ),
                    keyboardActions = KeyboardActions(
                        onDone = {
                            commitText()
                            focusManager.clearFocus()
                        },
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .onFocusChanged { state ->
                            if (!state.isFocused) commitText()
                        },
                )
                Text(
                    text = unitSuffix,
                    color = cs.ink3,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.sm),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .clickable(enabled = value < maxValue) {
                    val next = (value + step).coerceIn(minValue, maxValue)
                    textValue = next.toString()
                    onValueChange(next)
                },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    text = "+",
                    color = if (value < maxValue) cs.ink else cs.ink4,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun SmallStepChip(
    label: String,
    enabled: Boolean,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = if (danger) cs.redSoft else cs.subtle,
        shape = RoundedCornerShape(CycleStopRadii.xs),
        border = BorderStroke(1.dp, if (danger) cs.redBorder else cs.border),
        modifier = Modifier
            .heightIn(min = 32.dp)
            .widthIn(min = 32.dp)
            .clip(RoundedCornerShape(CycleStopRadii.xs))
            .clickable(enabled = enabled, onClick = onClick),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                color = when {
                    danger -> cs.red
                    enabled -> cs.ink
                    else -> cs.ink4
                },
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
            )
        }
    }
}

@Composable
private fun CompanionScenePickerContent(
    sceneGroups: List<SceneGroup>,
    selectedSceneId: String?,
    onSelect: (String?) -> Unit,
    onBack: () -> Unit,
    onClose: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                color = cs.subtle,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier
                    .heightIn(min = 40.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                    .clickable(onClick = onBack),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = cs.ink, size = 14.dp)
                    Text("返回课程设置", color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Text("选择伴骑风景", style = CycleStopTypography.cardTitle, color = cs.ink)
            IconButton(onClick = onClose, modifier = Modifier.size(44.dp)) {
                WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink2, size = 18.dp)
            }
        }
        HorizontalDivider(color = cs.divider)

        Text(
            text = "结构化课程中，伴骑风景仅用于 3D 视觉沉浸，不影响 ERG / FreeRide 目标功率控制。",
            color = cs.ink2,
            fontSize = 12.sp,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        )

        LazyVerticalGrid(
            columns = GridCells.Fixed(3),
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            item(key = "default-loop") {
                CompanionSceneTile(
                    title = DEFAULT_COMPANION_SCENE_LABEL,
                    subtitle = "默认湖山环线",
                    artPath = SceneVisualRegistry.resolvePackAwareSceneArtPath("default-loop"),
                    selected = selectedSceneId == null,
                    onClick = { onSelect(null) },
                )
            }
            items(sceneGroups, key = { it.sceneId }) { sc ->
                CompanionSceneTile(
                    title = sc.fullName,
                    subtitle = sc.biome,
                    artPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(sc),
                    selected = selectedSceneId == sc.sceneId,
                    onClick = { onSelect(sc.sceneId) },
                )
            }
        }
    }
}

@Composable
private fun CompanionSceneTile(
    title: String,
    subtitle: String,
    artPath: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(if (selected) 2.dp else 1.dp, if (selected) cs.red else cs.border),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(CycleStopRadii.md))
            .clickable(onClick = onClick),
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(74.dp),
            ) {
                DesignV2AssetImage(
                    assetPath = artPath,
                    contentDescription = title,
                    contentScale = ContentScale.Crop,
                    maxDimensionPx = 384,
                    modifier = Modifier.fillMaxSize(),
                )
                if (selected) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .size(22.dp)
                            .background(cs.red, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        WorkbenchIcon(WorkbenchIcons.Check, tint = Color.White, size = 12.dp)
                    }
                }
            }
            Column(modifier = Modifier.padding(8.dp)) {
                Text(
                    text = title,
                    color = cs.ink,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    color = cs.ink3,
                    fontSize = 10.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun LaunchWeatherSelectorRow(
    worldId: String?,
    selectedWeatherId: String?,
    onSelectWeather: (String) -> Unit,
    isLowQuality: Boolean = false,
) {
    val spec = SceneWeatherCatalog.specForWorld(worldId) ?: return
    if (spec.options.size < 2) return
    val effectiveId = SceneWeatherCatalog.resolveWeatherIdForWorld(worldId, selectedWeatherId)
        ?: spec.defaultOptionId
    val cs = CycleStopTheme.colors

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(11.dp),
        border = BorderStroke(1.dp, cs.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.padding(horizontal = 11.dp, vertical = 8.dp)) {
            SceneAtmospherePicker(
                spec = spec,
                selectedId = effectiveId,
                variant = SceneAtmospherePickerVariant.COMPACT,
                isLowQuality = isLowQuality,
                showMemoryHint = true,
                onSelect = { opt -> onSelectWeather(opt.id) },
            )
        }
    }
}

@Composable
private fun CompactControlRowCard(
    label: String,
    modifier: Modifier = Modifier,
    trailing: @Composable () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(11.dp),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier.heightIn(min = 42.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 11.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                color = cs.ink,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
            Spacer(modifier = Modifier.width(6.dp))
            trailing()
        }
    }
}

@Composable
private fun CompactInlineStepper(
    value: Int,
    unitSuffix: String,
    minValue: Int,
    maxValue: Int,
    step: Int,
    onValueChange: (Int) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val focusManager = LocalFocusManager.current
    var textValue by remember(value) { mutableStateOf(value.toString()) }

    fun commitText() {
        val parsed = textValue.trim().toIntOrNull()
        val resolved = (parsed ?: value).coerceIn(minValue, maxValue)
        textValue = resolved.toString()
        if (resolved != value) onValueChange(resolved)
    }

    Surface(
        color = cs.subtle,
        shape = RoundedCornerShape(9.dp),
        border = BorderStroke(1.dp, cs.border),
    ) {
        Row(
            modifier = Modifier.padding(2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(7.dp),
                modifier = Modifier
                    .size(26.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .clickable(enabled = value > minValue) {
                        val next = (value - step).coerceIn(minValue, maxValue)
                        textValue = next.toString()
                        onValueChange(next)
                    },
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(
                        text = "−",
                        color = if (value > minValue) cs.ink else cs.ink4,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
            Row(
                modifier = Modifier.padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicTextField(
                    value = textValue,
                    onValueChange = { raw ->
                        val digits = raw.filter { it.isDigit() }.take(3)
                        textValue = digits
                        digits.toIntOrNull()?.let { n ->
                            if (n in minValue..maxValue) onValueChange(n)
                        }
                    },
                    singleLine = true,
                    textStyle = tabularStyle(
                        TextStyle(
                            color = cs.ink,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            textAlign = TextAlign.End,
                        ),
                    ),
                    cursorBrush = SolidColor(cs.red),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Number,
                        imeAction = ImeAction.Done,
                    ),
                    keyboardActions = KeyboardActions(
                        onDone = {
                            commitText()
                            focusManager.clearFocus()
                        },
                    ),
                    modifier = Modifier
                        .width(34.dp)
                        .onFocusChanged { st -> if (!st.isFocused) commitText() },
                )
                Spacer(modifier = Modifier.width(2.dp))
                Text(
                    text = unitSuffix,
                    color = cs.ink3,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(7.dp),
                modifier = Modifier
                    .size(26.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .clickable(enabled = value < maxValue) {
                        val next = (value + step).coerceIn(minValue, maxValue)
                        textValue = next.toString()
                        onValueChange(next)
                    },
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(
                        text = "+",
                        color = if (value < maxValue) cs.ink else cs.ink4,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    }
}

@Composable
private fun DeviceConnectionRowCard(
    trainerConnected: Boolean,
    trainerName: String,
    hrConnected: Boolean,
    simSupported: Boolean,
    requireSim: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val trainerOk = if (requireSim) trainerConnected && simSupported else trainerConnected
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(11.dp),
        border = BorderStroke(1.dp, if (trainerOk) cs.border else cs.warnDot.copy(alpha = 0.50f)),
        modifier = modifier
            .heightIn(min = 42.dp)
            .clip(RoundedCornerShape(11.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 11.dp, vertical = 7.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "设备连接",
                color = cs.ink,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box {
                        WorkbenchIcon(WorkbenchIcons.Bike, size = 15.dp, tint = cs.ink)
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .size(6.dp)
                                .background(if (trainerOk) cs.okDot else cs.warnDot, CircleShape),
                        )
                    }
                    Text(
                        text = when {
                            !trainerConnected -> "未连接"
                            requireSim && !simSupported -> "不支持变坡"
                            else -> trainerName
                        },
                        color = if (trainerOk) cs.ink else cs.warn,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 116.dp),
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box {
                        WorkbenchIcon(WorkbenchIcons.HeartPulse, size = 14.dp, tint = cs.ink2)
                        Box(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .size(6.dp)
                                .background(if (hrConnected) cs.okDot else cs.off, CircleShape),
                        )
                    }
                    Text(
                        text = if (hrConnected) "心率已连" else "心率",
                        color = cs.ink2,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun SegmentedTwoChoice(
    leftLabel: String,
    rightLabel: String,
    leftSelected: Boolean,
    onSelectLeft: () -> Unit,
    onSelectRight: () -> Unit,
    compact: Boolean = false,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.subtle,
        shape = RoundedCornerShape(if (compact) 8.dp else CycleStopRadii.md),
        border = BorderStroke(1.dp, cs.border),
        modifier = if (compact) Modifier else Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(2.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Surface(
                color = if (leftSelected) cs.card else Color.Transparent,
                shape = RoundedCornerShape(if (compact) 6.dp else CycleStopRadii.sm),
                shadowElevation = if (leftSelected) 1.dp else 0.dp,
                modifier = (if (compact) Modifier else Modifier.weight(1f))
                    .heightIn(min = if (compact) 26.dp else 36.dp)
                    .clip(RoundedCornerShape(if (compact) 6.dp else CycleStopRadii.sm))
                    .clickable(onClick = onSelectLeft),
            ) {
                Box(
                    modifier = Modifier.padding(horizontal = if (compact) 9.dp else 10.dp, vertical = if (compact) 4.dp else 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = leftLabel,
                        color = if (leftSelected) cs.ink else cs.ink2,
                        fontSize = if (compact) 11.5.sp else 12.sp,
                        fontWeight = if (leftSelected) FontWeight.Bold else FontWeight.SemiBold,
                    )
                }
            }
            Surface(
                color = if (!leftSelected) cs.card else Color.Transparent,
                shape = RoundedCornerShape(if (compact) 6.dp else CycleStopRadii.sm),
                shadowElevation = if (!leftSelected) 1.dp else 0.dp,
                modifier = (if (compact) Modifier else Modifier.weight(1f))
                    .heightIn(min = if (compact) 26.dp else 36.dp)
                    .clip(RoundedCornerShape(if (compact) 6.dp else CycleStopRadii.sm))
                    .clickable(onClick = onSelectRight),
            ) {
                Box(
                    modifier = Modifier.padding(horizontal = if (compact) 9.dp else 10.dp, vertical = if (compact) 4.dp else 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = rightLabel,
                        color = if (!leftSelected) cs.ink else cs.ink2,
                        fontSize = if (compact) 11.5.sp else 12.sp,
                        fontWeight = if (!leftSelected) FontWeight.Bold else FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

@Composable
private fun HardwareGateStrip(
    ready: Boolean,
    message: String,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = if (ready) cs.okSoft else cs.warnSoft,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, if (ready) cs.ok.copy(alpha = 0.35f) else cs.warn.copy(alpha = 0.45f)),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(CycleStopRadii.md))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f),
            ) {
                WorkbenchIcon(
                    imageVector = if (ready) WorkbenchIcons.CheckCircle else WorkbenchIcons.AlertTriangle,
                    tint = if (ready) cs.ok else cs.warn,
                    size = 15.dp,
                )
                Text(
                    text = message,
                    color = if (ready) cs.ok else cs.warn,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("设备", color = if (ready) cs.ok else cs.warn, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                WorkbenchIcon(WorkbenchIcons.ChevronRight, tint = if (ready) cs.ok else cs.warn, size = 14.dp)
            }
        }
    }
}
