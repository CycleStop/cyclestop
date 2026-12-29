package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.DeviceDotState
import cn.cyclestop.cyclekit.ui.components.CycleStopBrandMark
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.resolveHrDotState
import cn.cyclestop.cyclekit.ui.resolveSensorDotState
import cn.cyclestop.cyclekit.ui.resolveTrainerDotState
import cn.cyclestop.cyclekit.ui.theme.CycleStopColors
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesState
import java.util.Locale

val CYCLEKIT_RAIL_WIDTH = 54.dp

/**
 * Dual-source physical display cutout snapshot combining standard `WindowInsets.displayCutout`
 * with `activity.display?.cutout` (API 29+) so OEM ROMs (such as OPPO ColorOS Android 15) that
 * zero out `InsetsState.mDisplayCutout` for edge-to-edge apps still report the true camera hole.
 */
@Immutable
data class PhysicalDisplayCutoutInfo(
    val leftInsetDp: Float = 0f,
    val leftHoleTopDp: Float = 0f,
    val leftHoleBottomDp: Float = 0f,
    val rightInsetDp: Float = 0f,
) {
    val leftHoleHeightDp: Float
        get() = (leftHoleBottomDp - leftHoleTopDp).coerceAtLeast(0f)

    companion object {
        val NONE = PhysicalDisplayCutoutInfo()
    }
}

val LocalPhysicalDisplayCutout = staticCompositionLocalOf { PhysicalDisplayCutoutInfo.NONE }

enum class CycleKitRailCutoutStrategy {
    /** No left cutout present; standard `54dp` Rail with symmetric `13dp` group divider. */
    NONE,
    /**
     * Strategy B (preferred for centered punch-hole tablets like OPPO Pad Mini):
     * Keeps Rail strictly `54dp` wide with zero wasted left margin by sizing the gap between the
     * upper 3 channels (今日/课程/赛段) and lower 3 channels (日历/活动/功率) so the camera lens
     * falls cleanly in the whitespace gap with >= `8dp` clearance above and below.
     */
    SPLIT_AROUND_CENTER_HOLE,
    /**
     * Strategy A (automatic fallback for wide / tall / off-center notches):
     * Extends `cs.topbar` background across the left cutout and shifts the `54dp` Rail column
     * right by `leftInsetDp` so no icon or label ever intersects the cutout.
     */
    WIDEN_RAIL_LEFT,
}

@Immutable
data class CycleKitRailCutoutPlan(
    val strategy: CycleKitRailCutoutStrategy,
    val railStartPaddingDp: Float,
    val groupSplitGapTopDp: Float,
    val groupSplitGapBottomDp: Float,
    val rightSafePaddingDp: Float,
) {
    val totalRailWidthDp: Float
        get() = CYCLEKIT_RAIL_WIDTH.value + railStartPaddingDp
}

/**
 * Pure JVM layout solver for adaptive left-rail camera cutout avoidance.
 */
object CycleKitRailCutoutLayout {
    const val TOP_PADDING_DP = 8f
    const val BOTTOM_PADDING_DP = 8f
    const val BRAND_HEIGHT_DP = 44f
    const val BRAND_GAP_DP = 6f
    const val CHANNEL_ITEM_HEIGHT_DP = 44f
    const val CHANNEL_ITEM_GAP_DP = 2f
    const val TOOL_ITEM_HEIGHT_DP = 38f
    const val TOOL_ITEM_GAP_DP = 4f
    const val MIN_TOOLS_SPACER_DP = 8f
    const val CUTOUT_CLEARANCE_DP = 8f
    const val MAX_SPLIT_HOLE_HEIGHT_DP = 80f

    /** Top padding + BrandMark + gap + 3 upper channel buttons = `194dp`. */
    const val UPPER_BLOCK_HEIGHT_DP: Float =
        TOP_PADDING_DP + BRAND_HEIGHT_DP + BRAND_GAP_DP + (3 * CHANNEL_ITEM_HEIGHT_DP) + (2 * CHANNEL_ITEM_GAP_DP)

