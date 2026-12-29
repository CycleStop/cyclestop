package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.EffectBlockReason
import cn.cyclestop.cyclekit.ui.theme.GraphicsEffectKey
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.GraphicsSnapshotType
import cn.cyclestop.cyclekit.ui.theme.RenderEnginePreference
import cn.cyclestop.cyclekit.ui.theme.ResolutionPreset
import cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference
import cn.cyclestop.cyclekit.ui.theme.TargetFpsPreference
import cn.cyclestop.cyclekit.ui.theme.tabularStyle

/**
 * Dedicated "画面与渲染" settings tab extracted cleanly as a top-level composable
 * to respect Android D8 register ceiling while delivering 1:1 Diana v1.1.1 fidelity.
 */
@Composable
fun GraphicsRenderSettingsTab(
    graphics: GraphicsPreferences,
    runtime: GraphicsRuntimeSnapshot,
    deviceMaxPixels: Int,
    isRideActive: Boolean,
    onUpdateGraphics: (GraphicsPreferences) -> Unit
) {
    val cs = CycleStopTheme.colors
    val config = LocalConfiguration.current
    val density = LocalDensity.current.density.toDouble()
    val useTwoByTwo = config.screenWidthDp < 540
    val resolvedAuto = runtime.resolvedAutoPreset
    val activeBase = GraphicsSettingsResolver.activeBasePreset(graphics, resolvedAuto)
    val interlock = remember(graphics, runtime) {
        GraphicsSettingsResolver.resolveEffectInterlock(graphics, runtime)
    }
    val resolutionEstimates = remember(config.screenWidthDp, config.screenHeightDp, density, deviceMaxPixels, activeBase) {
        GraphicsSettingsResolver.computeResolutionEstimates(
            viewportWidthDp = config.screenWidthDp.toDouble(),
            viewportHeightDp = config.screenHeightDp.toDouble(),
            density = density,
            deviceMaxPixels = deviceMaxPixels,
            activeBasePreset = activeBase
        )
    }

    var advancedExpanded by remember { mutableStateOf(false) }
    var showResetAllDialog by remember { mutableStateOf(false) }
    var showNextRideHint by remember { mutableStateOf(false) }
    var statusBanner by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Section 1: 画质预设
        GraphicsPresetSection(
            graphics = graphics,
            resolvedAuto = resolvedAuto,
            useTwoByTwo = useTwoByTwo,
            onUpdate = { next ->
                statusBanner = null
                onUpdateGraphics(next)
            }
        )

        // Section 2: 帧率与 3D 分辨率
        GraphicsBudgetSection(
            graphics = graphics,
            estimates = resolutionEstimates,
            useTwoByTwo = useTwoByTwo,
            onUpdate = { next ->
                showNextRideHint = true
                statusBanner = null
                onUpdateGraphics(next)
            }
        )

        // Section 3: 场景细节与画面特效
        GraphicsDetailAndEffectsSection(
            graphics = graphics,
            resolvedAuto = resolvedAuto,
            activeBase = activeBase,
            interlock = interlock,
            useTwoByTwo = useTwoByTwo,
            onUpdate = { next, marksNextRide ->
                if (marksNextRide) showNextRideHint = true
                statusBanner = null
                onUpdateGraphics(next)
            }
        )

        // Section 4: 性能显示与渲染实况
        GraphicsRuntimeAndFpsSection(
            graphics = graphics,
            runtime = runtime,
            onToggleShowFps = { enabled ->
                onUpdateGraphics(graphics.copy(showFps = enabled))
            }
        )

        // Section 5: 高级与兼容性（折叠弱化）
        GraphicsAdvancedEngineSection(
            graphics = graphics,
            runtime = runtime,
            expanded = advancedExpanded,
            onToggleExpanded = { advancedExpanded = !advancedExpanded },
            onSelectEngine = { engine ->
                showNextRideHint = true
                statusBanner = null
                onUpdateGraphics(graphics.copy(renderEngine = engine))
            }
        )

        if (showNextRideHint || isRideActive) {
            GraphicsInfoBar("已保存设置，带有「下次骑行生效」标记的选项将在下次进入 3D 骑行时生效。")
        }

        statusBanner?.let { msg ->
            Text(
                text = msg,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = cs.ok
            )
        }

        // Global Reset Row
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "将全部画面与渲染配置恢复为设备自动推荐值",
                fontSize = 12.sp,
                color = cs.ink2,
                modifier = Modifier.weight(1f)
            )
            Spacer(modifier = Modifier.width(12.dp))
            OutlinedButton(
                onClick = { showResetAllDialog = true },
                modifier = Modifier.heightIn(min = 48.dp),
                shape = RoundedCornerShape(CycleStopRadii.sm)
            ) {
                Text(
                    text = "全部恢复自动",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = cs.ink
                )
            }
        }
    }

    if (showResetAllDialog) {
        AlertDialog(
            onDismissRequest = { showResetAllDialog = false },
            title = { Text("全部恢复自动？", fontWeight = FontWeight.Bold) },
            text = {
                Text("将把画质预设、目标帧率、3D 渲染分辨率、动态分辨率、场景细节、画面特效、帧率显示与渲染引擎全部重置为默认自动基线（不影响账号与历史骑行数据）。")
            },
            dismissButton = {
                TextButton(onClick = { showResetAllDialog = false }) { Text("取消") }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showResetAllDialog = false
                        onUpdateGraphics(GraphicsSettingsResolver.resetAllToAuto(resolvedAuto))
                        showNextRideHint = true
                        statusBanner = "已全部恢复为自动推荐配置，部分设置将在下次进入骑行时生效。"
                    }
                ) {
                    Text("确认恢复", color = cs.red, fontWeight = FontWeight.Bold)
                }
            }
        )
    }
}

