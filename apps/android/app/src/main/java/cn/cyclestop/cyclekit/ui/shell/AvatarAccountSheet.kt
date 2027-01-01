package cn.cyclestop.cyclekit.ui.shell

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.ui.CycleStopVersionFormat
import cn.cyclestop.cyclekit.ui.components.CycleStopBottomSheet
import cn.cyclestop.cyclekit.ui.components.RiderGarageCatalog
import cn.cyclestop.cyclekit.ui.components.RiderKitDualSwatch
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.formatCycleStopVersion
import cn.cyclestop.cyclekit.ui.formatRiderWeightLabel
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.CycleStopTypography
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import kotlinx.coroutines.delay

/**
 * Independent `QY` Avatar Personal & System Vaul-style Bottom Sheet (Blueprint §1.4C).
 * Completely decoupled from the top-right status light capsule and tracked in `OverlayStackState`
 * (`ShellOverlayId.AVATAR_SHEET`) so `D1` fades out and WebView focus locks while open.
 */
@Composable
fun AvatarAccountSheet(
    accountState: AccountSessionState,
    isOnline: Boolean,
    effectiveFtpWatts: Int,
    effectiveRiderWeightKg: Double,
    riderAppearance: RiderAppearanceState,
    pendingLocalFitCount: Int,
    pendingWalCount: Int,
    isLogoutDisabled: Boolean,
    showUpdateDot: Boolean,
    onRetryCloudConnection: () -> Unit,
    onLoginClick: () -> Unit,
    onLogoutClick: () -> Unit,
    onEditNickname: () -> Unit,
    onOpenRiderGarage: () -> Unit,
    onOpenMeSubRoute: (String) -> Unit,
    onOpenLocalHistory: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenFeedback: () -> Unit,
    onOpenOflLicense: () -> Unit,
    onOpenAboutAndNotices: (() -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    var cumulativeDownDrag by remember { mutableFloatStateOf(0f) }
    val pendingBadge = (pendingLocalFitCount + pendingWalCount).coerceAtLeast(0)
    val kitSpec = RiderGarageCatalog.kitSpec(riderAppearance.kitId)
    val appearanceSummary = RiderGarageCatalog.formatSummary(riderAppearance)

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 640.dp,
        widthFraction = 0.88f,
        maxHeightFraction = 0.86f,
    ) { _ ->
                    Column(
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 18.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        // 1. Top Identity Card (3-state: authenticated / offline reconnect / unauthenticated)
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
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        modifier = Modifier.weight(1f),
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(44.dp)
                                                .clip(CircleShape)
                                                .background(cs.anchor)
                                                .border(
                                                    1.5.dp,
                                                    if (accountState.isAuthenticated) cs.borderStrong else cs.warnDot,
                                                    CircleShape,
                                                ),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Text(
                                                text = resolveRailAvatarInitials(accountState),
                                                color = cs.anchorInk,
                                                fontSize = 16.sp,
                                                fontWeight = FontWeight.ExtraBold,
                                            )
                                        }
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(2.dp),
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    text = if (accountState.isAuthenticated) {
                                                        accountState.displayName
                                                    } else {
                                                        "未登录 · 本地模式"
                                                    },
                                                    color = cs.ink,
                                                    fontSize = 15.5.sp,
                                                    fontWeight = FontWeight.ExtraBold,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                if (!BuildConfig.IS_DEMO_PACK_MODE && accountState.isAuthenticated && !isLogoutDisabled) {
                                                    Box(
                                                        modifier = Modifier
                                                            .size(28.dp)
                                                            .clip(CircleShape)
                                                            .clickable {
                                                                onDismiss()
                                                                onEditNickname()
                                                            },
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        WorkbenchIcon(
                                                            imageVector = WorkbenchIcons.Edit,
                                                            contentDescription = "修改昵称",
                                                            size = 14.dp,
                                                            tint = cs.ink2,
                                                        )
                                                    }
                                                }
                                            }
                                            Text(
                                                text = "FTP $effectiveFtpWatts W · ${formatRiderWeightLabel(effectiveRiderWeightKg)}",
                                                style = CycleStopTypography.metricSmall,
                                                color = cs.ink2,
                                            )
                                        }
                                    }

                                    Surface(
                                        color = when {
                                            !accountState.isAuthenticated -> cs.subtle
                                            !isOnline -> cs.warnSoft
                                            else -> cs.okSoft
                                        },
                                        shape = RoundedCornerShape(CycleStopRadii.pill),
                                    ) {
                                        Text(
                                            text = when {
                                                !accountState.isAuthenticated -> "访客"
                                                !isOnline -> "离线"
                                                else -> "已登录"
                                            },
                                            color = when {
                                                !accountState.isAuthenticated -> cs.ink2
                                                !isOnline -> cs.warn
                                                else -> cs.ok
                                            },
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp),
                                        )
                                    }
                                }

                                if (!accountState.isAuthenticated) {
                                    Button(
                                        onClick = {
                                            onDismiss()
                                            onLoginClick()
                                        },
                                        enabled = !isLogoutDisabled,
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = cs.red,
                                            contentColor = cs.redInk,
                                        ),
                                        shape = RoundedCornerShape(CycleStopRadii.md),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 44.dp),
                                    ) {
                                        WorkbenchIcon(WorkbenchIcons.LogIn, tint = cs.redInk, size = 15.dp)
                                        Spacer(Modifier.width(6.dp))
                                        Text("登录 CycleStop", fontWeight = FontWeight.ExtraBold)
                                    }
                                } else if (!isOnline) {
                                    OutlinedButton(
                                        onClick = onRetryCloudConnection,
                                        shape = RoundedCornerShape(CycleStopRadii.md),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 40.dp),
                                    ) {
                                        WorkbenchIcon(WorkbenchIcons.Refresh, tint = cs.ink, size = 14.dp)
                                        Spacer(Modifier.width(6.dp))
                                        Text("重试云端连接", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }

                        // 2. Highlight Card: 我的形象与战车 (Rider Garage 2D swatch card)
                        Surface(
                            color = cs.anchor,
                            shape = RoundedCornerShape(CycleStopRadii.lg),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(CycleStopRadii.lg))
                                .clickable {
                                    onDismiss()
                                    onOpenRiderGarage()
                                },
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    RiderKitDualSwatch(kit = kitSpec, sizeDp = 36)
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = "我的形象与战车",
                                            color = cs.anchorInk,
                                            fontSize = 14.5.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                        )
                                        Text(
                                            text = appearanceSummary,
                                            color = cs.anchorMuted,
                                            fontSize = 11.5.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                WorkbenchIcon(
                                    imageVector = WorkbenchIcons.ChevronRight,
                                    size = 16.dp,
                                    tint = cs.anchorMuted,
                                )
                            }
                        }

                        // 3. Group 1: 云端与账户 (/me/* 4 secondary pages)
                        if (!BuildConfig.IS_DEMO_PACK_MODE) AvatarSheetGroupCard(title = "云端与账户") {
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.Refresh,
                                label = "数据源与同步",
                                subtitle = "Garmin · Intervals.icu · Strava",
                                onClick = {
                                    onDismiss()
                                    onOpenMeSubRoute("/me/data-sources")
                                },
                            )
                            HorizontalDivider(color = cs.divider)
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.Award,
                                label = "会员与账单",
                                onClick = {
                                    onDismiss()
                                    onOpenMeSubRoute("/me/billing")
                                },
                            )
                            HorizontalDivider(color = cs.divider)
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.Shield,
                                label = "访问令牌与 MCP",
                                onClick = {
                                    onDismiss()
                                    onOpenMeSubRoute("/me/tokens")
                                },
                            )
                            HorizontalDivider(color = cs.divider)
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.Sliders,
                                label = "账号安全与数据主权",
                                subtitle = "密码 · 更新日志 · 数据导出",
                                onClick = {
                                    onDismiss()
                                    onOpenMeSubRoute("/me/basic")
                                },
                            )
                        }

                        // 4. Group 2: 本机与系统
                        AvatarSheetGroupCard(title = "本机与系统") {
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.HardDrive,
                                label = "本地骑行记录与 FIT",
                                subtitle = if (pendingWalCount > 0) "发现 $pendingWalCount 条待恢复记录" else "离线记录与显式云端上传",
                                badgeText = if (pendingBadge > 0) "$pendingBadge" else null,
                                onClick = {
                                    onDismiss()
                                    onOpenLocalHistory()
                                },
                            )
                            HorizontalDivider(color = cs.divider)
                            AvatarSheetActionRow(
                                icon = WorkbenchIcons.Settings,
                                label = "设置与系统诊断",
                                subtitle = "画室背景 · 3D 画质 · 安全护栏 · 保活",
                                showRedDot = showUpdateDot,
                                onClick = {
                                    onDismiss()
                                    onOpenSettings()
                                },
                            )
                            HorizontalDivider(color = cs.divider)
                            if (!BuildConfig.IS_DEMO_PACK_MODE) AvatarSheetActionRow(
                                icon = WorkbenchIcons.AlertTriangle,
                                label = "问题反馈与诊断日志",
                                subtitle = "脱敏云端反馈或离线诊断包导出",
                                onClick = {
                                    onDismiss()
                                    onOpenFeedback()
                                },
                            )
                        }
                    }

                    HorizontalDivider(color = cs.divider)

                    // 5. Footer: Version (one-tap copy) + About link + Logout (disabled during riding/countdown)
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
                    val compactVersionText = remember {
                        formatCycleStopVersion(
                            version = BuildConfig.VERSION_NAME,
                            build = BuildConfig.VERSION_CODE,
                            format = CycleStopVersionFormat.COMPACT,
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

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .background(cs.subtle)
                            .padding(horizontal = 18.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        BoxWithConstraints(modifier = Modifier.weight(1f)) {
                            val narrowFooter = maxWidth < 250.dp
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .clip(RoundedCornerShape(CycleStopRadii.xs))
                                        .semantics { contentDescription = "复制版本号 $fullVersionText" }
                                        .clickable {
                                            clipboardManager.setText(AnnotatedString(copyableVersionText))
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            copiedVersion = true
                                        }
                                        .padding(horizontal = 2.dp),
                                ) {
                                    Text(
                                        text = if (copiedVersion) "已复制版本号 ✓"
                                        else if (narrowFooter) compactVersionText
                                        else fullVersionText,
                                        color = if (copiedVersion) cs.ok else cs.ink3,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        style = CycleStopTypography.metricSmall.copy(
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Medium,
                                            fontFeatureSettings = "tnum",
                                        ),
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
                                if (!narrowFooter) {
                                    Text(
                                        text = "关于与第三方声明",
                                        color = cs.info,
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(CycleStopRadii.xs))
                                            .clickable {
                                                onDismiss()
                                                if (onOpenAboutAndNotices != null) {
                                                    onOpenAboutAndNotices()
                                                } else {
                                                    onOpenOflLicense()
                                                }
                                            }
                                            .padding(horizontal = 4.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }

                        if (accountState.isAuthenticated) {
                            Spacer(Modifier.width(20.dp))
                            OutlinedButton(
                                onClick = {
                                    onDismiss()
                                    onLogoutClick()
                                },
                                enabled = !isLogoutDisabled,
                                border = BorderStroke(1.dp, if (isLogoutDisabled) cs.border else cs.redBorder),
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.heightIn(min = 38.dp),
                            ) {
                                WorkbenchIcon(
                                    imageVector = WorkbenchIcons.LogOut,
                                    size = 14.dp,
                                    tint = if (isLogoutDisabled) cs.ink4 else cs.red,
                                )
                                Spacer(Modifier.width(5.dp))
                                Text(
                                    text = "退出登录",
                                    color = if (isLogoutDisabled) cs.ink4 else cs.red,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
    }
}

@Composable
private fun AvatarSheetGroupCard(
    title: String,
    content: @Composable () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = title,
            color = cs.ink3,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.ExtraBold,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        Surface(
            color = cs.bg,
            shape = RoundedCornerShape(CycleStopRadii.lg),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                content()
            }
        }
    }
}

@Composable
private fun AvatarSheetActionRow(
    icon: ImageVector,
    label: String,
    subtitle: String? = null,
    badgeText: String? = null,
    showRedDot: Boolean = false,
    onClick: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            WorkbenchIcon(imageVector = icon, size = 16.dp, tint = cs.ink)
            Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = label,
                    color = cs.ink,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        color = cs.ink3,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (showRedDot) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .background(cs.red, CircleShape),
                )
            }
            if (badgeText != null) {
                Surface(
                    color = cs.redSoft,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = badgeText,
                        style = CycleStopTypography.metricSmall,
                        color = cs.red,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.ExtraBold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
            WorkbenchIcon(
                imageVector = WorkbenchIcons.ChevronRight,
                size = 15.dp,
                tint = cs.ink3,
            )
        }
    }
}
