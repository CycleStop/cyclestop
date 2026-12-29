package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.packs.LoadedPack
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.RiderPackEntry
import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import kotlin.random.Random

data class RiderKitSwatchSpec(
    val id: String,
    val label: String,
    val primaryColor: Color,
    val accentColor: Color,
)

data class RiderBikeFrameSpec(
    val id: String,
    val label: String,
    val tag: String,
    val frameColor: Color,
)

/**
 * Authoritative 2D swatch & label catalog matching Desktop `riderAppearance.ts` 1:1.
 */
object RiderGarageCatalog {
    val OFFICIAL_KITS: List<RiderKitSwatchSpec> = listOf(
        RiderKitSwatchSpec("c2-white", "浅岩几何白", Color(0xFFF3F2ED), Color(0xFFE03A2D)),
        RiderKitSwatchSpec("pacer-cyan", "深岩青线", Color(0xFF141B24), Color(0xFF38D9E8)),
        RiderKitSwatchSpec("team-navy", "深海午夜蓝", Color(0xFF182A4A), Color(0xFF60A5FA)),
        RiderKitSwatchSpec("terracotta-red", "赤陶勃艮第红", Color(0xFFB3382C), Color(0xFFF6D5B0)),
        RiderKitSwatchSpec("pine-green", "松林墨绿", Color(0xFF1C4532), Color(0xFF6EE7B7)),
        RiderKitSwatchSpec("sunset-orange", "落日琥珀橙", Color(0xFFD95B26), Color(0xFFFDE68A)),
    )

    // Diana P2-3: Neutral geometric demo-mode palette naming (zero official colorway/model names or internal codenames).
    val DEMO_KITS: List<RiderKitSwatchSpec> = listOf(
        RiderKitSwatchSpec("c2-white", "浅岩几何白", Color(0xFFF3F2ED), Color(0xFFE03A2D)),
        RiderKitSwatchSpec("pacer-cyan", "深岩青线", Color(0xFF141B24), Color(0xFF38D9E8)),
        RiderKitSwatchSpec("team-navy", "深蓝几何", Color(0xFF182A4A), Color(0xFF60A5FA)),
        RiderKitSwatchSpec("terracotta-red", "暖红几何", Color(0xFFB3382C), Color(0xFFF6D5B0)),
        RiderKitSwatchSpec("pine-green", "深绿几何", Color(0xFF1C4532), Color(0xFF6EE7B7)),
        RiderKitSwatchSpec("sunset-orange", "琥珀几何", Color(0xFFD95B26), Color(0xFFFDE68A)),
    )

    val OFFICIAL_BIKES: List<RiderBikeFrameSpec> = listOf(
        RiderBikeFrameSpec("aero-ssr-lite", "气动几何车架", "气动竞赛", Color(0xFF1F2735)),
        RiderBikeFrameSpec("climbing-feather-sl", "轻量几何车架", "轻量爬坡", Color(0xFFD8D5CC)),
        RiderBikeFrameSpec("endurance-roubaix-gt", "耐力几何车架", "长距耐力", Color(0xFF28415C)),
        RiderBikeFrameSpec("pacer-cyan-aero", "领骑几何车架", "电光青涂装", Color(0xFF188C9E)),
    )

    val DEMO_BIKES: List<RiderBikeFrameSpec> = listOf(
        RiderBikeFrameSpec("aero-ssr-lite", "气动几何车架", "标准气动", Color(0xFF1F2735)),
        RiderBikeFrameSpec("climbing-feather-sl", "轻量几何车架", "轻量爬坡", Color(0xFFD8D5CC)),
        RiderBikeFrameSpec("endurance-roubaix-gt", "耐力几何车架", "长距耐力", Color(0xFF28415C)),
        RiderBikeFrameSpec("pacer-cyan-aero", "领骑几何车架", "青色涂装", Color(0xFF188C9E)),
    )

    fun kits(demoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE): List<RiderKitSwatchSpec> =
        if (demoMode) DEMO_KITS else OFFICIAL_KITS

    fun bikes(demoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE): List<RiderBikeFrameSpec> =
        if (demoMode) DEMO_BIKES else OFFICIAL_BIKES

    val KITS: List<RiderKitSwatchSpec> = OFFICIAL_KITS

    val BIKES: List<RiderBikeFrameSpec> = OFFICIAL_BIKES