@Composable
private fun GraphicsPresetSection(
    graphics: GraphicsPreferences,
    resolvedAuto: BaseGraphicsPreset,
    useTwoByTwo: Boolean,
    onUpdate: (GraphicsPreferences) -> Unit
) {
    val cs = CycleStopTheme.colors
    val subtitle = when (graphics.preset) {
        GraphicsPreset.CUSTOM -> "已按你的单项细节与特效偏好生效，点击上方任意画质档位可复位预设组"
        GraphicsPreset.AUTO -> "根据当前设备性能自动匹配（当前：${resolvedAuto.labelZh}）"
        GraphicsPreset.LOW -> "降低场景细节并关闭高耗能光影，优先保障稳定帧率与低发热"
        GraphicsPreset.STANDARD -> "兼顾流畅帧率与细腻光影，默认关闭水面反射，推荐日常训练使用"
        GraphicsPreset.HIGH -> "开启完整场景细节、动态光影与水面反射，推荐性能充裕的桌面与新款平板"
    }

    GraphicsSectionCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text("画质预设", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = cs.ink)
                if (graphics.preset == GraphicsPreset.CUSTOM) {
                    Text(
                        text = "自定义",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = cs.ink,
                        modifier = Modifier
                            .background(cs.subtle, RoundedCornerShape(CycleStopRadii.pill))
                            .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.pill))
                            .padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
            }
            if (graphics.preset != GraphicsPreset.AUTO) {
                GraphicsInlineReset("恢复自动") {
                    onUpdate(GraphicsSettingsResolver.resetPresetGroupToAuto(graphics, resolvedAuto))
                }
            }
        }

        val items = listOf(GraphicsPreset.AUTO, GraphicsPreset.LOW, GraphicsPreset.STANDARD, GraphicsPreset.HIGH)
        GraphicsFourOptionGrid(items = items, useTwoByTwo = useTwoByTwo) { item ->
            GraphicsOptionChip(
                title = item.labelZh,
                subtitle = null,
                selected = graphics.preset == item,
                disabled = false,
                onClick = { onUpdate(GraphicsSettingsResolver.applyPresetSelection(graphics, item, resolvedAuto)) }
            )
        }

        Text(text = subtitle, fontSize = 12.sp, color = cs.ink2)
    }
}

