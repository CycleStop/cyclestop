package cn.cyclestop.cyclekit.viewport

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebMessagePortCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.packs.RiderPackRuntimeBinding
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import cn.cyclestop.cyclekit.squad.SquadPeer3d
import cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreferences
import cn.cyclestop.cyclekit.ui.theme.GraphicsRuntimeSnapshot
import cn.cyclestop.cyclekit.ui.theme.GraphicsSnapshotType
import cn.cyclestop.cyclekit.ui.theme.RenderEnginePreference
import cn.cyclestop.cyclekit.ui.theme.ResolvedAndroidGraphicsPlan
import cn.cyclestop.cyclekit.ui.theme.RiderAppearanceState
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Custom WebViewAssetLoader factory serving `assets/cyclekit-3d/` at
 * `https://appassets.androidplatform.net/assets/cyclekit-3d/` with explicit MIME headers for
 * `.glb`, `.hdr`, `.webp`, `.wasm`, `.ktx2`, `.js`, etc.
 */
object CycleKit3dAssetLoaderFactory {
    fun create(context: Context): WebViewAssetLoader {
        val assets = context.assets
        val handler = WebViewAssetLoader.PathHandler { relativePath ->
            val safePath = CycleKit3dAssetMimeResolver.toSafeAssetPath(relativePath) ?: return@PathHandler null
            runCatching {
                val stream = assets.open(safePath)
                val mime = CycleKit3dAssetMimeResolver.resolveMimeType(safePath)
                val encoding = if (mime.startsWith("text/") || mime == "application/json") "UTF-8" else null
                val response = WebResourceResponse(mime, encoding, stream)
                val cacheControl = if (safePath.endsWith("/index.html") || safePath == "cyclekit-3d/index.html") {
                    "no-cache"
                } else {
                    "public, max-age=31536000, immutable"
                }
                response.responseHeaders = mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to cacheControl
                )
                response
            }.getOrNull()
        }
        val openPacksHandler = WebViewAssetLoader.PathHandler { relativePath ->
            val clean = relativePath.trimStart('/')
            if (clean.isEmpty() || clean.contains("..") || clean.contains('\\') || clean.contains('\u0000')) {
                return@PathHandler null
            }
            val safePath = "open-packs/$clean"
            runCatching {
                val stream = assets.open(safePath)
                val mime = CycleKit3dAssetMimeResolver.resolveMimeType(safePath)
                val encoding = if (mime.startsWith("text/") || mime == "application/json") "UTF-8" else null
                WebResourceResponse(mime, encoding, stream).apply {
                    responseHeaders = mapOf(
                        "Access-Control-Allow-Origin" to "*",
                        "Cache-Control" to "no-cache"
                    )
                }
            }.getOrNull()
        }
        return WebViewAssetLoader.Builder()
            .setDomain(CycleKit3dProtocol.ASSET_HOST)
            .addPathHandler("/assets/cyclekit-3d/", handler)
            .addPathHandler("/assets/open-packs/", openPacksHandler)
            .build()
    }
}

internal fun RideUiSnapshot.viewportPose(authoritative: Boolean) = CycleKit3dPoseFrame(
    seq = seq, speedMps = speedMps, powerW = powerW, cadenceRpm = cadenceRpm,
    gradePct = gradePct, distanceM = distanceM,
    elapsedS = if (elapsedSeconds > 0.0) elapsedSeconds else elapsedS,
    tsMs = System.currentTimeMillis(),
    segmentId = activeRouteId.takeIf { authoritative },
    turnaroundProgress = if (authoritative && lapPhase == "turnaround") turnaroundProgress ?: 0.0 else null,
    routeSMeters = routeSMeters.takeIf { authoritative }
)

private class CycleKit3dPortBridge {
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var attachedWebView: WebView? = null
    @Volatile
    private var pendingTailFlush: Runnable? = null

    private val messageBridge = CycleKit3dMessagePortBridge(
        poseMinIntervalMs = 50L,
        nowMs = SystemClock::uptimeMillis,
        dispatchToMain = { block -> mainHandler.post(block) },
        scheduleTailFlush = { delayMs, block ->
            val runnable = Runnable { block() }
            pendingTailFlush = runnable
            mainHandler.postDelayed(runnable, delayMs)
        },
        cancelTailFlush = {
            pendingTailFlush?.let { mainHandler.removeCallbacks(it) }
            pendingTailFlush = null
        }
    )

    fun setViewportReady(ready: Boolean) {
        messageBridge.setViewportReady(ready)
    }

    fun offerPose(frame: CycleKit3dPoseFrame) {
        if (messageBridge.isAttached) messageBridge.offerPose(frame)
    }

    fun attachAndInit(
        webView: WebView,
        onInbound: (CycleKit3dInboundMessage) -> Unit
    ) {
        detach()
        messageBridge.setViewportReady(false)
        attachedWebView = webView
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.CREATE_WEB_MESSAGE_CHANNEL) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.POST_WEB_MESSAGE)
        ) {
            onInbound(
                CycleKit3dInboundMessage.Error(
                    "WEB_MESSAGE_UNSUPPORTED",
                    "WebMessagePort is not supported by this WebView runtime"
                )
            )
            return
        }

        val channel = WebViewCompat.createWebMessageChannel(webView)
        val appPort = channel[0]
        val jsPort = channel[1]

        appPort.setWebMessageCallback(mainHandler, object : WebMessagePortCompat.WebMessageCallbackCompat() {
            override fun onMessage(port: WebMessagePortCompat, message: WebMessageCompat?) {
                val raw = message?.data ?: return
                val parsed = CycleKit3dProtocol.parseInboundMessage(raw) ?: return
                onInbound(parsed)
            }
        })

        messageBridge.attachChannel(object : CycleKit3dMessagePortChannel {
            override fun postMessage(json: String) {
                appPort.postMessage(WebMessageCompat(json))
            }

            override fun close() {
                appPort.close()
            }
        })
        WebViewCompat.postWebMessage(
            webView,
            WebMessageCompat(CycleKit3dProtocol.PORT_INIT_MESSAGE, arrayOf(jsPort)),
            Uri.parse(CycleKit3dProtocol.ASSET_BASE_URL)
        )
    }

    fun postJson(json: String) {
        messageBridge.postJson(json)
    }

    fun sendQualityConfig(
        worldId: String,
        qualityTier: CycleKit3dQualityTier,
        cameraMode: String? = null,
        riderAppearance: RiderAppearanceState? = null,
        graphics: GraphicsPreferences? = null,
        resolvedPlan: ResolvedAndroidGraphicsPlan? = null,
        appVersion: String? = null,
        buildNumber: String? = null,
        coastalSummer: String? = null,
        hillSpring: String? = null,
        lakeSeason: String? = null,
        activeRiderPack: RiderPackRuntimeBinding? = null
    ) {
        messageBridge.sendQualityConfig(
            worldId = worldId,
            qualityTier = qualityTier,
            cameraMode = cameraMode,
            riderAppearance = riderAppearance,
            graphics = graphics,
            resolvedPlan = resolvedPlan,
            appVersion = appVersion,
            buildNumber = buildNumber,
            coastalSummer = coastalSummer,
            hillSpring = hillSpring,
            lakeSeason = lakeSeason,
            activeRiderPack = activeRiderPack
        )
    }

    fun triggerChromeCrash() {
        if (!BuildConfig.DEBUG) return
        val wv = attachedWebView ?: return
        mainHandler.post {
            runCatching { wv.loadUrl("chrome://crash") }
        }
    }

    fun detach() {
        attachedWebView = null
        messageBridge.detach()
    }
}

