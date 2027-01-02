package cn.cyclestop.cyclekit.ui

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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.auth.EmbeddedFetchAllowlist
import cn.cyclestop.cyclekit.auth.EmbeddedPlatformWebViewController
import cn.cyclestop.cyclekit.auth.EmbeddedPlatformWebViewHost
import cn.cyclestop.cyclekit.auth.CycleKitAuthConstants
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Embedded cloud Platform tabs aligned with the 6-channel architecture (`calendar`, `activities`,
 * `performance`, plus `/me/...` secondary pages). [TRAINING] is retained as a legacy alias to [CALENDAR].
 */
enum class EmbeddedPlatformTab {
    CALENDAR,
    ACTIVITIES,
    PERFORMANCE,
    ME,
    TRAINING,
}

/**
 * Authoritative URL builder for M-Auth-B / Bridge v2 embedded CycleStop Platform channels,
 * `/me/...` secondary pages, and frozen `/performance/activity` detail views.
 */
object EmbeddedPlatformUrls {
    const val EMBED_PARAM = "ipad"

    fun themeValue(darkTheme: Boolean): String = if (darkTheme) "dark" else "light"

    private val ISO_DAY_REGEX = Regex("""^\d{4}-\d{2}-\d{2}$""")

    fun calendarUrl(
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        focusDateIso: String? = null,
        openCourseStudio: Boolean = false,
    ): String {
        val base = origin.trimEnd('/')
        val dateSuffix = focusDateIso?.trim()
            ?.takeIf { ISO_DAY_REGEX.matches(it) }
            ?.let { "&date=$it" }
            .orEmpty()
        val studioSuffix = if (openCourseStudio) "&panel=course-studio" else ""
        return "$base/performance/calendar?embed=$EMBED_PARAM&theme=${themeValue(darkTheme)}$dateSuffix$studioSuffix"
    }

