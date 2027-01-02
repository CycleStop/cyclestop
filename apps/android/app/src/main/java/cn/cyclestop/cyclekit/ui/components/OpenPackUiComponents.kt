package cn.cyclestop.cyclekit.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.packs.LoadedPack
import cn.cyclestop.cyclekit.packs.OpenPackHostState
import cn.cyclestop.cyclekit.packs.PackManifest
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.PackType
import cn.cyclestop.cyclekit.ui.CycleStopVersionFormat
import cn.cyclestop.cyclekit.ui.formatCycleStopVersion
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import kotlinx.coroutines.delay

/**
 * Host-assigned source badge pill.
 * Source is NEVER read from manifest self-declarations.
 */
@Composable
fun PackSourceBadge(
    source: PackSource,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val (bg, fg) = when (source) {
        PackSource.DEMO -> cs.infoSoft to cs.info
        PackSource.LOCAL -> cs.okSoft to cs.ok
        PackSource.OFFICIAL -> cs.redSoft to cs.red
    }
    Surface(
        color = bg,
        shape = RoundedCornerShape(CycleStopRadii.pill),
        modifier = modifier,
    ) {
        Text(
            text = source.badgeLabelZh,
            color = fg,
            fontSize = 10.sp,
            fontWeight = FontWeight.ExtraBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
        )
    }
}

/**
 * Compact author attribution line for selection cards across all 4 domains (`spec/asset-packs/v0.1` §2.2).
 * Never truncates or strips primary author name.
 */
@Composable
fun PackCardAuthorLine(
    manifest: PackManifest,
    source: PackSource,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PackSourceBadge(source = source)
        Text(
            text = "作者：${manifest.formatCardAuthorLine()} · ${manifest.license}",
            color = cs.ink2,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

/**
 * Full verbatim attribution & rights detail card for Scene Detail, Pack Selection Detail,
 * and the independent About / Acknowledgments view.
 */
@Composable
fun PackAttributionDetailBlock(
    manifest: PackManifest,
    source: PackSource,
    digest: String? = null,
    onOpenExternalUrl: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.subtle,
        shape = RoundedCornerShape(CycleStopRadii.md),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${manifest.displayName(preferZh = true)} · v${manifest.version}",
                    color = cs.ink,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(6.dp))
                PackSourceBadge(source = source)
            }

            Text(
                text = "作者：${manifest.author.name}" +
                    (manifest.author.role?.let { "（$it）" }.orEmpty()) +
                    " · 许可：${manifest.license}",
                color = cs.ink,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold,
            )

            if (manifest.contributors.isNotEmpty()) {
                val contribSummary = manifest.contributors.joinToString("、") { c ->
                    buildString {
                        append(c.name)
                        append("（")
                        append(c.role)
                        append("）")
                        if (!c.contributionNote.isNullOrBlank()) {
                            append("：")
                            append(c.contributionNote)
                        }
                    }
                }
                Text(
                    text = "贡献者：$contribSummary",
                    color = cs.ink2,
                    fontSize = 11.sp,
                )
            }

            if (!manifest.contributionNote.isNullOrBlank()) {
                Text(
                    text = "贡献说明：${manifest.contributionNote}",
                    color = cs.ink2,
                    fontSize = 11.sp,
                )
            }

            if (manifest.rights.isNotEmpty()) {
                val rightsSummary = manifest.rights.joinToString("；") { r ->
                    "${r.holder}（${r.license} / ${r.source}）" +
                        (r.attributionText?.let { " — $it" }.orEmpty())
                }
                Text(
                    text = "权利与来源：$rightsSummary",
                    color = cs.ink3,
                    fontSize = 10.5.sp,
                )
            }

            val links = buildList {
                manifest.author.homepage?.let { add("作者主页" to it) }
                manifest.author.repository?.let { add("作者仓库" to it) }
                manifest.homepage?.takeIf { it != manifest.author.homepage }?.let { add("项目主页" to it) }
                manifest.repository?.takeIf { it != manifest.author.repository }?.let { add("资产仓库" to it) }
            }
            if (links.isNotEmpty()) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    links.forEach { (label, url) ->
                        Text(
                            text = "$label ↗",
                            color = cs.info,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(CycleStopRadii.xs))
                                .clickable(enabled = onOpenExternalUrl != null) {
                                    onOpenExternalUrl?.invoke(url)
                                }
                                .padding(horizontal = 2.dp, vertical = 2.dp),
                        )
                    }
                }
            }

            if (!digest.isNullOrBlank()) {
                Text(
                    text = "摘要：${digest.take(24)}…",
                    color = cs.ink3,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }
    }
}