    val BODY_PROFILES: List<Pair<String, String>> = listOf(
        "m1-climber" to "男 · 爬坡",
        "m2-standard" to "男 · 标准",
        "m3-sprinter" to "男 · 冲刺",
        "f1-climber" to "女 · 纤细",
        "f2-athletic" to "女 · 运动",
        "f3-tall" to "女 · 高挑",
    )

    val HELMETS: List<Pair<String, String>> = listOf(
        "white" to "极白头盔",
        "black" to "炭黑头盔",
        "pacer-cyan" to "电光青头盔",
    )

    val LENSES: List<Pair<String, String>> = listOf(
        "dark-smoke" to "深烟镜片",
        "iridium-cyan" to "电光青镜片",
        "amber-gold" to "琥珀金镜片",
    )

    val SHOES: List<Pair<String, String>> = listOf(
        "white" to "白色锁鞋",
        "black" to "黑色锁鞋",
    )

    fun kitSpec(kitId: String, demoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE): RiderKitSwatchSpec {
        val list = kits(demoMode)
        return list.firstOrNull { it.id == kitId } ?: list.first()
    }

    fun bikeSpec(bikeModelId: String, demoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE): RiderBikeFrameSpec {
        val list = bikes(demoMode)
        return list.firstOrNull { it.id == bikeModelId } ?: list.first()
    }

    fun formatSummary(
        appearance: RiderAppearanceState,
        demoMode: Boolean = BuildConfig.IS_DEMO_PACK_MODE,
    ): String {
        val kit = kitSpec(appearance.kitId, demoMode).label
        val bike = bikeSpec(appearance.bikeModelId, demoMode).label
        return "$kit · $bike"
    }

    fun randomAppearance(previous: RiderAppearanceState, rng: Random = Random.Default): RiderAppearanceState {
        val kitChoices = KITS.map { it.id }.filter { it != previous.kitId }.ifEmpty { KITS.map { it.id } }
        val bikeChoices = BIKES.map { it.id }.filter { it != previous.bikeModelId }.ifEmpty { BIKES.map { it.id } }
        return RiderAppearanceState.resolve(
            RiderAppearanceState(
                bodyProfileId = BODY_PROFILES[rng.nextInt(BODY_PROFILES.size)].first,
                kitId = kitChoices[rng.nextInt(kitChoices.size)],
                helmetId = HELMETS[rng.nextInt(HELMETS.size)].first,
                shoeId = SHOES[rng.nextInt(SHOES.size)].first,
                lensId = LENSES[rng.nextInt(LENSES.size)].first,
                sockTone = if (rng.nextBoolean()) "white" else "dark",
                bikeModelId = bikeChoices[rng.nextInt(bikeChoices.size)],
            ),
        )
    }
}

/**
 * Dual-color jersey swatch badge used both inside the QY Avatar Sheet highlight card and inside
 * [RiderGarageSheet].
 */
@Composable
fun RiderKitDualSwatch(
    kit: RiderKitSwatchSpec,
    sizeDp: Int = 34,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = modifier
            .size(sizeDp.dp)
            .clip(CircleShape)
            .border(1.5.dp, cs.borderStrong, CircleShape),
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .height(sizeDp.dp)
                .background(kit.primaryColor),
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .height(sizeDp.dp)
                .background(kit.accentColor),
        )
    }
}