@Composable
private fun GraphicsBudgetSection(
    graphics: GraphicsPreferences,
    estimates: Map<ResolutionPreset, cn.cyclestop.cyclekit.ui.theme.ResolutionTierEstimate>,
    useTwoByTwo: Boolean,
    onUpdate: (GraphicsPreferences) -> Unit
) {
    val cs = CycleStopTheme.colors
    val balDisabled = estimates[ResolutionPreset.BALANCED]?.disabled == true
    val crispDisabled = estimates[ResolutionPreset.CRISP]?.disabled == true
    val duplicateNote = when {
        balDisabled && crispDisabled ->
            "受本机像素安全上限约束，当前「均衡」与「清晰」均与「省电」绘制尺寸一致，更高档位已自动锁定。"
        crispDisabled -> {
            val dupLabel = estimates[ResolutionPreset.CRISP]?.duplicateOf?.labelZh ?: "均衡"
            "受本机像素安全上限约束，当前「清晰」与「$dupLabel」绘制尺寸一致，更高档位已自动锁定。"
        }
        else -> null
    }

    GraphicsSectionCard {
        Text("帧率与 3D 分辨率", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = cs.ink)

        // 目标帧率
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            GraphicsTitleWithNextRide("目标帧率")
            if (graphics.targetFps != TargetFpsPreference.AUTO) {
                GraphicsInlineReset("恢复自动") { onUpdate(graphics.copy(targetFps = TargetFpsPreference.AUTO)) }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            TargetFpsPreference.UI_OPTIONS.forEach { opt ->
                Box(modifier = Modifier.weight(1f)) {
                    GraphicsOptionChip(
                        title = opt.labelZh,
                        subtitle = null,
                        selected = graphics.targetFps == opt,
                        disabled = false,
                        onClick = { onUpdate(graphics.copy(targetFps = opt)) }
                    )
                }
            }
        }
        Text(
            text = "选择上限不保证每帧达到目标，高负载或高热时受设备性能与温控上限约束。",
            fontSize = 12.sp,
            color = cs.ink2
        )

        HorizontalDivider(color = cs.divider)

        // 3D 渲染分辨率
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            GraphicsTitleWithNextRide("3D 渲染分辨率")
            if (graphics.resolutionPreset != ResolutionPreset.AUTO) {
                GraphicsInlineReset("恢复自动") { onUpdate(graphics.copy(resolutionPreset = ResolutionPreset.AUTO)) }
            }
        }
        Text(
            text = "仅调整 3D 骑行画布分辨率，仪表 HUD、字幕、设置与触控区域始终保持原生清晰度。",
            fontSize = 12.sp,
            color = cs.ink2
        )
        GraphicsFourOptionGrid(items = ResolutionPreset.entries, useTwoByTwo = useTwoByTwo) { preset ->
            val est = estimates[preset]
            val dims = if (est != null) "${est.width} × ${est.height}" else "-- × --"
            GraphicsOptionChip(
                title = preset.labelZh,
                subtitle = dims,
                selected = graphics.resolutionPreset == preset,
                disabled = est?.disabled == true,
                onClick = { onUpdate(graphics.copy(resolutionPreset = preset)) }
            )
        }
        duplicateNote?.let { note ->
            Text(text = note, fontSize = 12.sp, color = cs.ink2)
        }

        HorizontalDivider(color = cs.divider)

        // 动态分辨率
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    GraphicsTitleWithNextRide("动态分辨率")
                    if (!graphics.dynamicResolution) {
                        GraphicsInlineReset("恢复默认") { onUpdate(graphics.copy(dynamicResolution = true)) }
                    }
                }
                Text(
                    text = "开启后以所选 3D 分辨率为上限，持续掉帧时自动逐级微调稳帧；关闭后固定目标画布，仍保留温控与内存安全保护。",
                    fontSize = 12.sp,
                    color = cs.ink2
                )
            }
            Switch(
                checked = graphics.dynamicResolution,
                onCheckedChange = { onUpdate(graphics.copy(dynamicResolution = it)) },
                colors = SwitchDefaults.colors(checkedTrackColor = cs.red)
            )
        }
    }
}

