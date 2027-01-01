package cn.cyclestop.cyclekit.ui.components

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import android.os.Build
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.auth.EmbeddedFetchAllowlist
import cn.cyclestop.cyclekit.auth.MobileOAuthClient
import cn.cyclestop.cyclekit.auth.CycleKitAuthConstants
import cn.cyclestop.cyclekit.auth.SingleFlightTokenRefresher
import cn.cyclestop.cyclekit.auth.TokenRedactor
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.ui.CycleStopVersionFormat
import cn.cyclestop.cyclekit.ui.formatCycleStopVersion
import cn.cyclestop.cyclekit.ui.formatDiagnosticsAppVersion
import cn.cyclestop.cyclekit.ui.normalizeCycleStopBuildNumber
import cn.cyclestop.cyclekit.ui.theme.CycleStopRadii
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

enum class FeedbackCategory(val wireValue: String, val labelZh: String) {
    HARDWARE_CONTROL("hardware_control", "骑行台控阻 / ERG / 坡度"),
    BLE_CONNECTION("ble_connection", "蓝牙设备 / 心率带断链"),
    PERFORMANCE_UI("performance_ui", "3D 画面 / 卡顿 / 界面"),
    SYNC_ACCOUNT("sync_account", "账号 / 同步 / 课程计划"),
    OTHER("other", "其他问题或建议"),
}

sealed class FeedbackSubmitOutcome {
    data class Submitted(val feedbackId: String, val reportCode: String) : FeedbackSubmitOutcome()
    data class Failed(val code: String, val message: String) : FeedbackSubmitOutcome()
}

/**
 * Pure JVM builder & sanitizer for Android tablet feedback payloads & offline diagnostic bundles.
 * Guarantees 0 raw tokens (`TokenRedactor.redactLogText`) and strict `<= 480 KB` upload budget.
 */
object FeedbackDiagnosticsBuilder {
    const val MAX_SUMMARY_LENGTH = 120
    const val MAX_DESCRIPTION_LENGTH = 2000
    const val MAX_UPLOAD_BYTES = 480_000
    const val FEEDBACK_SOURCE = "cyclekit_desktop"

    fun buildStateSnapshot(
        rideState: RideUiSnapshot,
        appVersion: String = BuildConfig.VERSION_NAME,
        buildNumber: Any? = BuildConfig.VERSION_CODE,
        deviceSummary: String = "${Build.MANUFACTURER} ${Build.MODEL} (API ${Build.VERSION.SDK_INT})",
        recentRenderSummaries: List<String> = emptyList(),
    ): JSONObject = JSONObject().apply {
        val validBuild = normalizeCycleStopBuildNumber(buildNumber)
        put("platform", "android-tablet")
        put("appVersion", appVersion.take(64))
        if (validBuild != null) {
            put("buildNumber", validBuild)
        }
        put("deviceSummary", TokenRedactor.redactLogText(deviceSummary).take(256))
        put("rideBound", rideState.bound)
        put("nativeRustActive", rideState.nativeRustActive)
        put("controlEnabled", rideState.controlEnabled)
        put("controllableEnabled", rideState.controllableEnabled)
        put("maxErgWatts", rideState.maxErgWatts)
        put("trainerConnected", rideState.trainerAddress != null)
        put("trainerSimSupported", rideState.trainerSimSupported)
        put("trainerSimFeatureKnown", rideState.trainerSimFeatureKnown)
        put("trainerQuirkLabel", rideState.trainerQuirkLabel)
        put("trainerModel", TokenRedactor.redactLogText(rideState.trainerModel.orEmpty()))
        put("hrConnected", rideState.hrAddress != null)
        put("activityState", rideState.activityState)
        put("pendingWalCount", rideState.pendingWalCount)
        put("tickP50Us", rideState.tickP50Us)
        put("tickP95Us", rideState.tickP95Us)
        put("tickMaxUs", rideState.tickMaxUs)
        put("lastWarning", TokenRedactor.redactLogText(rideState.lastWarning).take(512))
        val logs = JSONArray()
        rideState.recentScreenOffLogs.takeLast(20).forEach { line ->
            logs.put(TokenRedactor.redactLogText(line).take(256))
        }
        put("recentScreenOffLogs", logs)
        if (recentRenderSummaries.isNotEmpty()) {
            // P1-10: Strict whitelist reconstruction + exact UTF-8 byte budget (<= 24 KiB), evicting OLDEST first so newest win.
            val sanitizedList = recentRenderSummaries
                .takeLast(5)
                .mapNotNull { raw ->
                    GraphicsSettingsResolver.sanitizeRenderSummaryJson(TokenRedactor.redactLogText(raw.trim()))
                }
                .toMutableList()
            val maxSummariesBytes = 24 * 1024
            while (sanitizedList.isNotEmpty()) {
                val candidate = JSONArray()
                sanitizedList.forEach { candidate.put(it) }
                if (candidate.toString().toByteArray(StandardCharsets.UTF_8).size <= maxSummariesBytes) {
                    put("recentRenderSummaries", candidate)
                    break
                }
                sanitizedList.removeAt(0)
            }
        }
    }

