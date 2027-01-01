package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.auth.EffectiveFtpResolution
import cn.cyclestop.cyclekit.auth.EffectiveFtpSource
import cn.cyclestop.cyclekit.auth.EffectiveRiderWeightResolution
import cn.cyclestop.cyclekit.packs.HudPackEntry
import cn.cyclestop.cyclekit.packs.LoadedPack
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.SkinPackEntry
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.ColorOsKeepaliveCard
import cn.cyclestop.cyclekit.ui.formatRiderWeightLabel
import cn.cyclestop.cyclekit.ui.CycleStopVersionFormat
import cn.cyclestop.cyclekit.ui.formatCycleStopVersion
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.DefaultRideViewport
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.HomeHeroArt
import cn.cyclestop.cyclekit.ui.theme.Preferred3dQuality
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.util.Locale
import kotlin.math.roundToInt

private enum class SettingsModalTab(val labelZh: String) {
    GENERAL("常规与训练"),
    GRAPHICS("画面与渲染"),
    DIAGNOSTICS("诊断与保活"),
}

/**
 * Desktop-parity settings & system diagnostics modal accessible from the topbar avatar menu.
 *
 * Release-isolation invariant:
 * - NEVER references `src/debug` symbols directly; the Debug Lab button is gated strictly by
 *   [showDebugLabEntry] and invokes [onOpenDebugLab].
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsModalDialog(
    ftpWatts: Int,
    riderWeightKg: Double,
    darkTheme: Boolean,
    heroArt: HomeHeroArt,
    rideState: RideUiSnapshot,
    showDebugLabEntry: Boolean,
    onSetFtpWatts: (Int) -> Unit,
    onSetRiderWeightKg: (Double) -> Unit,
    onSetDarkTheme: (Boolean) -> Unit,
    onSetHeroArt: (HomeHeroArt) -> Unit,
    onSetControllableEnabled: (Boolean) -> Unit,
    onSetSafetyMaxErgWatts: (Int) -> Unit,
    onOpenDebugLab: () -> Unit,
    onDismiss: () -> Unit,
    effectiveFtp: EffectiveFtpResolution = EffectiveFtpResolution(ftpWatts, EffectiveFtpSource.LOCAL_PREFERENCE),
    effectiveRiderWeight: EffectiveRiderWeightResolution = EffectiveRiderWeightResolution(
        riderWeightKg,
        EffectiveFtpSource.LOCAL_PREFERENCE,
    ),
    athleteFtpOutOfRange: Boolean = false,
    isAuthenticated: Boolean = false,
    isRefreshingAthleteProfile: Boolean = false,
    onRefreshAthleteProfile: (() -> Unit)? = null,
    preferred3dQuality: Preferred3dQuality = Preferred3dQuality.STANDARD,
    onSetPreferred3dQuality: ((Preferred3dQuality) -> Unit)? = null,
    defaultViewport: DefaultRideViewport = DefaultRideViewport.THREE_D,
    onSetDefaultViewport: ((DefaultRideViewport) -> Unit)? = null,
    onOpenOflLicense: (() -> Unit)? = null,
    sceneRoamEnabled: Boolean = false,
    onSetSceneRoamEnabled: ((Boolean) -> Unit)? = null,
    onStartSceneRoam: (() -> Unit)? = null,
    debugOriginIsLocal: Boolean = false,
    debugDocumentOrigin: String = "",
    onSelectDebugOriginLocal: (() -> Unit)? = null,
    onSelectDebugOriginProduction: (() -> Unit)? = null,
    graphics: GraphicsPreferences = GraphicsSettingsResolver.defaultPreferences(),
    graphicsRuntime: GraphicsRuntimeSnapshot = GraphicsRuntimeSnapshot(),
    deviceMaxPixels: Int = GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS,
    isRideActive: Boolean = false,
    onUpdateGraphics: ((GraphicsPreferences) -> Unit)? = null,
    skinPacks: List<LoadedPack<SkinPackEntry>> = emptyList(),
    activeSkinSelection: PackSelectionKey? = null,
    skinFallbackNotice: String? = null,
    onSelectSkinPack: ((PackSelectionKey?) -> Unit)? = null,
    hudPacks: List<LoadedPack<HudPackEntry>> = emptyList(),
    activeHudSelection: PackSelectionKey? = null,
    hudFallbackNotice: String? = null,
    onSelectHudPack: ((PackSelectionKey?) -> Unit)? = null,
    onOpenAboutAndNotices: (() -> Unit)? = null,
    onOpenExternalUrl: ((String) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    var activeTab by remember { mutableStateOf(SettingsModalTab.GENERAL) }
    var ftpSlider by remember(ftpWatts) {
        mutableFloatStateOf(ftpWatts.coerceIn(80, 500).toFloat())
    }
    var weightSlider by remember(riderWeightKg) {
        mutableFloatStateOf(riderWeightKg.coerceIn(35.0, 150.0).toFloat())
    }
    var maxErgSlider by remember(rideState.maxErgWatts) {
        mutableFloatStateOf(rideState.maxErgWatts.coerceIn(100, 2000).toFloat())
    }

    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = cs.card,
        labelColor = cs.ink2,
        selectedContainerColor = if (cs.isDark) cs.red else cs.anchor,
        selectedLabelColor = Color.White,
        selectedLeadingIconColor = Color.White,
    )

    CycleStopCenteredModal(
        onDismiss = onDismiss,
        maxWidth = 760.dp,
        widthFraction = 0.84f,
        maxHeightFraction = 0.84f,
    ) { dismissModal ->
                // Header
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "设置与系统诊断",
                            color = cs.ink,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = "体能档案 · 画面与渲染 · 骑行台护栏 · 诊断与保活",
                            color = cs.ink2,
                            fontSize = 12.sp,
                        )
                    }
                    OutlinedButton(
                        onClick = dismissModal,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 42.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink, size = 15.dp)
                        Spacer(Modifier.width(4.dp))
                        Text("关闭", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }

                HorizontalDivider(color = cs.divider)

                // Top 3-tab segmented navigation bar (48dp touch target)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 10.dp)
                        .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                        .padding(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SettingsModalTab.entries.forEach { tab ->
                        val selected = activeTab == tab
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(40.dp)
                                .clip(RoundedCornerShape(CycleStopRadii.sm))
                                .background(if (selected) cs.card else Color.Transparent)
                                .clickable { activeTab = tab },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = tab.labelZh,
                                color = if (selected) cs.ink else cs.ink2,
                                fontSize = 13.sp,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                maxLines = 1,
                            )
                        }
                    }
                }

                HorizontalDivider(color = cs.divider)

                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 20.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    if (activeTab == SettingsModalTab.GRAPHICS) {
                        GraphicsRenderSettingsTab(
                            graphics = graphics,
                            runtime = graphicsRuntime,
                            deviceMaxPixels = deviceMaxPixels,
                            isRideActive = isRideActive,
                            onUpdateGraphics = { next ->
                                onUpdateGraphics?.invoke(next)
                            },
                        )
                    }

                    if (activeTab == SettingsModalTab.GENERAL) {
                    // 1. Fitness Profile (Cloud Athlete Sync + Local Fallback FTP 80-500W & Weight 35-150kg)
                    val isCloudFtpActive = effectiveFtp.source == EffectiveFtpSource.CLOUD ||
                        effectiveFtp.source == EffectiveFtpSource.CLOUD_OFFLINE_CACHE
                    val isCloudWeightActive = effectiveRiderWeight.source == EffectiveFtpSource.CLOUD ||
                        effectiveRiderWeight.source == EffectiveFtpSource.CLOUD_OFFLINE_CACHE
                    SettingsSectionCard(title = "体能档案") {
                        if (isAuthenticated) {
                            Surface(
                                color = cs.subtle,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                border = BorderStroke(1.dp, cs.border),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(2.dp),
                                        ) {
                                            Row(
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Text(
                                                    text = "当前生效：FTP ${effectiveFtp.watts} W · ${formatRiderWeightLabel(effectiveRiderWeight.weightKg)}",
                                                    style = tabularStyle(
                                                        TextStyle(
                                                            color = cs.ink,
                                                            fontSize = 13.5.sp,
                                                            fontWeight = FontWeight.Bold,
                                                        ),
                                                    ),
                                                )
                                                Surface(
                                                    color = if (isCloudFtpActive) cs.okSoft else cs.card,
                                                    shape = RoundedCornerShape(CycleStopRadii.pill),
                                                ) {
                                                    Text(
                                                        text = effectiveFtp.source.labelZh,
                                                        color = if (isCloudFtpActive) cs.ok else cs.ink2,
                                                        fontSize = 10.5.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                                    )
                                                }
                                            }
                                            Text(
                                                text = when {
                                                    athleteFtpOutOfRange ->
                                                        "主站 FTP 超出当前支持范围（100–500 W），已使用本地设定"
                                                    isCloudFtpActive ->
                                                        "已优先同步 CycleStop 主站体能档案；在「我的」画像页更新后可点击刷新"
                                                    else ->
                                                        "主站暂未设置 FTP，当前使用下方本地设定"
                                                },
                                                color = if (athleteFtpOutOfRange) cs.warn else cs.ink2,
                                                fontSize = 11.sp,
                                            )
                                        }
                                        if (onRefreshAthleteProfile != null) {
                                            Spacer(Modifier.width(8.dp))
                                            OutlinedButton(
                                                onClick = onRefreshAthleteProfile,
                                                enabled = !isRefreshingAthleteProfile,
                                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                                modifier = Modifier.heightIn(min = 40.dp),
                                            ) {
                                                Text(
                                                    text = if (isRefreshingAthleteProfile) "同步中…" else "刷新档案",
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            HorizontalDivider(color = cs.divider)
                        }

                        // Local FTP (fallback when cloud FTP is active)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(
                                    text = if (isCloudFtpActive) "本地兜底 FTP" else "功能阈值功率 (FTP)",
                                    color = cs.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    text = if (isCloudFtpActive) {
                                        "仅在离线游客或主站未配置 FTP 时生效（本机保存）"
                                    } else {
                                        "用于课程 ERG 目标功率、功率区间与训练负荷计算"
                                    },
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                )
                            }
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OutlinedButton(
                                    onClick = {
                                        val next = (ftpSlider.roundToInt() - 5).coerceIn(80, 500)
                                        ftpSlider = next.toFloat()
                                        onSetFtpWatts(next)
                                    },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) { Text("-5") }
                                Text(
                                    text = "${ftpSlider.roundToInt()} W",
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.red,
                                            fontSize = 17.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                        ),
                                    ),
                                )
                                OutlinedButton(
                                    onClick = {
                                        val next = (ftpSlider.roundToInt() + 5).coerceIn(80, 500)
                                        ftpSlider = next.toFloat()
                                        onSetFtpWatts(next)
                                    },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) { Text("+5") }
                            }
                        }
                        val sliderColors = SliderDefaults.colors(
                            thumbColor = cs.red,
                            activeTrackColor = cs.red,
                            inactiveTrackColor = cs.subtleHover,
                            activeTickColor = Color.Transparent,
                            inactiveTickColor = Color.Transparent,
                        )
                        Slider(
                            value = ftpSlider,
                            onValueChange = { ftpSlider = (it / 5f).roundToInt() * 5f },
                            onValueChangeFinished = {
                                onSetFtpWatts(ftpSlider.roundToInt().coerceIn(80, 500))
                            },
                            valueRange = 80f..500f,
                            colors = sliderColors,
                        )

                        HorizontalDivider(color = cs.divider)

                        // Rider Weight
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column {
                                Text(
                                    text = if (isCloudWeightActive) "本地兜底体重" else "骑手体重",
                                    color = cs.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    text = if (isCloudWeightActive) {
                                        "当前已使用主站云端体重；此项仅作本地兜底"
                                    } else {
                                        "用于赛段爬坡速度物理模型与功重比 (W/kg)"
                                    },
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                )
                            }
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OutlinedButton(
                                    onClick = {
                                        val next = (weightSlider - 1f).coerceIn(35f, 150f)
                                        weightSlider = next
                                        onSetRiderWeightKg(next.toDouble())
                                    },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) { Text("-1") }
                                Text(
                                    text = String.format(Locale.US, "%.1f kg", weightSlider),
                                    style = tabularStyle(
                                        TextStyle(
                                            color = cs.ink,
                                            fontSize = 16.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                        ),
                                    ),
                                )
                                OutlinedButton(
                                    onClick = {
                                        val next = (weightSlider + 1f).coerceIn(35f, 150f)
                                        weightSlider = next
                                        onSetRiderWeightKg(next.toDouble())
                                    },
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) { Text("+1") }
                            }
                        }
                        Slider(
                            value = weightSlider,
                            onValueChange = { weightSlider = (it * 2f).roundToInt() / 2f },
                            onValueChangeFinished = {
                                onSetRiderWeightKg(weightSlider.toDouble().coerceIn(35.0, 150.0))
                            },
                            valueRange = 35f..150f,
                            colors = sliderColors,
                        )
                    }

                    // 2. Trainer Hardware Safety Guardrails
                    SettingsSectionCard(title = "骑行台安全护栏") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("可控阻力开关", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    text = if (rideState.controllableEnabled) {
                                        "已开启：允许 ERG / SIM 控阻写入"
                                    } else {
                                        "已关闭：阻断全部控阻写入，仅保留只读遥测"
                                    },
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                )
                            }
                            Switch(
                                checked = rideState.controllableEnabled,
                                onCheckedChange = onSetControllableEnabled,
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("安全最大 ERG 功率上限", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = "${maxErgSlider.roundToInt()} W",
                                style = tabularStyle(
                                    TextStyle(color = cs.red, fontSize = 16.sp, fontWeight = FontWeight.ExtraBold),
                                ),
                            )
                        }
                        Slider(
                            value = maxErgSlider,
                            onValueChange = { maxErgSlider = (it / 25f).roundToInt() * 25f },
                            onValueChangeFinished = {
                                onSetSafetyMaxErgWatts(maxErgSlider.roundToInt().coerceIn(100, 2000))
                            },
                            valueRange = 100f..2000f,
                            colors = SliderDefaults.colors(
                                thumbColor = cs.red,
                                activeTrackColor = cs.red,
                                inactiveTrackColor = cs.subtleHover,
                                activeTickColor = Color.Transparent,
                                inactiveTickColor = Color.Transparent,
                            ),
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            listOf(250, 400, 600, 1000, 1500, 2000).forEach { preset ->
                                FilterChip(
                                    selected = rideState.maxErgWatts == preset,
                                    onClick = {
                                        maxErgSlider = preset.toFloat()
                                        onSetSafetyMaxErgWatts(preset)
                                    },
                                    label = { Text(if (preset == 400) "400W (默认)" else "${preset}W") },
                                    colors = chipColors,
                                    modifier = Modifier.heightIn(min = 44.dp),
                                )
                            }
                        }
                    }

                    // 3. Appearance (Light/Dark + Home Hero Art)
                    SettingsSectionCard(title = "外观") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("界面主题", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilterChip(
                                    selected = !darkTheme,
                                    onClick = { onSetDarkTheme(false) },
                                    label = { Text("浅色画室") },
                                    colors = chipColors,
                                    modifier = Modifier.heightIn(min = 44.dp),
                                )
                                FilterChip(
                                    selected = darkTheme,
                                    onClick = { onSetDarkTheme(true) },
                                    label = { Text("深色暗夜") },
                                    colors = chipColors,
                                    modifier = Modifier.heightIn(min = 44.dp),
                                )
                            }
                        }

                        if (!BuildConfig.IS_DEMO_PACK_MODE) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("今日画室背景", color = cs.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    HomeHeroArt.entries.forEach { option ->
                                        FilterChip(
                                            selected = heroArt == option,
                                            onClick = { onSetHeroArt(option) },
                                            label = { Text(option.labelZh) },
                                            colors = chipColors,
                                            modifier = Modifier.heightIn(min = 42.dp),
                                        )
                                    }
                                }
                            }
                        }

                        if (onSelectSkinPack != null && (skinPacks.isNotEmpty() || BuildConfig.IS_DEMO_PACK_MODE)) {
                            HorizontalDivider(color = cs.divider)
                            OpenPackDomainSelectorSection(
                                title = "界面主题皮肤包（ThemeRegistry）",
                                subtitle = "社区可自由配色，安全区、触控热区与对比度由宿主校验守护",
                                packs = skinPacks,
                                activeSelectionKey = activeSkinSelection,
                                allowHostDefaultOption = !BuildConfig.IS_DEMO_PACK_MODE,
                                hostDefaultLabel = "CycleStop 官方默认主题",
                                rideFrozen = isRideActive,
                                fallbackNotice = skinFallbackNotice,
                                onSelectKey = onSelectSkinPack,
                                onOpenExternalUrl = onOpenExternalUrl,
                            )
                        }

                        if (onSelectHudPack != null && (hudPacks.isNotEmpty() || BuildConfig.IS_DEMO_PACK_MODE)) {
                            HorizontalDivider(color = cs.divider)
                            OpenPackDomainSelectorSection(
                                title = "座舱 HUD 仪表包（HudRegistry）",
                                subtitle = "只读遥测投影 ≤10Hz、零模糊底托与等宽数字；安全控制层由宿主锁定",
                                packs = hudPacks,
                                activeSelectionKey = activeHudSelection,
                                allowHostDefaultOption = !BuildConfig.IS_DEMO_PACK_MODE,
                                hostDefaultLabel = "CycleStop 官方默认座舱 HUD",
                                rideFrozen = isRideActive,
                                fallbackNotice = hudFallbackNotice,
                                onSelectKey = onSelectHudPack,
                                onOpenExternalUrl = onOpenExternalUrl,
                            )
                        }
                    }
                    }

                    if (activeTab == SettingsModalTab.DIAGNOSTICS) {
                    // 4. System Diagnostics & ColorOS Keepalive
                    SettingsSectionCard(title = "系统诊断与保活") {
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = ":ride 隔离进程状态摘要",
                                    color = cs.ink,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = "连接=${if (rideState.bound) "已绑定" else "未绑定"} · PID=${rideState.rideProcessPid} · 引擎=${rideState.backend}",
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
                                Text(
                                    text = "控阻门禁=${if (rideState.controlEnabled) "就绪" else "已阻断"} · 待恢复 WAL=${rideState.pendingWalCount} · Tick P95=${rideState.tickP95Us}µs",
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
                            }
                        }

                        ColorOsKeepaliveCard()

                        if (onSetSceneRoamEnabled != null || (sceneRoamEnabled && onStartSceneRoam != null)) {
                            HorizontalDivider(color = cs.divider)
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("启用 3D 场景漫游调试入口", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                        Text(
                                            text = "开启后在赛段详情页显示 3D 漫游入口（免连接骑行台，不控阻、不记录）",
                                            color = cs.ink2,
                                            fontSize = 11.sp,
                                        )
                                    }
                                    if (onSetSceneRoamEnabled != null) {
                                        Spacer(modifier = Modifier.width(12.dp))
                                        Switch(
                                            checked = sceneRoamEnabled,
                                            onCheckedChange = onSetSceneRoamEnabled,
                                        )
                                    }
                                }
                                if (sceneRoamEnabled && onStartSceneRoam != null) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = if (isRideActive) {
                                                "骑行进行中暂不可切换漫游"
                                            } else {
                                                "快捷进入默认 3D 场景自由巡航与氛围切换"
                                            },
                                            color = cs.ink2,
                                            fontSize = 11.sp,
                                            modifier = Modifier.weight(1f),
                                        )
                                        OutlinedButton(
                                            onClick = onStartSceneRoam,
                                            enabled = !isRideActive,
                                            shape = RoundedCornerShape(CycleStopRadii.sm),
                                            modifier = Modifier.heightIn(min = 48.dp),
                                        ) {
                                            Text("进入 3D 漫游", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                        }

                        if (onOpenAboutAndNotices != null) {
                            val compactVersion = remember {
                                formatCycleStopVersion(
                                    version = BuildConfig.VERSION_NAME,
                                    build = BuildConfig.VERSION_CODE,
                                    format = CycleStopVersionFormat.COMPACT,
                                    platform = "Android",
                                )
                            }
                            HorizontalDivider(color = cs.divider)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    if (BuildConfig.IS_DEMO_PACK_MODE) Text(cn.cyclestop.cyclekit.auth.CommunityOAuthConfig.LABEL)
                                    Text("关于 CycleStop · 致谢与第三方声明", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                    Text("查看四类资产包完整署名、许可协议与 THIRD_PARTY_NOTICES", color = cs.ink2, fontSize = 11.sp)
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text(
                                        text = compactVersion,
                                        color = cs.ink3,
                                        style = CycleStopTypography.metricSmall.copy(
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Medium,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        maxLines = 1,
                                    )
                                    OutlinedButton(
                                        onClick = onOpenAboutAndNotices,
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                    ) {
                                        Text("查看致谢", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }

                        if (onOpenOflLicense != null && !BuildConfig.IS_DEMO_PACK_MODE) {
                            HorizontalDivider(color = cs.divider)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("开源字体与许可声明", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                    Text("Inter / Noto Serif SC · SIL Open Font License 1.1", color = cs.ink2, fontSize = 11.sp)
                                }
                                OutlinedButton(
                                    onClick = onOpenOflLicense,
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 40.dp),
                                ) {
                                    Text("查看许可", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }

                        if (showDebugLabEntry) {
                            HorizontalDivider(color = cs.divider)
                            if (onSelectDebugOriginLocal != null && onSelectDebugOriginProduction != null) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = "内嵌页面预览源（Debug 快捷切换）",
                                                color = cs.ink,
                                                fontSize = 13.sp,
                                                fontWeight = FontWeight.Bold,
                                            )
                                            Text(
                                                text = "当前：${debugDocumentOrigin.ifBlank { "https://auth.example.invalid" }}",
                                                color = if (debugOriginIsLocal) cs.ok else cs.ink2,
                                                fontSize = 11.sp,
                                                fontFamily = FontFamily.Monospace,
                                            )
                                        }
                                        if (debugOriginIsLocal) {
                                            Surface(
                                                color = cs.okSoft,
                                                shape = RoundedCornerShape(CycleStopRadii.pill),
                                            ) {
                                                Text(
                                                    text = "LOCAL 5173",
                                                    color = cs.ok,
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.ExtraBold,
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                                )
                                            }
                                        }
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        FilterChip(
                                            selected = !debugOriginIsLocal,
                                            onClick = onSelectDebugOriginProduction,
                                            colors = chipColors,
                                            label = {
                                                Text(
                                                    text = "正式服 (example.invalid)",
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            },
                                            modifier = Modifier.weight(1f),
                                        )
                                        FilterChip(
                                            selected = debugOriginIsLocal,
                                            onClick = onSelectDebugOriginLocal,
                                            colors = chipColors,
                                            label = {
                                                Text(
                                                    text = "本地 5173 (USB)",
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            },
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                                HorizontalDivider(color = cs.divider)
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "开发者调试实验室",
                                        color = cs.ink,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text(
                                        text = "仅 Debug 构建可见：BLE / M-Auth-B / Mock 联调工具",
                                        color = cs.ink2,
                                        fontSize = 11.sp,
                                    )
                                }
                                Button(
                                    onClick = {
                                        onDismiss()
                                        onOpenDebugLab()
                                    },
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.anchor,
                                        contentColor = cs.anchorInk,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.sm),
                                    modifier = Modifier.heightIn(min = 44.dp),
                                ) {
                                    Text("打开开发者调试实验室 (Debug Lab)", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                    }
                }
    }
}

@Composable
private fun SettingsSectionCard(
    title: String,
    content: @Composable () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.bg,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = title,
                color = cs.ink,
                fontSize = 14.sp,
                fontWeight = FontWeight.ExtraBold,
            )
            content()
        }
    }
}