@Composable
private fun GraphicsDetailAndEffectsSection(
    graphics: GraphicsPreferences,
    resolvedAuto: BaseGraphicsPreset,
    activeBase: BaseGraphicsPreset,
    interlock: cn.cyclestop.cyclekit.ui.theme.EffectInterlockState,
    useTwoByTwo: Boolean,
    onUpdate: (GraphicsPreferences, Boolean) -> Unit
) {
    val cs = CycleStopTheme.colors
    val baseDefs = GraphicsSettingsResolver.effectDefaults(activeBase)
    val effectsDiffer = graphics.shadows != baseDefs.shadows ||
        graphics.windParticles != baseDefs.windParticles ||
        graphics.waterReflections != baseDefs.waterReflections ||
        graphics.msaa != baseDefs.msaa

    GraphicsSectionCard {
        Text("场景细节与画面特效", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = cs.ink)

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            GraphicsTitleWithNextRide("场景细节")
            if (graphics.sceneDetail != SceneDetailPreference.FOLLOW_PRESET) {
                GraphicsInlineReset("恢复跟随") {
                    onUpdate(
                        GraphicsSettingsResolver.applySceneDetail(graphics, SceneDetailPreference.FOLLOW_PRESET, resolvedAuto),
                        true
                    )
                }
            }
        }
        GraphicsFourOptionGrid(items = SceneDetailPreference.entries, useTwoByTwo = useTwoByTwo) { item ->
            GraphicsOptionChip(
                title = item.labelZh,
                subtitle = null,
                selected = graphics.sceneDetail == item,
                disabled = false,
                onClick = {
                    onUpdate(GraphicsSettingsResolver.applySceneDetail(graphics, item, resolvedAuto), true)
                }
            )
        }
        Text(
            text = "仅调整植被密度、远景可视距离与模型细节层级，不影响 3D 分辨率、特效开关与目标帧率。",
            fontSize = 12.sp,
            color = cs.ink2
        )

        HorizontalDivider(color = cs.divider)

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text("画面特效", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = cs.ink)
            if (effectsDiffer) {
                GraphicsInlineReset("恢复预设默认") {
                    onUpdate(GraphicsSettingsResolver.resetEffectsToBasePreset(graphics, resolvedAuto), false)
                }
            }
        }

        if (interlock.compatRestricted) {
            GraphicsInfoBar(
                "当前「WebGPU 兼容」模式或设备图形能力受限，已暂停实时阴影、水面反射与抗锯齿（风场与粒子仍可独立使用），切回「自动」或「WebGL2」后自动恢复原有设置。"
            )
        }

        GraphicsEffectRow(
            title = "实时阴影",
            subtitle = if (interlock.shadowsBlocked) "当前图形引擎暂不支持，已保留你的开关偏好" else "呈现车手、道路与沿途树木的动态光影层次",
            checked = if (interlock.shadowsBlocked) false else graphics.shadows,
            disabled = interlock.shadowsBlocked,
            onToggle = { onUpdate(GraphicsSettingsResolver.applyEffectToggle(graphics, GraphicsEffectKey.SHADOWS, it, resolvedAuto), false) }
        )
        HorizontalDivider(color = cs.divider)
        GraphicsEffectRow(
            title = "风场与粒子特效",
            subtitle = "开启飘叶、树冠风摆与沿途环境微粒动态",
            checked = if (interlock.windParticlesBlocked) false else graphics.windParticles,
            disabled = interlock.windParticlesBlocked,
            onToggle = { onUpdate(GraphicsSettingsResolver.applyEffectToggle(graphics, GraphicsEffectKey.WIND_PARTICLES, it, resolvedAuto), false) }
        )
        HorizontalDivider(color = cs.divider)
        GraphicsEffectRow(
            title = "水面反射",
            subtitle = if (interlock.waterReflectionsBlocked) "当前图形引擎暂不支持，已保留你的开关偏好" else "渲染湖面与海面的实时天空倒影及景物镜像",
            checked = if (interlock.waterReflectionsBlocked) false else graphics.waterReflections,
            disabled = interlock.waterReflectionsBlocked,
            onToggle = { onUpdate(GraphicsSettingsResolver.applyEffectToggle(graphics, GraphicsEffectKey.WATER_REFLECTIONS, it, resolvedAuto), false) }
        )
        HorizontalDivider(color = cs.divider)
        GraphicsEffectRow(
            title = "抗锯齿（MSAA）",
            subtitle = when {
                interlock.msaaBlockReason == EffectBlockReason.PRESET_LOW ->
                    "「流畅」画质预设下自动关闭抗锯齿，切换至其他画质档位或自定义细节/特效后可开启。"
                interlock.msaaBlocked -> "当前图形引擎暂不支持，已保留你的开关偏好"
                else -> "平滑车架、护栏与远景道路的几何边缘锯齿"
            },
            checked = if (interlock.msaaBlocked) false else graphics.msaa,
            disabled = interlock.msaaBlocked,
            onToggle = { onUpdate(GraphicsSettingsResolver.applyEffectToggle(graphics, GraphicsEffectKey.MSAA, it, resolvedAuto), false) }
        )
    }
}

