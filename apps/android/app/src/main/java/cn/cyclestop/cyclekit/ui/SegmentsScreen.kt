package cn.cyclestop.cyclekit.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.PackType
import cn.cyclestop.cyclekit.ui.components.AtmosphereVectorIcon
import cn.cyclestop.cyclekit.ui.components.DesignV2AssetImage
import cn.cyclestop.cyclekit.ui.components.MedalsWallEntryPill
import cn.cyclestop.cyclekit.ui.components.MiniElevationProfileCanvas
import cn.cyclestop.cyclekit.ui.components.PackAttributionDetailBlock
import cn.cyclestop.cyclekit.ui.components.PackCardAuthorLine
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePicker
import cn.cyclestop.cyclekit.ui.components.SceneAtmospherePickerVariant
import cn.cyclestop.cyclekit.ui.components.SceneAtmosphereTonePalette
import cn.cyclestop.cyclekit.ui.components.SceneScrubSample
import cn.cyclestop.cyclekit.ui.components.SceneTelemetryCanvas
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

enum class SegmentExploreMode(val labelZh: String) {
    SPATIAL("空间探索"),
    LIST("列表筛选"),
}

enum class SegmentTerrainCategory(val labelZh: String) {
    ALL("全部"),
    CLIMB("爬坡"),
    ROLLING("起伏"),
}

@Immutable
data class PerspectiveArcTransform(
    val rotationYDeg: Float,
    val scale: Float,
    val translationYDp: Float,
    val alpha: Float,
)

/**
 * Pure JVM model, load estimator, best-time formatter, and 3D perspective arc math for
 * [SegmentsScreen] (Blueprint §3.3 & design parity).
 */
object SegmentsCatalogModel {
    data class GradeLegendTier(
        val label: String,
        val colorHex: Long,
    )

    val FIVE_TIER_GRADE_LEGEND: List<GradeLegendTier> = listOf(
        GradeLegendTier("<1.5%", 0xFF2B90D9L),
        GradeLegendTier("1.5–4%", 0xFF22A86BL),
        GradeLegendTier("4–6.5%", 0xFFE5B217L),
        GradeLegendTier("6.5–9%", 0xFFF06D2FL),
        GradeLegendTier("≥9%", 0xFFDC3545L),
    )

    fun filterGroups(
        sceneGroups: List<SceneGroup>,
        terrain: SegmentTerrainCategory,
        query: String = "",
    ): List<SceneGroup> {
        val terrainFiltered = when (terrain) {
            SegmentTerrainCategory.ALL -> sceneGroups
            SegmentTerrainCategory.CLIMB -> sceneGroups.filter { it.terrain.equals("climb", ignoreCase = true) }
            SegmentTerrainCategory.ROLLING -> sceneGroups.filter { it.terrain.equals("rolling", ignoreCase = true) }
        }
        val q = query.trim().lowercase(Locale.ROOT)
        if (q.isEmpty()) return terrainFiltered
        return terrainFiltered.filter { group ->
            group.fullName.lowercase(Locale.ROOT).contains(q) ||
                group.region.lowercase(Locale.ROOT).contains(q) ||
                group.biome.lowercase(Locale.ROOT).contains(q) ||
                group.tagline.lowercase(Locale.ROOT).contains(q) ||
                group.description.lowercase(Locale.ROOT).contains(q) ||
                group.segments.any { it.title.lowercase(Locale.ROOT).contains(q) }
        }
    }

    /**
     * Deterministic segment training load estimate formatted strictly as `负荷 <数值>`.
     */
    fun estimateRouteLoad(route: CatalogRoute): Int {
        val distKm = (route.distanceMeters / 1000.0).coerceAtLeast(0.0)
        val gainM = route.elevationGainMeters.coerceAtLeast(0.0)
        val raw = distKm * 1.45 + (gainM / 100.0) * 8.5
        return raw.roundToInt().coerceIn(18, 260)
    }

    fun formatEstimatedLoad(load: Int): String = "负荷 ${load.coerceAtLeast(0)}"

    /**
     * Finds shortest local completion duration for [route] from [localRecords].
     * Returns `"—"` when no real local completion exists (never fabricated PR times).
     */
    fun resolveBestTimeLabel(route: CatalogRoute, localRecords: List<LocalRideRecord>): String {
        if (localRecords.isEmpty()) return "—"
        val segIdLower = route.segmentId.lowercase(Locale.ROOT)
        val titleLower = route.title.lowercase(Locale.ROOT)
        val bestSeconds = localRecords
            .filter { rec ->
                rec.durationSeconds >= 60 && (
                    rec.id.lowercase(Locale.ROOT).contains(segIdLower) ||
                        rec.title.lowercase(Locale.ROOT).contains(titleLower)
                    )
            }
            .minOfOrNull { it.durationSeconds }
            ?: return "—"
        return formatDurationClock(bestSeconds)
    }

    fun formatDurationClock(totalSeconds: Int): String {
        val safe = totalSeconds.coerceAtLeast(0)
        val h = safe / 3600
        val m = (safe % 3600) / 60
        val s = safe % 60
        return if (h > 0) {
            String.format(Locale.US, "%d:%02d:%02d", h, m, s)
        } else {
            String.format(Locale.US, "%02d:%02d", m, s)
        }
    }

    /**
     * Computes smooth 3D perspective arc parameters for a card at signed [signedPageOffset]
     * (`0f` = centered focal card, `-1f` = left neighbor, `+1f` = right neighbor).
     */
    fun computePerspectiveArc(signedPageOffset: Float): PerspectiveArcTransform {
        val clamped = signedPageOffset.coerceIn(-2f, 2f)
        val absOff = abs(clamped).coerceIn(0f, 1.5f)
        val norm = absOff.coerceIn(0f, 1f)
        return PerspectiveArcTransform(
            rotationYDeg = (-clamped * 14f).coerceIn(-24f, 24f),
            scale = 1f - 0.13f * norm,
            translationYDp = 18f * norm * norm,
            alpha = 1f - 0.28f * norm,
        )
    }
}

private val LOCKED_BADGE_TINY_FILTER = ColorFilter.colorMatrix(
    ColorMatrix().apply { setToSaturation(0.18f) },
)

/**
 * Standalone Tier A Channel 3 · 「赛段」 (Blueprint §3.3 & riding-hub-demo parity):
 * - 11 real-world 3D worlds (splitting Lake Lake 16km & Lake Loop 86.8km).
 * - L1 Spatial Exploration: rotating altitude chronometer dial backdrop, ambient world halo,
 *   3D arc gallery with 44dp medal + 5-tier mini elevation silhouette + `< >` arrows, and rich
 *   Focus Dock (top accent bar, 44dp medal, 2-line story description, 4 metrics including `负荷 XX`,
 *   colored interactive dot pager).
 * - L1 List: search bar, favorite toggle, story description, mini 5-tier elevation silhouette, `负荷 XX`.
 * - L2 Detail: 2-column stage with Left poster (`← 赛段广场` + `< >` world switcher) + stacked sub-route
 *   card slots, and Right stage with header (`CAT`, `最佳 <时间/—>`, key climb highlight, 5-tier grade
 *   legend, 48dp tilted metallic medal), live 4-column scrub HUD (`里程 / 海拔 / 实时坡度 / 累计训练量`),
 *   hero 5-grade interactive elevation chart, and bottom 5-metric bar + crimson `发车准备 →`.
 */