    fun activitiesUrl(
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String {
        val base = origin.trimEnd('/')
        return "$base/performance/activitys?embed=$EMBED_PARAM&theme=${themeValue(darkTheme)}"
    }

    fun performanceUrl(
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String {
        val base = origin.trimEnd('/')
        return "$base/performance/athlete-profile?embed=$EMBED_PARAM&theme=${themeValue(darkTheme)}"
    }

    fun trainingUrl(
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String = calendarUrl(darkTheme = darkTheme, origin = origin)

    fun meUrl(
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String = meSubpageUrl(subRoute = "/me/data-sources", darkTheme = darkTheme, origin = origin)

    fun meSubpageUrl(
        subRoute: String,
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String {
        val base = origin.trimEnd('/')
        val safeRoute = subRoute.trim().takeIf {
            it.startsWith("/me") && EmbeddedFetchAllowlist.isSafeEmbeddedSubRoute(it)
        } ?: "/me/data-sources"
        val sep = if (safeRoute.contains('?')) "&" else "?"
        return "$base$safeRoute${sep}embed=$EMBED_PARAM&theme=${themeValue(darkTheme)}"
    }

    fun meSubpageTitle(subRoute: String?): String = when (subRoute?.substringBefore('?')?.trim()) {
        "/me/data-sources" -> "数据源与同步"
        "/me/billing" -> "会员与账单"
        "/me/tokens" -> "访问令牌与 MCP"
        "/me/basic" -> "账号安全与数据主权"
        else -> "个人中心"
    }

    /**
     * Frozen activity detail route (`/performance/activity`). Optional [from] preserves return origin
     * (`calendar` | `activitys` | `power-curve`) without modifying `pages/activity-detail/...`.
     */
    fun activityDetailUrl(
        activityId: String,
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
        from: String? = null,
    ): String {
        val base = origin.trimEnd('/')
        val encodedId = encodeQueryValue(activityId.trim())
        val safeFrom = from?.trim()?.takeIf { it in setOf("calendar", "activitys", "power-curve") }
        val fromPart = if (safeFrom != null) "&from=$safeFrom" else ""
        return "$base/performance/activity?activityId=$encodedId$fromPart&embed=$EMBED_PARAM&theme=${themeValue(darkTheme)}"
    }

    fun tabUrl(
        tab: EmbeddedPlatformTab,
        darkTheme: Boolean,
        origin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    ): String = when (tab) {
        EmbeddedPlatformTab.CALENDAR,
        EmbeddedPlatformTab.TRAINING -> calendarUrl(darkTheme = darkTheme, origin = origin)
        EmbeddedPlatformTab.ACTIVITIES -> activitiesUrl(darkTheme = darkTheme, origin = origin)
        EmbeddedPlatformTab.PERFORMANCE -> performanceUrl(darkTheme = darkTheme, origin = origin)
        EmbeddedPlatformTab.ME -> meUrl(darkTheme = darkTheme, origin = origin)
    }

    internal fun encodeQueryValue(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
}

@Composable
fun EmbeddedPlatformScreen(
    tab: EmbeddedPlatformTab,
    darkTheme: Boolean,
    isAuthenticated: Boolean,
    webController: EmbeddedPlatformWebViewController,
    webViewGeneration: Int,
    platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    backgroundColorInt: Int? = null,
    meSubRoute: String? = null,
    overrideUrl: String? = null,
    isLoading: Boolean = false,
    errorSummary: String? = null,
    localRideCount: Int = 0,
    pendingUploadCount: Int = 0,
    onSignIn: () -> Unit,
    onOpenLocalHistory: () -> Unit,
    onReload: () -> Unit,
    onClearOverrideUrl: () -> Unit = {},
    onCloseMeSubpage: () -> Unit = {},
    onGoHome: () -> Unit = {},
    onGoCourse: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val targetUrl = when {
        !meSubRoute.isNullOrBlank() -> EmbeddedPlatformUrls.meSubpageUrl(
            subRoute = meSubRoute,
            darkTheme = darkTheme,
            origin = platformOrigin,
        )
        !overrideUrl.isNullOrBlank() -> overrideUrl
        else -> EmbeddedPlatformUrls.tabUrl(tab = tab, darkTheme = darkTheme, origin = platformOrigin)
    }
    val showFallback = !isAuthenticated || !errorSummary.isNullOrBlank()

    LaunchedEffect(darkTheme) {
        webController.syncTheme(darkTheme)
    }

    LaunchedEffect(targetUrl, isAuthenticated, errorSummary, webViewGeneration) {
        if (isAuthenticated && errorSummary.isNullOrBlank()) {
            webController.navigate(targetUrl)
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg),
    ) {
        if (showFallback) {
            EmbeddedOfflineFallbackCard(
                tab = tab,
                isAuthenticated = isAuthenticated,
                errorSummary = errorSummary,
                localRideCount = localRideCount,
                pendingUploadCount = pendingUploadCount,
                onSignIn = onSignIn,
                onOpenLocalHistory = onOpenLocalHistory,
                onReload = onReload,
                onGoHome = onGoHome,
                onGoCourse = onGoCourse,
            )
        } else {
            Column(modifier = Modifier.fillMaxSize()) {
                // `/me/*` secondary subpage native `44dp` back bar (Blueprint §2.1 & §1.4C)
                if (!meSubRoute.isNullOrBlank()) {
                    Surface(
                        color = cs.topbar,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(44.dp)
                                    .padding(horizontal = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    modifier = Modifier
                                        .heightIn(min = 36.dp)
                                        .clip(RoundedCornerShape(CycleStopRadii.sm))
                                        .clickable(onClick = onCloseMeSubpage)
                                        .padding(horizontal = 8.dp, vertical = 4.dp),
                                ) {
                                    WorkbenchIcon(
                                        imageVector = WorkbenchIcons.ArrowLeft,
                                        contentDescription = "返回",
                                        size = 16.dp,
                                        tint = cs.ink,
                                    )
                                    Text(
                                        text = "返回",
                                        color = cs.ink,
                                        fontSize = 13.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .width(1.dp)
                                        .height(16.dp)
                                        .background(cs.divider),
                                )
                                Text(
                                    text = EmbeddedPlatformUrls.meSubpageTitle(meSubRoute),
                                    color = cs.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            HorizontalDivider(color = cs.border, thickness = 1.dp)
                        }
                    }
                } else if (!overrideUrl.isNullOrBlank()) {
                    Surface(
                        color = cs.topbar,
                        border = BorderStroke(1.dp, cs.divider),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "云端深度复盘 · CycleStop",
                                color = cs.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            OutlinedButton(
                                onClick = onClearOverrideUrl,
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                modifier = Modifier.heightIn(min = 40.dp),
                            ) {
                                Text(
                                    text = when (tab) {
                                        EmbeddedPlatformTab.ACTIVITIES -> "返回活动列表"
                                        EmbeddedPlatformTab.PERFORMANCE -> "返回功率分析"
                                        EmbeddedPlatformTab.ME -> "返回个人中心"
                                        EmbeddedPlatformTab.CALENDAR,
                                        EmbeddedPlatformTab.TRAINING -> "返回训练日历"
                                    },
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }

                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    EmbeddedPlatformWebViewHost(
                        controller = webController,
                        initialUrl = targetUrl,
                        generation = webViewGeneration,
                        darkTheme = darkTheme,
                        backgroundColorInt = backgroundColorInt,
                        modifier = Modifier.fillMaxSize(),
                    )
                    if (BuildConfig.DEBUG && platformOrigin.startsWith("http://127.0.0.1")) {
                        Surface(
                            color = cs.anchor.copy(alpha = 0.72f),
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                            border = BorderStroke(1.dp, cs.ok.copy(alpha = 0.50f)),
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .padding(top = 4.dp, start = 8.dp),
                        ) {
                            Text(
                                text = "LOCAL 5173",
                                color = cs.ok,
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    }
                    if (isLoading) {
                        LinearProgressIndicator(
                            color = cs.red,
                            trackColor = cs.divider,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(2.dp)
                                .align(Alignment.TopCenter),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun EmbeddedOfflineFallbackCard(
    tab: EmbeddedPlatformTab,
    isAuthenticated: Boolean,
    errorSummary: String?,
    localRideCount: Int,
    pendingUploadCount: Int,
    onSignIn: () -> Unit,
    onOpenLocalHistory: () -> Unit,
    onReload: () -> Unit,
    onGoHome: () -> Unit = {},
    onGoCourse: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val cs = CycleStopTheme.colors
    val title = when {
        !isAuthenticated && tab == EmbeddedPlatformTab.ACTIVITIES -> "登录后查看云端活动记录与复盘"
        !isAuthenticated && tab == EmbeddedPlatformTab.PERFORMANCE -> "登录后查看功率曲线与体能画像"
        !isAuthenticated && tab == EmbeddedPlatformTab.ME -> "登录后管理个人中心与数据源同步"
        !isAuthenticated -> "登录后查看云端训练日历与深度分析"
        tab == EmbeddedPlatformTab.ACTIVITIES -> "云端活动列表暂不可连接"
        tab == EmbeddedPlatformTab.PERFORMANCE -> "功率分析工作台暂不可连接"
        tab == EmbeddedPlatformTab.ME -> "个人中心与云端同步暂不可连接"
        else -> "训练分析与日历暂不可连接"
    }
    val subtitle = when {
        !isAuthenticated ->
            "当前为离线访客模式，可直接使用原生今日、离线课程库与本地 FIT 记录。登录 CycleStop 账号后即可无缝同步云端训练日历、活动复盘、功率画像与 Intervals.icu。"
        tab == EmbeddedPlatformTab.ME ->
            "账户云端设置与第三方数据同步需要网络连接，本地设备与离线骑行不受影响。"
        else ->
            "云端训练日历、活动列表与功率分析需要联网。你的本地已骑记录与 .FIT 文件均已安全保存在本机。"
    }
    val statusBadge = if (!isAuthenticated) "未登录 · 访客模式" else "离线状态"

    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            color = cs.card,
            shape = RoundedCornerShape(CycleStopRadii.xl),
            border = BorderStroke(1.dp, cs.border),
            shadowElevation = 4.dp,
            modifier = Modifier
                .widthIn(max = 580.dp)
                .fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        color = if (!isAuthenticated) cs.redSoft else cs.warnSoft,
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        modifier = Modifier.size(44.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            WorkbenchIcon(
                                imageVector = if (!isAuthenticated) WorkbenchIcons.LogIn else WorkbenchIcons.WifiOff,
                                tint = if (!isAuthenticated) cs.red else cs.warn,
                                size = 20.dp,
                            )
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = statusBadge,
                            color = if (!isAuthenticated) cs.red else cs.warn,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.ExtraBold,
                            letterSpacing = 0.8.sp,
                        )
                        Text(
                            text = title,
                            color = cs.ink,
                            fontSize = 19.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                }

                Text(
                    text = subtitle,
                    color = cs.ink2,
                    fontSize = 13.sp,
                    lineHeight = 20.sp,
                )

                if (!errorSummary.isNullOrBlank()) {
                    Surface(
                        color = cs.subtle,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = "状态详情：$errorSummary",
                            color = cs.ink3,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }

                // Local ride & pending .fit queue stats
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(cs.subtle, RoundedCornerShape(CycleStopRadii.md))
                        .padding(14.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "本机已完赛记录",
                            color = cs.ink3,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "$localRideCount 次",
                            style = tabularStyle(
                                TextStyle(
                                    color = cs.ink,
                                    fontSize = 22.sp,
                                    fontWeight = FontWeight.Black,
                                ),
                            ),
                        )
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "本地待上传 .FIT 队列",
                            color = cs.ink3,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "$pendingUploadCount 份",
                            style = tabularStyle(
                                TextStyle(
                                    color = if (pendingUploadCount > 0) cs.warn else cs.ok,
                                    fontSize = 22.sp,
                                    fontWeight = FontWeight.Black,
                                ),
                            ),
                        )
                    }
                }

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (!isAuthenticated) {
                        Button(
                            onClick = onSignIn,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.red,
                                contentColor = cs.redInk,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.LogIn, tint = cs.redInk, size = 15.dp)
                            Spacer(Modifier.width(6.dp))
                            Text("登录 CycleStop", fontWeight = FontWeight.Bold)
                        }
                    } else {
                        Button(
                            onClick = onReload,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.red,
                                contentColor = cs.redInk,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Refresh, tint = cs.redInk, size = 15.dp)
                            Spacer(Modifier.width(6.dp))
                            Text("重试连接", fontWeight = FontWeight.Bold)
                        }
                    }

                    OutlinedButton(
                        onClick = onOpenLocalHistory,
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.HardDrive, tint = cs.ink, size = 15.dp)
                        Spacer(Modifier.width(6.dp))
                        Text("打开本地骑行记录与 FIT", fontWeight = FontWeight.SemiBold)
                    }

                    if (!isAuthenticated) {
                        OutlinedButton(
                            onClick = onReload,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.Refresh, tint = cs.ink, size = 15.dp)
                            Spacer(Modifier.width(6.dp))
                            Text("重试连接", fontWeight = FontWeight.SemiBold)
                        }
                    } else {
                        OutlinedButton(
                            onClick = onGoHome,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text("返回今日", fontWeight = FontWeight.SemiBold)
                        }
                        OutlinedButton(
                            onClick = onGoCourse,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text("浏览课程库", fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.width(4.dp))
                            WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = cs.ink, size = 14.dp)
                        }
                    }
                }
            }
        }
    }
}