    fun buildSubmitPayloadJson(
        category: FeedbackCategory,
        summary: String,
        description: String,
        includeDiagnostics: Boolean,
        stateSnapshot: JSONObject,
        appVersion: String = BuildConfig.VERSION_NAME,
        buildNumber: Any? = BuildConfig.VERSION_CODE,
        osRelease: String = "Android ${Build.VERSION.RELEASE}",
        deviceSummary: String = "${Build.MANUFACTURER} ${Build.MODEL}",
    ): String {
        val cleanSummary = TokenRedactor.redactLogText(summary.trim()).take(MAX_SUMMARY_LENGTH)
        val cleanDesc = TokenRedactor.redactLogText(description.trim()).take(MAX_DESCRIPTION_LENGTH)
        val validBuild = normalizeCycleStopBuildNumber(buildNumber)
        val formattedClientVersion = formatDiagnosticsAppVersion(appVersion, validBuild)
        val root = JSONObject().apply {
            put("source", FEEDBACK_SOURCE)
            put("category", category.wireValue)
            put("summary", cleanSummary)
            if (cleanDesc.isNotEmpty()) {
                put("description", cleanDesc)
            }
            put(
                "clientContext",
                JSONObject().apply {
                    put("appVersion", formattedClientVersion.take(64))
                    if (validBuild != null) {
                        put("buildNumber", validBuild)
                    }
                    put("platform", "android")
                    put("arch", "arm64-v8a")
                    put("osRelease", osRelease.take(64))
                    put("deviceSummary", TokenRedactor.redactLogText(deviceSummary).take(256))
                },
            )
            if (includeDiagnostics) {
                put(
                    "diagnostics",
                    JSONObject().apply {
                        put("stateSnapshot", stateSnapshot)
                    },
                )
            }
        }
        val serialized = root.toString()
        require(serialized.toByteArray(StandardCharsets.UTF_8).size <= MAX_UPLOAD_BYTES) {
            "Diagnostic payload exceeds 480 KB safety budget"
        }
        return serialized
    }

    fun exportOfflineBundle(
        exportDir: File,
        payloadJson: String,
        nowMs: Long = System.currentTimeMillis(),
    ): File {
        exportDir.mkdirs()
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date(nowMs))
        val outFile = File(exportDir, "cyclestop-diagnostics-$stamp.json")
        outFile.writeText(TokenRedactor.redactLogText(payloadJson), StandardCharsets.UTF_8)
        return outFile
    }
}

/**
 * Cloud feedback submission client aligned 1:1 with Desktop `POST /platform/api/v1/main/support/feedback`.
 */
