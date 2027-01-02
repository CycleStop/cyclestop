package cn.cyclestop.cyclekit.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.catalog.FitUploadStatus
import cn.cyclestop.cyclekit.catalog.FitUploadTask
import cn.cyclestop.cyclekit.ui.components.DesignV2AssetImage
import cn.cyclestop.cyclekit.ui.components.SceneVisualId
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.formatRideDuration
import cn.cyclestop.cyclekit.ui.components.formatSegmentClock
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.io.File
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Editorial ride settlement screen (1:1 Desktop `RideResultView.tsx` parity & Diana D6).
 *
 * Strict privacy invariant:
 * - NEVER auto-uploads `.fit` files. Uploads occur strictly upon explicit user tap.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RideResultScreen(
    summary: RideResultSummary,
    uploadTask: FitUploadTask?,
    isAuthenticated: Boolean,
    onExplicitUpload: (fitFilePath: String, title: String) -> Unit,
    onRetryUpload: (fitFilePath: String) -> Unit,
    onBackHome: () -> Unit,
    modifier: Modifier = Modifier,
    sceneId: String? = null,
    endedAtLabel: String? = null,
    controlSafe: Boolean = true,
    pendingUploadCount: Int = 0,
    onOpenCloudReview: (remoteActivityId: String) -> Unit = {},
    onOpenLocalHistory: () -> Unit = {},
    onBackToCatalog: (() -> Unit)? = null,
    onReportDiagnostics: (() -> Unit)? = null,
    onDiscardRide: ((onResult: (ok: Boolean, errorMsg: String?) -> Unit) -> Unit)? = null,
) {
    val cs = CycleStopTheme.colors
    val context = LocalContext.current
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    val compactKpiGrid = screenWidthDp < 720
    val hasFitFile = summary.fitFilePath.isNotBlank()
    val fitFile = remember(summary.fitFilePath) {
        if (hasFitFile) File(summary.fitFilePath) else null
    }
    val fitSizeKb = remember(summary.fitFilePath) {
        val len = fitFile?.takeIf { it.exists() }?.length() ?: 0L
        if (len > 0L) max(1L, (len + 512L) / 1024L) else null
    }

    val resolvedVisualId = remember(sceneId, summary.title) {
        val direct = SceneVisualRegistry.resolveSceneVisualId(sceneId)
        if (direct != SceneVisualId.DEFAULT_LOOP) direct else inferSceneVisualIdFromTitle(summary.title)
    }
    val heroArtPath = remember(sceneId, resolvedVisualId) {
        SceneVisualRegistry.resolvePackAwareSceneArtPath(sceneId ?: resolvedVisualId.id)
    }
    val medalBadge = remember(resolvedVisualId) {
        if (resolvedVisualId != SceneVisualId.DEFAULT_LOOP) {
            SceneVisualRegistry.resolvePackAwareSceneBadge(resolvedVisualId.id)
        } else {
            null
        }
    }

    var exportStatusMsg by remember(summary.fitFilePath) { mutableStateOf<String?>(null) }
    var exportIsError by remember(summary.fitFilePath) { mutableStateOf(false) }
    var diagnosticsExpanded by rememberSaveable(summary.fitFilePath) { mutableStateOf(false) }
    var discardConfirming by remember(summary.activityId, summary.fitFilePath) { mutableStateOf(false) }
    var discarding by remember(summary.activityId, summary.fitFilePath) { mutableStateOf(false) }
    var discardErrorMsg by remember(summary.activityId, summary.fitFilePath) { mutableStateOf<String?>(null) }

    val exportFitLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { targetUri ->
        if (targetUri == null) return@rememberLauncherForActivityResult
        val src = fitFile
        if (src == null || !src.exists()) {
            exportIsError = true
            exportStatusMsg = "本地 .fit 文件暂不可用，无法导出。"
            return@rememberLauncherForActivityResult
        }
        val writeOutcome = runCatching {
            context.contentResolver.openOutputStream(targetUri)?.use { out ->
                src.inputStream().use { input -> input.copyTo(out) }
            } ?: error("无法打开目标文件输出流")
        }
        if (writeOutcome.isSuccess) {
            exportIsError = false
            exportStatusMsg = "已成功导出本地 .fit 文件。"
        } else {
            exportIsError = true
            exportStatusMsg = "导出失败：${writeOutcome.exceptionOrNull()?.message ?: "请检查存储权限"}"
        }
    }

    val isUploaded = uploadTask?.status == FitUploadStatus.UPLOADED
    val isUploadingOrQueued = uploadTask?.status == FitUploadStatus.UPLOADING ||
        uploadTask?.status == FitUploadStatus.QUEUED
    val canDiscardRide = onDiscardRide != null && !isUploaded && !isUploadingOrQueued
    val remoteActivityId = uploadTask?.remoteActivityId?.takeIf { it.isNotBlank() }

    val distanceKmStr = String.format(Locale.US, "%.2f km", summary.distanceMeters / 1000.0)
    val ascentStr = "+${summary.totalAscentM.roundToInt()} m"
    val peakPowerStr = if (summary.maxPowerW > 0) "${summary.maxPowerW} W" else "—"
    val npPowerStr = if (summary.normalizedPowerW > 0) "${summary.normalizedPowerW} W" else "—"
    val peakCadStr = if (summary.maxCadenceRpm > 0) "${summary.maxCadenceRpm} rpm" else "—"

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(cs.bg)
            .verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 920.dp)
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // 1. Editorial Hero Banner with Real Scene Art + Scrim + 92dp Metallic Medal
            Surface(
                color = cs.anchor,
                shape = RoundedCornerShape(CycleStopRadii.xl),
                border = BorderStroke(1.dp, cs.anchorLine),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(172.dp),
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    DesignV2AssetImage(
                        assetPath = heroArtPath,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.horizontalGradient(
                                    colors = listOf(
                                        Color(0xEB10141B),
                                        Color(0xCC14181F),
                                        Color(0x7A14181F),
                                    ),
                                ),
                            ),
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 24.dp, vertical = 20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = "RIDE COMPLETED · 骑行结算",
                                color = cs.red,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.ExtraBold,
                                letterSpacing = 1.4.sp,
                            )
                            Text(
                                text = summary.title,
                                color = Color(0xFFF6F5F0),
                                fontSize = 26.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = "${endedAtLabel ?: "刚刚完成"} · ${if (controlSafe) "骑行台已安全收口" else "安全收口未确认"}",
                                color = Color(0xFFA9B2C2),
                                fontSize = 12.sp,
                            )
                        }
                        if (medalBadge != null) {
                            Spacer(Modifier.width(16.dp))
                            DesignV2AssetImage(
                                assetPath = medalBadge.medalWebpAsset,
                                contentDescription = medalBadge.label,
                                contentScale = ContentScale.Fit,
                                maxDimensionPx = 384,
                                modifier = Modifier.size(92.dp),
                            )
                        }
                    }
                }
            }

            // Unsafe release red alert card with direct diagnostics report button (D6)
            if (!controlSafe) {
                Surface(
                    color = cs.redSoft,
                    shape = RoundedCornerShape(CycleStopRadii.md),
                    border = BorderStroke(1.dp, cs.redBorder),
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
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.weight(1f),
                        ) {
                            WorkbenchIcon(WorkbenchIcons.AlertTriangle, tint = cs.red, size = 16.dp)
                            Text(
                                text = "本次训练的骑行台安全释放未确认，请检查设备阻力。",
                                color = cs.red,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        if (onReportDiagnostics != null) {
                            Spacer(Modifier.width(10.dp))
                            OutlinedButton(
                                onClick = onReportDiagnostics,
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = cs.red),
                                border = BorderStroke(1.dp, cs.redBorder),
                                shape = RoundedCornerShape(CycleStopRadii.sm),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                modifier = Modifier.heightIn(min = 40.dp),
                            ) {
                                Text("上报诊断日志", fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                            }
                        }
                    }
                }
            }

            // 2. Diana D6: 4 Main KPI Cards (4-column horizontal, wraps 2x2 on narrow screens <600dp)
            if (compactKpiGrid) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        EditorialKpiCard(
                            label = "有效时长",
                            value = formatRideDuration(summary.durationSeconds.toDouble()),
                            subtext = "$distanceKmStr · $ascentStr",
                            modifier = Modifier.weight(1f),
                        )
                        EditorialKpiCard(
                            label = "平均功率",
                            value = if (summary.avgPowerW > 0) "${summary.avgPowerW} W" else "—",
                            subtext = "峰值 $peakPowerStr · 标准功率 $npPowerStr",
                            modifier = Modifier.weight(1f),
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        EditorialKpiCard(
                            label = "平均踏频",
                            value = if (summary.avgCadenceRpm > 0) "${summary.avgCadenceRpm} rpm" else "—",
                            subtext = "峰值 $peakCadStr",
                            modifier = Modifier.weight(1f),
                        )
                        EditorialKpiCard(
                            label = "平均心率",
                            value = if (summary.avgHrBpm > 0) "${summary.avgHrBpm} bpm" else "—",
                            valueColor = cs.red,
                            badgeText = "负荷 ${summary.loadPoints}",
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    EditorialKpiCard(
                        label = "有效时长",
                        value = formatRideDuration(summary.durationSeconds.toDouble()),
                        subtext = "$distanceKmStr · $ascentStr",
                        modifier = Modifier.weight(1f),
                    )
                    EditorialKpiCard(
                        label = "平均功率",
                        value = if (summary.avgPowerW > 0) "${summary.avgPowerW} W" else "—",
                        subtext = "峰值 $peakPowerStr · 标准功率 $npPowerStr",
                        modifier = Modifier.weight(1f),
                    )
                    EditorialKpiCard(
                        label = "平均踏频",
                        value = if (summary.avgCadenceRpm > 0) "${summary.avgCadenceRpm} rpm" else "—",
                        subtext = "峰值 $peakCadStr",
                        modifier = Modifier.weight(1f),
                    )
                    EditorialKpiCard(
                        label = "平均心率",
                        value = if (summary.avgHrBpm > 0) "${summary.avgHrBpm} bpm" else "—",
                        valueColor = cs.red,
                        badgeText = "负荷 ${summary.loadPoints}",
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // 2.5. Segment Net Finish & Multi-Effort Climb Details Card (D6)
            if (summary.isSegmentSim || summary.segmentEfforts.isNotEmpty()) {
                SegmentEffortsSummaryCard(efforts = summary.segmentEfforts)
            }

            // 3. Explicit Cloud Upload & Local FIT Card
            Surface(
                color = cs.card,
                shape = RoundedCornerShape(CycleStopRadii.lg),
                border = BorderStroke(1.dp, cs.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "保存与上传",
                            color = cs.ink,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (isUploaded) {
                                WorkbenchIcon(WorkbenchIcons.CheckCircle, tint = cs.ok, size = 15.dp)
                                Text(
                                    text = "已上传至 CycleStop 云端",
                                    color = cs.ok,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            } else {
                                Surface(
                                    color = cs.subtle,
                                    shape = RoundedCornerShape(CycleStopRadii.pill),
                                ) {
                                    Text(
                                        text = uploadStatusLabel(uploadTask?.status),
                                        color = cs.ink2,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                                    )
                                }
                            }
                        }
                    }

                    Text(
                        text = buildString {
                            if (hasFitFile) {
                                append(".FIT 文件已安全保存至本机")
                                if (fitSizeKb != null) append("（${fitSizeKb} KB）")
                                append(" · 严格零静默上传，仅在您点击后上传云端")
                            } else {
                                append("等待本地 .FIT 档案落盘，或可在「本地骑行记录」查看。")
                            }
                            if (pendingUploadCount > 0) {
                                append(" · 另有 $pendingUploadCount 份待传队列")
                            }
                        },
                        color = cs.ink2,
                        fontSize = 12.sp,
                    )

                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        when {
                            isUploaded && remoteActivityId != null -> {
                                Button(
                                    onClick = { onOpenCloudReview(remoteActivityId) },
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.red,
                                        contentColor = cs.redInk,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    Text("查看深度复盘", fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
                                    Spacer(Modifier.width(6.dp))
                                    WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = cs.redInk, size = 15.dp)
                                }
                            }

                            isUploaded -> {
                                Button(
                                    onClick = {},
                                    enabled = false,
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.ok,
                                        contentColor = Color.White,
                                        disabledContainerColor = cs.okSoft,
                                        disabledContentColor = cs.ok,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    WorkbenchIcon(WorkbenchIcons.CheckCircle, tint = cs.ok, size = 15.dp)
                                    Spacer(Modifier.width(6.dp))
                                    Text("已上传至云端 ✓", fontSize = 14.sp, fontWeight = FontWeight.Bold)
                                }
                            }

                            uploadTask?.status == FitUploadStatus.UPLOADING ||
                                uploadTask?.status == FitUploadStatus.QUEUED -> {
                                Button(
                                    onClick = {},
                                    enabled = false,
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.red,
                                        contentColor = cs.redInk,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    WorkbenchIcon(WorkbenchIcons.CloudUpload, tint = cs.redInk, size = 15.dp)
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        text = if (uploadTask.status == FitUploadStatus.UPLOADING) {
                                            "正在上传到 CycleStop…"
                                        } else {
                                            "已加入上传队列…"
                                        },
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }

                            uploadTask?.status == FitUploadStatus.FAILED ||
                                uploadTask?.status == FitUploadStatus.WAITING_NETWORK -> {
                                Button(
                                    onClick = { onRetryUpload(summary.fitFilePath) },
                                    enabled = hasFitFile,
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.red,
                                        contentColor = cs.redInk,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    WorkbenchIcon(WorkbenchIcons.CloudUpload, tint = cs.redInk, size = 15.dp)
                                    Spacer(Modifier.width(6.dp))
                                    Text("重试上传至 CycleStop", fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
                                }
                            }

                            else -> {
                                Button(
                                    onClick = { onExplicitUpload(summary.fitFilePath, summary.title) },
                                    enabled = hasFitFile,
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = cs.red,
                                        contentColor = cs.redInk,
                                    ),
                                    shape = RoundedCornerShape(CycleStopRadii.md),
                                    modifier = Modifier.heightIn(min = 48.dp),
                                ) {
                                    WorkbenchIcon(WorkbenchIcons.CloudUpload, tint = cs.redInk, size = 15.dp)
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        text = if (isAuthenticated) {
                                            "上传至 CycleStop 云端"
                                        } else {
                                            "上传至 CycleStop 云端（需先登录）"
                                        },
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                    )
                                }
                            }
                        }

                        if (hasFitFile) {
                            OutlinedButton(
                                onClick = {
                                    val safeStem = summary.title
                                        .replace(Regex("""[^\w\u4e00-\u9fa5-]+"""), "_")
                                        .trim('_')
                                        .ifBlank { "cyclestop-ride" }
                                    exportFitLauncher.launch("$safeStem.fit")
                                },
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                WorkbenchIcon(WorkbenchIcons.HardDrive, tint = cs.ink, size = 15.dp)
                                Spacer(Modifier.width(6.dp))
                                Text("导出本地 .FIT", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }

                        if (pendingUploadCount > 0) {
                            OutlinedButton(
                                onClick = onOpenLocalHistory,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text("本地待传队列 ($pendingUploadCount)", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }

                        if (onBackToCatalog != null) {
                            OutlinedButton(
                                onClick = onBackToCatalog,
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text("返回课程与赛段", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }

                        OutlinedButton(
                            onClick = onBackHome,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text("返回首页", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }

                        if (canDiscardRide && !discardConfirming) {
                            OutlinedButton(
                                onClick = {
                                    discardErrorMsg = null
                                    discardConfirming = true
                                },
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = cs.red),
                                border = BorderStroke(1.dp, cs.redBorder),
                                shape = RoundedCornerShape(CycleStopRadii.md),
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Text("放弃本次活动", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }

                    if (canDiscardRide && discardConfirming) {
                        Surface(
                            color = cs.redSoft,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            border = BorderStroke(1.dp, cs.redBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "确认放弃本次活动？将永久删除本机 .FIT 文件与记录，无法恢复。",
                                    color = cs.red,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(Modifier.width(12.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = {
                                            if (discarding) return@Button
                                            discarding = true
                                            discardErrorMsg = null
                                            onDiscardRide?.invoke { ok, err ->
                                                discarding = false
                                                if (ok) {
                                                    discardConfirming = false
                                                } else {
                                                    discardErrorMsg = err ?: "删除本地记录失败，请稍后重试。"
                                                }
                                            }
                                        },
                                        enabled = !discarding,
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = cs.red,
                                            contentColor = cs.redInk,
                                        ),
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                    ) {
                                        Text(
                                            text = if (discarding) "正在删除…" else "确认放弃",
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.ExtraBold,
                                        )
                                    }
                                    OutlinedButton(
                                        onClick = {
                                            discardConfirming = false
                                            discardErrorMsg = null
                                        },
                                        enabled = !discarding,
                                        shape = RoundedCornerShape(CycleStopRadii.sm),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                                        modifier = Modifier.heightIn(min = 48.dp),
                                    ) {
                                        Text("取消", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }
                    }

                    if (discardErrorMsg != null) {
                        Text(
                            text = discardErrorMsg.orEmpty(),
                            color = cs.red,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    if (exportStatusMsg != null) {
                        Text(
                            text = exportStatusMsg.orEmpty(),
                            color = if (exportIsError) cs.red else cs.ok,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    if (uploadTask?.lastError?.isNotBlank() == true) {
                        Text(
                            text = "上传提示：${uploadTask.lastError}",
                            color = cs.warn,
                            fontSize = 12.sp,
                        )
                    }

                    // Collapsible Diagnostics Disclosure (hides raw file path & SHA-256 by default)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(CycleStopRadii.md))
                            .background(cs.subtle)
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { diagnosticsExpanded = !diagnosticsExpanded }
                                .padding(vertical = 2.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "排障信息（本地路径与 SHA-256 校验）",
                                color = cs.ink2,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = if (diagnosticsExpanded) "收起 ▲" else "展开 ▼",
                                color = cs.info,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        if (diagnosticsExpanded) {
                            Text(
                                text = "路径: ${summary.fitFilePath.ifBlank { "—" }}",
                                color = cs.ink2,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                            Text(
                                text = "SHA-256: ${summary.fitSha256.ifBlank { "—" }}",
                                color = cs.ink3,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                            if (summary.activityId.isNotBlank() || remoteActivityId != null) {
                                Text(
                                    text = "Activity ID: ${remoteActivityId ?: summary.activityId}",
                                    color = cs.ink3,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SegmentEffortsSummaryCard(
    efforts: List<RideSegmentEffortSummary>,
    modifier: Modifier = Modifier
) {
    val cs = CycleStopTheme.colors
    val best = remember(efforts) { efforts.minByOrNull { it.timerSeconds } }

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (efforts.size >= 2) "双向连刷 · 完成 ${efforts.size} 趟爬坡" else "赛段净成绩",
                    color = cs.ink,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Text(
                    text = when {
                        efforts.size >= 2 && best != null -> "最快 ${formatSegmentClock(best.timerSeconds, decimal = true)}"
                        best != null -> formatSegmentClock(best.timerSeconds, decimal = true)
                        else -> "未完赛"
                    },
                    style = tabularStyle(
                        TextStyle(
                            color = if (best != null) cs.ink else cs.ink3,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Black,
                        )
                    ),
                )
            }

            if (best != null) {
                val pStr = best.avgPowerW?.let { "$it W" } ?: "— W"
                val hStr = best.avgHrBpm?.let { "♥ $it" } ?: "♥ —"
                val vStr = "${best.vamMPerH.roundToInt()} m/h"
                val cleanStr = if (best.cleanEffort) "纯净成绩" else "非纯净"
                Text(
                    text = "$pStr · $hStr · 爬升率 $vStr · $cleanStr",
                    style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)),
                )
            }

            if (efforts.isNotEmpty()) {
                HorizontalDivider(color = cs.divider)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("趟次 / 赛段", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1.4f))
                    Text("净成绩", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(0.9f))
                    Text("均功", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(0.7f))
                    Text("均心率", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(0.7f))
                    Text("爬升率", color = cs.ink3, fontSize = 11.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(0.8f))
                }
                efforts.forEach { effort ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(cs.subtle.copy(alpha = 0.55f), RoundedCornerShape(CycleStopRadii.xs))
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "第 ${effort.effortIndex} 趟 · ${effort.segmentName.ifBlank { "赛段" }}",
                            color = cs.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1.4f),
                        )
                        Text(
                            text = formatSegmentClock(effort.timerSeconds, decimal = true),
                            style = tabularStyle(TextStyle(color = cs.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)),
                            modifier = Modifier.weight(0.9f),
                        )
                        Text(
                            text = effort.avgPowerW?.let { "${it}W" } ?: "—",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                            modifier = Modifier.weight(0.7f),
                        )
                        Text(
                            text = effort.avgHrBpm?.let { "♥$it" } ?: "—",
                            style = tabularStyle(TextStyle(color = cs.red, fontSize = 12.sp)),
                            modifier = Modifier.weight(0.7f),
                        )
                        Text(
                            text = "${effort.vamMPerH.roundToInt()} m/h",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                            modifier = Modifier.weight(0.8f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun EditorialKpiCard(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    subtext: String? = null,
    badgeText: String? = null,
    valueColor: Color = CycleStopTheme.colors.ink,
) {
    val cs = CycleStopTheme.colors
    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = label,
                color = cs.ink3,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = value,
                style = tabularStyle(
                    TextStyle(
                        color = valueColor,
                        fontSize = 24.sp,
                        fontWeight = FontWeight.Black,
                    ),
                ),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (badgeText != null) {
                Surface(
                    color = cs.subtle,
                    shape = RoundedCornerShape(CycleStopRadii.pill),
                ) {
                    Text(
                        text = badgeText,
                        style = tabularStyle(
                            TextStyle(
                                color = cs.ink2,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                            ),
                        ),
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            } else if (subtext != null) {
                Text(
                    text = subtext,
                    style = tabularStyle(
                        TextStyle(
                            color = cs.ink2,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                        ),
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

fun uploadStatusLabel(status: FitUploadStatus?): String = when (status) {
    null -> "仅本地保存"
    FitUploadStatus.QUEUED -> "已入队"
    FitUploadStatus.UPLOADING -> "上传中"
    FitUploadStatus.WAITING_NETWORK -> "待联网补传"
    FitUploadStatus.UPLOADED -> "已上传"
    FitUploadStatus.FAILED -> "上传失败"
}