@Composable
fun SegmentsScreen(
    sceneGroups: List<SceneGroup>,
    earnedSceneIds: Set<String> = emptySet(),
    localRecords: List<LocalRideRecord> = emptyList(),
    externalFocusSceneId: String? = null,
    onConsumeExternalFocusScene: () -> Unit = {},
    onOpenMedalsWall: () -> Unit,
    onLaunchSegment: (SceneGroup, String) -> Unit,
    onRoamSegment: ((SceneGroup, String) -> Unit)? = null,
    atmospherePreferences: Map<String, String> = emptyMap(),
    onPersistAtmosphere: ((String, String) -> Unit)? = null,
    isLowQuality: Boolean = false,
    onDetailOverlayChanged: (Boolean) -> Unit = {},
    onOpenExternalUrl: ((String) -> Unit)? = null,
    activeSceneSelection: PackSelectionKey? = null,
    onSelectScenePack: ((PackSelectionKey) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val scope = rememberCoroutineScope()
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    val gridCols = when {
        screenWidthDp >= 840 -> 3
        screenWidthDp >= 560 -> 2
        else -> 1
    }

    var viewMode by rememberSaveable { mutableStateOf(SegmentExploreMode.SPATIAL) }
    var terrainFilter by rememberSaveable { mutableStateOf(SegmentTerrainCategory.ALL) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var favoriteSceneIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var activeDetailSceneId by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(externalFocusSceneId) {
        if (!externalFocusSceneId.isNullOrBlank()) {
            activeDetailSceneId = sceneGroups.firstOrNull {
                cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.resolveMedalSceneId(it.sceneId) == externalFocusSceneId
            }?.sceneId ?: externalFocusSceneId
            onConsumeExternalFocusScene()
        }
    }

    val filteredGroups = remember(sceneGroups, terrainFilter, searchQuery, viewMode) {
        SegmentsCatalogModel.filterGroups(
            sceneGroups = sceneGroups,
            terrain = terrainFilter,
            query = if (viewMode == SegmentExploreMode.LIST) searchQuery else "",
        )
    }
    val activeDetailGroup = remember(activeDetailSceneId, sceneGroups) {
        activeDetailSceneId?.let { id -> sceneGroups.firstOrNull { it.sceneId == id } }
    }

    LaunchedEffect(activeSceneSelection, sceneGroups) {
        if (activeDetailSceneId == null && activeSceneSelection != null) {
            val idx = filteredGroups.indexOfFirst { g ->
                g.packId == activeSceneSelection.id &&
                    g.packVersion == activeSceneSelection.version &&
                    g.packDigest == activeSceneSelection.digest
            }
            if (idx >= 0 && viewMode == SegmentExploreMode.SPATIAL) {
                // Keep initial spatial focus aligned with persisted active scene pack
                val matched = filteredGroups[idx]
                if (externalFocusSceneId == null && matched.packManifest != null) {
                    // Focus handled when opening detail or launching; persisted selection stays synchronized
                }
            }
        }
    }

    LaunchedEffect(activeDetailGroup != null) {
        onDetailOverlayChanged(activeDetailGroup != null)
    }
    DisposableEffect(Unit) {
        onDispose { onDetailOverlayChanged(false) }
    }
    BackHandler(enabled = activeDetailGroup != null) {
        activeDetailSceneId = null
    }

    val earnedMedalCount = remember(earnedSceneIds) {
        SceneCatalogMetadata.countEarnedMedals(earnedSceneIds)
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg)
            .clipToBounds(),
    ) {
        // Top Bar (shown in L1; hides cleanly in L2 so dual-column stage has maximal vertical height)
        if (activeDetailGroup == null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(cs.bg)
                    .padding(start = 18.dp, end = 272.dp, top = 8.dp, bottom = 6.dp)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 空间探索 | 列表筛选 segmented toggle
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, cs.border),
                ) {
                    Row(
                        modifier = Modifier.padding(3.dp),
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        SegmentExploreMode.entries.forEach { mode ->
                            val selected = viewMode == mode
                            Surface(
                                color = if (selected) cs.card else Color.Transparent,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                border = if (selected) BorderStroke(1.dp, cs.border) else null,
                                modifier = Modifier
                                    .heightIn(min = 34.dp)
                                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                                    .clickable { viewMode = mode },
                            ) {
                                Box(
                                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = mode.labelZh,
                                        color = if (selected) cs.ink else cs.ink2,
                                        fontSize = 12.sp,
                                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                    )
                                }
                            }
                        }
                    }
                }

                // Terrain filter pills: 全部 / 爬坡 / 起伏
                SegmentTerrainCategory.entries.forEach { cat ->
                    val selected = terrainFilter == cat
                    Surface(
                        color = if (selected) cs.anchor else cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, if (selected) cs.anchor else cs.border),
                        modifier = Modifier
                            .heightIn(min = 36.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable { terrainFilter = cat },
                    ) {
                        Box(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = cat.labelZh,
                                color = if (selected) cs.anchorInk else cs.ink2,
                                fontSize = 12.sp,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                            )
                        }
                    }
                }

                // Restrained Medal Wall Trigger Pill: 🏅 X/10 (official mode only)
                if (!BuildConfig.IS_DEMO_PACK_MODE) {
                    MedalsWallEntryPill(
                        earnedCount = earnedMedalCount,
                        totalCount = SceneCatalogMetadata.MEDAL_SCENE_ORDER.size,
                        onClick = onOpenMedalsWall,
                    )
                }

                // List-mode compact search field
                if (viewMode == SegmentExploreMode.LIST) {
                    Surface(
                        color = cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier
                            .width(196.dp)
                            .heightIn(min = 36.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Search, tint = cs.ink3, size = 14.dp)
                            Box(modifier = Modifier.weight(1f)) {
                                if (searchQuery.isEmpty()) {
                                    Text(
                                        text = "搜索赛段 / 地区…",
                                        color = cs.ink3,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                    )
                                }
                                BasicTextField(
                                    value = searchQuery,
                                    onValueChange = { searchQuery = it },
                                    singleLine = true,
                                    textStyle = TextStyle(color = cs.ink, fontSize = 12.sp),
                                    cursorBrush = SolidColor(cs.red),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                            if (searchQuery.isNotEmpty()) {
                                Text(
                                    text = "×",
                                    color = cs.ink2,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.clickable { searchQuery = "" },
                                )
                            }
                        }
                    }
                }
            }
        }

        // L1 <-> L2 0px drop-free transition (strictly zero vertical slide/drop)
        AnimatedContent(
            targetState = activeDetailGroup,
            transitionSpec = {
                (fadeIn(tween(220)) + scaleIn(initialScale = 0.985f, animationSpec = tween(220))) togetherWith
                    fadeOut(tween(150))
            },
            label = "segmentsL1ToL2ZeroDrop",
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        ) { detailGroup ->
            if (detailGroup != null) {
                val allIdx = sceneGroups.indexOfFirst { it.sceneId == detailGroup.sceneId }.coerceAtLeast(0)
                SegmentLayer2DetailStage(
                    group = detailGroup,
                    earned = SceneCatalogMetadata.isSceneMedalEarned(detailGroup.sceneId, earnedSceneIds),
                    localRecords = localRecords,
                    worldIndex = allIdx,
                    worldCount = sceneGroups.size,
                    onBack = { activeDetailSceneId = null },
                    onPrevWorld = {
                        if (sceneGroups.size > 1) {
                            val prev = (allIdx - 1 + sceneGroups.size) % sceneGroups.size
                            activeDetailSceneId = sceneGroups[prev].sceneId
                        }
                    },
                    onNextWorld = {
                        if (sceneGroups.size > 1) {
                            val next = (allIdx + 1) % sceneGroups.size
                            activeDetailSceneId = sceneGroups[next].sceneId
                        }
                    },
                    onLaunchSegment = { segId ->
                        val manifest = detailGroup.packManifest
                        val src = detailGroup.packSource
                        val dig = detailGroup.packDigest
                        if (manifest != null && src != null && !dig.isNullOrBlank()) {
                            onSelectScenePack?.invoke(
                                PackSelectionKey(
                                    source = src,
                                    type = PackType.SCENE,
                                    id = manifest.id,
                                    version = manifest.version,
                                    digest = dig,
                                )
                            )
                        }
                        onLaunchSegment(detailGroup, segId)
                    },
                    onRoamSegment = onRoamSegment?.let { roam ->
                        { segId -> roam(detailGroup, segId) }
                    },
                    atmospherePreferences = atmospherePreferences,
                    onPersistAtmosphere = onPersistAtmosphere,
                    isLowQuality = isLowQuality,
                    onOpenExternalUrl = onOpenExternalUrl,
                )
            } else if (filteredGroups.isEmpty()) {
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "当前筛选条件下暂无风景赛段，请调整搜索或切换至「全部」。",
                        color = cs.ink2,
                        fontSize = 13.sp,
                    )
                }
            } else if (viewMode == SegmentExploreMode.SPATIAL) {
                SegmentSpatialArcGallery(
                    groups = filteredGroups,
                    earnedSceneIds = earnedSceneIds,
                    atmospherePreferences = atmospherePreferences,
                    onPersistAtmosphere = onPersistAtmosphere,
                    onOpenDetail = { group -> activeDetailSceneId = group.sceneId },
                    onSnapToPage = { pagerScroll -> scope.launch { pagerScroll() } },
                )
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(gridCols),
                    modifier = Modifier
                        .fillMaxWidth()
                        .fillMaxHeight()
                        .padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    contentPadding = PaddingValues(top = 6.dp, bottom = 76.dp),
                ) {
                    items(filteredGroups, key = { it.sceneId }) { group ->
                        val isFav = group.sceneId in favoriteSceneIds
                        SegmentListWorldCard(
                            group = group,
                            earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds),
                            isFavorite = isFav,
                            onToggleFavorite = {
                                favoriteSceneIds = if (isFav) {
                                    favoriteSceneIds - group.sceneId
                                } else {
                                    favoriteSceneIds + group.sceneId
                                }
                            },
                            onClick = { activeDetailSceneId = group.sceneId },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SegmentChronometerBackdrop(
    accentColor: Color,
    scrollOffsetProvider: () -> Float,
    isDark: Boolean,
    inkColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas
        val dialAngleDeg = -(scrollOffsetProvider() * 5.0f)

        val haloCenter = Offset(w * 0.5f, h * 0.34f)
        val haloRadius = maxOf(w * 0.44f, h * 0.60f)
        drawCircle(
            brush = Brush.radialGradient(
                0.0f to accentColor.copy(alpha = if (isDark) 0.22f else 0.14f),
                0.48f to accentColor.copy(alpha = if (isDark) 0.07f else 0.045f),
                1.0f to Color.Transparent,
                center = haloCenter,
                radius = haloRadius,
            ),
            radius = haloRadius,
            center = haloCenter,
        )

        val cx = w * 0.5f
        val cy = h * 1.54f
        val rOuter = h * 1.36f
        val rInner = rOuter * 0.85f
        rotate(degrees = dialAngleDeg, pivot = Offset(cx, cy)) {
            drawCircle(
                color = inkColor.copy(alpha = 0.08f),
                radius = rOuter,
                center = Offset(cx, cy),
                style = Stroke(width = 1.2f),
            )
            drawCircle(
                color = inkColor.copy(alpha = 0.06f),
                radius = rInner,
                center = Offset(cx, cy),
                style = Stroke(
                    width = 1.1f,
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 10f)),
                ),
            )
            var deg = -50
            while (deg <= 50) {
                val rad = (deg - 90.0) * PI / 180.0
                val major = deg % 10 == 0
                val tickLen = if (major) 13.dp.toPx() else 6.dp.toPx()
                val cosA = cos(rad).toFloat()
                val sinA = sin(rad).toFloat()
                drawLine(
                    color = inkColor.copy(alpha = if (major) 0.15f else 0.07f),
                    start = Offset(cx + cosA * (rOuter - tickLen), cy + sinA * (rOuter - tickLen)),
                    end = Offset(cx + cosA * rOuter, cy + sinA * rOuter),
                    strokeWidth = if (major) 1.6f else 1.0f,
                )
                deg += 2
            }
        }
    }
}