    /** 3 lower channel buttons (`136dp`) + min spacer (`8dp`) + 3 bottom tools (`122dp`) + bottom padding (`8dp`) = `274dp`. */
    const val LOWER_BLOCK_MIN_HEIGHT_DP: Float =
        (3 * CHANNEL_ITEM_HEIGHT_DP) + (2 * CHANNEL_ITEM_GAP_DP) +
            MIN_TOOLS_SPACER_DP +
            (3 * TOOL_ITEM_HEIGHT_DP) + (2 * TOOL_ITEM_GAP_DP) +
            BOTTOM_PADDING_DP

    fun resolve(
        screenHeightDp: Float,
        topInsetDp: Float,
        bottomInsetDp: Float,
        cutout: PhysicalDisplayCutoutInfo,
    ): CycleKitRailCutoutPlan {
        val rightSafe = cutout.rightInsetDp.coerceAtLeast(0f)
        if (cutout.leftInsetDp <= 0.5f) {
            return CycleKitRailCutoutPlan(
                strategy = CycleKitRailCutoutStrategy.NONE,
                railStartPaddingDp = 0f,
                groupSplitGapTopDp = 6f,
                groupSplitGapBottomDp = 6f,
                rightSafePaddingDp = rightSafe,
            )
        }

        val usableHeight = (screenHeightDp - topInsetDp - bottomInsetDp).coerceAtLeast(0f)
        val holeHeight = cutout.leftHoleHeightDp
        val hasBoundedHole = holeHeight in 1f..(MAX_SPLIT_HOLE_HEIGHT_DP - 0.01f)
        val localHoleTop = (cutout.leftHoleTopDp - topInsetDp).coerceAtLeast(0f)
        val localHoleBottom = (cutout.leftHoleBottomDp - topInsetDp).coerceAtLeast(localHoleTop)

        val upperFitsAboveHole = localHoleTop >= (UPPER_BLOCK_HEIGHT_DP + CUTOUT_CLEARANCE_DP)
        val lowerStartY = localHoleBottom + CUTOUT_CLEARANCE_DP
        val lowerFitsBelowHole = (usableHeight - lowerStartY) >= LOWER_BLOCK_MIN_HEIGHT_DP

        if (hasBoundedHole && upperFitsAboveHole && lowerFitsBelowHole) {
            val totalGapBetweenGroups = (lowerStartY - UPPER_BLOCK_HEIGHT_DP).coerceAtLeast(13f)
            // Place the subtle 1dp divider cleanly above the camera hole so it never touches the lens.
            val dividerOffsetFromUpper = ((localHoleTop - UPPER_BLOCK_HEIGHT_DP) * 0.45f)
                .coerceIn(6f, (totalGapBetweenGroups - 7f).coerceAtLeast(6f))
            val gapAfterDivider = (totalGapBetweenGroups - dividerOffsetFromUpper - 1f).coerceAtLeast(6f)
            return CycleKitRailCutoutPlan(
                strategy = CycleKitRailCutoutStrategy.SPLIT_AROUND_CENTER_HOLE,
                railStartPaddingDp = 0f,
                groupSplitGapTopDp = dividerOffsetFromUpper,
                groupSplitGapBottomDp = gapAfterDivider,
                rightSafePaddingDp = rightSafe,
            )
        }

        return CycleKitRailCutoutPlan(
            strategy = CycleKitRailCutoutStrategy.WIDEN_RAIL_LEFT,
            railStartPaddingDp = cutout.leftInsetDp.coerceAtLeast(0f),
            groupSplitGapTopDp = 6f,
            groupSplitGapBottomDp = 6f,
            rightSafePaddingDp = rightSafe,
        )
    }
}

/**
 * Resolves compact avatar badge initials (up to 2 uppercase characters, e.g. `QY`) for the Rail.
 */