class SupportFeedbackClient(
    private val tokenRefresher: SingleFlightTokenRefresher,
    httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
    platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
) {
    private val normalizedOrigin: String =
        EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin)
            ?: throw IllegalArgumentException("platformOrigin must be a valid HTTPS origin")

    private val client: OkHttpClient = httpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .build()

    private val endpointUrl: String = "$normalizedOrigin/platform/api/v1/main/support/feedback"

    suspend fun submit(payloadJson: String): FeedbackSubmitOutcome = withContext(Dispatchers.IO) {
        if (payloadJson.toByteArray(StandardCharsets.UTF_8).size > FeedbackDiagnosticsBuilder.MAX_UPLOAD_BYTES) {
            return@withContext FeedbackSubmitOutcome.Failed("PAYLOAD_TOO_LARGE", "诊断包体积超过安全上限")
        }
        val token = try {
            tokenRefresher.getValidAccessToken(forceRefresh = false)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } ?: return@withContext FeedbackSubmitOutcome.Failed("UNAUTHENTICATED", "请先登录后提交云端反馈，或直接导出离线诊断包")

        var result = executePost(token, payloadJson)
        if (result.first == 401) {
            val rotated = runCatching { tokenRefresher.refreshAfterUnauthorized(token) }.getOrNull()
            if (rotated != null) {
                result = executePost(rotated, payloadJson)
            }
        }
        val (status, json) = result
        if (status in 200..299 && json != null) {
            val data = json.optJSONObject("data") ?: json
            val fid = data.optString("feedbackId", "").trim()
            val code = data.optString("reportCode", "").trim().ifEmpty { fid }
            if (fid.isNotEmpty() || code.isNotEmpty()) {
                return@withContext FeedbackSubmitOutcome.Submitted(fid.ifEmpty { code }, code)
            }
        }
        when (status) {
            401 -> FeedbackSubmitOutcome.Failed("UNAUTHENTICATED", "登录已过期，请重新登录后重试")
            429 -> FeedbackSubmitOutcome.Failed("RATE_LIMITED", "提交过于频繁，请稍后再试")
            413 -> FeedbackSubmitOutcome.Failed("PAYLOAD_TOO_LARGE", "诊断包超出服务器大小限制")
            else -> FeedbackSubmitOutcome.Failed("UNAVAILABLE", "云端服务暂不可用（HTTP $status），可先导出离线诊断包")
        }
    }

    private fun executePost(token: String, payloadJson: String): Pair<Int, JSONObject?> {
        if (!TokenRedactor.isSafeHeaderToken(token)) return 0 to null
        val req = Request.Builder()
            .url(endpointUrl)
            .post(payloadJson.toRequestBody("application/json; charset=utf-8".toMediaType()))
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .build()
        return try {
            client.newCall(req).execute().use { res ->
                if (res.isRedirect || res.code in 300..399) return@use res.code to null
                val body = res.body?.string().orEmpty()
                val json = body.takeIf { it.isNotBlank() }?.let { runCatching { JSONObject(it) }.getOrNull() }
                res.code to json
            }
        } catch (_: Exception) {
            0 to null
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FeedbackSheet(
    context: Context,
    rideState: RideUiSnapshot,
    isAuthenticated: Boolean,
    feedbackClient: SupportFeedbackClient,
    onDismiss: () -> Unit,
    recentRenderSummaries: List<String> = emptyList(),
) {
    val cs = CycleStopTheme.colors
    val scope = rememberCoroutineScope()

    var category by remember { mutableStateOf(FeedbackCategory.HARDWARE_CONTROL) }
    var summary by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var includeDiagnostics by remember { mutableStateOf(true) }
    var isBusy by remember { mutableStateOf(false) }
    var statusBanner by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    val chipColors = FilterChipDefaults.filterChipColors(
        containerColor = cs.bg,
        labelColor = cs.ink2,
        selectedContainerColor = if (cs.isDark) cs.red else cs.anchor,
        selectedLabelColor = Color.White,
    )

    CycleStopBottomSheet(
        onDismiss = onDismiss,
        maxWidth = 680.dp,
        widthFraction = 0.88f,
        maxHeightFraction = 0.86f,
    ) { dismissSheet ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "问题反馈与诊断日志",
                            color = cs.ink,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                        Text(
                            text = "所有诊断日志均经过脱敏处理（≤ 512KB，零令牌泄露）",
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
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text("问题类型", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        FeedbackCategory.entries.forEach { item ->
                            FilterChip(
                                selected = category == item,
                                onClick = { category = item },
                                label = { Text(item.labelZh, fontSize = 11.5.sp) },
                                colors = chipColors,
                                modifier = Modifier.heightIn(min = 38.dp),
                            )
                        }
                    }

                    OutlinedTextField(
                        value = summary,
                        onValueChange = { if (it.length <= FeedbackDiagnosticsBuilder.MAX_SUMMARY_LENGTH) summary = it },
                        label = { Text("简述问题（必填，最多 120 字）") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    OutlinedTextField(
                        value = description,
                        onValueChange = { if (it.length <= FeedbackDiagnosticsBuilder.MAX_DESCRIPTION_LENGTH) description = it },
                        label = { Text("复现步骤与补充说明（选填）") },
                        minLines = 3,
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Surface(
                        color = cs.bg,
                        shape = RoundedCornerShape(CycleStopRadii.md),
                        border = BorderStroke(1.dp, cs.border),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("附带脱敏设备与运行诊断摘要", color = cs.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    text = "含骑行台型号/SIM 能力、Tick 延迟与近期息屏日志，自动剥离一切 Token",
                                    color = cs.ink2,
                                    fontSize = 11.sp,
                                )
                            }
                            Switch(
                                checked = includeDiagnostics,
                                onCheckedChange = { includeDiagnostics = it },
                            )
                        }
                    }

                    val envPreviewText = remember {
                        "Android · ${
                            formatCycleStopVersion(
                                version = BuildConfig.VERSION_NAME,
                                build = BuildConfig.VERSION_CODE,
                                format = CycleStopVersionFormat.COMPACT,
                                platform = "Android",
                            )
                        }"
                    }
                    Text(
                        text = envPreviewText,
                        color = cs.ink3,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        style = androidx.compose.ui.text.TextStyle(
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                    )

                    val banner = statusBanner
                    if (banner != null) {
                        Surface(
                            color = if (banner.first) cs.okSoft else cs.warnSoft,
                            shape = RoundedCornerShape(CycleStopRadii.md),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = banner.second,
                                color = if (banner.first) cs.ok else cs.warn,
                                fontSize = 12.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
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
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        enabled = !isBusy,
                        onClick = {
                            scope.launch {
                                isBusy = true
                                try {
                                    val snap = FeedbackDiagnosticsBuilder.buildStateSnapshot(
                                        rideState = rideState,
                                        recentRenderSummaries = recentRenderSummaries,
                                    )
                                    val payload = FeedbackDiagnosticsBuilder.buildSubmitPayloadJson(
                                        category = category,
                                        summary = summary.ifBlank { "离线诊断包导出" },
                                        description = description,
                                        includeDiagnostics = true,
                                        stateSnapshot = snap,
                                    )
                                    val exportDir = File(context.applicationContext.filesDir, "${Distribution.DATA}/diagnostics")
                                    val exported = withContext(Dispatchers.IO) {
                                        FeedbackDiagnosticsBuilder.exportOfflineBundle(exportDir, payload)
                                    }
                                    statusBanner = true to "已导出离线脱敏诊断包：${exported.name}"
                                } catch (e: Exception) {
                                    statusBanner = false to "导出失败：${TokenRedactor.redactLogText(e.message ?: "未知错误")}"
                                } finally {
                                    isBusy = false
                                }
                            }
                        },
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        WorkbenchIcon(WorkbenchIcons.Download, size = 14.dp, tint = cs.ink)
                        Spacer(Modifier.width(6.dp))
                        Text("离线导出诊断包", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }

                    Button(
                        enabled = !isBusy && summary.trim().isNotEmpty() && isAuthenticated,
                        onClick = {
                            scope.launch {
                                isBusy = true
                                try {
                                    val snap = FeedbackDiagnosticsBuilder.buildStateSnapshot(
                                        rideState = rideState,
                                        recentRenderSummaries = recentRenderSummaries,
                                    )
                                    val payload = FeedbackDiagnosticsBuilder.buildSubmitPayloadJson(
                                        category = category,
                                        summary = summary,
                                        description = description,
                                        includeDiagnostics = includeDiagnostics,
                                        stateSnapshot = snap,
                                    )
                                    when (val res = feedbackClient.submit(payload)) {
                                        is FeedbackSubmitOutcome.Submitted -> {
                                            statusBanner = true to "已提交云端反馈，工单号：${res.reportCode}"
                                            summary = ""
                                            description = ""
                                        }
                                        is FeedbackSubmitOutcome.Failed -> {
                                            statusBanner = false to res.message
                                        }
                                    }
                                } finally {
                                    isBusy = false
                                }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = cs.red,
                            contentColor = cs.redInk,
                        ),
                        shape = RoundedCornerShape(CycleStopRadii.sm),
                        modifier = Modifier.heightIn(min = 44.dp),
                    ) {
                        Text(
                            text = when {
                                isBusy -> "提交中…"
                                !isAuthenticated -> "登录后可云端提交"
                                else -> "提交云端反馈"
                            },
                            fontSize = 13.sp,
                            fontWeight = FontWeight.ExtraBold,
                        )
                    }
                }
    }
}
