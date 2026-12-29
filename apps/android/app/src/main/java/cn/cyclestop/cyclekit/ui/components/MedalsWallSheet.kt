package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.tabularStyle

private val LOCKED_MEDAL_SHEET_FILTER = ColorFilter.colorMatrix(
    ColorMatrix().apply { setToSaturation(0.12f) },
)

enum class MedalsWallFilter(val labelZh: String) {
    ALL("全部"),
    EARNED("已点亮"),
    LOCKED("待解锁"),
}

/**
 * Pure JVM filter helper for [MedalsWallSheet].
 */
object MedalsWallModel {
    fun filterSceneIds(
        allSceneIds: List<String> = SceneCatalogMetadata.MEDAL_SCENE_ORDER,
        earnedSceneIds: Set<String>,
        filter: MedalsWallFilter,
    ): List<String> = when (filter) {
        MedalsWallFilter.ALL -> allSceneIds
        MedalsWallFilter.EARNED -> allSceneIds.filter { SceneCatalogMetadata.isSceneMedalEarned(it, earnedSceneIds) }
        MedalsWallFilter.LOCKED -> allSceneIds.filter { !SceneCatalogMetadata.isSceneMedalEarned(it, earnedSceneIds) }
    }

    fun formatEntryLabel(earnedCount: Int, totalCount: Int = SceneCatalogMetadata.MEDAL_SCENE_ORDER.size): String =
        "🏅 ${earnedCount.coerceIn(0, totalCount)}/$totalCount"
}

/**
 * Restrained top-bar medal wall trigger pill (`🏅 X/10`, Blueprint §3.3).
 */
@Composable
fun MedalsWallEntryPill(
    earnedCount: Int,
    totalCount: Int = SceneCatalogMetadata.MEDAL_SCENE_ORDER.size,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier
            .heightIn(min = 38.dp)
            .clip(RoundedCornerShape(CycleStopRadii.pill))
            .clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = MedalsWallModel.formatEntryLabel(earnedCount, totalCount),
                style = tabularStyle(
                    TextStyle(
                        color = cs.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                ),
            )
        }
    }
}

/**
 * 5×2 Metal Medals Wall Vaul Bottom Sheet (Blueprint §3.3).
 * Tracked under `ShellOverlayId.MEDALS_SHEET` so bottom-right `D1` fades out cleanly while open.
 */
@Composable
fun MedalsWallSheet(
    sceneGroups: List<SceneGroup>,
    earnedSceneIds: Set<String>,
    onSelectScene: (SceneGroup) -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    val cols = when {
        screenWidthDp >= 720 -> 5
        screenWidthDp >= 480 -> 3
        else -> 2
    }
    var filter by rememberSaveable { mutableStateOf(MedalsWallFilter.ALL) }
    var downDrag by remember { mutableFloatStateOf(0f) }

    val sceneGroupById = remember(sceneGroups) { sceneGroups.associateBy { it.sceneId } }
    val allIds = SceneCatalogMetadata.MEDAL_SCENE_ORDER
    val visibleIds = remember(earnedSceneIds, filter) {
        MedalsWallModel.filterSceneIds(allIds, earnedSceneIds, filter)
    }

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 880.dp,
        widthFraction = 0.92f,
        maxHeightFraction = 0.86f,
    ) { dismissSheet ->
                    // Header: Title + filter pills + close
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "赛段金属勋章墙 · ${SceneCatalogMetadata.countEarnedMedals(earnedSceneIds)}/${allIds.size}",
                                style = CycleStopTypography.cardTitle,
                                color = cs.ink,
                            )
                            Surface(
                                color = cs.subtle,
                                shape = RoundedCornerShape(CycleStopRadii.pill),
                                border = BorderStroke(1.dp, cs.border),
                            ) {
                                Row(
                                    modifier = Modifier.padding(3.dp),
                                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    MedalsWallFilter.entries.forEach { opt ->
                                        val selected = filter == opt
                                        Surface(
                                            color = if (selected) cs.anchor else Color.Transparent,
                                            shape = RoundedCornerShape(CycleStopRadii.pill),
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(CycleStopRadii.pill))
                                                .clickable { filter = opt },
                                        ) {
                                            Text(
                                                text = opt.labelZh,
                                                color = if (selected) cs.anchorInk else cs.ink2,
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        IconButton(onClick = dismissSheet, modifier = Modifier.size(40.dp)) {
                            WorkbenchIcon(WorkbenchIcons.X, contentDescription = "关闭勋章墙", tint = cs.ink2, size = 18.dp)
                        }
                    }
                    HorizontalDivider(color = cs.divider)

                    if (visibleIds.isEmpty()) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(32.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = if (filter == MedalsWallFilter.EARNED) {
                                    "尚未点亮勋章，完成任意一座风景赛段即可解锁对应金属勋章。"
                                } else {
                                    "恭喜！全部赛段勋章均已点亮。"
                                },
                                color = cs.ink2,
                                fontSize = 13.sp,
                            )
                        }
                    } else {
                        LazyVerticalGrid(
                            columns = GridCells.Fixed(cols),
                            contentPadding = PaddingValues(16.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f, fill = false),
                        ) {
                            items(visibleIds, key = { it }) { sceneId ->
                                val meta = SceneCatalogMetadata.METADATA_BY_SCENE_ID[sceneId]
                                val group = sceneGroupById[sceneId]
                                    ?: sceneGroupById.values.firstOrNull {
                                        SceneCatalogMetadata.resolveMedalSceneId(it.sceneId) == sceneId
                                    }
                                val earned = SceneCatalogMetadata.isSceneMedalEarned(sceneId, earnedSceneIds)
                                val badge = SceneVisualRegistry.getSceneBadge(sceneId)

                                Surface(
                                    color = cs.bg,
                                    shape = RoundedCornerShape(CycleStopRadii.lg),
                                    border = BorderStroke(1.dp, if (earned) cs.redBorder else cs.border),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(CycleStopRadii.lg))
                                        .clickable(enabled = group != null) {
                                            if (group != null) {
                                                onDismiss()
                                                onSelectScene(group)
                                            }
                                        },
                                ) {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 8.dp, vertical = 12.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        DesignV2AssetImage(
                                            assetPath = badge.medalWebpAsset,
                                            contentDescription = "${badge.label} 金属勋章",
                                            contentScale = ContentScale.Fit,
                                            maxDimensionPx = 384,
                                            alpha = if (earned) 1f else 0.36f,
                                            colorFilter = if (earned) null else LOCKED_MEDAL_SHEET_FILTER,
                                            modifier = Modifier.size(92.dp),
                                        )
                                        Text(
                                            text = meta?.fullName ?: sceneId,
                                            color = cs.ink,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                            textAlign = TextAlign.Center,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = badge.topInscription,
                                            style = tabularStyle(
                                                TextStyle(color = cs.ink3, fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
                                            ),
                                            textAlign = TextAlign.Center,
                                            maxLines = 1,
                                        )
                                        Surface(
                                            color = if (earned) cs.okSoft else cs.subtle,
                                            shape = RoundedCornerShape(CycleStopRadii.pill),
                                        ) {
                                            Text(
                                                text = if (earned) "✦ 已点亮" else "待解锁",
                                                color = if (earned) cs.ok else cs.ink3,
                                                fontSize = 9.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
    }
}