fun resolveRailAvatarInitials(accountState: AccountSessionState): String {
    if (!accountState.isAuthenticated) return "登"
    val trimmed = accountState.displayName.trim()
    if (trimmed.isEmpty()) return "CS"
    val parts = trimmed.split(Regex("""\s+""")).filter { it.isNotEmpty() }
    if (parts.size >= 2) {
        val c1 = String(Character.toChars(parts[0].codePointAt(0)))
        val c2 = String(Character.toChars(parts[1].codePointAt(0)))
        return (c1 + c2).uppercase(Locale.ROOT)
    }
    val cps = buildList {
        var i = 0
        while (i < trimmed.length && size < 2) {
            val cp = trimmed.codePointAt(i)
            add(cp)
            i += Character.charCount(cp)
        }
    }
    // Single CJK character looks cleaner than 2 wide CJK glyphs inside a 30dp circle.
    val first = cps.first()
    if (first >= 0x2E80) {
        return String(Character.toChars(first))
    }
    return cps.joinToString("") { String(Character.toChars(it)) }.uppercase(Locale.ROOT)
}

/**
 * Aggregates trainer, heart-rate, and auxiliary sensor states into the single Rail Bluetooth dot.
 */
fun resolveRailBluetoothDotState(rideState: RideUiSnapshot): DeviceDotState {
    val trainer = resolveTrainerDotState(rideState)
    val hr = resolveHrDotState(rideState)
    val sensor = resolveSensorDotState(rideState)
    return when {
        trainer == DeviceDotState.ERR -> DeviceDotState.ERR
        trainer == DeviceDotState.WARN -> DeviceDotState.WARN
        trainer == DeviceDotState.OK || hr == DeviceDotState.OK || sensor == DeviceDotState.OK -> DeviceDotState.OK
        else -> DeviceDotState.OFF
    }
}

/**
 * CycleStop 6-Channel Tablet Shell (`54dp` left compact labeled Rail + Z2 bottom-right `D1` arc fan).
 *
 * - Wide (`>= 600dp`, e.g. OPPO Pad Mini `960×640dp` landscape): Fixed `54dp` left Rail with A1 mark,
 *   3|3 grouped channels (`今日·课程·赛段 ｜ 日历·活动·功率`), and bottom Bluetooth/Theme/Avatar tools.
 * - Narrow (`< 600dp` split-screen): Compact bottom navigation bar with top tool strip.
 * - Z2 `RadialD1Navigation` floats inside the right content stage (`906dp`) and automatically hides
 *   when [OverlayStackState.isD1Hidden] returns `true`.
 */
