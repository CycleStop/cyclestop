package cn.cyclestop.cyclekit.ui

import android.os.SystemClock
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.components.CycleKit3dLoadingCover
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePicker
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePickerVariant
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.viewport.CycleKit3dCacheWarmth
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingFoundation
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingHistoryStore
import cn.cyclestop.cyclekit.viewport.CycleKit3dLoadingStatus
import cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.CycleStopCockpitColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.ResolvedAndroidGraphicsPlan
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import cn.cyclestop.cyclekit.viewport.CycleKit3dQualityTier
import cn.cyclestop.cyclekit.viewport.CycleKit3dViewportSurface
import cn.cyclestop.cyclekit.viewport.DisplayRefreshAndThermalController
import cn.cyclestop.cyclekit.viewport.SceneAtmosphereQualityHints
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import java.util.Locale

data class SceneRoamSessionConfig(
    val group: SceneGroup,
    val route: CatalogRoute,
    val worldId: String,
    val initialAtmosphereId: String?,
)

data class RoamCruiseState(
    val seq: Long = 1L,
    val routeSMeters: Double = 0.0,
    val elapsedSeconds: Double = 0.0,
)

internal fun stepRoamCruiseState(
    current: RoamCruiseState,
    isPlaying: Boolean,
    speedKmh: Double,
    dtSeconds: Double,
    segmentStartMeters: Double,
    totalTrackMeters: Double,
): RoamCruiseState {
    val safeStart = segmentStartMeters.coerceAtLeast(0.0)
    val safeTotal = totalTrackMeters.coerceAtLeast(1000.0)
    val safeDt = dtSeconds.coerceAtLeast(0.0)
    val nextSeq = current.seq + 1L
    if (!isPlaying) {
        return current.copy(seq = nextSeq)
    }
    val speedMps = (speedKmh.coerceAtLeast(0.0)) / 3.6
    val candidateS = current.routeSMeters + speedMps * safeDt
    val wrappedS = if (candidateS >= safeTotal) safeStart else candidateS
    return RoamCruiseState(
        seq = nextSeq,
        routeSMeters = wrappedS,
        elapsedSeconds = current.elapsedSeconds + safeDt,
    )
}

internal fun resolveRoamGraphicsPlan(
    graphics: GraphicsPreferences,
    graphicsRuntime: GraphicsRuntimeSnapshot,
    viewportWidthDp: Double,
    viewportHeightDp: Double,
    density: Float,
    deviceMaxPixels: Int,
    thermalDowngradeActive: Boolean,
): Pair<ResolvedAndroidGraphicsPlan, CycleKit3dQualityTier> {
    val defaultAuto = GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
    // Align with Desktop 3D Roam high-quality showcase on flagship high-RAM tablets when user is on AUTO,
    // while strictly honoring explicit LOW/STANDARD user choices and lower-memory device caps.
    val roamAutoPreset = if (
        graphics.preset == GraphicsPreset.AUTO &&
        deviceMaxPixels >= GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS &&
        !thermalDowngradeActive
    ) {
        BaseGraphicsPreset.HIGH
    } else {
        defaultAuto
    }
    val plan = GraphicsSettingsResolver.resolveEffectivePlan(
        graphics = graphics,
        runtime = graphicsRuntime.copy(resolvedAutoPreset = roamAutoPreset),
        viewportWidthDp = viewportWidthDp,
        viewportHeightDp = viewportHeightDp,
        density = density.toDouble(),
        deviceMaxPixels = deviceMaxPixels,
        thermalDowngradeActive = thermalDowngradeActive,
        memoryPressureActive = false,
    )
    val tier = when (plan.qualityTier) {
        1 -> CycleKit3dQualityTier.TIER_1_LIGHT
        3 -> CycleKit3dQualityTier.TIER_3_HIGH
        else -> CycleKit3dQualityTier.TIER_2_STANDARD
    }
    return plan to tier
}

private val ROAM_SPEED_MODES = listOf("1×" to 25.0, "2×" to 50.0, "4×" to 100.0)
private val ROAM_CAMERA_MODES = listOf("chase" to "跟车", "cockpit" to "第一视角", "scenic" to "环景")
private val ROAM_CHARCOAL_BG = Color(0xDE0D121A)
private val ROAM_BORDER = Color.White.copy(alpha = 0.14f)
private val ROAM_GOLD = Color(0xFFFFE39A)