/**
 * Tablet Batch 2 native 2D Rider Garage Sheet (Owner-approved first-edition Android scope):
 * lets riders choose jersey kit, bike frame, body profile, helmet, lens & shoes with instant 2D
 * color swatch preview, persisted to `CycleKitPreferencesStore` and forwarded into 3D ride sessions.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RiderGarageSheet(
    currentAppearance: RiderAppearanceState,
    onSave: (RiderAppearanceState) -> Unit,
    onDismiss: () -> Unit,
    riderPacks: List<LoadedPack<RiderPackEntry>> = emptyList(),
    activeRiderPack: LoadedPack<RiderPackEntry>? = null,
    activeRiderBinding: RiderPackRuntimeBinding? = null,
    activeRiderSelection: PackSelectionKey? = null,
    rideFrozen: Boolean = false,
    riderFallbackNotice: String? = null,
    onSelectRiderPack: ((PackSelectionKey?) -> Unit)? = null,
    onOpenExternalUrl: ((String) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    var draft by remember(currentAppearance) { mutableStateOf(currentAppearance) }
    val selectedKit = RiderGarageCatalog.kitSpec(draft.kitId)
    val selectedBike = RiderGarageCatalog.bikeSpec(draft.bikeModelId)
    val hasChanges = draft != currentAppearance

    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = cs.bg,
        labelColor = cs.ink2,
        selectedContainerColor = if (cs.isDark) cs.red else cs.anchor,
        selectedLabelColor = Color.White,
    )

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 720.dp,
        widthFraction = 0.88f,
        maxHeightFraction = 0.86f,
    ) { dismissSheet ->
                // Header
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "我的形象与战车",
                            color = cs.ink,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = "保存后自动透传至 3D 骑行座舱与多人团骑形象",
                            color = cs.ink2,
                            fontSize = 11.5.sp,
                        )
                    }
                    OutlinedButton(
                        onClick = dismissSheet,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 38.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink, size = 15.dp)
                    }
                }

                HorizontalDivider(color = cs.divider)

                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    // Live 2D Kit & Bike Swatch Preview Banner
                    Surface(
                        color = cs.anchor,
                        shape = RoundedCornerShape(CycleStopRadii.lg),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RiderKitDualSwatch(kit = selectedKit, sizeDp = 42)
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = "${selectedKit.label} · ${selectedBike.label}",
                                        color = cs.anchorInk,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = "2D 涂装配置 · 已对齐桌面车手车库涂装协议",
                                        color = cs.anchorMuted,
                                        fontSize = 11.sp,
                                    )
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                OutlinedButton(
                                    onClick = { draft = RiderGarageCatalog.randomAppearance(draft) },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 38.dp),
                                ) {
                                    Text("随机", color = cs.anchorInk, fontSize = 12.sp)
                                }
                                OutlinedButton(
                                    onClick = { draft = RiderAppearanceState.DEFAULT },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 38.dp),
                                ) {
                                    Text("默认", color = cs.anchorInk, fontSize = 12.sp)
                                }
                            }
                        }
                    }

                    if (activeRiderPack != null) {
                        val previewPath = activeRiderPack.resolvePackAssetPath(activeRiderPack.entry.previewThumbnailPath)
                        val supported = activeRiderBinding?.isViewportAssemblySupported == true
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, if (supported) cs.border else cs.warn),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                DesignV2AssetImage(
                                    assetPath = previewPath,
                                    contentDescription = activeRiderPack.manifest.displayName(preferZh = true),
                                    contentScale = ContentScale.Crop,
                                    maxDimensionPx = 256,
                                    isLocalFile = activeRiderPack.isLocalFilesystem,
                                    modifier = Modifier
                                        .size(64.dp)
                                        .clip(RoundedCornerShape(CycleStopRadii.sm)),
                                )
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    Text(
                                        text = "当前装配预览：${activeRiderPack.manifest.displayName(preferZh = true)} (${activeRiderPack.entry.skeletonVersion})",
                                        color = cs.ink,
                                        fontSize = 12.5.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                    Text(
                                        text = "骨骼 ${activeRiderPack.entry.bones.size} · LOD ${activeRiderPack.entry.lodCount} 级 · 插槽 ${activeRiderPack.entry.slots.size} · DrawCalls ${activeRiderPack.entry.singleRiderDrawCalls}",
                                        color = cs.ink2,
                                        fontSize = 11.sp,
                                    )
                                    Text(
                                        text = if (supported) {
                                            "3D 座舱装配已接通：进入骑行后将向 3D 视口透传该车手包与涂装配置"
                                        } else {
                                            activeRiderBinding?.unsupportedReason
                                                ?: "该本地车手 3D 模型暂不支持直接装配至 3D 视口，已保留安全默认车手，未伪装生效"
                                        },
                                        color = if (supported) cs.ok else cs.warn,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }

                    if (riderPacks.isNotEmpty() && onSelectRiderPack != null) {
                        OpenPackDomainSelectorSection(
                            title = "车手资产包（RiderRegistry）",
                            subtitle = "选择已校验的内置或社区车手模型与骨架包；暂不支持的本地模型不会被伪装生效",
                            packs = riderPacks,
                            activeSelectionKey = activeRiderSelection,
                            allowHostDefaultOption = !BuildConfig.IS_DEMO_PACK_MODE,
                            hostDefaultLabel = "CycleStop 默认官方车手",
                            rideFrozen = rideFrozen,
                            fallbackNotice = riderFallbackNotice,
                            onSelectKey = onSelectRiderPack,
                            onOpenExternalUrl = onOpenExternalUrl,
                        )
                        HorizontalDivider(color = cs.divider)
                    }

                    // 1. 6 Jersey Kits
                    Text("队服涂装（6 款）", color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        RiderGarageCatalog.kits().forEach { kit ->
                            val selected = draft.kitId == kit.id
                            Surface(
                                color = if (selected) cs.redSoft else cs.bg,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                border = BorderStroke(if (selected) 1.5.dp else 1.dp, if (selected) cs.red else cs.border),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(CycleStopRadii.md))
                                    .clickable { draft = draft.copy(kitId = kit.id) },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    RiderKitDualSwatch(kit = kit, sizeDp = 22)
                                    Text(
                                        text = kit.label,
                                        color = if (selected) cs.red else cs.ink,
                                        fontSize = 12.sp,
                                        fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }

                    // 2. 4 Bike Frames
                    Text("战车车架（4 款）", color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        RiderGarageCatalog.bikes().forEach { bike ->
                            val selected = draft.bikeModelId == bike.id
                            Surface(
                                color = if (selected) cs.redSoft else cs.bg,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                border = BorderStroke(if (selected) 1.5.dp else 1.dp, if (selected) cs.red else cs.border),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(CycleStopRadii.md))
                                    .clickable { draft = draft.copy(bikeModelId = bike.id) },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(16.dp)
                                            .background(bike.frameColor, CircleShape)
                                            .border(1.dp, cs.borderStrong, CircleShape),
                                    )
                                    Column {
                                        Text(
                                            text = bike.label,
                                            color = if (selected) cs.red else cs.ink,
                                            fontSize = 12.sp,
                                            fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.SemiBold,
                                        )
                                        Text(bike.tag, color = cs.ink3, fontSize = 10.sp)
                                    }
                                }
                            }
                        }
                    }

                    // 3. Body profile & Gear
                    Text("车手身形", color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        RiderGarageCatalog.BODY_PROFILES.forEach { (id, label) ->
                            FilterChip(
                                selected = draft.bodyProfileId == id,
                                onClick = { draft = draft.copy(bodyProfileId = id) },
                                label = { Text(label, fontSize = 12.sp) },
                                colors = chipColors,
                                modifier = Modifier.heightIn(min = 40.dp),
                            )
                        }
                    }

                    Text("头盔 · 镜片 · 锁鞋", color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        RiderGarageCatalog.HELMETS.forEach { (id, label) ->
                            FilterChip(
                                selected = draft.helmetId == id,
                                onClick = { draft = draft.copy(helmetId = id) },
                                label = { Text(label, fontSize = 11.5.sp) },
                                colors = chipColors,
                                modifier = Modifier.heightIn(min = 38.dp),
                            )
                        }
                        RiderGarageCatalog.LENSES.forEach { (id, label) ->
                            FilterChip(
                                selected = draft.lensId == id,
                                onClick = { draft = draft.copy(lensId = id) },
                                label = { Text(label, fontSize = 11.5.sp) },
                                colors = chipColors,
                                modifier = Modifier.heightIn(min = 38.dp),
                            )
                        }
                        RiderGarageCatalog.SHOES.forEach { (id, label) ->
                            FilterChip(
                                selected = draft.shoeId == id,
                                onClick = { draft = draft.copy(shoeId = id) },
                                label = { Text(label, fontSize = 11.5.sp) },
                                colors = chipColors,
                                modifier = Modifier.heightIn(min = 38.dp),
                            )
                        }
                    }
                }

                HorizontalDivider(color = cs.divider)

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(cs.subtle)
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = dismissSheet,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        Text("取消", fontSize = 13.sp)
                    }
                    Spacer(Modifier.width(10.dp))
                    Button(
                        onClick = {
                            onSave(RiderAppearanceState.resolve(draft))
                            dismissSheet()
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = cs.red,
                            contentColor = cs.redInk,
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        Text(
                            text = if (hasChanges) "保存配置" else "完成",
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                }
    }
}