/**
 * Build 904 Dual-Slot Skin Selector: binds one Light skin and one Dark skin independently,
 * with clear active-slot badges, 4-swatch token previews, and instant WYSIWYG switching in manual mode.
 */
@Composable
fun DualSlotSkinPackSelectorSection(
    packs: List<LoadedPack<cn.cyclestop.cyclekit.packs.SkinPackEntry>>,
    resolvedDarkTheme: Boolean,
    themeMode: cn.cyclestop.cyclekit.hudv2.AppThemeMode,
    lightSelectionKey: PackSelectionKey?,
    darkSelectionKey: PackSelectionKey?,
    rideFrozen: Boolean,
    fallbackNotice: String? = null,
    onSelectSkinForSlot: (isDarkSlot: Boolean, key: PackSelectionKey) -> Unit,
    onSetThemeMode: ((cn.cyclestop.cyclekit.hudv2.AppThemeMode) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    if (packs.isEmpty()) return
    val lightPacks = packs.filter { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it).supportsLight }
    val darkPacks = packs.filter { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it).supportsDark }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "全应用皮肤双槽绑定（亮 / 暗分别绑定一套）",
                    color = cs.ink,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "全应用窗口、弹窗、抽屉与内嵌页面随当前生效槽位同步换肤",
                    color = cs.ink2,
                    fontSize = 11.sp,
                )
            }
            if (rideFrozen) {
                Surface(color = cs.warnSoft, shape = RoundedCornerShape(CycleStopRadii.pill)) {
                    Text(
                        text = "骑行中已冻结",
                        color = cs.warn,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }
        }

        if (!fallbackNotice.isNullOrBlank()) {
            Surface(color = cs.warnSoft, shape = RoundedCornerShape(CycleStopRadii.sm), modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = fallbackNotice,
                    color = cs.warn,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
            }
        }

        @Composable
        fun renderSlotGroup(
            title: String,
            isDarkSlot: Boolean,
            isSlotActive: Boolean,
            slotPacks: List<LoadedPack<cn.cyclestop.cyclekit.packs.SkinPackEntry>>,
            selectedKey: PackSelectionKey?,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(text = title, color = cs.ink, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                    Surface(
                        color = if (isSlotActive) cs.okSoft else cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.pill),
                    ) {
                        Text(
                            text = if (isSlotActive) "当前生效槽位" else "备用槽位",
                            color = if (isSlotActive) cs.ok else cs.ink2,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                }
                slotPacks.forEach { pack ->
                    val selected = selectedKey == pack.selectionKey
                    val tokens = pack.entry.tokensForMode(isDarkSlot)
                    val swatches = listOf("window.background", "surface.primary", "accent.primary", "text.primary")
                        .mapNotNull { key -> cn.cyclestop.cyclekit.ui.theme.ThemeSkinCompiler.parseComposeColor(tokens[key]) }
                    Surface(
                        color = if (selected) cs.redSoft else cs.card,
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        border = BorderStroke(if (selected) 1.5.dp else 1.dp, if (selected) cs.red else cs.border),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.md))
                            .clickable(enabled = !rideFrozen) {
                                onSelectSkinForSlot(isDarkSlot, pack.selectionKey)
                                if (onSetThemeMode != null && themeMode != cn.cyclestop.cyclekit.hudv2.AppThemeMode.SYSTEM) {
                                    if (isDarkSlot && themeMode == cn.cyclestop.cyclekit.hudv2.AppThemeMode.LIGHT) {
                                        onSetThemeMode(cn.cyclestop.cyclekit.hudv2.AppThemeMode.DARK)
                                    } else if (!isDarkSlot && themeMode == cn.cyclestop.cyclekit.hudv2.AppThemeMode.DARK) {
                                        onSetThemeMode(cn.cyclestop.cyclekit.hudv2.AppThemeMode.LIGHT)
                                    }
                                }
                            },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                                        swatches.forEach { col ->
                                            Box(
                                                modifier = Modifier
                                                    .width(14.dp)
                                                    .height(14.dp)
                                                    .clip(RoundedCornerShape(3.dp))
                                                    .background(col),
                                            )
                                        }
                                    }
                                    Text(
                                        text = pack.manifest.displayName(preferZh = true),
                                        color = if (selected) cs.red else cs.ink,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                PackCardAuthorLine(manifest = pack.manifest, source = pack.source)
                            }
                            if (selected) {
                                Surface(
                                    color = if (isSlotActive) cs.okSoft else cs.infoSoft,
                                    shape = RoundedCornerShape(CycleStopRadii.pill),
                                ) {
                                    Text(
                                        text = if (isSlotActive) "已启用" else "已绑定",
                                        color = if (isSlotActive) cs.ok else cs.info,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (lightPacks.isNotEmpty()) {
            renderSlotGroup(
                title = "亮色模式绑定皮肤",
                isDarkSlot = false,
                isSlotActive = !resolvedDarkTheme,
                slotPacks = lightPacks,
                selectedKey = lightSelectionKey,
            )
        }
        if (darkPacks.isNotEmpty()) {
            renderSlotGroup(
                title = "暗色模式绑定皮肤",
                isDarkSlot = true,
                isSlotActive = resolvedDarkTheme,
                slotPacks = darkPacks,
                selectedKey = darkSelectionKey,
            )
        }
    }
}

/**
 * Reusable domain pack selector section (for Rider, Skin/Theme, and HUD domains) with verbatim
 * manifest attribution, ride-time selection freeze notice, and optional built-in official default.
 */
@Composable
fun <T> OpenPackDomainSelectorSection(
    title: String,
    subtitle: String,
    packs: List<LoadedPack<T>>,
    activeSelectionKey: PackSelectionKey?,
    allowHostDefaultOption: Boolean,
    hostDefaultLabel: String,
    rideFrozen: Boolean,
    fallbackNotice: String? = null,
    onSelectKey: (PackSelectionKey?) -> Unit,
    onOpenExternalUrl: ((String) -> Unit)? = null,
    previewContent: (@Composable (LoadedPack<T>) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    var expandedPackDigest by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(text = title, color = cs.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                Text(text = subtitle, color = cs.ink2, fontSize = 11.sp)
            }
            if (rideFrozen) {
                Surface(
                    color = cs.warnSoft,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = "骑行中已冻结",
                        color = cs.warn,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }
        }

        if (!fallbackNotice.isNullOrBlank()) {
            Surface(
                color = cs.warnSoft,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = fallbackNotice,
                    color = cs.warn,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
            }
        }

        if (allowHostDefaultOption) {
            val isDefaultSelected = activeSelectionKey == null
            Surface(
                color = if (isDefaultSelected) cs.redSoft else cs.card,
                shape = RoundedCornerShape(CycleStopRadii.md),
                border = BorderStroke(if (isDefaultSelected) 1.5.dp else 1.dp, if (isDefaultSelected) cs.red else cs.border),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.md))
                    .clickable(enabled = !rideFrozen) { onSelectKey(null) },
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = hostDefaultLabel,
                            color = if (isDefaultSelected) cs.red else cs.ink,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "CycleStop 宿主默认内置",
                            color = cs.ink2,
                            fontSize = 11.sp,
                        )
                    }
                    PackSourceBadge(source = PackSource.OFFICIAL)
                }
            }
        }

        if (packs.isEmpty()) {
            Text(
                text = "暂无已安装的开放资产包",
                color = cs.ink3,
                fontSize = 11.5.sp,
                modifier = Modifier.padding(vertical = 4.dp),
            )
        } else {
            packs.forEach { pack ->
                val selected = activeSelectionKey == pack.selectionKey
                val expanded = expandedPackDigest == pack.digest
                Surface(
                    color = if (selected) cs.redSoft else cs.card,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(if (selected) 1.5.dp else 1.dp, if (selected) cs.red else cs.border),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.md))
                        .clickable(enabled = !rideFrozen) { onSelectKey(pack.selectionKey) },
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
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Text(
                                    text = "${pack.manifest.displayName(preferZh = true)} · v${pack.manifest.version}",
                                    color = if (selected) cs.red else cs.ink,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                PackCardAuthorLine(manifest = pack.manifest, source = pack.source)
                            }
                            Text(
                                text = if (expanded) "收起署名" else "署名详情",
                                color = cs.info,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(CycleStopRadii.xs))
                                    .clickable {
                                        expandedPackDigest = if (expanded) null else pack.digest
                                    }
                                    .padding(horizontal = 6.dp, vertical = 4.dp),
                            )
                        }

                        if (previewContent != null) {
                            previewContent(pack)
                        }

                        if (expanded) {
                            PackAttributionDetailBlock(
                                manifest = pack.manifest,
                                source = pack.source,
                                digest = pack.digest,
                                onOpenExternalUrl = onOpenExternalUrl,
                            )
                        }
                    }
                }
            }
        }
    }
}