/**
 * Embeddable full-bleed 3D WebView viewport surface for RideCockpitScreen (mounted beneath
 * Always-Dark HUD overlays). Preserves all M0 3D safety guardrails:
 * - Zero-network 403 sandbox via WebViewAssetLoader
 * - shouldOverrideUrlLoading = true
 * - onRenderProcessGone() = true (isolated :ride process untouched)
 * - Auto-downgrade callback to Tier 0 on >=2 render-process crashes within 5 minutes
 * - 20Hz latest-wins WebMessagePort pose relay with trailing-frame flush
 * - Live camera mode switching (`setCamera`) & pause/resume without canvas rebuild
 * - WebChromeClient.onConsoleMessage GLSL first-line diagnostic capture
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CycleKit3dViewportSurface(
    worldId: String,
    qualityTier: CycleKit3dQualityTier,
    rideState: RideUiSnapshot,
    thermalController: DisplayRefreshAndThermalController,
    cameraMode: String = "chase",
    paused: Boolean = false,
    useAuthoritativeRouteS: Boolean = true,
    onStatsChanged: (CycleKit3dViewportStats) -> Unit = {},
    onThermalChanged: (ThermalGuardState) -> Unit = {},
    onStatusChanged: (String) -> Unit = {},
    onDowngradeToTier0: (String) -> Unit = {},
    onRetryLight: () -> Unit = {},
    squadSelfSlot: Int? = null,
    squadActive: Boolean = false,
    squadPeers: List<SquadPeer3d> = emptyList(),
    squadLocalSegmentId: String? = null,
    riderAppearance: RiderAppearanceState? = null,
    activeRiderPack: RiderPackRuntimeBinding? = null,
    onViewportReady: () -> Unit = {},
    onLoadingStatusChanged: (CycleKit3dLoadingStatus?) -> Unit = {},
    onRebuilding: () -> Unit = {},
    graphics: GraphicsPreferences? = null,
    resolvedPlan: ResolvedAndroidGraphicsPlan? = null,
    resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD,
    onRuntimeSnapshotChanged: (GraphicsRuntimeSnapshot) -> Unit = {},
    onRenderSummary: (JSONObject) -> Unit = {},
    flushSummaryTrigger: Int = 0,
    sceneWeatherId: String? = null,
    gatePlan: CycleKit3dGatePlanMessage? = null,
    gateStep: CycleKit3dGateStepMessage? = null,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val thermalState by thermalController.snapshot.collectAsState()

    var webViewInstanceGen by remember { mutableIntStateOf(0) }
    val recentCrashTimestamps = remember { mutableStateListOf<Long>() }
    var lastStats by remember { mutableStateOf(CycleKit3dStats(worldId = worldId, tier = qualityTier.tierNumber)) }
    var lastConsoleGlslError by remember { mutableStateOf("") }
    var latestRuntimeSnapshot by remember { mutableStateOf<GraphicsRuntimeSnapshot?>(null) }
    var supportsGatesV1 by remember { mutableStateOf(false) }

    val bridge = remember { CycleKit3dPortBridge() }
    val assetLoader = remember(context) { CycleKit3dAssetLoaderFactory.create(context) }

    // Unified effective FPS cap across Android Window refresh rate & WebView fpsCap (Xiaomi Pad 5 Pro)
    val effectiveFpsCap = resolvedPlan?.effectiveFpsCap ?: qualityTier.fpsCap

    val weatherWire = remember(worldId, sceneWeatherId) {
        SceneWeatherCatalog.resolveWireParams(worldId, sceneWeatherId)
    }
    // P2-5: Keep AndroidView factory closures reading fresh state & callbacks
    val currentWorldId by rememberUpdatedState(worldId)
    val currentWeatherWire by rememberUpdatedState(weatherWire)
    val currentQualityTier by rememberUpdatedState(qualityTier)
    val currentCameraMode by rememberUpdatedState(cameraMode)
    val currentPaused by rememberUpdatedState(paused)
    val currentRideState by rememberUpdatedState(rideState)
    val currentAuthoritativeRouteS by rememberUpdatedState(useAuthoritativeRouteS)
    val currentOnStatsChanged by rememberUpdatedState(onStatsChanged)
    val currentOnStatusChanged by rememberUpdatedState(onStatusChanged)
    val currentOnDowngradeToTier0 by rememberUpdatedState(onDowngradeToTier0)
    val currentOnRetryLight by rememberUpdatedState(onRetryLight)
    val currentOnViewportReady by rememberUpdatedState(onViewportReady)
    val currentOnLoadingStatusChanged by rememberUpdatedState(onLoadingStatusChanged)
    val currentOnRebuilding by rememberUpdatedState(onRebuilding)
    val currentSquadSelfSlot by rememberUpdatedState(squadSelfSlot)
    val currentSquadActive by rememberUpdatedState(squadActive)
    val currentSquadPeers by rememberUpdatedState(squadPeers)
    val currentSquadLocalSegmentId by rememberUpdatedState(squadLocalSegmentId)
    val currentRiderAppearance by rememberUpdatedState(riderAppearance)
    val currentActiveRiderPack by rememberUpdatedState(activeRiderPack)
    val currentGraphics by rememberUpdatedState(graphics)
    val currentResolvedPlan by rememberUpdatedState(resolvedPlan)
    val currentResolvedAutoPreset by rememberUpdatedState(resolvedAutoPreset)
    val currentGatePlan by rememberUpdatedState(gatePlan)
    val currentGateStep by rememberUpdatedState(gateStep)
    val currentOnRuntimeSnapshotChanged by rememberUpdatedState(onRuntimeSnapshotChanged)
    val currentOnRenderSummary by rememberUpdatedState(onRenderSummary)
    val currentThermalState by rememberUpdatedState(thermalState)
    val currentEffectiveFpsCap by rememberUpdatedState(effectiveFpsCap)

    fun nowIsoUtc(): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date())
    }

    fun emitRuntimeSnapshot(
        requestedEngine: String,
        effectiveEngine: String?,
        engineFallbackTriggered: Boolean,
        engineCapabilities: cn.cyclestop.cyclekit.ui.theme.EngineCapabilities,
        targetBufferWidth: Int?,
        targetBufferHeight: Int?,
        actualBufferWidth: Int?,
        actualBufferHeight: Int?,
        reportedFpsCap: Int?,
        measuredFps: Double?,
        p95FrameMs: Int?,
        longFrameCountOver100ms: Int,
        dynamicScaleActive: Boolean,
        reportedReasons: List<String>
    ) {
        val mergedReasons = LinkedHashSet<String>()
        currentResolvedPlan?.restrictionReasons?.forEach { mergedReasons.add(it) }
        reportedReasons.forEach { mergedReasons.add(it) }
        if (currentThermalState.recommendDowngrade) {
            mergedReasons.add("THERMAL_THROTTLE")
        }
        val snap = GraphicsRuntimeSnapshot(
            sessionActive = true,
            snapshotType = GraphicsSnapshotType.LIVE,
            sampledAt = nowIsoUtc(),
            // P1-06: resolvedAutoPreset comes strictly from device hardware capability, never current manual basePreset.
            resolvedAutoPreset = currentResolvedAutoPreset,
            requestedEngine = RenderEnginePreference(requestedEngine),
            effectiveEngine = effectiveEngine,
            engineFallbackTriggered = engineFallbackTriggered,
            engineCapabilities = engineCapabilities,
            targetBufferWidth = targetBufferWidth ?: currentResolvedPlan?.targetBufferWidth,
            targetBufferHeight = targetBufferHeight ?: currentResolvedPlan?.targetBufferHeight,
            actualBufferWidth = actualBufferWidth,
            actualBufferHeight = actualBufferHeight,
            effectiveFpsCap = reportedFpsCap ?: currentEffectiveFpsCap,
            measuredFps = measuredFps?.takeIf { it.isFinite() && it > 0.0 },
            p95FrameMs = p95FrameMs,
            longFrameCountOver100ms = longFrameCountOver100ms,
            restrictionReasons = mergedReasons.toList(),
            dynamicScaleActive = dynamicScaleActive
        )
        latestRuntimeSnapshot = snap
        currentOnRuntimeSnapshotChanged(snap)
    }

    LaunchedEffect(thermalState) {
        onThermalChanged(thermalState)
    }

    // Flush render summary when host requests it (e.g. before leaving cockpit)
    LaunchedEffect(flushSummaryTrigger) {
        if (flushSummaryTrigger > 0 && qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            bridge.postJson(CycleKit3dProtocol.buildFlushRenderSummaryJson())
        }
    }

    // P0-6: Only detach WebMessagePort when the Composable actually leaves composition
    DisposableEffect(Unit) {
        onDispose {
            latestRuntimeSnapshot?.let { last ->
                currentOnRuntimeSnapshotChanged(
                    last.copy(sessionActive = false, snapshotType = GraphicsSnapshotType.LAST_TRIAL)
                )
            }
            bridge.detach()
        }
    }

    DisposableEffect(activity) {
        thermalController.startThermalMonitoring()
        onDispose {
            thermalController.stopThermalMonitoring()
            thermalController.restoreOriginalFrameRate(activity)
        }
    }

    // Unified Window refresh rate + WebView fpsCap synchronization (cold start, thermal downgrade/recovery, plan change, WebView rebuild)
    LaunchedEffect(activity, qualityTier, effectiveFpsCap, thermalState.recommendDowngrade, webViewInstanceGen) {
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            thermalController.applyTargetFrameRate(activity, null, effectiveFpsCap.toFloat())
        } else {
            thermalController.restoreOriginalFrameRate(activity)
        }
    }

    // Push 20Hz latest-wins pose frames (with trailing-frame flush) whenever telemetry advances
    LaunchedEffect(
        rideState.seq,
        rideState.powerW,
        rideState.speedMps,
        rideState.cadenceRpm,
        rideState.gradePct,
        rideState.distanceM,
        rideState.routeSMeters,
        rideState.activeRouteId,
        rideState.turnaroundProgress,
        rideState.lapPhase,
        rideState.elapsedSeconds,
        rideState.elapsedS,
        useAuthoritativeRouteS,
        qualityTier
    ) {
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            bridge.offerPose(rideState.viewportPose(useAuthoritativeRouteS))
        }
    }

    // Push config updates whenever world, tier, graphics plan, weather, rider appearance, or rider pack changes
    LaunchedEffect(worldId, weatherWire, qualityTier, graphics, resolvedPlan, riderAppearance, activeRiderPack, webViewInstanceGen) {
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            lastConsoleGlslError = ""
            bridge.sendQualityConfig(
                worldId = worldId,
                qualityTier = qualityTier,
                cameraMode = currentCameraMode,
                riderAppearance = riderAppearance,
                graphics = graphics,
                resolvedPlan = resolvedPlan,
                appVersion = BuildConfig.VERSION_NAME,
                buildNumber = BuildConfig.VERSION_CODE.toString(),
                coastalSummer = weatherWire.coastalSummer,
                hillSpring = weatherWire.hillSpring,
                lakeSeason = weatherWire.lakeSeason,
                activeRiderPack = activeRiderPack
            )
        }
    }

    // Push live camera mode changes without rebuilding the WebGL canvas
    LaunchedEffect(cameraMode, qualityTier) {
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            bridge.postJson(CycleKit3dProtocol.buildSetCameraMessage(cameraMode))
        }
    }

    // Push pause/resume control messages
    LaunchedEffect(paused, qualityTier) {
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            bridge.postJson(CycleKit3dProtocol.buildControlMessage(if (paused) "pause" else "resume"))
        }
    }

    // Push gatesV1 segment gate plan on initial ready and whenever segment/effort changes
    LaunchedEffect(gatePlan, supportsGatesV1, qualityTier, webViewInstanceGen) {
        val plan = gatePlan
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD && supportsGatesV1 && plan != null) {
            bridge.postJson(plan.toJsonString())
        }
    }

    // Push gatesV1 workout step state (>= 5Hz + step transitions)
    LaunchedEffect(gateStep, supportsGatesV1, qualityTier, webViewInstanceGen) {
        val stepMsg = gateStep
        if (qualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD && supportsGatesV1 && stepMsg != null) {
            bridge.postJson(stepMsg.toJsonString())
        }
    }

    // Push squad peers at 4Hz (250ms) when in a squad room, and clear immediately on exit
    LaunchedEffect(squadActive, qualityTier, webViewInstanceGen) {
        if (qualityTier == CycleKit3dQualityTier.TIER_0_2D_HUD) return@LaunchedEffect
        if (!squadActive) {
            bridge.postJson(CycleKit3dProtocol.buildSquadPeersMessageJson(null, false, emptyList(), null))
            return@LaunchedEffect
        }
        while (isActive) {
            bridge.postJson(
                CycleKit3dProtocol.buildSquadPeersMessageJson(
                    selfSlot = currentSquadSelfSlot,
                    active = currentSquadActive,
                    peers = currentSquadPeers,
                    localSegmentId = currentSquadLocalSegmentId
                )
            )
            delay(250L)
        }
    }

    Box(modifier = modifier.fillMaxSize().background(Color(0xFF0B1320))) {
        if (qualityTier == CycleKit3dQualityTier.TIER_0_2D_HUD) {
            return@Box
        }
        key(webViewInstanceGen, useAuthoritativeRouteS) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    val t0LoadUrlMs = SystemClock.elapsedRealtime()
                    var firstReadyLogged = false
                    var observedRebuildCount = 0
                    var lastLoadingStatus: CycleKit3dLoadingStatus? = null
                    val entryUrl = CycleKit3dProtocol.buildEntryUrl(
                        worldId = currentWorldId,
                        tier = currentQualityTier,
                        cameraMode = currentCameraMode,
                        distanceScenery = !currentAuthoritativeRouteS,
                        riderAppearance = currentRiderAppearance,
                        graphics = currentGraphics,
                        resolvedPlan = currentResolvedPlan,
                        appVersion = BuildConfig.VERSION_NAME,
                        buildNumber = BuildConfig.VERSION_CODE.toString(),
                        coastalSummer = currentWeatherWire.coastalSummer,
                        hillSpring = currentWeatherWire.hillSpring,
                        lakeSeason = currentWeatherWire.lakeSeason
                    )
                    Log.i(
                        "CycleKit3dPerf",
                        "t0_loadUrl url=$entryUrl world=$currentWorldId tier=${currentQualityTier.tierNumber} camera=$currentCameraMode"
                    )
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                        setBackgroundColor(android.graphics.Color.parseColor("#0B1320"))
                        settings.apply {
                            javaScriptEnabled = true
                            domStorageEnabled = false
                            databaseEnabled = false
                            allowFileAccess = false
                            allowContentAccess = false
                            mediaPlaybackRequiresUserGesture = false
                            cacheMode = WebSettings.LOAD_DEFAULT
                        }
                        webChromeClient = object : WebChromeClient() {
                            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                                val diag = CycleKit3dProtocol.extractGlslDiagnosticLine(consoleMessage?.message())
                                if (diag != null) {
                                    lastConsoleGlslError = diag
                                    val updated = lastStats.copy(lastGlslError = diag)
                                    lastStats = updated
                                    currentOnStatsChanged(updated)
                                    currentOnStatusChanged("GLSL 诊断: $diag")
                                }
                                return true
                            }
                        }
                        webViewClient = object : WebViewClient() {
                            override fun shouldInterceptRequest(
                                view: WebView?,
                                request: WebResourceRequest?
                            ): WebResourceResponse {
                                val url = request?.url
                                val assetResponse = if (url != null) {
                                    assetLoader.shouldInterceptRequest(url)
                                } else {
                                    null
                                }
                                return assetResponse ?: WebResourceResponse(
                                    "text/plain",
                                    "UTF-8",
                                    403,
                                    "Forbidden",
                                    mapOf("Cache-Control" to "no-store"),
                                    ByteArrayInputStream(ByteArray(0))
                                )
                            }

                            override fun shouldOverrideUrlLoading(
                                view: WebView?,
                                request: WebResourceRequest?
                            ): Boolean {
                                return true
                            }

                            override fun onPageFinished(view: WebView?, url: String?) {
                                super.onPageFinished(view, url)
                                if (view == null || url == null || !url.startsWith(CycleKit3dProtocol.ASSET_BASE_URL)) {
                                    return
                                }
                                val t1Ms = SystemClock.elapsedRealtime() - t0LoadUrlMs
                                Log.i("CycleKit3dPerf", "t1_pageFinished +${t1Ms}ms url=$url")
                                bridge.attachAndInit(view) { msg ->
                                    when (msg) {
                                        is CycleKit3dInboundMessage.BootReady -> {
                                            if (msg.supportsGatesV1) {
                                                supportsGatesV1 = true
                                                currentGatePlan?.let { bridge.postJson(it.toJsonString()) }
                                            }
                                        }
                                        is CycleKit3dInboundMessage.LoadingStatus -> {
                                            val merged = msg.status.mergedMonotonically(lastLoadingStatus)
                                            lastLoadingStatus = merged
                                            currentOnLoadingStatusChanged(merged)
                                            currentOnStatusChanged(merged.labelZh)
                                        }
                                        is CycleKit3dInboundMessage.Rebuilding -> {
                                            bridge.setViewportReady(false)
                                            lastLoadingStatus = null
                                            currentOnLoadingStatusChanged(null)
                                            currentOnRebuilding()
                                            currentOnStatusChanged("正在重建 3D 骑行场景…")
                                        }
                                        is CycleKit3dInboundMessage.Ready -> {
                                            if (msg.supportsGatesV1) {
                                                supportsGatesV1 = true
                                                currentGatePlan?.let { bridge.postJson(it.toJsonString()) }
                                            }
                                            val expectedTier = currentResolvedPlan?.qualityTier ?: currentQualityTier.tierNumber
                                            val needsConfigSync =
                                                msg.worldId != currentWorldId ||
                                                    msg.tier != expectedTier ||
                                                    (msg.effectiveFpsCap != null && msg.effectiveFpsCap != currentEffectiveFpsCap)
                                            val tReadyMs = SystemClock.elapsedRealtime() - t0LoadUrlMs
                                            Log.i(
                                                "CycleKit3dPerf",
                                                "t3_ready +${tReadyMs}ms startupMs=${msg.startupMs ?: tReadyMs} first=${!firstReadyLogged} world=${msg.worldId} tier=${msg.tier} needsConfigSync=$needsConfigSync rebuildCount=$observedRebuildCount renderer=${msg.renderer} effectiveEngine=${msg.effectiveEngine} fallback=${msg.engineFallbackTriggered} reasons=${msg.restrictionReasons} stages=${msg.stageTimingsMs}"
                                            )
                                            if (!firstReadyLogged) {
                                                firstReadyLogged = true
                                            }
                                            // Re-assert unified window Hz + WebView fpsCap on Ready handshake
                                            thermalController.applyTargetFrameRate(activity, null, currentEffectiveFpsCap.toFloat())
                                            if (needsConfigSync) {
                                                bridge.setViewportReady(false)
                                                bridge.sendQualityConfig(
                                                    worldId = currentWorldId,
                                                    qualityTier = currentQualityTier,
                                                    cameraMode = currentCameraMode,
                                                    riderAppearance = currentRiderAppearance,
                                                    graphics = currentGraphics,
                                                    resolvedPlan = currentResolvedPlan,
                                                    appVersion = BuildConfig.VERSION_NAME,
                                                    buildNumber = BuildConfig.VERSION_CODE.toString(),
                                                    coastalSummer = currentWeatherWire.coastalSummer,
                                                    hillSpring = currentWeatherWire.hillSpring,
                                                    lakeSeason = currentWeatherWire.lakeSeason,
                                                    activeRiderPack = currentActiveRiderPack
                                                )
                                                return@attachAndInit
                                            }
                                            bridge.setViewportReady(true)
                                            val qualityKey = currentGraphics?.preset?.storageValue ?: "tier${msg.tier}"
                                            val warmKey = CycleKit3dLoadingFoundation.buildShaderWarmKey(
                                                appBuild = BuildConfig.VERSION_CODE.toString(),
                                                osVersion = "android_${android.os.Build.VERSION.SDK_INT}",
                                                gpuTier = msg.effectiveEngine ?: msg.renderer,
                                                worldId = msg.worldId,
                                                qualityKey = qualityKey,
                                            )
                                            CycleKit3dLoadingHistoryStore.record(
                                                context = ctx,
                                                warmKey = warmKey,
                                                sceneQualityKey = CycleKit3dLoadingFoundation.buildSceneQualityKey(msg.worldId, qualityKey),
                                                startupMs = (msg.startupMs ?: tReadyMs).toInt(),
                                            )
                                            val updated = lastStats.copy(
                                                worldId = msg.worldId,
                                                tier = msg.tier,
                                                rendererName = msg.renderer,
                                                requestedEngine = msg.requestedEngine,
                                                effectiveEngine = msg.effectiveEngine ?: lastStats.effectiveEngine,
                                                engineFallbackTriggered = msg.engineFallbackTriggered,
                                                engineCapabilities = msg.engineCapabilities,
                                                targetBufferWidth = msg.targetBufferWidth ?: lastStats.targetBufferWidth,
                                                targetBufferHeight = msg.targetBufferHeight ?: lastStats.targetBufferHeight,
                                                actualBufferWidth = msg.actualBufferWidth ?: lastStats.actualBufferWidth,
                                                actualBufferHeight = msg.actualBufferHeight ?: lastStats.actualBufferHeight,
                                                effectiveFpsCap = msg.effectiveFpsCap ?: currentEffectiveFpsCap,
                                                restrictionReasons = msg.restrictionReasons
                                            )
                                            lastStats = updated
                                            currentOnStatsChanged(updated)
                                            emitRuntimeSnapshot(
                                                requestedEngine = msg.requestedEngine,
                                                effectiveEngine = msg.effectiveEngine ?: msg.renderer.takeIf { it.isNotBlank() && it != "unknown" },
                                                engineFallbackTriggered = msg.engineFallbackTriggered,
                                                engineCapabilities = msg.engineCapabilities,
                                                targetBufferWidth = msg.targetBufferWidth,
                                                targetBufferHeight = msg.targetBufferHeight,
                                                actualBufferWidth = msg.actualBufferWidth,
                                                actualBufferHeight = msg.actualBufferHeight,
                                                reportedFpsCap = msg.effectiveFpsCap,
                                                measuredFps = lastStats.fps.takeIf { it > 0.0 },
                                                p95FrameMs = lastStats.p95FrameMs,
                                                longFrameCountOver100ms = lastStats.longFrameCountOver100ms,
                                                dynamicScaleActive = lastStats.dynamicScaleActive,
                                                reportedReasons = msg.restrictionReasons
                                            )
                                            currentOnStatusChanged("3D 就绪 (${msg.renderer}) · ${msg.worldId}")
                                            if (currentPaused) {
                                                bridge.postJson(CycleKit3dProtocol.buildControlMessage("pause"))
                                            }
                                            if (currentSquadActive) {
                                                bridge.postJson(
                                                    CycleKit3dProtocol.buildSquadPeersMessageJson(
                                                        selfSlot = currentSquadSelfSlot,
                                                        active = true,
                                                        peers = currentSquadPeers,
                                                        localSegmentId = currentSquadLocalSegmentId
                                                    )
                                                )
                                            }
                                            // P0-5: Only signal scene-ready once the requested target world is mounted.
                                            if (msg.worldId == currentWorldId) {
                                                currentOnViewportReady()
                                            }
                                        }
                                        is CycleKit3dInboundMessage.Stats -> {
                                            val expectedTier = currentResolvedPlan?.qualityTier ?: currentQualityTier.tierNumber
                                            if (msg.stats.worldId != currentWorldId ||
                                                msg.stats.tier != expectedTier
                                            ) return@attachAndInit
                                            observedRebuildCount = msg.stats.rebuildCount
                                            val effectiveGlsl = msg.stats.lastGlslError.ifBlank { lastConsoleGlslError }
                                            val updated = msg.stats.copy(
                                                rendererName = lastStats.rendererName,
                                                lastGlslError = effectiveGlsl,
                                                effectiveEngine = msg.stats.effectiveEngine ?: lastStats.effectiveEngine
                                            )
                                            lastStats = updated
                                            currentOnStatsChanged(updated)
                                            emitRuntimeSnapshot(
                                                requestedEngine = updated.requestedEngine,
                                                effectiveEngine = updated.effectiveEngine ?: updated.rendererName.takeIf { it.isNotBlank() && it != "unknown" },
                                                engineFallbackTriggered = updated.engineFallbackTriggered,
                                                engineCapabilities = updated.engineCapabilities,
                                                targetBufferWidth = updated.targetBufferWidth,
                                                targetBufferHeight = updated.targetBufferHeight,
                                                actualBufferWidth = updated.actualBufferWidth,
                                                actualBufferHeight = updated.actualBufferHeight,
                                                reportedFpsCap = updated.effectiveFpsCap,
                                                measuredFps = updated.fps,
                                                p95FrameMs = updated.p95FrameMs,
                                                longFrameCountOver100ms = updated.longFrameCountOver100ms,
                                                dynamicScaleActive = updated.dynamicScaleActive,
                                                reportedReasons = updated.restrictionReasons
                                            )
                                        }
                                        is CycleKit3dInboundMessage.RenderSummary -> {
                                            currentOnRenderSummary(msg.summaryJson)
                                        }
                                        is CycleKit3dInboundMessage.ContextLost -> {
                                            currentOnStatusChanged("WebGL 上下文丢失，整实例重建中 (#${msg.rebuildAttempt})...")
                                        }
                                        is CycleKit3dInboundMessage.ContextRebuilt -> {
                                            observedRebuildCount = msg.rebuildCount
                                            Log.i(
                                                "CycleKit3dPerf",
                                                "context_rebuilt rebuildCount=${msg.rebuildCount} elapsedMs=${msg.elapsedMs}"
                                            )
                                            currentOnStatusChanged(
                                                "WebGL 上下文已换新 canvas 重建 (#${msg.rebuildCount}, ${msg.elapsedMs}ms)"
                                            )
                                        }
                                        is CycleKit3dInboundMessage.Error -> {
                                            Log.w(
                                                "CycleKit3dPerf",
                                                "viewport_error code=${msg.code} world=${msg.worldId} tier=${msg.tier} msg=${msg.message}"
                                            )
                                            if (!msg.isCurrent(currentWorldId, currentQualityTier)) return@attachAndInit
                                            if (msg.code == "GLSL_ERROR" && msg.message.isNotBlank()) {
                                                lastConsoleGlslError = msg.message
                                                val updated = lastStats.copy(lastGlslError = msg.message)
                                                lastStats = updated
                                                currentOnStatsChanged(updated)
                                            }
                                            currentOnStatusChanged("3D 告警 [${msg.code}]: ${msg.message}")
                                            when (msg.recovery(currentWorldId, currentQualityTier)) {
                                                CycleKit3dQualityTier.TIER_1_LIGHT -> {
                                                    currentOnRetryLight()
                                                    currentOnStatusChanged("3D 加载失败，正在尝试轻量画质…")
                                                }
                                                CycleKit3dQualityTier.TIER_0_2D_HUD ->
                                                    currentOnDowngradeToTier0("3D 暂不可用，已保留骑行仪表")
                                                else -> Unit
                                            }
                                        }
                                    }
                                }
                                // 首次 Compose 可能早于端口握手。用最新状态预热实际发车点，
                                // 避免等首帧后才从默认桩号跳往地标密集区。进程重建同样适用。
                                if (currentQualityTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
                                    bridge.sendQualityConfig(
                                        worldId = currentWorldId,
                                        qualityTier = currentQualityTier,
                                        cameraMode = currentCameraMode,
                                        riderAppearance = currentRiderAppearance,
                                        graphics = currentGraphics,
                                        resolvedPlan = currentResolvedPlan,
                                        appVersion = BuildConfig.VERSION_NAME,
                                        buildNumber = BuildConfig.VERSION_CODE.toString(),
                                        coastalSummer = currentWeatherWire.coastalSummer,
                                        hillSpring = currentWeatherWire.hillSpring,
                                        lakeSeason = currentWeatherWire.lakeSeason,
                                        activeRiderPack = currentActiveRiderPack
                                    )
                                    bridge.offerPose(currentRideState.viewportPose(currentAuthoritativeRouteS))
                                }
                                val t2Ms = SystemClock.elapsedRealtime() - t0LoadUrlMs
                                Log.i(
                                    "CycleKit3dPerf",
                                    "t2_portAttached +${t2Ms}ms world=$currentWorldId tier=${currentResolvedPlan?.qualityTier ?: currentQualityTier.tierNumber} basePreset=${(currentResolvedPlan?.basePreset ?: currentGraphics?.basePreset)?.storageValue} deviceMaxPixels=${currentResolvedPlan?.maxPixels} lakeSeason=${currentWeatherWire.lakeSeason} hillSpring=${currentWeatherWire.hillSpring} coastalSummer=${currentWeatherWire.coastalSummer}"
                                )
                            }

                            override fun onRenderProcessGone(
                                view: WebView?,
                                detail: RenderProcessGoneDetail?
                            ): Boolean {
                                bridge.detach()
                                val crashed = detail?.didCrash() ?: true
                                val now = System.currentTimeMillis()
                                recentCrashTimestamps.add(now)
                                recentCrashTimestamps.removeAll { now - it > 5 * 60 * 1000L }

                                runCatching {
                                    (view?.parent as? ViewGroup)?.removeView(view)
                                    view?.destroy()
                                }

                                if (recentCrashTimestamps.size >= 2) {
                                    val reason =
                                        "5 分钟内渲染进程异常 ≥2 次 (didCrash=$crashed)，已自动降级 Tier 0 原生 2D HUD（:ride 进程 PID ${currentRideState.rideProcessPid} 零中断）"
                                    currentOnStatusChanged(reason)
                                    currentOnDowngradeToTier0(reason)
                                } else {
                                    currentOnStatusChanged(
                                        "捕获 onRenderProcessGone(didCrash=$crashed)，已销毁并重建 3D WebView（:ride PID ${currentRideState.rideProcessPid} 零中断）"
                                    )
                                    webViewInstanceGen++
                                }
                                return true
                            }
                        }
                        loadUrl(entryUrl)
                    }
                },
                onRelease = { webView ->
                    bridge.detach()
                    runCatching {
                        webView.stopLoading()
                        webView.destroy()
                    }
                }
            )
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CycleKit3dViewportScreen(
    rideState: RideUiSnapshot,
    thermalController: DisplayRefreshAndThermalController,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val thermalState by thermalController.snapshot.collectAsState()

    var selectedWorldId by remember { mutableStateOf(CycleKit3dProtocol.DEFAULT_WORLD_ID) }
    var selectedTier by remember { mutableStateOf(CycleKit3dQualityTier.TIER_3_HIGH) }
    var webViewInstanceGen by remember { mutableIntStateOf(0) }
    var renderProcessCrashCount by remember { mutableIntStateOf(0) }
    val recentCrashTimestamps = remember { mutableStateListOf<Long>() }
    var statusBanner by remember { mutableStateOf("等待 WebMessagePort 握手...") }
    var viewportStats by remember { mutableStateOf(CycleKit3dStats()) }
    var availableWorlds by remember {
        mutableStateOf(CycleKit3dProtocol.CANONICAL_WORLDS.map { it.worldId })
    }

    val bridge = remember { CycleKit3dPortBridge() }
    val assetLoader = remember(context) { CycleKit3dAssetLoaderFactory.create(context) }
    val currentRideState by rememberUpdatedState(rideState)

    // P0-6: Only detach WebMessagePort when the Composable actually leaves composition
    DisposableEffect(Unit) {
        onDispose {
            bridge.detach()
        }
    }

    // Request target window preferredRefreshRate hint & start thermal monitoring while 3D viewport is active;
    // restore original preferredRefreshRate when leaving 3D viewport (P2-5).
    DisposableEffect(activity) {
        thermalController.startThermalMonitoring()
        onDispose {
            thermalController.stopThermalMonitoring()
            thermalController.restoreOriginalFrameRate(activity)
        }
    }

    LaunchedEffect(activity, selectedTier) {
        if (selectedTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            thermalController.applyTargetFrameRate(activity, null, selectedTier.fpsCap.toFloat())
        } else {
            thermalController.restoreOriginalFrameRate(activity)
        }
    }

    // Push 20Hz latest-wins pose frames (with trailing-frame flush) whenever telemetry advances
    LaunchedEffect(
        rideState.seq,
        rideState.powerW,
        rideState.speedMps,
        rideState.distanceM,
        rideState.routeSMeters,
        rideState.activeRouteId,
        rideState.turnaroundProgress,
        rideState.lapPhase,
        selectedTier
    ) {
        if (selectedTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            val effectiveElapsed = if (rideState.elapsedSeconds > 0.0) rideState.elapsedSeconds else rideState.elapsedS
            bridge.offerPose(
                CycleKit3dPoseFrame(
                    seq = rideState.seq,
                    speedMps = rideState.speedMps,
                    powerW = rideState.powerW,
                    cadenceRpm = rideState.cadenceRpm,
                    gradePct = rideState.gradePct,
                    distanceM = rideState.distanceM,
                    elapsedS = effectiveElapsed,
                    tsMs = System.currentTimeMillis(),
                    segmentId = rideState.activeRouteId,
                    turnaroundProgress = if (rideState.lapPhase == "turnaround") rideState.turnaroundProgress ?: 0.0 else null,
                    routeSMeters = rideState.routeSMeters.takeIf { it > 0.0 }
                )
            )
        }
    }

    // Push config updates whenever world or tier changes (keeps WebMessagePort alive)
    LaunchedEffect(selectedWorldId, selectedTier, webViewInstanceGen) {
        if (selectedTier != CycleKit3dQualityTier.TIER_0_2D_HUD) {
            bridge.sendQualityConfig(selectedWorldId, selectedTier)
        }
    }

    Box(modifier = modifier.fillMaxSize().background(Color(0xFF0B1320))) {
        if (selectedTier == CycleKit3dQualityTier.TIER_0_2D_HUD) {
            // Tier 0 native 2D minimal HUD fallback (zero 3D WebView memory)
            NativeTier0FallbackHud(
                rideState = rideState,
                reason = statusBanner,
                onRestore3d = {
                    recentCrashTimestamps.clear()
                    selectedTier = CycleKit3dQualityTier.TIER_2_STANDARD
                    webViewInstanceGen++
                }
            )
        } else {
            // Recreated cleanly on every render process crash (keyed by webViewInstanceGen)
            key(webViewInstanceGen) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                            setBackgroundColor(android.graphics.Color.parseColor("#0B1320"))
                            settings.apply {
                                javaScriptEnabled = true
                                domStorageEnabled = false
                                databaseEnabled = false
                                allowFileAccess = false
                                allowContentAccess = false
                                mediaPlaybackRequiresUserGesture = false
                                cacheMode = WebSettings.LOAD_DEFAULT
                            }
                            webChromeClient = object : WebChromeClient() {
                                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                                    val diag = CycleKit3dProtocol.extractGlslDiagnosticLine(consoleMessage?.message())
                                    if (diag != null) {
                                        viewportStats = viewportStats.copy(lastGlslError = diag)
                                        statusBanner = "GLSL 诊断: $diag"
                                    }
                                    return true
                                }
                            }
                            webViewClient = object : WebViewClient() {
                                override fun shouldInterceptRequest(
                                    view: WebView?,
                                    request: WebResourceRequest?
                                ): WebResourceResponse {
                                    val url = request?.url
                                    val assetResponse = if (url != null) {
                                        assetLoader.shouldInterceptRequest(url)
                                    } else {
                                        null
                                    }
                                    // P2-3: Strict zero-network sandbox — reject any non-bundled URL with 403
                                    return assetResponse ?: WebResourceResponse(
                                        "text/plain",
                                        "UTF-8",
                                        403,
                                        "Forbidden",
                                        mapOf("Cache-Control" to "no-store"),
                                        ByteArrayInputStream(ByteArray(0))
                                    )
                                }

                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    request: WebResourceRequest?
                                ): Boolean {
                                    // P2-3: Block all external/top-level navigations away from bundled 3D assets
                                    return true
                                }

                                override fun onPageFinished(view: WebView?, url: String?) {
                                    super.onPageFinished(view, url)
                                    if (view == null || url == null || !url.startsWith(CycleKit3dProtocol.ASSET_BASE_URL)) {
                                        return
                                    }
                                    bridge.attachAndInit(view) { msg ->
                                        when (msg) {
                                            is CycleKit3dInboundMessage.BootReady -> Unit
                                            is CycleKit3dInboundMessage.LoadingStatus -> {
                                                statusBanner = msg.status.labelZh
                                            }
                                            is CycleKit3dInboundMessage.Rebuilding -> {
                                                bridge.setViewportReady(false)
                                                statusBanner = "正在重建 3D 骑行场景…"
                                            }
                                            is CycleKit3dInboundMessage.Ready -> {
                                                bridge.setViewportReady(true)
                                                statusBanner = "3D 就绪 (${msg.renderer}) · ${msg.worldId}"
                                                if (msg.availableWorlds.isNotEmpty()) {
                                                    availableWorlds = msg.availableWorlds
                                                }
                                                if (msg.worldId != selectedWorldId || msg.tier != selectedTier.tierNumber) {
                                                    bridge.postJson(
                                                        CycleKit3dConfigMessage(selectedWorldId, selectedTier).toJsonString()
                                                    )
                                                }
                                            }
                                            is CycleKit3dInboundMessage.Stats -> {
                                                val effectiveGlsl = msg.stats.lastGlslError.ifBlank {
                                                    viewportStats.lastGlslError
                                                }
                                                viewportStats = msg.stats.copy(
                                                    rendererName = viewportStats.rendererName,
                                                    lastGlslError = effectiveGlsl
                                                )
                                            }
                                            is CycleKit3dInboundMessage.RenderSummary -> Unit
                                            is CycleKit3dInboundMessage.ContextLost -> {
                                                statusBanner = "WebGL 上下文丢失，整实例重建中 (#${msg.rebuildAttempt})..."
                                            }
                                            is CycleKit3dInboundMessage.ContextRebuilt -> {
                                                statusBanner =
                                                    "WebGL 上下文已换新 canvas 重建 (#${msg.rebuildCount}, ${msg.elapsedMs}ms)"
                                            }
                                            is CycleKit3dInboundMessage.Error -> {
                                                if (msg.code == "GLSL_ERROR" && msg.message.isNotBlank()) {
                                                    viewportStats = viewportStats.copy(lastGlslError = msg.message)
                                                }
                                                statusBanner = "3D 告警 [${msg.code}]: ${msg.message}"
                                                if (msg.code == "CONTEXT_LOST_LIMIT") {
                                                    selectedTier = CycleKit3dQualityTier.TIER_0_2D_HUD
                                                }
                                            }
                                        }
                                    }
                                }

                                override fun onRenderProcessGone(
                                    view: WebView?,
                                    detail: RenderProcessGoneDetail?
                                ): Boolean {
                                    // CRITICAL: Return true to prevent UI process termination;
                                    // :ride process remains 100% untouched!
                                    bridge.detach()
                                    val crashed = detail?.didCrash() ?: true
                                    renderProcessCrashCount++
                                    val now = System.currentTimeMillis()
                                    recentCrashTimestamps.add(now)
                                    recentCrashTimestamps.removeAll { now - it > 5 * 60 * 1000L }

                                    // Destroy dead WebView cleanly before recreating
                                    runCatching {
                                        (view?.parent as? ViewGroup)?.removeView(view)
                                        view?.destroy()
                                    }

                                    if (recentCrashTimestamps.size >= 2) {
                                        statusBanner =
                                            "5 分钟内渲染进程异常 ≥2 次 (didCrash=$crashed)，已自动降级 Tier 0 原生 2D HUD（:ride 进程 PID ${currentRideState.rideProcessPid} 零中断）"
                                        selectedTier = CycleKit3dQualityTier.TIER_0_2D_HUD
                                    } else {
                                        statusBanner =
                                            "捕获 onRenderProcessGone(didCrash=$crashed)，已销毁并重建 3D WebView（:ride PID ${currentRideState.rideProcessPid} 零中断）"
                                        webViewInstanceGen++
                                    }
                                    return true
                                }
                            }
                            loadUrl(CycleKit3dProtocol.buildEntryUrl(selectedWorldId, selectedTier))
                        }
                    },
                    onRelease = { webView ->
                        bridge.detach()
                        runCatching {
                            webView.stopLoading()
                            webView.destroy()
                        }
                    }
                )
            }
        }

        // Transparent Compose HUD Overlay:
        // Compact for 960x640dp 3:2 landscape (unobstructed central rider viewport) while
        // horizontally scrollable for portrait/split-screen fallback; middle passes gestures through.
        Column(
            modifier = Modifier
                .align(Alignment.TopStart)
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Surface(
                color = Color(0xB80B1320),
                shape = RoundedCornerShape(12.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    HudMetric("功率", "${rideState.powerW} W", Color(0xFF38BDF8))
                    HudMetric("目标", "${rideState.targetWatts} W", Color(0xFFF59E0B))
                    HudMetric(
                        "心率",
                        if (rideState.heartRateBpm > 0) "${rideState.heartRateBpm} bpm" else "--",
                        Color(0xFFFB7185)
                    )
                    HudMetric(
                        "训练负荷",
                        String.format(Locale.US, "%.1f", rideState.loadPoints),
                        Color(0xFFA78BFA)
                    )
                    HudMetric(
                        "FPS / DC",
                        "${viewportStats.fps.toInt()} / ${viewportStats.drawCalls}",
                        Color(0xFF34D399)
                    )
                    HudMetric(
                        "Tick p99",
                        "${rideState.tickP99Us} us",
                        Color(0xFFE2E8F0)
                    )
                    HudMetric(
                        "温控 / :ride PID",
                        "${thermalState.thermalStatusLabel} (${
                            if (thermalState.thermalHeadroom.isNaN()) "N/A"
                            else String.format(Locale.US, "%.2f", thermalState.thermalHeadroom)
                        }) · ${rideState.rideProcessPid}",
                        if (thermalState.recommendDowngrade) Color(0xFFEF4444) else Color(0xFF94A3B8)
                    )
                }
            }

            Surface(
                color = Color(0x990F172A),
                shape = RoundedCornerShape(8.dp)
            ) {
                val glslDetail = if (viewportStats.lastGlslError.isNotBlank()) {
                    " | ${viewportStats.lastGlslError}"
                } else {
                    ""
                }
                Text(
                    text = "$statusBanner | 重建:${viewportStats.rebuildCount} | 渲染崩溃恢复:$renderProcessCrashCount | GLSL错:${viewportStats.glslErrors}$glslDetail",
                    color = if (viewportStats.glslErrors > 0 || viewportStats.lastGlslError.isNotBlank()) {
                        Color(0xFFFCA5A5)
                    } else {
                        Color(0xFFCBD5E1)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp)
                )
            }
        }

        // Bottom dock: World switcher (Featured / Coastal high / Lake Lake / remaining 8 smoke worlds),
        // Tier selector, and Fault Injection controls (all >= 48dp touch targets for wet hands).
        Surface(
            color = Color(0xCC0B1320),
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 6.dp)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                // World selection row
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    val worldPresets = remember(availableWorlds) {
                        val merged = LinkedHashMap<String, CycleKit3dWorldPreset>()
                        for (preset in CycleKit3dProtocol.CANONICAL_WORLDS) {
                            merged[preset.worldId] = preset
                        }
                        for (id in availableWorlds) {
                            if (id !in merged) {
                                merged[id] = CycleKit3dWorldPreset(id, id, "smoke")
                            }
                        }
                        merged.values.toList()
                    }
                    for (preset in worldPresets) {
                        FilterChip(
                            selected = selectedWorldId == preset.worldId,
                            onClick = {
                                selectedWorldId = preset.worldId
                                if (selectedTier == CycleKit3dQualityTier.TIER_0_2D_HUD) {
                                    selectedTier = CycleKit3dQualityTier.TIER_3_HIGH
                                }
                                statusBanner = "切换场景 -> ${preset.label} (${preset.worldId})"
                            },
                            label = { Text(preset.label) },
                            modifier = Modifier.heightIn(min = 48.dp)
                        )
                    }
                }

                // Tier & Fault Injection row
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    for (tier in CycleKit3dQualityTier.entries) {
                        FilterChip(
                            selected = selectedTier == tier,
                            onClick = {
                                selectedTier = tier
                                statusBanner = "画质切换 -> ${tier.label}"
                            },
                            label = { Text("T${tier.tierNumber}") },
                            modifier = Modifier.heightIn(min = 48.dp)
                        )
                    }

                    if (BuildConfig.DEBUG) {
                        Spacer(modifier = Modifier.width(8.dp))

                        OutlinedButton(
                            onClick = {
                                statusBanner = "注入 WebGL simulateContextLoss..."
                                bridge.postJson(CycleKit3dProtocol.buildControlMessage("simulateContextLoss"))
                            },
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) {
                            Text("故障注入: simulateContextLoss")
                        }

                        Button(
                            onClick = {
                                statusBanner = "注入 chrome://crash 强杀渲染进程..."
                                bridge.triggerChromeCrash()
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) {
                            Text("故障注入: chrome://crash")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HudMetric(label: String, value: String, valueColor: Color) {
    Column(horizontalAlignment = Alignment.Start) {
        Text(text = label, color = Color(0xFF94A3B8), style = MaterialTheme.typography.labelSmall)
        Text(
            text = value,
            color = valueColor,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold
        )
    }
}

@Composable
private fun NativeTier0FallbackHud(
    rideState: RideUiSnapshot,
    reason: String,
    onRestore3d: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Tier 0 · 原生 2D 极简码表（3D 已安全卸载）",
            color = Color(0xFF38BDF8),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold
        )
        Spacer(modifier = Modifier.height(12.dp))
        Text(text = reason, color = Color(0xFFCBD5E1))
        Spacer(modifier = Modifier.height(20.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(28.dp)) {
            HudMetric("功率", "${rideState.powerW} W", Color(0xFF38BDF8))
            HudMetric("目标", "${rideState.targetWatts} W", Color(0xFFF59E0B))
            HudMetric("心率", "${rideState.heartRateBpm} bpm", Color(0xFFFB7185))
            HudMetric("训练负荷", String.format(Locale.US, "%.1f", rideState.loadPoints), Color(0xFFA78BFA))
        }
        Spacer(modifier = Modifier.height(20.dp))
        Button(
            onClick = onRestore3d,
            modifier = Modifier.heightIn(min = 48.dp)
        ) {
            Text("恢复 3D 视口 (Tier 2)")
        }
    }
}