@Composable
fun CycleKitRailShell(
    activeChannel: CycleKitChannel,
    onRequestSelectChannel: (CycleKitChannel) -> Unit,
    overlayStack: OverlayStackState,
    rideState: RideUiSnapshot,
    accountState: AccountSessionState,
    preferencesState: CycleKitPreferencesState,
    isEngineActivityActive: Boolean = false,
    isSquadCountdownActive: Boolean = false,
    hasAppUpdate: Boolean = false,
    appUpdateDismissed: Boolean = false,
    devicesOpen: Boolean = false,
    onOpenDevices: () -> Unit,
    onToggleTheme: () -> Unit,
    onOpenAvatarSheet: () -> Unit,
    onRadialStateChanged: (RadialD1State) -> Unit = {},
    topRightChrome: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier,
    content: @Composable (Modifier) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val config = LocalConfiguration.current
    val isWide = config.screenWidthDp >= 600
    val layoutDirection = LocalLayoutDirection.current

    val btDotState = resolveRailBluetoothDotState(rideState)
    val showUpdateDot = AppUpdateBadgePolicy.shouldShowUpdateDot(
        hasUpdate = hasAppUpdate,
        dismissed = appUpdateDismissed,
        isEngineActivityActive = isEngineActivityActive,
        isSquadCountdownActive = isSquadCountdownActive,
    )
    val d1Hidden = overlayStack.isD1Hidden(activeChannel)

    if (isWide) {
        val safePadding = WindowInsets.safeDrawing.asPaddingValues()
        val cutoutPadding = WindowInsets.displayCutout.asPaddingValues()
        val physicalCutout = LocalPhysicalDisplayCutout.current
        val mergedCutout = PhysicalDisplayCutoutInfo(
            leftInsetDp = maxOf(
                physicalCutout.leftInsetDp,
                cutoutPadding.calculateLeftPadding(layoutDirection).value,
            ),
            leftHoleTopDp = physicalCutout.leftHoleTopDp,
            leftHoleBottomDp = physicalCutout.leftHoleBottomDp,
            rightInsetDp = maxOf(
                physicalCutout.rightInsetDp,
                cutoutPadding.calculateRightPadding(layoutDirection).value,
            ),
        )
        val cutoutPlan = CycleKitRailCutoutLayout.resolve(
            screenHeightDp = config.screenHeightDp.toFloat(),
            topInsetDp = safePadding.calculateTopPadding().value,
            bottomInsetDp = safePadding.calculateBottomPadding().value,
            cutout = mergedCutout,
        )

        Row(
            modifier = modifier
                .fillMaxSize()
                .background(cs.bg)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical)),
        ) {
            // Z1: Persistent Left Compact Labeled Rail (elevated zIndex so stage transforms never occlude it)
            Surface(
                color = cs.topbar,
                modifier = Modifier
                    .width(cutoutPlan.totalRailWidthDp.dp)
                    .fillMaxHeight()
                    .zIndex(10f),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(
                            start = cutoutPlan.railStartPaddingDp.dp,
                            top = CycleKitRailCutoutLayout.TOP_PADDING_DP.dp,
                            bottom = CycleKitRailCutoutLayout.BOTTOM_PADDING_DP.dp,
                        ),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    // Top A1 Brand Mark -> returns to TODAY
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(RoundedCornerShape(CycleStopRadii.sm))
                            .clickable(enabled = !isEngineActivityActive) {
                                onRequestSelectChannel(CycleKitChannel.TODAY)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        CycleStopBrandMark(size = 28.dp, isDark = cs.isDark)
                    }

                    Spacer(modifier = Modifier.height(CycleKitRailCutoutLayout.BRAND_GAP_DP.dp))

                    // Upper group: 今日 · 课程 · 赛段
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CycleKitRailCutoutLayout.CHANNEL_ITEM_GAP_DP.dp),
                    ) {
                        CycleKitChannel.entries
                            .filter { it.group == ChannelGroup.RIDE_DEPARTURE }
                            .forEach { channel ->
                                RailChannelButton(
                                    channel = channel,
                                    selected = activeChannel == channel,
                                    enabled = !isEngineActivityActive,
                                    onClick = { onRequestSelectChannel(channel) },
                                )
                            }
                    }

                    // 22dp × 1dp centered group divider (auto-expanded around centered left camera lens in Strategy B)
                    Spacer(modifier = Modifier.height(cutoutPlan.groupSplitGapTopDp.dp))
                    Box(
                        modifier = Modifier
                            .width(22.dp)
                            .height(1.dp)
                            .background(cs.divider),
                    )
                    Spacer(modifier = Modifier.height(cutoutPlan.groupSplitGapBottomDp.dp))

                    // Lower group: 日历 · 活动 · 功率
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CycleKitRailCutoutLayout.CHANNEL_ITEM_GAP_DP.dp),
                    ) {
                        CycleKitChannel.entries
                            .filter { it.group == ChannelGroup.TRAIN_ANALYZE }
                            .forEach { channel ->
                                RailChannelButton(
                                    channel = channel,
                                    selected = activeChannel == channel,
                                    enabled = !isEngineActivityActive,
                                    onClick = { onRequestSelectChannel(channel) },
                                )
                            }
                    }

                    Spacer(modifier = Modifier.weight(1f))

                    // Bottom tools: Bluetooth | Theme | Independent QY Avatar Sheet trigger
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(CycleKitRailCutoutLayout.TOOL_ITEM_GAP_DP.dp),
                    ) {
                        RailBluetoothButton(
                            state = btDotState,
                            active = devicesOpen,
                            onClick = onOpenDevices,
                        )

                        RailToolIconButton(
                            icon = if (preferencesState.darkTheme) WorkbenchIcons.Sun else WorkbenchIcons.Moon,
                            contentDescription = if (preferencesState.darkTheme) "切换浅色外观" else "切换深色外观",
                            onClick = onToggleTheme,
                        )

                        RailAvatarButton(
                            initials = resolveRailAvatarInitials(accountState),
                            isAuthenticated = accountState.isAuthenticated,
                            showUpdateDot = showUpdateDot,
                            onClick = onOpenAvatarSheet,
                        )
                    }
                }
            }

            VerticalDivider(
                color = cs.border,
                thickness = 1.dp,
                modifier = Modifier.zIndex(10f),
            )

            // Z0 Content Stage + Z2 Floating Top-Right Light Pills + Z2 Floating D1 Bezel Fan
            // `.clipToBounds()` guarantees 3D arc galleries / bounce fans can never bleed over the Left Rail.
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .background(cs.bg)
                    .clipToBounds(),
            ) {
                content(
                    Modifier
                        .fillMaxSize()
                        .padding(end = cutoutPlan.rightSafePaddingDp.dp),
                )

                if (topRightChrome != null) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(top = 6.dp, end = 14.dp + cutoutPlan.rightSafePaddingDp.dp),
                    ) {
                        topRightChrome()
                    }
                }

                RadialD1Navigation(
                    activeChannel = activeChannel,
                    hidden = d1Hidden,
                    onSelectChannel = { target -> onRequestSelectChannel(target) },
                    onStateChanged = onRadialStateChanged,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(end = cutoutPlan.rightSafePaddingDp.dp),
                )
            }
        }
    } else {
        // Narrow split-screen (< 600dp) adaptive fallback
        Scaffold(
            modifier = modifier
                .fillMaxSize()
                .background(cs.bg)
                .windowInsetsPadding(WindowInsets.safeDrawing),
            containerColor = cs.bg,
            topBar = {
                Surface(color = cs.topbar, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .padding(horizontal = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(CycleStopRadii.sm))
                                    .clickable(enabled = !isEngineActivityActive) {
                                        onRequestSelectChannel(CycleKitChannel.TODAY)
                                    }
                                    .padding(horizontal = 4.dp, vertical = 4.dp),
                            ) {
                                CycleStopBrandMark(size = 24.dp, isDark = cs.isDark)
                                Text(
                                    text = "CycleStop",
                                    style = CycleStopTypography.brandWordmark,
                                    fontSize = 16.sp,
                                    color = cs.ink,
                                )
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                RailBluetoothButton(
                                    state = btDotState,
                                    active = devicesOpen,
                                    onClick = onOpenDevices,
                                )
                                RailToolIconButton(
                                    icon = if (preferencesState.darkTheme) WorkbenchIcons.Sun else WorkbenchIcons.Moon,
                                    contentDescription = if (preferencesState.darkTheme) "切换浅色外观" else "切换深色外观",
                                    onClick = onToggleTheme,
                                )
                                RailAvatarButton(
                                    initials = resolveRailAvatarInitials(accountState),
                                    isAuthenticated = accountState.isAuthenticated,
                                    showUpdateDot = showUpdateDot,
                                    onClick = onOpenAvatarSheet,
                                )
                            }
                        }
                        HorizontalDivider(color = cs.border, thickness = 1.dp)
                    }
                }
            },
            bottomBar = {
                NavigationBar(
                    containerColor = cs.topbar,
                    contentColor = cs.ink,
                ) {
                    CycleKitChannel.entries.forEach { channel ->
                        val selected = activeChannel == channel
                        NavigationBarItem(
                            selected = selected,
                            enabled = !isEngineActivityActive,
                            onClick = { onRequestSelectChannel(channel) },
                            icon = {
                                WorkbenchIcon(
                                    imageVector = channelIconFor(channel),
                                    size = 18.dp,
                                    tint = if (selected) cs.red else cs.ink2,
                                )
                            },
                            label = {
                                Text(
                                    text = channel.label,
                                    fontSize = 10.sp,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                    maxLines = 1,
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = cs.red,
                                selectedTextColor = cs.ink,
                                unselectedIconColor = cs.ink2,
                                unselectedTextColor = cs.ink2,
                                indicatorColor = cs.redSoft,
                            ),
                        )
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                content(Modifier.fillMaxSize())
            }
        }
    }
}

