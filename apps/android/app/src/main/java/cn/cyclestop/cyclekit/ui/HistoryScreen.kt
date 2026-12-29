package cn.cyclestop.cyclekit.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.catalog.FitUploadStatus
import cn.cyclestop.cyclekit.catalog.FitUploadTask
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.PendingWalRecord
import cn.cyclestop.cyclekit.ui.components.DesignV2AssetImage
import cn.cyclestop.cyclekit.ui.components.SceneVisualId
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.CycleStopCenteredModal
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcon
import cn.cyclestop.cyclekit.ui.components.WorkbenchIcons
import cn.cyclestop.cyclekit.ui.components.formatRideDuration
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.tabularStyle
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Modal wrapper for presenting local `.fit` ride history from the topbar Avatar Menu or Offline Fallback.
 */
@Composable
fun HistoryModalDialog(
    records: List<LocalRideRecord>,
    pendingWalRecords: List<PendingWalRecord>,
    uploadTasks: Map<String, FitUploadTask>,
    onRefresh: () -> Unit,
    onRecoverPendingWal: () -> Unit,
    onExplicitUpload: (LocalRideRecord) -> Unit,
    onRetryUpload: (String) -> Unit,
    onDeleteRecord: (LocalRideRecord) -> Unit = {},
    onOpenCloudReview: (remoteActivityId: String) -> Unit = {},
    onDismiss: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    CycleStopCenteredModal(
        onDismiss = onDismiss,
        maxWidth = 960.dp,
        widthFraction = 0.84f,
        maxHeightFraction = 0.84f,
        surfaceColor = cs.bg,
    ) { dismissModal ->
        HistoryScreen(
            records = records,
            pendingWalRecords = pendingWalRecords,
            uploadTasks = uploadTasks,
            onRefresh = onRefresh,
            onRecoverPendingWal = onRecoverPendingWal,
            onExplicitUpload = onExplicitUpload,
            onRetryUpload = onRetryUpload,
            onDeleteRecord = onDeleteRecord,
            onOpenCloudReview = { remoteId ->
                onDismiss()
                onOpenCloudReview(remoteId)
            },
            onClose = dismissModal,
            isEmbeddedInModal = true,
        )
    }
}

/**
 * Desktop-parity local ride history & `.fit` manager.
 * Can be displayed full-screen or embedded inside [HistoryModalDialog].
 *
 * Strict privacy invariant:
 * - NEVER auto-uploads `.fit` files. Uploads occur strictly upon explicit user tap.
 */
@Composable
fun HistoryScreen(
    records: List<LocalRideRecord>,
    pendingWalRecords: List<PendingWalRecord>,
    uploadTasks: Map<String, FitUploadTask>,
    onRefresh: () -> Unit,
    onRecoverPendingWal: () -> Unit,
    onExplicitUpload: (LocalRideRecord) -> Unit,
    onRetryUpload: (String) -> Unit,
    modifier: Modifier = Modifier,
    onDeleteRecord: ((LocalRideRecord) -> Unit)? = null,
    onOpenCloudReview: (remoteActivityId: String) -> Unit = {},
    onClose: (() -> Unit)? = null,
    isEmbeddedInModal: Boolean = false,
) {
    val cs = CycleStopTheme.colors

    Column(
        modifier = modifier
            .then(if (isEmbeddedInModal) Modifier.fillMaxWidth() else Modifier.fillMaxSize())
            .background(cs.bg),
    ) {
        // Header bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = "本地骑行记录与 .FIT 档案",
                    color = cs.ink,
                    fontSize = if (isEmbeddedInModal) 18.sp else 20.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Text(
                    text = "全部骑行先原子落盘至本机，仅在您手动点击上传后同步云端。",
                    color = cs.ink2,
                    fontSize = 12.sp,
                )
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onRefresh,
                    shape = RoundedCornerShape(CycleStopRadii.sm),
                    modifier = Modifier.heightIn(min = 44.dp),
                ) {
                    WorkbenchIcon(WorkbenchIcons.Refresh, tint = cs.ink, size = 14.dp)
                    Spacer(Modifier.width(6.dp))
                    Text("刷新", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                if (onClose != null) {
                    OutlinedButton(
                        onClick = onClose,
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.X, tint = cs.ink, size = 14.dp)
                    }
                }
            }
        }

        if (isEmbeddedInModal) {
            HorizontalDivider(color = cs.divider)
        }

        Column(
            modifier = Modifier
                .weight(1f, fill = !isEmbeddedInModal)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Compact WAL Recovery Banner
            if (pendingWalRecords.isNotEmpty()) {
                Surface(
                    color = cs.warnSoft,
                    shape = RoundedCornerShape(CycleStopRadii.lg),
                    border = BorderStroke(1.dp, cs.warnDot.copy(alpha = 0.5f)),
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
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            WorkbenchIcon(WorkbenchIcons.AlertTriangle, tint = cs.warn, size = 18.dp)
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "检测到 ${pendingWalRecords.size} 份未封盘 WAL 记录",
                                    color = cs.warn,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.ExtraBold,
                                )
                                Text(
                                    text = pendingWalRecords.joinToString(" · ") { "${it.fileName} (${it.sizeBytes}B)" },
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        Spacer(Modifier.width(10.dp))
                        Button(
                            onClick = onRecoverPendingWal,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = cs.warnDot,
                                contentColor = Color.White,
                            ),
                            shape = RoundedCornerShape(CycleStopRadii.sm),
                            modifier = Modifier.heightIn(min = 44.dp),
                        ) {
                            Text("恢复并封盘 .fit", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            if (records.isEmpty()) {
                Surface(
                    color = cs.card,
                    shape = RoundedCornerShape(CycleStopRadii.lg),
                    border = BorderStroke(1.dp, cs.border),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "尚无本地 .fit 骑行记录",
                            color = cs.ink,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "完成一次室内训练或赛段路线骑行后，系统会自动在此生成完整 .fit 档案与 SHA-256 校验。",
                            color = cs.ink2,
                            fontSize = 13.sp,
                        )
                    }
                }
            } else {
                records.forEach { record ->
                    EditorialHistoryRideCard(
                        record = record,
                        task = uploadTasks[record.fitFilePath],
                        onExplicitUpload = { onExplicitUpload(record) },
                        onRetryUpload = { onRetryUpload(record.fitFilePath) },
                        onDeleteRecord = onDeleteRecord?.let { handler -> { handler(record) } },
                        onOpenCloudReview = onOpenCloudReview,
                    )
                }
            }
        }
    }
}