@Composable
private fun GraphicsRuntimeAndFpsSection(
    graphics: GraphicsPreferences,
    runtime: GraphicsRuntimeSnapshot,
    onToggleShowFps: (Boolean) -> Unit
) {
    val cs = CycleStopTheme.colors
    GraphicsSectionCard {
        Text("性能显示与渲染实况", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = cs.ink)

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                Text("帧率显示", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = cs.ink)
                Text("在 3D 骑行画面边角以轻量胶囊显示实测帧率与实际图形引擎", fontSize = 12.sp, color = cs.ink2)
            }
            Switch(
                checked = graphics.showFps,
                onCheckedChange = onToggleShowFps,
                colors = SwitchDefaults.colors(checkedTrackColor = cs.red)
            )
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(cs.subtle, RoundedCornerShape(CycleStopRadii.sm))
                .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.sm))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text("渲染实况详情", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = cs.ink2)
                if (runtime.sessionActive) {
                    Text(
                        text = "● 实时",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = cs.ok,
                        modifier = Modifier
                            .background(cs.okSoft, RoundedCornerShape(CycleStopRadii.pill))
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                    )
                } else if (runtime.snapshotType == GraphicsSnapshotType.LAST_TRIAL) {
                    Text(
                        text = "上次试骑",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = cs.ink2,
                        modifier = Modifier
                            .background(cs.card, RoundedCornerShape(CycleStopRadii.pill))
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                    )
                }
            }

            if (runtime.snapshotType == GraphicsSnapshotType.NONE && !runtime.sessionActive) {
                Text(
                    text = "暂无骑行渲染记录，首次进入 3D 骑行后将自动记录实际画布与帧率",
                    fontSize = 12.sp,
                    color = cs.ink2
                )
            } else {
                RuntimeDetailLine(
                    label = "3D 绘制缓冲（目标 / 实际）",
                    value = "目标 ${runtime.targetBufferWidth ?: "--"} × ${runtime.targetBufferHeight ?: "--"} ｜ 实际 ${runtime.actualBufferWidth ?: "--"} × ${runtime.actualBufferHeight ?: "--"}"
                )
                RuntimeDetailLine(
                    label = "帧率（生效上限 / 实测）",
                    value = "上限 ${runtime.effectiveFpsCap ?: "--"} FPS ｜ 实测 ${runtime.measuredFps?.let { String.format("%.1f FPS", it) } ?: "-- FPS"}"
                )
                RuntimeDetailLine(
                    label = "实际渲染引擎",
                    value = GraphicsSettingsResolver.formatEngineLabelZh(runtime.effectiveEngine, runtime.engineFallbackTriggered)
                )
                RuntimeDetailLine(
                    label = "长帧统计（>100 ms）",
                    value = "长帧（>100 ms）：${runtime.longFrameCountOver100ms} 帧" +
                        (runtime.p95FrameMs?.let { " · P95 $it ms" } ?: ""),
                    highlightWarn = runtime.longFrameCountOver100ms > 0
                )
                RuntimeDetailLine(
                    label = "受限与保护原因",
                    value = if (runtime.restrictionReasons.isEmpty()) "无限制"
                    else runtime.restrictionReasons.joinToString(" · ") { GraphicsSettingsResolver.formatRestrictionReasonZh(it) },
                    highlightWarn = runtime.restrictionReasons.isNotEmpty()
                )
            }
        }
    }
}