private enum class AboutModalTab(val labelZh: String) {
    CREDITS("致谢与资产署名"),
    NOTICES("第三方开源声明"),
    DIAGNOSTICS("校验与诊断"),
}

/**
 * Independent 「关于 / 致谢与贡献者」 & Third-Party Notices modal (`spec/asset-packs/v0.1` §2.2).
 * Displays verbatim attribution from real loaded manifests across all 4 domains (`scene`, `rider`,
 * `skin`, `hud`) plus readable `THIRD_PARTY_NOTICES.generated.txt` full text and quarantine diagnostics.
 */
@Composable
fun OpenPacksAboutDialog(
    hostState: OpenPackHostState,
    oflLicenseText: String? = null,
    onOpenExternalUrl: ((String) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    var activeTab by remember { mutableStateOf(AboutModalTab.CREDITS) }
    val clipboardManager = LocalClipboardManager.current
    val haptic = LocalHapticFeedback.current
    val fullVersionText = remember {
        formatCycleStopVersion(
            version = BuildConfig.VERSION_NAME,
            build = BuildConfig.VERSION_CODE,
            format = CycleStopVersionFormat.FULL,
            platform = "Android",
        )
    }
    val copyableVersionText = remember {
        formatCycleStopVersion(
            version = BuildConfig.VERSION_NAME,
            build = BuildConfig.VERSION_CODE,
            format = CycleStopVersionFormat.COPYABLE,
            platform = "Android",
        )
    }
    var copiedVersion by remember { mutableStateOf(false) }
    LaunchedEffect(copiedVersion) {
        if (copiedVersion) {
            delay(1800)
            copiedVersion = false
        }
    }

    CycleStopCenteredModal(
        onDismiss = onDismiss,
        maxWidth = 760.dp,
        widthFraction = 0.88f,
        maxHeightFraction = 0.86f,
    ) { dismissModal ->
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = if (BuildConfig.IS_DEMO_PACK_MODE) cn.cyclestop.cyclekit.auth.CommunityOAuthConfig.LABEL
                        else "关于 CycleStop · 致谢与第三方声明",
                    color = cs.ink,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        modifier = Modifier
                            .heightIn(min = 32.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                            .semantics { contentDescription = "复制版本号 $fullVersionText" }
                            .clickable {
                                clipboardManager.setText(AnnotatedString(copyableVersionText))
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                copiedVersion = true
                            }
                            .padding(end = 2.dp),
                    ) {
                        Text(
                            text = if (copiedVersion) "已复制版本号 ✓" else fullVersionText,
                            color = if (copiedVersion) cs.ok else cs.ink2,
                            style = CycleStopTypography.metricSmall.copy(
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                fontFeatureSettings = "tnum",
                            ),
                            maxLines = 1,
                        )
                        if (!copiedVersion) {
                            WorkbenchIcon(
                                imageVector = WorkbenchIcons.Copy,
                                contentDescription = null,
                                tint = cs.ink3.copy(alpha = 0.50f),
                                size = 12.dp,
                            )
                        }
                    }
                    Text(
                        text = "· 构建模式：${if (BuildConfig.IS_DEMO_PACK_MODE) "公开示范 (demo)" else "官方发行 (official)"} · support@cyclestop.cn",
                        color = cs.ink2,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            OutlinedButton(
                onClick = dismissModal,
                shape = RoundedCornerShape(CycleStopRadii.sm),
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("关闭", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
            }
        }

        HorizontalDivider(color = cs.divider)

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 8.dp)
                .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                .padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            AboutModalTab.entries.forEach { tab ->
                val selected = activeTab == tab
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 42.dp)
                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                        .background(if (selected) cs.card else Color.Transparent)
                        .clickable { activeTab = tab },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = tab.labelZh,
                        color = if (selected) cs.ink else cs.ink2,
                        fontSize = 12.5.sp,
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
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (activeTab) {
                AboutModalTab.CREDITS -> {
                    val allPacks = hostState.snapshot.allLoadedPacks()
                    Text(
                        text = "以下署名信息直接读取自各已加载资产包的真实 manifest.json，按规范原样展示作者、贡献者、贡献说明、许可与权利来源。",
                        color = cs.ink2,
                        fontSize = 11.5.sp,
                    )
                    if (allPacks.isEmpty()) {
                        Text(
                            text = "当前未加载开放资产包。",
                            color = cs.ink3,
                            fontSize = 12.sp,
                        )
                    } else {
                        PackType.entries.forEach { domain ->
                            val domainPacks = allPacks.filter { it.manifest.type == domain }
                            if (domainPacks.isNotEmpty()) {
                                Text(
                                    text = "${domain.displayLabelZh}资产包（${domainPacks.size}）",
                                    color = cs.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                )
                                domainPacks.forEach { pack ->
                                    PackAttributionDetailBlock(
                                        manifest = pack.manifest,
                                        source = pack.source,
                                        digest = pack.digest,
                                        onOpenExternalUrl = onOpenExternalUrl,
                                    )
                                }
                            }
                        }
                    }
                }

                AboutModalTab.NOTICES -> {
                    val notices = hostState.snapshot.thirdPartyNoticesText.trim()
                    if (notices.isNotEmpty()) {
                        Text(
                            text = "THIRD_PARTY_NOTICES（内置开放组件与依赖许可声明）",
                            color = cs.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = notices,
                                color = cs.ink,
                                fontSize = 10.5.sp,
                                lineHeight = 15.sp,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.padding(12.dp),
                            )
                        }
                    } else {
                        Text(
                            text = "未检测到内置 open-packs/THIRD_PARTY_NOTICES.generated.txt（请确认已执行资产包同步）。",
                            color = cs.warn,
                            fontSize = 12.sp,
                        )
                    }

                    if (!oflLicenseText.isNullOrBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "SIL Open Font License 1.1（官方发行版字体许可）",
                            color = cs.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.border),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = oflLicenseText,
                                color = cs.ink2,
                                fontSize = 10.5.sp,
                                lineHeight = 15.sp,
                                modifier = Modifier.padding(12.dp),
                            )
                        }
                    }
                }

                AboutModalTab.DIAGNOSTICS -> {
                    val diags = hostState.snapshot.diagnostics
                    val fallbacks = hostState.fallbackNotices
                    Text(
                        text = "索引状态：${if (hostState.snapshot.indexLoaded) "已校验加载" else "未发现内置索引"} · 隔离异常：${diags.size} · 域回退：${fallbacks.size}",
                        color = cs.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    if (fallbacks.isNotEmpty()) {
                        fallbacks.forEach { (type, msg) ->
                            Surface(
                                color = cs.warnSoft,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    text = "[${type.displayLabelZh}回退] $msg",
                                    color = cs.warn,
                                    fontSize = 11.sp,
                                    modifier = Modifier.padding(10.dp),
                                )
                            }
                        }
                    }
                    if (diags.isEmpty()) {
                        Text(
                            text = "所有已发现资产包均通过完整性、路径安全、权限白名单与对比度/性能预算校验。",
                            color = cs.ok,
                            fontSize = 11.5.sp,
                        )
                    } else {
                        diags.forEach { d ->
                            Surface(
                                color = cs.subtle,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                border = BorderStroke(1.dp, cs.border),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(10.dp),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = "${d.code} · ${d.source.badgeLabelZh} · ${d.path}",
                                        color = cs.red,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text(text = d.message, color = cs.ink2, fontSize = 11.sp)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