@Composable
private fun EditorialHistoryRideCard(
    record: LocalRideRecord,
    task: FitUploadTask?,
    onExplicitUpload: () -> Unit,
    onRetryUpload: () -> Unit,
    onDeleteRecord: (() -> Unit)?,
    onOpenCloudReview: (remoteActivityId: String) -> Unit,
) {
    val cs = CycleStopTheme.colors
    val visualId = remember(record.title) { inferSceneVisualIdFromTitle(record.title) }
    val artAssetPath = remember(visualId) { SceneVisualRegistry.resolvePackAwareSceneArtPath(visualId.id) }
    val badge = remember(visualId) {
        if (visualId != SceneVisualId.DEFAULT_LOOP) SceneVisualRegistry.resolvePackAwareSceneBadge(visualId.id) else null
    }
    val isUploaded = task?.status == FitUploadStatus.UPLOADED
    val remoteActivityId = task?.remoteActivityId?.takeIf { it.isNotBlank() }

    Surface(
        color = cs.card,
        shape = RoundedCornerShape(CycleStopRadii.lg),
        border = BorderStroke(1.dp, cs.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // Scene cover thumbnail + metallic card badge overlay
            Box(
                modifier = Modifier
                    .width(96.dp)
                    .height(68.dp)
                    .clip(RoundedCornerShape(CycleStopRadii.md))
                    .background(cs.anchor),
            ) {
                DesignV2AssetImage(
                    assetPath = artAssetPath,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    maxDimensionPx = 320,
                    modifier = Modifier.fillMaxSize(),
                )
                if (badge != null) {
                    DesignV2AssetImage(
                        assetPath = badge.cardWebpAsset,
                        contentDescription = badge.label,
                        contentScale = ContentScale.Fit,
                        maxDimensionPx = 128,
                        modifier = Modifier
                            .size(32.dp)
                            .align(Alignment.BottomEnd)
                            .padding(3.dp),
                    )
                }
            }

            // Editorial metadata column
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = record.title,
                        color = cs.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (record.hasReadyMarker) {
                        Surface(
                            color = if (isUploaded) cs.okSoft else cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                        ) {
                            Text(
                                text = if (isUploaded) "已同步云端" else ".FIT 就绪",
                                color = if (isUploaded) cs.ok else cs.ink2,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            )
                        }
                    }
                }

                val formattedDate = remember(record.startedAtIso) { formatLocalRideTimestamp(record.startedAtIso) }
                val hasRecordedSummary = record.durationSeconds > 0 || record.distanceMeters > 0.0 || record.avgPowerW > 0

                if (hasRecordedSummary) {
                    Text(
                        text = "$formattedDate · 时长 ${formatRideDuration(record.durationSeconds.toDouble())} · " +
                            "${String.format(Locale.US, "%.2f km", record.distanceMeters / 1000.0)}",
                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "均功 ${record.avgPowerW}W / 峰值 ${record.maxPowerW}W",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.Medium)),
                        )
                        Text(
                            text = "心率 ${if (record.avgHrBpm > 0) "${record.avgHrBpm} bpm" else "—"}",
                            style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 11.sp, fontWeight = FontWeight.Medium)),
                        )
                        Surface(
                            color = cs.subtle,
                            shape = RoundedCornerShape(CycleStopRadii.pill),
                        ) {
                            Text(
                                text = "负荷 ${record.loadPoints}",
                                style = tabularStyle(
                                    TextStyle(
                                        color = cs.ink,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                    ),
                                ),
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    }
                } else {
                    val fileSizeLabel = remember(record.fitFilePath) { formatLocalFitFileSize(record.fitFilePath) }
                    Text(
                        text = "$formattedDate · 本地 .FIT 归档 ($fileSizeLabel)",
                        style = tabularStyle(TextStyle(color = cs.ink2, fontSize = 12.sp)),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (task?.lastError?.isNotBlank() == true) {
                    Text(
                        text = task.lastError,
                        color = cs.warn,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // Explicit upload / retry / deep review + safe two-step delete CTA
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (isUploaded && remoteActivityId != null) {
                    Button(
                        onClick = { onOpenCloudReview(remoteActivityId) },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = cs.red,
                            contentColor = cs.redInk,
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        Text("查看复盘", fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                        Spacer(Modifier.width(4.dp))
                        WorkbenchIcon(WorkbenchIcons.ArrowRight, tint = cs.redInk, size = 14.dp)
                    }
                } else {
                    val canClick = task?.status != FitUploadStatus.UPLOADING &&
                        task?.status != FitUploadStatus.QUEUED &&
                        task?.status != FitUploadStatus.UPLOADED
                    Button(
                        onClick = {
                            if (task?.status == FitUploadStatus.FAILED || task?.status == FitUploadStatus.WAITING_NETWORK) {
                                onRetryUpload()
                            } else {
                                onExplicitUpload()
                            }
                        },
                        enabled = canClick,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (isUploaded) cs.ok else cs.red,
                            contentColor = Color.White,
                            disabledContainerColor = if (isUploaded) cs.okSoft else cs.subtle,
                            disabledContentColor = if (isUploaded) cs.ok else cs.ink3,
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        val label = when (task?.status) {
                            FitUploadStatus.UPLOADED -> "已上传 ✓"
                            FitUploadStatus.UPLOADING -> "上传中…"
                            FitUploadStatus.QUEUED -> "队列中…"
                            FitUploadStatus.WAITING_NETWORK -> "重试补传"
                            FitUploadStatus.FAILED -> "重试上传"
                            null -> "上传云端"
                        }
                        if (!isUploaded) {
                            WorkbenchIcon(WorkbenchIcons.CloudUpload, tint = Color.White, size = 14.dp)
                            Spacer(Modifier.width(5.dp))
                        }
                        Text(label, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                }
                if (onDeleteRecord != null &&
                    task?.status != FitUploadStatus.UPLOADING &&
                    task?.status != FitUploadStatus.QUEUED
                ) {
                    RideDeleteActionControl(
                        recordKey = record.id,
                        onConfirmDelete = onDeleteRecord,
                    )
                }
            }
        }
    }
}

@Composable
private fun RideDeleteActionControl(
    recordKey: String,
    onConfirmDelete: () -> Unit,
) {
    val cs = CycleStopTheme.colors
    var confirming by remember(recordKey) { mutableStateOf(false) }
    if (confirming) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = {
                    confirming = false
                    onConfirmDelete()
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = cs.red,
                    contentColor = Color.White,
                ),
                shape = RoundedCornerShape(CycleStopRadii.md),
                modifier = Modifier.heightIn(min = 44.dp),
            ) {
                Text("确认删除", fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            OutlinedButton(
                onClick = { confirming = false },
                shape = RoundedCornerShape(CycleStopRadii.md),
                modifier = Modifier.heightIn(min = 44.dp),
            ) {
                Text("取消", fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
        }
    } else {
        OutlinedButton(
            onClick = { confirming = true },
            shape = RoundedCornerShape(CycleStopRadii.md),
            border = BorderStroke(1.dp, cs.border),
            modifier = Modifier.heightIn(min = 44.dp),
        ) {
            Text("删除", color = cs.ink2, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
    }
}

private val LOCAL_RIDE_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.US)

private fun formatLocalRideTimestamp(iso: String): String {
    if (iso.isBlank()) return "未知时间"
    return runCatching {
        Instant.parse(iso).atZone(ZoneId.systemDefault()).format(LOCAL_RIDE_TIME_FORMATTER)
    }.getOrElse { iso }
}

private fun formatLocalFitFileSize(fitFilePath: String): String {
    val bytes = runCatching { File(fitFilePath).length() }.getOrDefault(0L)
    return when {
        bytes <= 0L -> "已封盘"
        bytes < 1024L -> "${bytes} B"
        else -> "${((bytes + 512L) / 1024L).coerceAtLeast(1L)} KB"
    }
}