@Composable
private fun RailChannelButton(
    channel: CycleKitChannel,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Box(
        modifier = Modifier
            .width(CYCLEKIT_RAIL_WIDTH)
            .height(44.dp)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        // Active 2.5dp × 22dp crimson left light bar
        if (selected) {
            Box(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .width(2.5.dp)
                    .height(22.dp)
                    .background(cs.red, RoundedCornerShape(topEnd = 2.dp, bottomEnd = 2.dp)),
            )
        }
        Column(
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .background(if (selected) cs.redSoft else Color.Transparent),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            WorkbenchIcon(
                imageVector = channelIconFor(channel),
                size = 17.dp,
                tint = if (selected) cs.red else cs.ink2,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = channel.label,
                fontSize = 10.sp,
                lineHeight = 12.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                color = if (selected) cs.ink else cs.ink2,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun RailBluetoothButton(
    state: DeviceDotState,
    active: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    val dotColor = railDotColor(state, cs)
    val iconTint = when (state) {
        DeviceDotState.OK -> cs.ok
        DeviceDotState.WARN -> cs.warn
        DeviceDotState.ERR -> cs.red
        DeviceDotState.OFF -> cs.ink2
    }
    Box(
        modifier = Modifier
            .width(44.dp)
            .height(38.dp)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm))
                .background(if (active) cs.subtle else Color.Transparent)
                .border(
                    width = 1.dp,
                    color = if (active) cs.borderStrong else Color.Transparent,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                ),
            contentAlignment = Alignment.Center,
        ) {
            WorkbenchIcon(
                imageVector = WorkbenchIcons.Bluetooth,
                contentDescription = "设备连接",
                size = 17.dp,
                tint = iconTint,
            )
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .offset(x = (-4).dp, y = (-4).dp)
                    .size(7.dp)
                    .background(dotColor, CircleShape)
                    .border(1.5.dp, cs.topbar, CircleShape),
            )
        }
    }
}