/**
 * Productized trainer-free 3D Scene Roam for Android tablets (strictly 0 blur).
 * Reuses `CycleKit3dViewportSurface` with a 20Hz monotonic-seq cruise feed and resolved graphics plan,
 * preserving current station `s` across live atmosphere toggles and persisting preference back to
 * `CycleKitPreferencesStore`.
 */
@Composable
fun SceneRoamScreen(
    config: SceneRoamSessionConfig,
    thermalController: DisplayRefreshAndThermalController,
    graphics: GraphicsPreferences,
    riderAppearance: RiderAppearanceState,
    activeRiderPack: RiderPackRuntimeBinding?,
    atmospherePreferences: Map<String, String>,
    onPersistAtmosphere: (String, String) -> Unit,
    onLaunchSegment: (SceneGroup, String) -> Unit,
    onExit: () -> Unit,
    deviceMaxPixels: Int = GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS,
    graphicsRuntime: GraphicsRuntimeSnapshot = GraphicsRuntimeSnapshot(),
    onRuntimeSnapshotChanged: (GraphicsRuntimeSnapshot) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current.density
    val thermalState by thermalController.snapshot.collectAsState()
    val deviceAutoPreset = remember(deviceMaxPixels) {
        GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
    }
    var liveRuntimeSnapshot by remember(config.worldId) { mutableStateOf(graphicsRuntime) }
    val (resolvedPlan, effectiveQualityTier) = remember(
        graphics,
        liveRuntimeSnapshot.effectiveEngine,
        liveRuntimeSnapshot.engineCapabilities,
        configuration.screenWidthDp,
        configuration.screenHeightDp,
        density,
        deviceMaxPixels,
        thermalState.recommendDowngrade,
    ) {
        resolveRoamGraphicsPlan(
            graphics = graphics,
            graphicsRuntime = liveRuntimeSnapshot,
            viewportWidthDp = configuration.screenWidthDp.toDouble(),
            viewportHeightDp = configuration.screenHeightDp.toDouble(),
            density = density,
            deviceMaxPixels = deviceMaxPixels,
            thermalDowngradeActive = thermalState.recommendDowngrade,
        )
    }

    val atmosphereSpec = remember(config.worldId) { SceneWeatherCatalog.specForWorld(config.worldId) }
    var activeAtmosphereId by remember(config.worldId, config.initialAtmosphereId) {
        mutableStateOf(
            SceneWeatherCatalog.resolveWeatherIdForWorld(
                config.worldId,
                config.initialAtmosphereId,
                atmospherePreferences,
            ),
        )
    }
    var isPlaying by remember { mutableStateOf(true) }
    var speedIdx by remember { mutableIntStateOf(1) }
    var cameraIdx by remember { mutableIntStateOf(0) }
    var cruiseState by remember(config.route.segmentId) {
        mutableStateOf(
            RoamCruiseState(
                seq = 1L,
                routeSMeters = config.route.segmentStartMeters.coerceAtLeast(0.0),
                elapsedSeconds = 0.0,
            ),
        )
    }
    var viewportReady by remember(config.worldId) { mutableStateOf(false) }
    var loadingStatus by remember(config.worldId) { mutableStateOf<CycleKit3dLoadingStatus?>(null) }
    var loadingStartedAtMs by remember(config.worldId) { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    var statusNotice by remember(config.worldId) { mutableStateOf<String?>(null) }
    var switchingBanner by remember { mutableStateOf<String?>(null) }

    val totalTrackMeters = remember(config.route) {
        (if (config.route.totalTrackMeters > 0.0) config.route.totalTrackMeters else config.route.distanceMeters)
            .coerceAtLeast(1000.0)
    }
    val routeSMeters = cruiseState.routeSMeters
    val currentGradePct = remember(routeSMeters, config.route) {
        val grades = config.route.profileGrade
        if (grades.isEmpty()) config.route.avgGradePct
        else {
            val ratio = (routeSMeters / totalTrackMeters).coerceIn(0.0, 1.0)
            val idx = (ratio * (grades.size - 1)).toInt().coerceIn(0, grades.lastIndex)
            grades[idx].toDouble()
        }
    }

    LaunchedEffect(config.route.segmentId, isPlaying, speedIdx) {
        while (isActive) {
            delay(50L)
            cruiseState = stepRoamCruiseState(
                current = cruiseState,
                isPlaying = isPlaying,
                speedKmh = ROAM_SPEED_MODES[speedIdx].second,
                dtSeconds = 0.05,
                segmentStartMeters = config.route.segmentStartMeters,
                totalTrackMeters = totalTrackMeters,
            )
        }
    }

    LaunchedEffect(switchingBanner) {
        if (switchingBanner != null) {
            delay(900L)
            switchingBanner = null
        }
    }

    val speedKmh = if (isPlaying) ROAM_SPEED_MODES[speedIdx].second else 0.0
    val roamSnapshot = RideUiSnapshot(
        seq = cruiseState.seq,
        activityState = "running",
        powerW = if (isPlaying) 220 else 0,
        cadenceRpm = if (isPlaying) 86 else 0,
        speedMps = speedKmh / 3.6,
        distanceM = routeSMeters,
        routeSMeters = routeSMeters,
        elapsedS = cruiseState.elapsedSeconds,
        elapsedSeconds = cruiseState.elapsedSeconds,
        gradePct = currentGradePct,
        activeRouteId = config.route.segmentId,
    )

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF0D121A)),
    ) {
        CycleKit3dViewportSurface(
            worldId = config.worldId,
            qualityTier = effectiveQualityTier,
            rideState = roamSnapshot,
            thermalController = thermalController,
            cameraMode = ROAM_CAMERA_MODES[cameraIdx].first,
            paused = !isPlaying,
            useAuthoritativeRouteS = true,
            onStatusChanged = { msg -> statusNotice = msg },
            onViewportReady = { viewportReady = true },
            onLoadingStatusChanged = { loadingStatus = it },
            onRebuilding = {
                viewportReady = false
                loadingStartedAtMs = SystemClock.elapsedRealtime()
            },
            riderAppearance = riderAppearance,
            activeRiderPack = activeRiderPack,
            graphics = graphics,
            resolvedPlan = resolvedPlan,
            resolvedAutoPreset = deviceAutoPreset,
            onRuntimeSnapshotChanged = { snap ->
                liveRuntimeSnapshot = snap
                onRuntimeSnapshotChanged(snap)
            },
            sceneWeatherId = activeAtmosphereId,
            modifier = Modifier.fillMaxSize(),
        )

        if (!viewportReady) {
            val context = LocalContext.current
            val loadExpectation = remember(config.worldId, resolvedPlan, deviceMaxPixels) {
                val qualityKey = graphics.preset.storageValue
                val history = CycleKit3dLoadingHistoryStore.read(context)
                val warmKey = CycleKit3dLoadingFoundation.buildShaderWarmKey(
                    appBuild = cn.cyclestop.cyclekit.BuildConfig.VERSION_CODE.toString(),
                    osVersion = "android_${android.os.Build.VERSION.SDK_INT}",
                    gpuTier = resolvedPlan.requestedEngine.normalized,
                    worldId = config.worldId,
                    qualityKey = qualityKey,
                )
                val warmth = if (history.warmKeys.contains(warmKey)) {
                    CycleKit3dCacheWarmth.WARM
                } else {
                    CycleKit3dCacheWarmth.COLD
                }
                val hasHeavyVisuals = resolvedPlan.basePreset == BaseGraphicsPreset.HIGH &&
                    resolvedPlan.maxPixels > GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
                CycleKit3dLoadingFoundation.predictExpectation(
                    sceneComplexity = CycleKit3dLoadingFoundation.inferSceneComplexity(
                        totalTrackMeters = config.route.totalTrackMeters,
                        hasHeavyVisuals = hasHeavyVisuals,
                    ),
                    cacheWarmth = warmth,
                    isLowRamDevice = deviceMaxPixels <= GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS,
                    isMobile = true,
                    hasHeavyVisuals = hasHeavyVisuals,
                    effectiveEngine = resolvedPlan.requestedEngine.normalized,
                    emaStartupMs = history.emaBySceneKey[
                        CycleKit3dLoadingFoundation.buildSceneQualityKey(config.worldId, qualityKey)
                    ],
                )
            }
            val sceneArtPath = remember(config.group) {
                SceneVisualRegistry.resolvePackAwareSceneArtPath(config.group)
            }
            CycleKit3dLoadingCover(
                sceneArtAssetPath = sceneArtPath,
                isLocalArtFile = config.group.previewIsLocalFile,
                sceneTitle = config.route.title,
                routeBriefLine = String.format(
                    Locale.US,
                    "%.1f km · 爬升 %.0f m · 均坡 %.1f%%",
                    config.route.distanceMeters / 1000.0,
                    config.route.elevationGainMeters,
                    config.route.avgGradePct,
                ),
                loadingStatus = loadingStatus,
                loadExpectation = loadExpectation,
                loadingStartedAtMs = loadingStartedAtMs,
                escapeLabel = "返回赛段详情",
                onEscapeAction = onExit,
                isOfficialPackMode = !cn.cyclestop.cyclekit.BuildConfig.IS_DEMO_PACK_MODE,
                isOutdoorMode = true,
                modifier = Modifier.fillMaxSize(),
            )
        }

        // Top 0-blur minimal charcoal bar
        Row(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    color = ROAM_CHARCOAL_BG,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, ROAM_BORDER),
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.md))
                        .clickable(onClick = onExit),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = CycleStopCockpitColors.ink, size = 14.dp)
                        Text("返回赛段详情", color = CycleStopCockpitColors.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }

                Surface(
                    color = ROAM_CHARCOAL_BG,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, ROAM_BORDER),
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = config.route.title,
                            color = CycleStopCockpitColors.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = String.format(Locale.US, "桩号 %.2f km · 坡度 %+.1f%%", routeSMeters / 1000.0, currentGradePct),
                            color = CycleStopCockpitColors.muted,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                    }
                }

                val activeAtmosphereOption = atmosphereSpec?.options?.firstOrNull { it.id == activeAtmosphereId }
                val roamStudioBlocked = resolvedPlan.qualityTier < 3 ||
                    resolvedPlan.basePreset != BaseGraphicsPreset.HIGH ||
                    resolvedPlan.effectiveSceneDetail != EffectiveSceneDetail.HIGH ||
                    resolvedPlan.maxPixels <= GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
                val roamQualityHint = if (viewportReady && roamStudioBlocked) {
                    SceneAtmosphereQualityHints.resolve(activeAtmosphereOption, isLowQuality = true)
                } else {
                    null
                }
                val effectiveBanner = switchingBanner
                    ?: statusNotice?.takeIf { it.contains("告警") || it.contains("诊断") || it.contains("丢失") }
                    ?: if (!viewportReady) "正在载入 3D 场景…" else roamQualityHint
                effectiveBanner?.let { banner ->
                    Surface(
                        color = Color(0xEB0D121A),
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, ROAM_GOLD.copy(alpha = 0.5f)),
                    ) {
                        Text(
                            text = banner,
                            color = ROAM_GOLD,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
            }

            Button(
                onClick = {
                    onExit()
                    onLaunchSegment(config.group, config.route.segmentId)
                },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFE03A2D), contentColor = Color.White),
                shape = RoundedCornerShape(CycleStopRadii.md),
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("发车准备", fontSize = 13.sp, fontWeight = FontWeight.Bold)
                Spacer(modifier = Modifier.width(6.dp))
                WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = Color.White, size = 14.dp)
            }
        }

        // Bottom centered 0-blur charcoal Roam Control Dock
        Surface(
            color = ROAM_CHARCOAL_BG,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, ROAM_BORDER),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(horizontal = 16.dp, vertical = 16.dp)
                .widthIn(max = 1040.dp),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RoamDockButton(
                    label = if (isPlaying) "暂停巡航" else "继续巡航",
                    highlighted = isPlaying,
                    onClick = { isPlaying = !isPlaying },
                )
                RoamDockButton(
                    label = "速度 ${ROAM_SPEED_MODES[speedIdx].first}",
                    onClick = { speedIdx = (speedIdx + 1) % ROAM_SPEED_MODES.size },
                )
                RoamDockButton(
                    label = "机位 · ${ROAM_CAMERA_MODES[cameraIdx].second}",
                    onClick = { cameraIdx = (cameraIdx + 1) % ROAM_CAMERA_MODES.size },
                )

                if (atmosphereSpec != null && atmosphereSpec.options.size >= 2) {
                    Box(
                        modifier = Modifier
                            .width(1.dp)
                            .height(28.dp)
                            .background(ROAM_BORDER),
                    )
                    SceneAtmospherePicker(
                        spec = atmosphereSpec,
                        selectedId = activeAtmosphereId,
                        variant = SceneAtmospherePickerVariant.COCKPIT_PILL,
                        onSelect = { opt ->
                            if (opt.id != activeAtmosphereId) {
                                activeAtmosphereId = opt.id
                                onPersistAtmosphere(config.worldId, opt.id)
                                switchingBanner = "正在切换为「${opt.labelZh}」…"
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun RoamDockButton(
    label: String,
    highlighted: Boolean = false,
    onClick: () -> Unit,
) {
    Surface(
        color = if (highlighted) ROAM_GOLD.copy(alpha = 0.16f) else Color.White.copy(alpha = 0.08f),
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, if (highlighted) ROAM_GOLD.copy(alpha = 0.52f) else ROAM_BORDER),
        modifier = Modifier
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                color = if (highlighted) ROAM_GOLD else CycleStopCockpitColors.ink,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }
    }
}