@Composable
private fun GraphicsAdvancedEngineSection(
    graphics: GraphicsPreferences,
    runtime: GraphicsRuntimeSnapshot,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    onSelectEngine: (RenderEnginePreference) -> Unit
) {
    val cs = CycleStopTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
            .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.md))
            .clip(RoundedCornerShape(CycleStopRadii.md))
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clickable(onClick = onToggleExpanded)
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text("高级与兼容性", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = cs.ink2)
            Text(
                text = "${graphics.renderEngine.summaryLabelZh} ${if (expanded) "▲" else "▼"}",
                fontSize = 12.sp,
                color = cs.ink2
            )
        }

        if (expanded) {
            HorizontalDivider(color = cs.divider)
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    GraphicsTitleWithNextRide("渲染引擎")
                    if (graphics.renderEngine != RenderEnginePreference.AUTO) {
                        GraphicsInlineReset("恢复自动") { onSelectEngine(RenderEnginePreference.AUTO) }
                    }
                }

                GraphicsEngineOptionRow(
                    selected = graphics.renderEngine == RenderEnginePreference.AUTO,
                    title = "自动（推荐 · WebGPU 优先）",
                    subtitle = "硬件支持时优先使用 WebGPU，无法取得适配器时自动保留 WebGL2",
                    onClick = { onSelectEngine(RenderEnginePreference.AUTO) }
                )
                GraphicsEngineOptionRow(
                    selected = graphics.renderEngine == RenderEnginePreference.WEBGPU_COMPAT,
                    title = "WebGPU 兼容",
                    subtitle = "精简图形特性集，适用于旧款显卡或兼容性排查（暂不支持阴影、水面反射与抗锯齿）",
                    onClick = { onSelectEngine(RenderEnginePreference.WEBGPU_COMPAT) }
                )
                GraphicsEngineOptionRow(
                    selected = graphics.renderEngine == RenderEnginePreference.WEBGL2,
                    title = "WebGL2（传统）",
                    subtitle = "传统图形保底模式，用于低兼容环境自救与画面对照",
                    onClick = { onSelectEngine(RenderEnginePreference.WEBGL2) }
                )

                GraphicsInfoBar("切换渲染引擎将在下次进入骑行时生效")

                Text(
                    text = "当前生效：${GraphicsSettingsResolver.formatEngineLabelZh(runtime.effectiveEngine, runtime.engineFallbackTriggered)}",
                    fontSize = 12.sp,
                    fontWeight = if (runtime.engineFallbackTriggered) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (runtime.engineFallbackTriggered) cs.warn else cs.ink2
                )
            }
        }
    }
}

@Composable
private fun GraphicsSectionCard(content: @Composable () -> Unit) {
    val cs = CycleStopTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(cs.card, RoundedCornerShape(CycleStopRadii.lg))
            .border(1.dp, cs.border, RoundedCornerShape(CycleStopRadii.lg))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        content()
    }
}

@Composable
private fun GraphicsTitleWithNextRide(title: String) {
    val cs = CycleStopTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(title, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = cs.ink)
        Text(
            text = "下次骑行生效",
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = cs.info,
            modifier = Modifier
                .background(cs.infoSoft, RoundedCornerShape(CycleStopRadii.pill))
                .padding(horizontal = 7.dp, vertical = 2.dp)
        )
    }
}