@Composable
private fun RailToolIconButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Box(
        modifier = Modifier
            .width(44.dp)
            .height(38.dp)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(CycleStopRadii.sm)),
            contentAlignment = Alignment.Center,
        ) {
            WorkbenchIcon(
                imageVector = icon,
                contentDescription = contentDescription,
                size = 17.dp,
                tint = cs.ink2,
            )
        }
    }
}

@Composable
private fun RailAvatarButton(
    initials: String,
    isAuthenticated: Boolean,
    showUpdateDot: Boolean,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Box(
        modifier = Modifier
            .width(44.dp)
            .height(38.dp)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(contentAlignment = Alignment.Center) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(cs.anchor)
                    .border(
                        width = 1.5.dp,
                        color = if (isAuthenticated) cs.borderStrong else cs.warnDot,
                        shape = CircleShape,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = initials,
                    color = cs.anchorInk,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = 1,
                )
            }
            if (showUpdateDot) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 1.dp, y = (-1).dp)
                        .size(7.dp)
                        .background(cs.red, CircleShape)
                        .border(1.5.dp, cs.topbar, CircleShape),
                )
            }
        }
    }
}

private fun railDotColor(state: DeviceDotState, cs: CycleStopColors): Color = when (state) {
    DeviceDotState.OK -> cs.okDot
    DeviceDotState.WARN -> cs.warnDot
    DeviceDotState.ERR -> cs.red
    DeviceDotState.OFF -> cs.off
}