@Composable
private fun SegmentSpatialArcGallery(
    groups: List<SceneGroup>,
    earnedSceneIds: Set<String>,
    atmospherePreferences: Map<String, String> = emptyMap(),
    onPersistAtmosphere: ((String, String) -> Unit)? = null,
    onOpenDetail: (SceneGroup) -> Unit,
    onRoamScene: ((SceneGroup) -> Unit)? = null,
    onSnapToPage: (suspend () -> Unit) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val pagerState = rememberPagerState(initialPage = 0, pageCount = { groups.size })
    val activeGroup = groups.getOrNull(pagerState.currentPage) ?: groups.first()
    val defSeg = activeGroup.defaultSegment
    val activeAccent by animateColorAsState(
        targetValue = Color(activeGroup.accentHex),
        animationSpec = tween(320),
        label = "segmentAccentHalo",
    )
    val activeEarned = SceneCatalogMetadata.isSceneMedalEarned(activeGroup.sceneId, earnedSceneIds)
    val activeBadge = SceneVisualRegistry.resolvePackAwareSceneBadge(activeGroup)
    val activeEstLoad = remember(defSeg.segmentId) { SegmentsCatalogModel.estimateRouteLoad(defSeg) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds(),
    ) {
        // Rotating Altitude Chronometer Dial + World Ambient Halo
        SegmentChronometerBackdrop(
            accentColor = activeAccent,
            scrollOffsetProvider = { pagerState.currentPage + pagerState.currentPageOffsetFraction },
            isDark = cs.isDark,
            inkColor = cs.ink,
            modifier = Modifier.fillMaxSize(),
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(bottom = 10.dp),
            verticalArrangement = Arrangement.SpaceBetween,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Upper 3D Perspective Arc HorizontalPager + `< >` Frosted Arrows
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .clipToBounds(),
                contentAlignment = Alignment.Center,
            ) {
                val cardW = (maxWidth * 0.45f).coerceIn(288.dp, 412.dp)
                val horizontalPad = ((maxWidth - cardW) / 2f).coerceAtLeast(24.dp)

                HorizontalPager(
                    state = pagerState,
                    contentPadding = PaddingValues(horizontal = horizontalPad),
                    pageSpacing = 16.dp,
                    flingBehavior = PagerDefaults.flingBehavior(state = pagerState),
                    modifier = Modifier.fillMaxSize(),
                ) { page ->
                    val group = groups[page]
                    val seg = group.defaultSegment
                    val signedOffset = (page - pagerState.currentPage) - pagerState.currentPageOffsetFraction
                    val transform = SegmentsCatalogModel.computePerspectiveArc(signedOffset)
                    val earned = SceneCatalogMetadata.isSceneMedalEarned(group.sceneId, earnedSceneIds)
                    val badge = SceneVisualRegistry.resolvePackAwareSceneBadge(group)
                    val isCenter = page == pagerState.currentPage
                    val worldAccent = Color(group.accentHex)

                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center,
                    ) {
                        Surface(
                            color = cs.anchor,
                            shape = RoundedCornerShape(CycleStopRadii.xl),
                            border = BorderStroke(
                                width = if (isCenter) 2.dp else 1.dp,
                                color = if (isCenter) worldAccent.copy(alpha = 0.90f) else cs.border,
                            ),
                            shadowElevation = if (isCenter) 14.dp else 4.dp,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 236.dp, max = 312.dp)
                                .graphicsLayer {
                                    rotationY = transform.rotationYDeg
                                    scaleX = transform.scale
                                    scaleY = transform.scale
                                    translationY = transform.translationYDp.dp.toPx()
                                    alpha = transform.alpha
                                    cameraDistance = 14f * density
                                }
                                .clip(RoundedCornerShape(CycleStopRadii.xl))
                                .clickable {
                                    if (isCenter) {
                                        onOpenDetail(group)
                                    } else {
                                        onSnapToPage { pagerState.animateScrollToPage(page) }
                                    }
                                },
                        ) {
                            Box(modifier = Modifier.fillMaxSize()) {
                                DesignV2AssetImage(
                                    assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                                    contentDescription = group.fullName,
                                    contentScale = ContentScale.Crop,
                                    maxDimensionPx = 1024,
                                    isLocalFile = group.previewIsLocalFile,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(
                                            Brush.verticalGradient(
                                                0f to Color.Black.copy(alpha = 0.16f),
                                                0.44f to Color.Transparent,
                                                1f to Color.Black.copy(alpha = 0.86f),
                                            ),
                                        ),
                                )

                                // Top-left FREE / route count pill + optional multi-atmosphere pure-vector discovery pill
                                Row(
                                    modifier = Modifier
                                        .align(Alignment.TopStart)
                                        .padding(12.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Surface(
                                        color = if (group.isFree) cs.red else Color(0xC20E1420),
                                        shape = RoundedCornerShape(CycleStopRadii.pill),
                                    ) {
                                        Text(
                                            text = if (group.isFree) "FREE · 永久免费" else "${group.segments.size} 条路线 · ${group.climbCategoryLabel}",
                                            color = Color.White,
                                            fontSize = 10.5.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp),
                                        )
                                    }
                                    val wSpec = SceneWeatherCatalog.specForWorld(group.defaultSegment.worldId)
                                    if (wSpec != null && wSpec.options.size >= 2) {
                                        val highlightOpt = wSpec.options.firstOrNull { it.id == wSpec.highlightOptionId }
                                            ?: wSpec.options.first()
                                        Surface(
                                            color = Color(0xBD0F1218),
                                            shape = RoundedCornerShape(CycleStopRadii.pill),
                                            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.18f)),
                                            modifier = Modifier.height(22.dp),
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 8.dp),
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                AtmosphereVectorIcon(
                                                    iconId = highlightOpt.iconId,
                                                    tint = Color.White,
                                                    size = 11.dp,
                                                )
                                                Text(
                                                    text = wSpec.l1BadgeSummaryZh,
                                                    color = Color.White,
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    maxLines = 1,
                                                )
                                            }
                                        }
                                    }
                                }

                                // Top-right 44dp Metallic Medal Preview (official curated worlds only)
                                if (badge != null) {
                                    Box(
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(10.dp)
                                            .size(44.dp)
                                            .clip(CircleShape)
                                            .background(Color(0xB80E1420))
                                            .border(
                                                1.dp,
                                                if (earned) cs.okBright else Color.White.copy(alpha = 0.28f),
                                                CircleShape,
                                            ),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        DesignV2AssetImage(
                                            assetPath = badge.cardWebpAsset,
                                            contentDescription = group.fullName,
                                            contentScale = ContentScale.Fit,
                                            maxDimensionPx = 160,
                                            alpha = if (earned) 1f else 0.48f,
                                            colorFilter = if (earned) null else LOCKED_BADGE_TINY_FILTER,
                                            modifier = Modifier.size(34.dp),
                                        )
                                    }
                                }

                                // Bottom editorial overlay + 5-tier mini elevation profile
                                Column(
                                    modifier = Modifier
                                        .align(Alignment.BottomStart)
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.Bottom,
                                    ) {
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(2.dp),
                                        ) {
                                            Text(
                                                text = group.fullName,
                                                style = CycleStopTypography.cardTitle,
                                                fontSize = 19.sp,
                                                color = Color.White,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                text = "${group.region} · ${group.biome}",
                                                color = Color.White.copy(alpha = 0.78f),
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Medium,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        Spacer(modifier = Modifier.width(8.dp))
                                        Column(horizontalAlignment = Alignment.End) {
                                            Text(
                                                text = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0),
                                                style = tabularStyle(
                                                    TextStyle(
                                                        color = Color.White,
                                                        fontSize = 13.5.sp,
                                                        fontWeight = FontWeight.ExtraBold,
                                                    ),
                                                ),
                                            )
                                            Text(
                                                text = "+${seg.elevationGainMeters.roundToInt()}m · ${String.format(Locale.US, "%.1f%%", seg.avgGradePct)}",
                                                style = tabularStyle(
                                                    TextStyle(
                                                        color = Color.White.copy(alpha = 0.80f),
                                                        fontSize = 10.5.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                    ),
                                                ),
                                            )
                                        }
                                    }
                                    MiniElevationProfileCanvas(
                                        route = seg,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(30.dp),
                                    )
                                }
                            }
                        }
                    }
                }

                // Left / Right frosted circular arrows
                if (groups.size > 1) {
                    Surface(
                        color = cs.cardGlass,
                        shape = CircleShape,
                        border = BorderStroke(1.dp, cs.border),
                        shadowElevation = 4.dp,
                        modifier = Modifier
                            .align(Alignment.CenterStart)
                            .padding(start = 12.dp)
                            .size(36.dp)
                            .zIndex(20f)
                            .clip(CircleShape)
                            .clickable {
                                val prev = (pagerState.currentPage - 1 + groups.size) % groups.size
                                onSnapToPage { pagerState.animateScrollToPage(prev) }
                            },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("‹", color = cs.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    Surface(
                        color = cs.cardGlass,
                        shape = CircleShape,
                        border = BorderStroke(1.dp, cs.border),
                        shadowElevation = 4.dp,
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .padding(end = 12.dp)
                            .size(36.dp)
                            .zIndex(20f)
                            .clip(CircleShape)
                            .clickable {
                                val next = (pagerState.currentPage + 1) % groups.size
                                onSnapToPage { pagerState.animateScrollToPage(next) }
                            },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("›", color = cs.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // Rich Bottom-Centered Floating Live Focus Dock (clear of bottom-right D1 arc fan)
            Surface(
                color = cs.cardGlass,
                shape = RoundedCornerShape(CycleStopRadii.xl),
                border = BorderStroke(1.dp, cs.borderStrong),
                shadowElevation = 8.dp,
                modifier = Modifier
                    .padding(start = 20.dp, end = 84.dp)
                    .widthIn(min = 480.dp, max = 660.dp)
                    .fillMaxWidth(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    // Top accent bar matching current world
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(3.dp)
                            .background(activeAccent),
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        // Row 1: 44dp Medal + CAT + Name + Region + 2-line story + Crimson CTA
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (activeBadge != null) {
                                Box(
                                    modifier = Modifier
                                        .size(44.dp)
                                        .clip(CircleShape)
                                        .background(if (activeEarned) cs.okSoft else cs.subtle)
                                        .border(1.dp, if (activeEarned) cs.ok else cs.border, CircleShape),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    DesignV2AssetImage(
                                        assetPath = activeBadge.cardWebpAsset,
                                        contentDescription = activeGroup.fullName,
                                        contentScale = ContentScale.Fit,
                                        maxDimensionPx = 160,
                                        alpha = if (activeEarned) 1f else 0.48f,
                                        colorFilter = if (activeEarned) null else LOCKED_BADGE_TINY_FILTER,
                                        modifier = Modifier.size(34.dp),
                                    )
                                }
                            }
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                activeGroup.packManifest?.let { manifest ->
                                    PackCardAuthorLine(
                                        manifest = manifest,
                                        source = activeGroup.packSource ?: PackSource.DEMO,
                                    )
                                }
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Surface(
                                        color = activeAccent.copy(alpha = 0.16f),
                                        shape = RoundedCornerShape(CycleStopRadii.xs),
                                    ) {
                                        Text(
                                            text = activeGroup.climbCategoryLabel,
                                            color = activeAccent,
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                        )
                                    }
                                    Text(
                                        text = activeGroup.fullName,
                                        color = cs.ink,
                                        fontSize = 14.5.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val dockSpec = SceneWeatherCatalog.specForWorld(activeGroup.defaultSegment.worldId)
                                    val dockOpt = SceneWeatherCatalog.resolveOptionForWorld(
                                        activeGroup.defaultSegment.worldId,
                                        preferences = atmospherePreferences,
                                    )
                                    if (dockSpec != null && dockSpec.options.size >= 2 && dockOpt != null) {
                                        val hasSaved = atmospherePreferences.containsKey(dockSpec.worldId)
                                        val targetOpt = if (hasSaved) {
                                            dockOpt
                                        } else {
                                            dockSpec.options.firstOrNull { it.id == dockSpec.highlightOptionId } ?: dockOpt
                                        }
                                        val tone = SceneAtmosphereTonePalette.accentColor(targetOpt.accentTone, isDark = cs.isDark)
                                        Surface(
                                            color = cs.subtle,
                                            shape = RoundedCornerShape(CycleStopRadii.pill),
                                            border = BorderStroke(1.dp, tone.copy(alpha = 0.34f)),
                                            modifier = Modifier
                                                .height(22.dp)
                                                .clip(RoundedCornerShape(CycleStopRadii.pill))
                                                .clickable {
                                                    onPersistAtmosphere?.invoke(dockSpec.worldId, targetOpt.id)
                                                    onOpenDetail(activeGroup)
                                                },
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 8.dp),
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                AtmosphereVectorIcon(iconId = targetOpt.iconId, tint = tone, size = 11.dp)
                                                Text(
                                                    text = if (hasSaved) "上次：${dockOpt.labelZh}" else "${targetOpt.labelZh} · ${dockSpec.options.size} 种",
                                                    color = tone,
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    maxLines = 1,
                                                )
                                            }
                                        }
                                    }
                                    Text(
                                        text = "· ${activeGroup.region}",
                                        color = cs.ink3,
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                    )
                                }
                                Text(
                                    text = activeGroup.description,
                                    color = cs.ink2,
                                    fontSize = 11.5.sp,
                                    lineHeight = 15.sp,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (onRoamScene != null) {
                                    Surface(
                                        color = cs.card,
                                        shape = RoundedCornerShape(CycleStopRadii.md),
                                        border = BorderStroke(1.dp, cs.borderStrong),
                                        modifier = Modifier
                                            .heightIn(min = 42.dp)
                                            .clip(RoundedCornerShape(CycleStopRadii.md))
                                            .clickable { onRoamScene(activeGroup) },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            WorkbenchIcon(WorkbenchIcons.Sparkles, tint = cs.ink, size = 14.dp)
                                            Text(
                                                text = "3D 漫游",
                                                color = cs.ink,
                                                fontSize = 12.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                maxLines = 1,
                                                softWrap = false,
                                            )
                                        }
                                    }
                                }
                                Button(
                                    onClick = { onOpenDetail(activeGroup) },
                                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 9.dp),
                                    modifier = Modifier.heightIn(min = 42.dp),
                                ) {
                                    Text("赛段详情", fontSize = 12.5.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = cs.redInk, size = 14.dp)
                                }
                            }
                        }

                        HorizontalDivider(color = cs.divider)

                        // Row 2: 4-Metric Bar (incl. 预计训练量 负荷 XX) + Colored Interactive Dot Pager
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                FocusDockStat(
                                    label = "距离",
                                    value = String.format(Locale.US, "%.1f km", defSeg.distanceMeters / 1000.0),
                                )
                                FocusDockStat(
                                    label = "爬升",
                                    value = "+${defSeg.elevationGainMeters.roundToInt()} m",
                                )
                                FocusDockStat(
                                    label = "均坡",
                                    value = String.format(Locale.US, "%.1f%%", defSeg.avgGradePct),
                                )
                                FocusDockStat(
                                    label = "预计训练量",
                                    value = SegmentsCatalogModel.formatEstimatedLoad(activeEstLoad),
                                )
                            }

                            Row(
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                groups.forEachIndexed { idx, g ->
                                    val selected = idx == pagerState.currentPage
                                    val dotColor = if (selected) Color(g.accentHex) else cs.borderStrong
                                    Box(
                                        modifier = Modifier
                                            .height(7.dp)
                                            .width(if (selected) 18.dp else 7.dp)
                                            .clip(CircleShape)
                                            .background(dotColor)
                                            .clickable {
                                                onSnapToPage { pagerState.animateScrollToPage(idx) }
                                            },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FocusDockStat(label: String, value: String) {
    val cs = CycleStopTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(text = label, color = cs.ink3, fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold)
        Text(
            text = value,
            style = tabularStyle(TextStyle(color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.ExtraBold)),
        )
    }
}

@Composable
private fun SegmentLayer2DetailStage(
    group: SceneGroup,
    earned: Boolean,
    localRecords: List<LocalRideRecord>,
    worldIndex: Int,
    worldCount: Int,
    onBack: () -> Unit,
    onPrevWorld: () -> Unit,
    onNextWorld: () -> Unit,
    onLaunchSegment: (String) -> Unit,
    onRoamSegment: ((String) -> Unit)? = null,
    atmospherePreferences: Map<String, String> = emptyMap(),
    onPersistAtmosphere: ((String, String) -> Unit)? = null,
    isLowQuality: Boolean = false,
    onOpenExternalUrl: ((String) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    val worldAccent = Color(group.accentHex)
    var selectedSegmentId by rememberSaveable(group.sceneId) { mutableStateOf(group.defaultSegment.segmentId) }
    val activeRoute: CatalogRoute = remember(group, selectedSegmentId) {
        group.segments.firstOrNull { it.segmentId == selectedSegmentId } ?: group.defaultSegment
    }
    val detailAtmoSpec = remember(activeRoute.worldId, group.sceneId) {
        SceneWeatherCatalog.specForWorld(activeRoute.worldId) ?: SceneWeatherCatalog.specForWorld(group.sceneId)
    }
    val detailAtmoOption = remember(detailAtmoSpec, atmospherePreferences) {
        SceneWeatherCatalog.resolveOptionForWorld(
            detailAtmoSpec?.worldId,
            preferences = atmospherePreferences,
        )
    }
    val hasMultiAtmosphere = detailAtmoSpec != null && detailAtmoSpec.options.size >= 2
    var liveScrub by remember(activeRoute.segmentId) { mutableStateOf<SceneScrubSample?>(null) }

    val badge = SceneVisualRegistry.resolvePackAwareSceneBadge(group)
    var badgeTilted by remember(group.sceneId) { mutableStateOf(false) }
    val tiltY by animateFloatAsState(
        targetValue = if (badgeTilted) 18f else -6f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessLow),
        label = "metalBadgeTilt",
    )

    val routeEstLoad = remember(activeRoute.segmentId) { SegmentsCatalogModel.estimateRouteLoad(activeRoute) }
    val bestTimeLabel = remember(activeRoute.segmentId, localRecords) {
        SegmentsCatalogModel.resolveBestTimeLabel(activeRoute, localRecords)
    }
    val scrubCumLoad = remember(liveScrub, routeEstLoad) {
        val frac = liveScrub?.fraction
        if (frac != null) {
            (routeEstLoad * frac).roundToInt().coerceIn(0, routeEstLoad)
        } else {
            routeEstLoad
        }
    }

    Row(
        modifier = Modifier
            .fillMaxSize()
            .padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // LEFT COLUMN: World Poster (`128dp` on multi-atmosphere for 960x640dp zero-clip) + SceneAtmospherePicker + Stacked `赛段抽卡槽`
        Column(
            modifier = Modifier
                .width(276.dp)
                .fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Hero Poster with Overlaid Controls + 240ms Mood Veil
            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(if (hasMultiAtmosphere) 128.dp else 148.dp),
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    DesignV2AssetImage(
                        assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                        contentDescription = group.fullName,
                        contentScale = ContentScale.Crop,
                        maxDimensionPx = 960,
                        isLocalFile = group.previewIsLocalFile,
                        modifier = Modifier.fillMaxSize(),
                    )
                    if (hasMultiAtmosphere && detailAtmoOption != null) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(SceneAtmosphereTonePalette.posterMoodVeil(detailAtmoOption)),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    0f to Color.Black.copy(alpha = 0.42f),
                                    0.45f to Color.Transparent,
                                    1f to Color.Black.copy(alpha = 0.82f),
                                ),
                            ),
                    )

                    // Top Overlaid Bar: `← 赛段广场` + `< >` Prev/Next World Switcher
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.TopCenter)
                            .padding(8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            color = Color(0xCC0E1420),
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.22f)),
                            modifier = Modifier
                                .heightIn(min = 32.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.pill))
                                .clickable(onClick = onBack),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                WorkbenchIcon(WorkbenchIcons.ChevronLeft, tint = Color.White, size = 13.dp)
                                Text("赛段广场", color = Color.White, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                            }
                        }

                        if (worldCount > 1) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Surface(
                                    color = Color(0xCC0E1420),
                                    shape = CircleShape,
                                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.22f)),
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(CircleShape)
                                        .clickable(onClick = onPrevWorld),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Text("‹", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                                Surface(
                                    color = Color(0xCC0E1420),
                                    shape = CircleShape,
                                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.22f)),
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(CircleShape)
                                        .clickable(onClick = onNextWorld),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Text("›", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }
                    }

                    // Bottom Poster Title + Atmosphere Caption / Region
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .fillMaxWidth()
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = group.fullName,
                            color = Color.White,
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (hasMultiAtmosphere && !detailAtmoOption?.captionZh.isNullOrBlank()) {
                                detailAtmoOption!!.captionZh
                            } else {
                                "${group.region} · ${group.biome} · ${worldIndex + 1}/$worldCount"
                            },
                            color = Color.White.copy(alpha = 0.82f),
                            fontSize = 10.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // Unique Reusable SceneAtmospherePicker (0dp height on single-atmosphere worlds)
            if (hasMultiAtmosphere) {
                val spec = detailAtmoSpec!!
                Surface(
                    color = cs.card,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, cs.borderStrong),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Box(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                        SceneAtmospherePicker(
                            spec = spec,
                            selectedId = detailAtmoOption?.id,
                            variant = SceneAtmospherePickerVariant.COMPACT,
                            isLowQuality = isLowQuality,
                            showMemoryHint = true,
                            onSelect = { opt ->
                                onPersistAtmosphere?.invoke(spec.worldId, opt.id)
                            },
                        )
                    }
                }
            }

            // Stacked `赛段抽卡槽` Sub-Route Cards
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "赛段抽卡槽",
                    color = cs.ink,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Text(
                    text = "${group.segments.size} 条可选路线",
                    color = cs.ink3,
                    fontSize = 11.sp,
                )
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                group.segments.forEachIndexed { idx, seg ->
                    val selected = seg.segmentId == activeRoute.segmentId
                    val segLoad = SegmentsCatalogModel.estimateRouteLoad(seg)
                    val km = String.format(Locale.US, "%.1f km", seg.distanceMeters / 1000.0)
                    val ascent = "+${seg.elevationGainMeters.roundToInt()} m"
                    val grade = String.format(Locale.US, "%.1f%%", seg.avgGradePct)
                    Surface(
                        color = if (selected) cs.card else cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        border = BorderStroke(
                            width = if (selected) 1.5.dp else 1.dp,
                            color = if (selected) cs.red else cs.border,
                        ),
                        shadowElevation = if (selected) 4.dp else 0.dp,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(CycleStopRadii.md))
                            .clickable { selectedSegmentId = seg.segmentId },
                    ) {
                        Column(
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp),
                            verticalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(7.dp)
                                            .clip(CircleShape)
                                            .background(if (selected) cs.red else cs.borderStrong),
                                    )
                                    Text(
                                        text = seg.title,
                                        color = cs.ink,
                                        fontSize = 12.5.sp,
                                        fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Surface(
                                    color = if (selected) cs.redSoft else cs.card,
                                    shape = RoundedCornerShape(CycleStopRadii.xs),
                                ) {
                                    Text(
                                        text = if (idx == 0) "经典" else seg.climbCategoryLabel,
                                        color = if (selected) cs.red else cs.ink2,
                                        fontSize = 9.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "$km · $ascent · 均 $grade",
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.ink2,
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Medium,
                                        ),
                                    ),
                                )
                                Text(
                                    text = SegmentsCatalogModel.formatEstimatedLoad(segLoad),
                                    style = tabularStyle(
                                        TextStyle(
                                            color = if (selected) cs.red else cs.ink3,
                                            fontSize = 10.5.sp,
                                            fontWeight = FontWeight.Bold,
                                        ),
                                    ),
                                )
                            }
                        }
                    }
                }
                group.packManifest?.let { manifest ->
                    PackAttributionDetailBlock(
                        manifest = manifest,
                        source = group.packSource ?: PackSource.DEMO,
                        digest = group.packDigest,
                        onOpenExternalUrl = onOpenExternalUrl,
                    )
                }
            }
        }

        // RIGHT STAGE: Header + Live 4-Column Scrub HUD + Hero 5-Grade Elevation Chart + 5-Metric Action Bar
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            // Top Header (clear of TopRightLightPills on right edge)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = 248.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            color = worldAccent.copy(alpha = 0.16f),
                            shape = RoundedCornerShape(CycleStopRadii.xs),
                        ) {
                            Text(
                                text = activeRoute.climbCategoryLabel,
                                color = worldAccent,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.ExtraBold,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                        if (hasMultiAtmosphere) {
                            SceneAtmospherePicker(
                                spec = detailAtmoSpec!!,
                                selectedId = detailAtmoOption?.id,
                                variant = SceneAtmospherePickerVariant.READONLY_BADGE,
                            )
                        }
                        Text(
                            text = activeRoute.title,
                            style = CycleStopTypography.cardTitle,
                            fontSize = 17.sp,
                            color = cs.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = buildString {
                            append("最佳 ")
                            append(bestTimeLabel)
                            if (group.keyClimbHighlight.isNotBlank()) {
                                append(" · ")
                                append(group.keyClimbHighlight)
                            }
                        },
                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                // 48dp Interactive Tilted Metallic Medal Pill (official curated worlds only)
                if (badge != null) {
                    Surface(
                        color = if (earned) cs.okSoft else cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                        border = BorderStroke(1.dp, if (earned) cs.ok else cs.border),
                        modifier = Modifier
                            .clip(RoundedCornerShape(CycleStopRadii.pill))
                            .clickable { badgeTilted = !badgeTilted },
                    ) {
                        Row(
                            modifier = Modifier.padding(start = 6.dp, end = 10.dp, top = 3.dp, bottom = 3.dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(38.dp)
                                    .graphicsLayer {
                                        rotationY = tiltY
                                        rotationX = -tiltY * 0.35f
                                        cameraDistance = 10f * density
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                DesignV2AssetImage(
                                    assetPath = badge.cardWebpAsset,
                                    contentDescription = badge.label,
                                    contentScale = ContentScale.Fit,
                                    maxDimensionPx = 256,
                                    alpha = if (earned) 1f else 0.48f,
                                    colorFilter = if (earned) null else LOCKED_BADGE_TINY_FILTER,
                                    modifier = Modifier.size(34.dp),
                                )
                            }
                            Text(
                                text = if (earned) "已点亮" else "完赛解锁",
                                color = if (earned) cs.ok else cs.ink2,
                                fontSize = 10.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                }
            }

            // 5-Tier Slope Color Legend + Live 4-Column Scrub HUD Bar
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SegmentsCatalogModel.FIVE_TIER_GRADE_LEGEND.forEach { tier ->
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(width = 10.dp, height = 6.dp)
                                            .clip(RoundedCornerShape(2.dp))
                                            .background(Color(tier.colorHex)),
                                    )
                                    Text(
                                        text = tier.label,
                                        style = tabularStyle(
                                            TextStyle(
                                                color = cs.ink3,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.SemiBold,
                                            ),
                                        ),
                                    )
                                }
                            }
                        }
                        Text(
                            text = if (liveScrub != null) "实时拖扫剖面" else "拖动下方海拔图查看逐段坡度",
                            color = if (liveScrub != null) cs.red else cs.ink3,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    HorizontalDivider(color = cs.divider)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        val s = liveScrub
                        ScrubHudCell(
                            label = "里程",
                            value = String.format(
                                Locale.US,
                                "%.1f km",
                                s?.distanceKm ?: (activeRoute.distanceMeters / 1000.0),
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        ScrubHudCell(
                            label = "海拔",
                            value = if (s != null) {
                                "${s.elevationMeters.roundToInt()} m"
                            } else {
                                "+${activeRoute.elevationGainMeters.roundToInt()} m"
                            },
                            modifier = Modifier.weight(1f),
                        )
                        ScrubHudCell(
                            label = "实时坡度",
                            value = String.format(
                                Locale.US,
                                "%.1f%%",
                                s?.gradePercent ?: activeRoute.avgGradePct,
                            ),
                            accent = if (s != null && s.gradePercent >= 6.5) cs.red else null,
                            modifier = Modifier.weight(1f),
                        )
                        ScrubHudCell(
                            label = "累计训练量",
                            value = SegmentsCatalogModel.formatEstimatedLoad(scrubCumLoad),
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }

            // Hero Full-Height 5-Grade Interactive Elevation Chart
            SceneTelemetryCanvas(
                route = activeRoute,
                compact = false,
                height = 220.dp,
                interactiveScrub = true,
                showMinimap = true,
                onScrubSampleChanged = { liveScrub = it },
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            )

            // Bottom 5-Metric Action Bar + Crimson `发车准备 →` CTA
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f),
                    ) {
                        FocusDockStat(
                            label = "里程",
                            value = String.format(Locale.US, "%.1f km", activeRoute.distanceMeters / 1000.0),
                        )
                        FocusDockStat(
                            label = "爬升",
                            value = "+${activeRoute.elevationGainMeters.roundToInt()} m",
                        )
                        FocusDockStat(
                            label = "均坡",
                            value = String.format(Locale.US, "%.1f%%", activeRoute.avgGradePct),
                        )
                        FocusDockStat(
                            label = "最大坡度",
                            value = String.format(Locale.US, "%.1f%%", activeRoute.maxGradePct),
                        )
                        FocusDockStat(
                            label = "预计训练量",
                            value = SegmentsCatalogModel.formatEstimatedLoad(routeEstLoad),
                        )
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (onRoamSegment != null) {
                            Surface(
                                color = cs.card,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                border = BorderStroke(1.dp, cs.borderStrong),
                                modifier = Modifier
                                    .heightIn(min = 48.dp)
                                    .clip(RoundedCornerShape(CycleStopRadii.md))
                                    .clickable { onRoamSegment(activeRoute.segmentId) },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 13.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    WorkbenchIcon(WorkbenchIcons.Sparkles, tint = cs.ink, size = 15.dp)
                                    Text(
                                        text = "3D 漫游",
                                        color = cs.ink,
                                        fontSize = 13.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        softWrap = false,
                                    )
                                }
                            }
                        }
                        Button(
                            onClick = { onLaunchSegment(activeRoute.segmentId) },
                            colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = cs.redInk),
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 11.dp),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Play, tint = cs.redInk, size = 15.dp)
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("发车准备", fontSize = 13.5.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false)
                            Spacer(modifier = Modifier.width(4.dp))
                            WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = cs.redInk, size = 14.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScrubHudCell(
    label: String,
    value: String,
    accent: Color? = null,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        Text(text = label, color = cs.ink3, fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold)
        Text(
            text = value,
            style = tabularStyle(
                TextStyle(
                    color = accent ?: cs.ink,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.ExtraBold,
                ),
            ),
            maxLines = 1,
        )
    }
}

@Composable
private fun SegmentListWorldCard(
    group: SceneGroup,
    earned: Boolean,
    isFavorite: Boolean,
    onToggleFavorite: () -> Unit,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val def = group.defaultSegment
    val distKm = String.format(Locale.US, "%.1f", def.distanceMeters / 1000.0)
    val ascentM = def.elevationGainMeters.roundToInt()
    val avgGrade = String.format(Locale.US, "%.1f", def.avgGradePct)
    val estLoad = remember(def.segmentId) { SegmentsCatalogModel.estimateRouteLoad(def) }
    val badge = SceneVisualRegistry.resolvePackAwareSceneBadge(group)

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, if (group.isFree) cs.redBorder else cs.border),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(CycleStopRadii.lg))
            .clickable(onClick = onClick),
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(132.dp)
                    .background(Color(0xFF0C121B)),
            ) {
                DesignV2AssetImage(
                    assetPath = SceneVisualRegistry.resolvePackAwareSceneArtPath(group),
                    contentDescription = group.fullName,
                    contentScale = ContentScale.Crop,
                    maxDimensionPx = 768,
                    isLocalFile = group.previewIsLocalFile,
                    modifier = Modifier.fillMaxSize(),
                )
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(
                                0f to Color.Black.copy(alpha = 0.16f),
                                0.50f to Color.Transparent,
                                1f to Color.Black.copy(alpha = 0.72f),
                            ),
                        ),
                )
                Surface(
                    color = if (group.isFree) cs.red else cs.glassTag,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(10.dp),
                ) {
                    Text(
                        text = if (group.isFree) "FREE" else "${group.segments.size} 条路线",
                        color = Color.White,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
                Row(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .background(Color(0xB80E1420))
                            .clickable(onClick = onToggleFavorite),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = if (isFavorite) "★" else "☆",
                            color = if (isFavorite) Color(0xFFFACC15) else Color.White.copy(alpha = 0.85f),
                            fontSize = 14.sp,
                        )
                    }
                    if (badge != null) {
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(Color(0xB80E1420)),
                            contentAlignment = Alignment.Center,
                        ) {
                            DesignV2AssetImage(
                                assetPath = badge.cardWebpAsset,
                                contentDescription = group.fullName,
                                contentScale = ContentScale.Fit,
                                maxDimensionPx = 128,
                                alpha = if (earned) 1f else 0.42f,
                                colorFilter = if (earned) null else LOCKED_BADGE_TINY_FILTER,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
                MiniElevationProfileCanvas(
                    route = def,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(26.dp)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }

            Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = group.fullName,
                        style = CycleStopTypography.cardTitle,
                        color = cs.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                    ) {
                        Text(
                            text = SegmentsCatalogModel.formatEstimatedLoad(estLoad),
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.ink2,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                            ),
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                }
                group.packManifest?.let { manifest ->
                    PackCardAuthorLine(
                        manifest = manifest,
                        source = group.packSource ?: PackSource.DEMO,
                    )
                }
                Text(
                    text = group.description,
                    color = cs.ink2,
                    fontSize = 11.5.sp,
                    lineHeight = 15.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "${group.region} · ${group.climbCategoryLabel}",
                        color = cs.ink3,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "$distKm km · +${ascentM} m · $avgGrade%",
                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.Medium)),
                    )
                }
            }
        }
    }
}