@Composable
private fun GraphicsInlineReset(label: String, onClick: () -> Unit) {
    val cs = CycleStopTheme.colors
    Text(
        text = label,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        color = cs.info,
        modifier = Modifier
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 6.dp)
    )
}

@Composable
private fun GraphicsInfoBar(text: String) {
    val cs = CycleStopTheme.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(cs.infoSoft, RoundedCornerShape(CycleStopRadii.sm))
            .padding(horizontal = 10.dp, vertical = 8.dp)
    ) {
        Text(text = text, fontSize = 12.sp, color = cs.info)
    }
}

@Composable
private fun <T> GraphicsFourOptionGrid(
    items: List<T>,
    useTwoByTwo: Boolean,
    cell: @Composable (T) -> Unit
) {
    if (useTwoByTwo && items.size == 4) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(modifier = Modifier.weight(1f)) { cell(items[0]) }
                Box(modifier = Modifier.weight(1f)) { cell(items[1]) }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(modifier = Modifier.weight(1f)) { cell(items[2]) }
                Box(modifier = Modifier.weight(1f)) { cell(items[3]) }
            }
        }
    } else {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items.forEach { item ->
                Box(modifier = Modifier.weight(1f)) { cell(item) }
            }
        }
    }
}

@Composable
private fun GraphicsOptionChip(
    title: String,
    subtitle: String?,
    selected: Boolean,
    disabled: Boolean,
    onClick: () -> Unit
) {
    val cs = CycleStopTheme.colors
    val bg = when {
        disabled -> cs.subtle
        selected -> cs.card
        else -> cs.subtle
    }
    val borderColor = if (selected && !disabled) cs.red else cs.border
    val titleColor = when {
        disabled -> cs.ink2.copy(alpha = 0.45f)
        selected -> cs.red
        else -> cs.ink
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = if (subtitle == null) 48.dp else 54.dp)
            .clip(RoundedCornerShape(CycleStopRadii.sm))
            .background(bg)
            .border(if (selected && !disabled) 1.5.dp else 1.dp, borderColor, RoundedCornerShape(CycleStopRadii.sm))
            .clickable(enabled = !disabled, onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(text = title, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = titleColor, maxLines = 1)
        if (subtitle != null) {
            Text(
                text = subtitle,
                style = tabularStyle(
                    TextStyle(
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (disabled) cs.ink2.copy(alpha = 0.45f) else if (selected) cs.red else cs.ink2
                    )
                ),
                maxLines = 1
            )
        }
    }
}

@Composable
private fun GraphicsEffectRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    disabled: Boolean,
    onToggle: (Boolean) -> Unit
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(
                text = title,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (disabled) cs.ink2.copy(alpha = 0.5f) else cs.ink
            )
            Text(
                text = subtitle,
                fontSize = 12.sp,
                color = if (disabled) cs.ink2.copy(alpha = 0.5f) else cs.ink2
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = onToggle,
            enabled = !disabled,
            colors = SwitchDefaults.colors(checkedTrackColor = cs.red)
        )
    }
}

@Composable
private fun RuntimeDetailLine(label: String, value: String, highlightWarn: Boolean = false) {
    val cs = CycleStopTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(text = label, fontSize = 11.sp, color = cs.ink2)
        Text(
            text = value,
            style = tabularStyle(
                TextStyle(
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (highlightWarn) cs.warn else cs.ink
                )
            )
        )
    }
}

@Composable
private fun GraphicsEngineOptionRow(
    selected: Boolean,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(CycleStopRadii.sm))
            .background(cs.card)
            .border(1.dp, if (selected) cs.red else cs.border, RoundedCornerShape(CycleStopRadii.sm))
            .clickable(onClick = onClick)
            .padding(12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Box(
            modifier = Modifier
                .padding(top = 2.dp)
                .size(18.dp)
                .border(2.dp, if (selected) cs.red else cs.border, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            if (selected) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .background(cs.red, CircleShape)
                )
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(text = title, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = cs.ink)
            Text(text = subtitle, fontSize = 12.sp, color = cs.ink2)
        }
    }
}
