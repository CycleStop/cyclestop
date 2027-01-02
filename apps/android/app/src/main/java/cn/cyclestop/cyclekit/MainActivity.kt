package cn.cyclestop.cyclekit

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.layout.layout
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.auth.AthleteProfileResolver
import cn.cyclestop.cyclekit.auth.BrowserAuthLauncher
import cn.cyclestop.cyclekit.auth.EffectiveFtpSource
import cn.cyclestop.cyclekit.auth.EmbeddedBridgeActionHandler
import cn.cyclestop.cyclekit.auth.EmbeddedFetchAllowlist
import cn.cyclestop.cyclekit.auth.EmbeddedPlatformWebViewController
import cn.cyclestop.cyclekit.auth.LocalRideActionBridgeOutcome
import cn.cyclestop.cyclekit.auth.MobileAccountController
import cn.cyclestop.cyclekit.auth.MobileOAuthClient
import cn.cyclestop.cyclekit.auth.NativeFetchProxyBridge
import cn.cyclestop.cyclekit.auth.PlatformOriginResolver
import cn.cyclestop.cyclekit.auth.TokenRedactor
import cn.cyclestop.cyclekit.catalog.CatalogRoute
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.ExplicitFitUploadQueue
import cn.cyclestop.cyclekit.catalog.FitUploadStatus
import cn.cyclestop.cyclekit.catalog.LocalRideDeletionCoordinator
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.OfficialCatalogSyncClient
import cn.cyclestop.cyclekit.catalog.OfficialCatalogSyncStatus
import cn.cyclestop.cyclekit.catalog.OfflineCatalogRepository
import cn.cyclestop.cyclekit.catalog.PendingWalRecord
import cn.cyclestop.cyclekit.catalog.PlannedScheduleItem
import cn.cyclestop.cyclekit.catalog.SceneGroup
import cn.cyclestop.cyclekit.catalog.TodayStatusAndScheduleClient
import cn.cyclestop.cyclekit.ble.RigSimContract
import cn.cyclestop.cyclekit.cloud.AndroidCloudConfigResolver
import cn.cyclestop.cyclekit.cloud.AndroidCloudMode
import cn.cyclestop.cyclekit.cloud.AndroidRuntimeAdapter
import cn.cyclestop.cyclekit.cloud.ObservableOfflineNetworkGuard
import cn.cyclestop.cyclekit.cloud.ResolvedAndroidCloudConfig
import cn.cyclestop.cyclekit.packs.AndroidPackBinaryAssetSource
import cn.cyclestop.cyclekit.packs.OpenPackHostManager
import cn.cyclestop.cyclekit.packs.PackLoader
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.PackType
import cn.cyclestop.cyclekit.ride.RideServiceConnection
import cn.cyclestop.cyclekit.ride.RideStartOrchestrator
import cn.cyclestop.cyclekit.squad.ALPINE_LAKESIDE_ROUTE_IDENTITY
import cn.cyclestop.cyclekit.squad.SquadConnectionState
import cn.cyclestop.cyclekit.squad.SquadErrorCode
import cn.cyclestop.cyclekit.squad.SquadProtocolError
import cn.cyclestop.cyclekit.squad.SquadRideKind
import cn.cyclestop.cyclekit.squad.SquadRoomPhase
import cn.cyclestop.cyclekit.squad.SquadService
import cn.cyclestop.cyclekit.squad.formatSquadErrorMessage
import cn.cyclestop.cyclekit.squad.resolveRouteIdentity
import cn.cyclestop.cyclekit.ui.ActiveRideConfig
import cn.cyclestop.cyclekit.ui.CoursesScreen
import cn.cyclestop.cyclekit.ui.DebugLabScreen
import cn.cyclestop.cyclekit.ui.DeviceMetricsCollector
import cn.cyclestop.cyclekit.ui.EmbeddedPlatformScreen
import cn.cyclestop.cyclekit.ui.EmbeddedPlatformTab
import cn.cyclestop.cyclekit.ui.EmbeddedPlatformUrls
import cn.cyclestop.cyclekit.ui.CompanionSceneQuickSheet
import cn.cyclestop.cyclekit.ui.HistoryModalDialog
import cn.cyclestop.cyclekit.ui.HomeQuickSheetKind
import cn.cyclestop.cyclekit.ui.SceneRoamScreen
import cn.cyclestop.cyclekit.ui.SceneRoamSessionConfig
import cn.cyclestop.cyclekit.ui.theme.GraphicsPreset
import cn.cyclestop.cyclekit.ui.theme.RenderEnginePreference
import cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog
import cn.cyclestop.cyclekit.ui.HomeScreen
import cn.cyclestop.cyclekit.ui.TodayHomeModel
import cn.cyclestop.cyclekit.ui.LaunchTarget
import cn.cyclestop.cyclekit.ui.PendingLaunchRequest
import cn.cyclestop.cyclekit.ui.RideAgainBottomSheet
import cn.cyclestop.cyclekit.ui.RideCockpitScreen
import cn.cyclestop.cyclekit.ui.RideLaunchKind
import cn.cyclestop.cyclekit.ui.RideResultScreen
import cn.cyclestop.cyclekit.ui.RideResultSummary
import cn.cyclestop.cyclekit.ui.RideViewportMode
import cn.cyclestop.cyclekit.ui.SegmentExploreBottomSheet
import cn.cyclestop.cyclekit.ui.SegmentsScreen
import cn.cyclestop.cyclekit.ui.buildActivityModeCommand
import cn.cyclestop.cyclekit.ui.buildLightweightRideLaunchConfigJson
import cn.cyclestop.cyclekit.ui.buildSegmentEnterCommand
import cn.cyclestop.cyclekit.ui.components.AccountNicknameDialog
import cn.cyclestop.cyclekit.ui.components.FeedbackSheet
import cn.cyclestop.cyclekit.ui.components.LaunchModalDialog
import cn.cyclestop.cyclekit.ui.components.MedalsWallSheet
import cn.cyclestop.cyclekit.ui.components.OpenPacksAboutDialog
import cn.cyclestop.cyclekit.ui.components.RiderGarageSheet
import cn.cyclestop.cyclekit.ui.plaza.CoursePlazaModel
import cn.cyclestop.cyclekit.ui.plaza.PlazaCatalogSnapshot
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.components.SettingsModalDialog
import cn.cyclestop.cyclekit.ui.components.SquadJoinOnlyTarget
import cn.cyclestop.cyclekit.ui.components.SupportFeedbackClient
import cn.cyclestop.cyclekit.ui.isDebugLabAvailable
import cn.cyclestop.cyclekit.ui.parseRideResultSummary
import cn.cyclestop.cyclekit.ui.resolveHrDotState
import cn.cyclestop.cyclekit.ui.resolveTrainerDotState
import cn.cyclestop.cyclekit.ui.shell.AvatarAccountSheet
import cn.cyclestop.cyclekit.ui.shell.ChannelSwitchResolution
import cn.cyclestop.cyclekit.ui.shell.LocalPhysicalDisplayCutout
import cn.cyclestop.cyclekit.ui.shell.OverlayStackState
import cn.cyclestop.cyclekit.ui.shell.PhysicalDisplayCutoutInfo
import cn.cyclestop.cyclekit.ui.shell.CycleKitChannel
import cn.cyclestop.cyclekit.ui.shell.CycleKitRailShell
import cn.cyclestop.cyclekit.ui.shell.RadialD1State
import cn.cyclestop.cyclekit.ui.shell.ShellOverlayId
import cn.cyclestop.cyclekit.ui.shell.TopPullDownSheet
import cn.cyclestop.cyclekit.ui.shell.TopRightLightPills
import cn.cyclestop.cyclekit.ui.shell.TopSheetTab
import cn.cyclestop.cyclekit.ui.theme.CycleStopFontProvider
import cn.cyclestop.cyclekit.ui.theme.CycleStopTheme
import cn.cyclestop.cyclekit.ui.theme.DefaultRideViewport
import android.app.ActivityManager
import cn.cyclestop.cyclekit.ui.theme.GraphicsSettingsResolver
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore
import cn.cyclestop.cyclekit.ui.theme.Preferred3dQuality
import cn.cyclestop.cyclekit.viewport.DisplayRefreshAndThermalController
import cn.cyclestop.cyclekit.viewport.CycleKit3dProtocol
import cn.cyclestop.cyclekit.viewport.CycleKit3dQualityTier
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

class MainActivity : ComponentActivity() {

    private lateinit var rideConnection: RideServiceConnection
    private lateinit var thermalController: DisplayRefreshAndThermalController
    private lateinit var openPackHostManager: OpenPackHostManager
    @Volatile private lateinit var resolvedCloudConfig: ResolvedAndroidCloudConfig
    private lateinit var offlineNetworkGuard: ObservableOfflineNetworkGuard
    private lateinit var catalogRepository: OfflineCatalogRepository
    private lateinit var accountController: MobileAccountController
    private lateinit var officialCatalogSyncClient: OfficialCatalogSyncClient
    private lateinit var todayStatusClient: TodayStatusAndScheduleClient
    private lateinit var feedbackClient: SupportFeedbackClient
    private lateinit var uploadQueue: ExplicitFitUploadQueue
    private lateinit var localRideDeletionCoordinator: LocalRideDeletionCoordinator
    private lateinit var preferencesStore: CycleKitPreferencesStore
    private lateinit var squadService: SquadService
    private lateinit var embeddedBridge: NativeFetchProxyBridge
    private val localRideDeleteScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val embeddedWebControllerState = mutableStateOf<EmbeddedPlatformWebViewController?>(null)
    private val embeddedWebController: EmbeddedPlatformWebViewController
        get() = embeddedWebControllerState.value
            ?: error("embeddedWebController accessed before initialization")

    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    @Volatile
    private var currentActiveRideConfigRef: ActiveRideConfig? = null

    @Volatile
    private var lastAthleteRefreshAtMs: Long = 0L

    @Volatile
    private var latestShellContextJson: String? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private val pendingOAuthUriState = mutableStateOf<Uri?>(null)
    private val isOnlineState = mutableStateOf(true)
    private val localRecordsState = mutableStateOf<List<LocalRideRecord>>(emptyList())
    private val pendingWalsState = mutableStateOf<List<PendingWalRecord>>(emptyList())

    private val embeddedIsLoadingState = mutableStateOf(false)
    private val embeddedErrorSummaryState = mutableStateOf<String?>(null)
    private val embeddedWebGenerationState = mutableIntStateOf(0)
    private val embeddedDocumentOriginState = mutableStateOf("")
    private val bridgeLaunchWorkoutPayloadState = mutableStateOf<JSONObject?>(null)
    private val bridgeReviewActivityIdState = mutableStateOf<String?>(null)
    private val bridgeRefreshCatalogTickState = mutableIntStateOf(0)
    private val bridgeProfileRefreshTickState = mutableIntStateOf(0)
    private val bridgeWellnessRefreshTickState = mutableIntStateOf(0)
    private val bridgeLogoutRequestTickState = mutableIntStateOf(0)
    private val bridgeOpenTopSheetTabState = mutableStateOf<String?>(null)
    private val bridgeOverlayStateUpdateState = mutableStateOf<Pair<String, Boolean>?>(null)
    private val bridgeNavigateChannelState = mutableStateOf<Triple<String, String?, Map<String, String>>?>(null)
    private val bridgeLocalRideActionState = mutableStateOf<Pair<String, String>?>(null)
    private val activityResumeTickState = mutableIntStateOf(0)

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        rideConnection.refreshDiagnostics()
    }

    private fun enableCommunity() {
        check(BuildConfig.IS_DEMO_PACK_MODE)
        resolvedCloudConfig = resolvedCloudConfig.copy(
            cloudMode = AndroidCloudMode.CUSTOM,
            capabilities = resolvedCloudConfig.capabilities.copy(oauthLogin = true,
                plannedWorkoutsSync = true, fitUpload = true))
    }

    private fun disableCommunity() {
        resolvedCloudConfig = AndroidCloudConfigResolver.resolve("demo",
            cloudModeOverride = "offline", adapterOverride = BuildConfig.RUNTIME_ADAPTER)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        rideConnection = RideServiceConnection(applicationContext)
        thermalController = DisplayRefreshAndThermalController(applicationContext)
        resolvedCloudConfig = AndroidCloudConfigResolver.resolve(
            packMode = BuildConfig.PACK_MODE,
            cloudModeOverride = BuildConfig.CLOUD_MODE,
            adapterOverride = BuildConfig.RUNTIME_ADAPTER,
            allowLoopback = BuildConfig.DEBUG,
        )
        offlineNetworkGuard = ObservableOfflineNetworkGuard { resolvedCloudConfig.cloudMode }
        val guardedHttpClient = offlineNetworkGuard.wrapHttpClient().newBuilder().apply {
            if (BuildConfig.IS_DEMO_PACK_MODE) addInterceptor(cn.cyclestop.cyclekit.auth.CommunityTransport())
        }.build()
        preferencesStore = CycleKitPreferencesStore.create(applicationContext)
        val cyclekitDataDir = java.io.File(applicationContext.filesDir, OfflineCatalogRepository.CYCLEKIT_DATA_DIR_NAME)
        openPackHostManager = OpenPackHostManager(
            loader = PackLoader(
                bundledOpenPacks = AndroidPackBinaryAssetSource(applicationContext.assets),
                localPacksRootDir = java.io.File(cyclekitDataDir, PackLoader.LOCAL_PACKS_SUBDIR),
                demoMode = BuildConfig.IS_DEMO_PACK_MODE,
            ),
            selectionStore = preferencesStore,
            isDemoMode = BuildConfig.IS_DEMO_PACK_MODE,
        )
        // NOTE: Never run PackLoader local filesystem I/O or SHA-256 hashing on the main thread in onCreate();
        // initial reload executes asynchronously on Dispatchers.IO inside refreshLocalCatalogAndHistory().
        catalogRepository = OfflineCatalogRepository.create(
            context = applicationContext,
            openPackSceneRegistryProvider = { openPackHostManager.sceneRegistry },
        )
        accountController = MobileAccountController.create(
            context = applicationContext,
            httpClient = guardedHttpClient,
        )
        if (BuildConfig.IS_DEMO_PACK_MODE && accountController.state.value.isAuthenticated) {
            enableCommunity()
        }
        officialCatalogSyncClient = OfficialCatalogSyncClient.create(
            platformOrigin = Distribution.API,
            allowedOrigins = setOf(Distribution.API),
            context = applicationContext,
            tokenRefresher = accountController.tokenRefresher,
            httpClient = guardedHttpClient,
        )
        todayStatusClient = TodayStatusAndScheduleClient.create(
            session = { accountController.state.value.ownerScope to accountController.generation },
            context = applicationContext,
            tokenRefresher = accountController.tokenRefresher,
            httpClient = guardedHttpClient,
        )
        feedbackClient = SupportFeedbackClient(
            tokenRefresher = accountController.tokenRefresher,
            httpClient = guardedHttpClient,
        )
        uploadQueue = ExplicitFitUploadQueue.create(
            session = { accountController.state.value.ownerScope to accountController.generation },
            context = applicationContext,
            tokenRefresher = accountController.tokenRefresher,
            httpClient = guardedHttpClient,
            packSelectionProvider = {
                val st = openPackHostManager.state.value
                cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics.buildPayload(
                    skinId = st.activeSkin?.manifest?.id,
                    skinSource = st.activeSkin?.source,
                    hudId = st.activeHud?.manifest?.id,
                    hudSource = st.activeHud?.source,
                )
            },
        )
        localRideDeletionCoordinator = LocalRideDeletionCoordinator(
            catalogRepository = catalogRepository,
            uploadQueue = uploadQueue,
        )
        // Strictly read-only telemetry observer for Multiplayer Squad: zero BLE/resistance write access.
        squadService = SquadService(
            authorize = {
                if (!resolvedCloudConfig.capabilities.squad) throw SquadProtocolError(
                    SquadErrorCode.AUTH_REQUIRED, "当前构建未启用小队")
                accountController.tokenRefresher.getValidAccessToken(forceRefresh = false)
                    ?: throw SquadProtocolError(
                        SquadErrorCode.AUTH_REQUIRED,
                        "请先登录 CycleStop 账号后再使用多人小队"
                    )
            },
            readRideSnapshot = { rideConnection.state.value },
            getRiderWeightKg = {
                AthleteProfileResolver.resolveEffectiveWeightKg(
                    accountState = accountController.state.value,
                    preferencesState = preferencesStore.state.value
                ).weightKg
            },
            getActiveSegmentId = {
                val cfg = currentActiveRideConfigRef
                cfg?.segmentId?.takeIf { it.isNotBlank() } ?: cfg?.route?.segmentId
            },
            getActiveRideKind = {
                val cfg = currentActiveRideConfigRef
                if (cfg?.kind == RideLaunchKind.WORKOUT_ERG) SquadRideKind.WORKOUT
                else SquadRideKind.SEGMENT_SIM
            },
            ownsScope = true
        )
        registerNetworkMonitor()

        fun createEmbeddedRuntime() {
            val docOrigin = PlatformOriginResolver.resolveDocumentOrigin(applicationContext)
            val apiOrigin = PlatformOriginResolver.resolveApiBaseOrigin()
            val allowLoopback = PlatformOriginResolver.isLoopbackHttpAllowed(applicationContext)
            embeddedDocumentOriginState.value = docOrigin

            val nextBridge = NativeFetchProxyBridge(
                tokenProvider = { forceRefresh, failedToken ->
                    if (forceRefresh && failedToken != null) {
                        accountController.tokenRefresher.refreshAfterUnauthorized(failedToken)
                    } else {
                        accountController.tokenRefresher.getValidAccessToken(forceRefresh)
                    }
                },
                hasSessionProvider = { accountController.state.value.isAuthenticated },
                allowedOrigins = setOf(docOrigin),
                baseOrigin = apiOrigin,
                allowLoopbackDocumentOrigin = allowLoopback,
                actionHandler = object : EmbeddedBridgeActionHandler {
                    override fun onLaunchWorkout(payloadJson: JSONObject) {
                        mainHandler.post {
                            bridgeLaunchWorkoutPayloadState.value = payloadJson
                        }
                    }

                    override fun onOpenActivityReview(activityId: String) {
                        val trimmed = activityId.trim()
                        if (trimmed.isNotEmpty()) {
                            mainHandler.post {
                                bridgeReviewActivityIdState.value = trimmed
                            }
                        }
                    }

                    override fun onSyncTheme(theme: String) {
                        val isDark = theme.equals("dark", ignoreCase = true)
                        mainHandler.post {
                            preferencesStore.setDarkTheme(isDark)
                        }
                    }

                    override fun onNotifyDataChanged(kind: String) {
                        mainHandler.post {
                            bridgeRefreshCatalogTickState.intValue += 1
                            if (kind == "profile_updated") {
                                bridgeProfileRefreshTickState.intValue += 1
                            } else if (kind == "wellness_updated") {
                                bridgeWellnessRefreshTickState.intValue += 1
                            }
                        }
                    }

                    override fun onOpenTopSheet(tab: String) {
                        mainHandler.post {
                            bridgeOpenTopSheetTabState.value = tab
                        }
                    }

                    override fun onNotifyOverlayState(channel: String, open: Boolean) {
                        mainHandler.post {
                            bridgeOverlayStateUpdateState.value = channel to open
                        }
                    }

                    override fun onNavigateChannel(channel: String, subRoute: String?, params: Map<String, String>) {
                        mainHandler.post {
                            bridgeNavigateChannelState.value = Triple(channel, subRoute, params)
                        }
                    }

                    override fun onLocalRideAction(action: String, activityId: String) {
                        mainHandler.post {
                            bridgeLocalRideActionState.value = action to activityId
                        }
                    }

                    override fun onLocalRideActionAsync(
                        action: String,
                        activityId: String,
                        onComplete: (LocalRideActionBridgeOutcome) -> Unit,
                    ) {
                        if (action == "delete") {
                            deleteLocalRideAndSync(activityId = activityId, onComplete = onComplete)
                        } else {
                            onLocalRideAction(action, activityId)
                            onComplete(LocalRideActionBridgeOutcome(ok = true))
                        }
                    }

                    override fun onOpenExternal(url: String) {
                        mainHandler.post {
                            BrowserAuthLauncher.launch(this@MainActivity, url)
                        }
                    }

                    override fun onRequestReauth() {
                        mainHandler.post {
                            if (resolvedCloudConfig.capabilities.embeddedWeb) accountController.startLogin(this@MainActivity)
                        }
                    }

                    override fun onRequestLogout() {
                        mainHandler.post {
                            bridgeLogoutRequestTickState.intValue += 1
                        }
                    }
                },
            )

            val nextController = EmbeddedPlatformWebViewController(
                bridge = nextBridge,
                platformOrigin = docOrigin,
                allowLoopbackHttp = allowLoopback,
                onLaunchExternalBrowser = { url, _ ->
                    mainHandler.post {
                        BrowserAuthLauncher.launch(this@MainActivity, url)
                    }
                },
                onRenderProcessCrashed = {
                    mainHandler.post {
                        embeddedWebGenerationState.intValue += 1
                    }
                },
                onPageStateChanged = { _, isLoading, errorSummary ->
                    mainHandler.post {
                        embeddedIsLoadingState.value = isLoading
                        embeddedErrorSummaryState.value = errorSummary
                    }
                },
            )

            val previousController = embeddedWebControllerState.value
            if (previousController != null) {
                runCatching { previousController.destroyCurrentWebView() }
            }
            if (::embeddedBridge.isInitialized) {
                runCatching { embeddedBridge.dispose() }
            }
            embeddedBridge = nextBridge
            embeddedWebControllerState.value = nextController
            embeddedWebGenerationState.intValue += 1
        }

        PlatformOriginResolver.applyLaunchIntentOverride(applicationContext, intent)
        createEmbeddedRuntime()

        captureOAuthCallbackIfPresent(intent)

        setContent {
            val rideState by rideConnection.state.collectAsState()
            val floatingOverlayActive by rideConnection.floatingOverlayActive.collectAsState()
            val accountState by accountController.state.collectAsState()
            val squadView by squadService.state.collectAsState()
            val uploadTasks by uploadQueue.tasks.collectAsState()
            val preferencesStore = remember(accountState.ownerScope) {
                if (BuildConfig.IS_DEMO_PACK_MODE && accountState.isAuthenticated)
                    CycleKitPreferencesStore.create(applicationContext, accountState.ownerScope)
                else (this@MainActivity).preferencesStore
            }
            val preferencesState by preferencesStore.state.collectAsState()
            val openPackHostState by openPackHostManager.state.collectAsState()
            val todaySnapshot by todayStatusClient.state.collectAsState()
            val todayStatus = todaySnapshot?.takeIf { it.ownerScope == accountState.ownerScope }
            val debugOriginRevision by PlatformOriginResolver.originRevisionFlow(applicationContext).collectAsState()
            val isOnline by isOnlineState
            val coroutineScope = rememberCoroutineScope()
            val deviceBaseline = remember(LocalConfiguration.current) {
                DeviceMetricsCollector.collect(this)
            }

            var selectedChannel by rememberSaveable { mutableStateOf(CycleKitChannel.TODAY) }
            var activeMeSubRoute by rememberSaveable { mutableStateOf<String?>(null) }
            var pendingGuardedExitChannel by remember { mutableStateOf<CycleKitChannel?>(null) }
            var pendingGuardedMeSubRoute by remember { mutableStateOf<String?>(null) }
            var webChannelOverlays by remember { mutableStateOf<Map<CycleKitChannel, Boolean>>(emptyMap()) }
            var nativeChannelOverlays by remember { mutableStateOf<Map<CycleKitChannel, Boolean>>(emptyMap()) }
            var showMedalsWallSheet by rememberSaveable { mutableStateOf(false) }
            var segmentDetailFocusSceneId by rememberSaveable { mutableStateOf<String?>(null) }
            var radialD1State by remember { mutableStateOf(RadialD1State.IDLE) }
            var activeTopSheetTab by rememberSaveable { mutableStateOf<TopSheetTab?>(null) }
            var showAvatarSheet by rememberSaveable { mutableStateOf(false) }
            var showRiderGarageSheet by rememberSaveable { mutableStateOf(false) }
            var showFeedbackSheet by rememberSaveable { mutableStateOf(false) }
            var showOflLicenseDialog by rememberSaveable { mutableStateOf(false) }
            var showAboutNoticesDialog by rememberSaveable { mutableStateOf(false) }
            var showSettingsModal by rememberSaveable { mutableStateOf(false) }
            var showHistoryModal by rememberSaveable { mutableStateOf(false) }
            var showAccountDialog by rememberSaveable { mutableStateOf(false) }
            var showNicknameDialog by rememberSaveable { mutableStateOf(false) }
            var showDebugLab by rememberSaveable { mutableStateOf(false) }
            var isScanningBle by rememberSaveable { mutableStateOf(false) }
            var isSyncingCatalog by remember { mutableStateOf(false) }
            var isRefreshingTodayStatus by remember { mutableStateOf(false) }
            var athleteRefreshInFlightCount by remember { mutableIntStateOf(0) }
            val isRefreshingAthleteProfile = athleteRefreshInFlightCount > 0

            var launchTarget by remember { mutableStateOf<LaunchTarget?>(null) }
            var activeHomeQuickSheet by rememberSaveable { mutableStateOf<HomeQuickSheetKind?>(null) }
            var launchBackSource by rememberSaveable { mutableStateOf<HomeQuickSheetKind?>(null) }
            var selectedTodayCompanionSceneId by rememberSaveable {
                mutableStateOf<String?>(if (BuildConfig.IS_DEMO_PACK_MODE) null else Distribution.FIRST_SCENE)
            }

            // Consume persisted activeScene pack across restarts so user selection genuinely takes effect
            LaunchedEffect(openPackHostState.activeScene) {
                val activeScene = openPackHostState.activeScene
                if (activeScene != null) {
                    val activeWorldId = activeScene.entry.worldId
                    if (BuildConfig.IS_DEMO_PACK_MODE || selectedTodayCompanionSceneId.isNullOrBlank()) {
                        selectedTodayCompanionSceneId = activeWorldId
                    }
                }
            }
            var squadJoinOnlyTarget by remember { mutableStateOf<SquadJoinOnlyTarget?>(null) }
            var squadLaunchConfig by remember { mutableStateOf<ActiveRideConfig?>(null) }
            var squadError by remember { mutableStateOf<String?>(null) }
            var squadBusy by remember { mutableStateOf(false) }
            var squadKickedNotice by remember { mutableStateOf<String?>(null) }
            var lastAutoLaunchedSquadKey by remember { mutableStateOf<String?>(null) }
            var isStartingRide by remember { mutableStateOf(false) }
            var pendingLaunch by remember { mutableStateOf<PendingLaunchRequest?>(null) }
            var activeRide by remember { mutableStateOf<ActiveRideConfig?>(null) }
            var activeRoamSession by remember { mutableStateOf<SceneRoamSessionConfig?>(null) }
            var lastKnownRideConfig by remember { mutableStateOf<ActiveRideConfig?>(null) }
            var rideResult by remember { mutableStateOf<RideResultSummary?>(null) }
            var lastRideSceneId by remember { mutableStateOf<String?>(null) }
            var lastRideEndedAtLabel by remember { mutableStateOf<String?>(null) }

            var workouts by remember { mutableStateOf<List<CatalogWorkout>>(emptyList()) }
            var plazaCatalogSnapshot by remember { mutableStateOf(PlazaCatalogSnapshot.EMPTY) }
            var hasVisitedCourses by rememberSaveable { mutableStateOf(false) }
            var routes by remember { mutableStateOf<List<CatalogRoute>>(emptyList()) }

            LaunchedEffect(workouts) {
                plazaCatalogSnapshot = if (workouts.isEmpty()) {
                    PlazaCatalogSnapshot.EMPTY
                } else {
                    withContext(Dispatchers.Default) {
                        CoursePlazaModel.buildCatalogSnapshot(workouts)
                    }
                }
            }
            LaunchedEffect(selectedChannel) {
                if (selectedChannel == CycleKitChannel.COURSES) {
                    hasVisitedCourses = true
                }
            }
            var sceneGroups by remember { mutableStateOf<List<SceneGroup>>(emptyList()) }
            var scheduleItems by remember { mutableStateOf<List<PlannedScheduleItem>>(emptyList()) }
            var localRecords by localRecordsState
            var pendingWals by pendingWalsState
            var sessionEarnedSceneIds by remember { mutableStateOf<Set<String>>(emptySet()) }
            var walRecoveryMessage by remember { mutableStateOf<String?>(null) }
            var rideStartErrorCode by remember { mutableStateOf<String?>(null) }
            var rideStartErrorDetail by remember { mutableStateOf<String?>(null) }
            var rideStartPendingConfig by remember { mutableStateOf<ActiveRideConfig?>(null) }

            var embeddedOverrideUrl by rememberSaveable { mutableStateOf<String?>(null) }
            var embeddedOverrideChannel by rememberSaveable { mutableStateOf<CycleKitChannel?>(null) }
            var pendingOAuthUri by pendingOAuthUriState
            val embeddedIsLoading by embeddedIsLoadingState
            val embeddedErrorSummary by embeddedErrorSummaryState
            val embeddedWebGeneration by embeddedWebGenerationState
            val embeddedDocumentOrigin by embeddedDocumentOriginState
            val activeEmbeddedWebController = embeddedWebControllerState.value ?: embeddedWebController
            val bridgeLaunchPayload by bridgeLaunchWorkoutPayloadState
            val bridgeReviewActivityId by bridgeReviewActivityIdState
            val bridgeRefreshTick by bridgeRefreshCatalogTickState
            val bridgeProfileRefreshTick by bridgeProfileRefreshTickState
            val bridgeWellnessRefreshTick by bridgeWellnessRefreshTickState
            val bridgeLogoutTick by bridgeLogoutRequestTickState
            val bridgeOpenTopSheetTab by bridgeOpenTopSheetTabState
            val bridgeOverlayStateUpdate by bridgeOverlayStateUpdateState
            val bridgeNavigateChannel by bridgeNavigateChannelState
            val bridgeLocalRideAction by bridgeLocalRideActionState
            val activityResumeTick by activityResumeTickState

            // Rebuild embedded WebView + Bridge whenever Debug Lab changes the Platform document origin
            LaunchedEffect(debugOriginRevision) {
                if (debugOriginRevision > 0) {
                    embeddedErrorSummaryState.value = null
                    embeddedOverrideUrl = null
                    embeddedOverrideChannel = null
                    createEmbeddedRuntime()
                }
            }

            val effectiveFtp = remember(accountState, preferencesState) {
                AthleteProfileResolver.resolveEffectiveFtp(accountState, preferencesState)
            }
            val effectiveWeight = remember(accountState, preferencesState) {
                AthleteProfileResolver.resolveEffectiveWeightKg(accountState, preferencesState)
            }
            val effectiveFtpWatts = effectiveFtp.watts
            val effectiveRiderWeightKg = effectiveWeight.weightKg

            val scopedUploadTasks = remember(uploadTasks, accountState.ownerScope) {
                uploadTasks.filterValues { it.ownerScope == accountState.ownerScope }
            }

            val pendingUploadCount = remember(scopedUploadTasks) {
                scopedUploadTasks.values.count { it.status != FitUploadStatus.UPLOADED }
            }

            val earnedSceneIds = remember(localRecords, sceneGroups, sessionEarnedSceneIds) {
                buildSet {
                    addAll(sessionEarnedSceneIds)
                    for (record in localRecords) {
                        val titleLower = record.title.lowercase(Locale.ROOT)
                        val idLower = record.id.lowercase(Locale.ROOT)
                        for (group in sceneGroups) {
                            if (titleLower.contains(group.fullName.lowercase(Locale.ROOT)) ||
                                idLower.contains(group.sceneId.lowercase(Locale.ROOT)) ||
                                group.segments.any { seg ->
                                    titleLower.contains(seg.title.lowercase(Locale.ROOT)) ||
                                        idLower.contains(seg.segmentId.lowercase(Locale.ROOT))
                                }
                            ) {
                                add(group.sceneId)
                            }
                        }
                    }
                }
            }

            fun refreshLocalCatalogAndHistory(
                scope: String = accountState.ownerScope,
                forceReloadWorkouts: Boolean = false
            ) {
                val generation = accountController.generation
                coroutineScope.launch {
                    withContext(Dispatchers.IO) {
                        openPackHostManager.reload()
                        catalogRepository.invalidateRoutesCache()
                    }
                    val loadedWorkouts = withContext(Dispatchers.IO) {
                        catalogRepository.loadWorkouts(forceReload = forceReloadWorkouts)
                    }
                    val loadedRoutes = withContext(Dispatchers.IO) { catalogRepository.loadRoutes(forceReload = true) }
                    val loadedGroups = withContext(Dispatchers.IO) { catalogRepository.loadSceneGroups(forceReload = true) }
                    val loadedSchedule = withContext(Dispatchers.IO) {
                        if (BuildConfig.IS_DEMO_PACK_MODE) emptyList() else catalogRepository.loadSchedule7d(fallbackToDefaultSuggestion = false)
                    }
                    val loadedRecords = withContext(Dispatchers.IO) {
                        catalogRepository.scanLocalRideRecords(ownerScope = scope)
                    }
                    val loadedWals = withContext(Dispatchers.IO) {
                        catalogRepository.scanPendingWalRecords(ownerScope = scope)
                    }
                    if (accountController.state.value.ownerScope != scope || generation != accountController.generation) return@launch
                    workouts = loadedWorkouts
                    routes = loadedRoutes
                    sceneGroups = loadedGroups
                    scheduleItems = loadedSchedule
                    localRecords = loadedRecords
                    pendingWals = loadedWals
                }
            }

            fun triggerCloudCatalogSync(force: Boolean = false) {
                if (!resolvedCloudConfig.capabilities.plannedWorkoutsSync) return
                if (isSyncingCatalog || !accountController.state.value.isAuthenticated) return
                isSyncingCatalog = true
                coroutineScope.launch {
                    try {
                        val result = withContext(Dispatchers.IO) {
                            officialCatalogSyncClient.syncOfficialWorkouts(force = force)
                        }
                        if (result.status == OfficialCatalogSyncStatus.UPDATED) {
                            refreshLocalCatalogAndHistory(
                                scope = accountController.state.value.ownerScope,
                                forceReloadWorkouts = true
                            )
                        }
                    } finally {
                        isSyncingCatalog = false
                    }
                }
            }

            fun performFullLogout() {
                coroutineScope.launch {
                    squadService.leaveBestEffort()
                    squadLaunchConfig = null
                    squadJoinOnlyTarget = null
                    squadError = null
                    squadKickedNotice = null
                    showNicknameDialog = false
                    showAvatarSheet = false
                    showRiderGarageSheet = false
                    showFeedbackSheet = false
                    activeHomeQuickSheet = null
                    launchBackSource = null
                    showMedalsWallSheet = false
                    segmentDetailFocusSceneId = null
                    nativeChannelOverlays = emptyMap()
                    activeTopSheetTab = null
                    uploadQueue.pauseForAccountSwitch()
                    todayStatusClient.clearForLogout()
                    embeddedWebController.clearAllWebStateOnLogout()
                    embeddedOverrideUrl = null
                    embeddedOverrideChannel = null
                    activeMeSubRoute = null
                    webChannelOverlays = emptyMap()
                    embeddedErrorSummaryState.value = null
                    embeddedIsLoadingState.value = false
                    embeddedWebGenerationState.intValue += 1
                    lastAthleteRefreshAtMs = 0L
                    accountController.logout()
                    todayStatusClient.clearForLogout()
                    if (BuildConfig.IS_DEMO_PACK_MODE) disableCommunity()
                }
            }

            fun reloadEmbeddedPlatform() {
                val recoveringFromFallback = !embeddedErrorSummaryState.value.isNullOrBlank() ||
                    !embeddedWebController.hasAttachedWebView()
                embeddedErrorSummaryState.value = null
                if (recoveringFromFallback) {
                    embeddedIsLoadingState.value = true
                    embeddedWebGenerationState.intValue += 1
                } else {
                    embeddedWebController.reload()
                }
            }

            fun openCloudReview(remoteActivityId: String, from: String = "activitys") {
                if (!resolvedCloudConfig.capabilities.embeddedWeb) return
                val trimmed = remoteActivityId.trim()
                if (trimmed.isEmpty()) return
                rideResult = null
                showHistoryModal = false
                activeMeSubRoute = null
                embeddedErrorSummaryState.value = null
                embeddedOverrideUrl = EmbeddedPlatformUrls.activityDetailUrl(
                    activityId = trimmed,
                    darkTheme = preferencesState.darkTheme,
                    origin = embeddedDocumentOrigin.ifBlank { PlatformOriginResolver.resolveDocumentOrigin(applicationContext) },
                    from = from,
                )
                embeddedOverrideChannel = CycleKitChannel.ACTIVITIES
                selectedChannel = CycleKitChannel.ACTIVITIES
            }

            fun refreshTodayStatusBestEffort(force: Boolean = false) {
                val scope = accountController.state.value.ownerScope
                if (!resolvedCloudConfig.capabilities.plannedWorkoutsSync || !accountController.state.value.isAuthenticated) {
                    todayStatusClient.loadCachedForScope(scope)
                    return
                }
                if (isRefreshingTodayStatus) return
                isRefreshingTodayStatus = true
                coroutineScope.launch {
                    try {
                        todayStatusClient.refresh(ownerScope = scope, force = force)
                    } finally {
                        isRefreshingTodayStatus = false
                    }
                }
            }

            LaunchedEffect(accountState.ownerScope) {
                localRecords = emptyList()
                pendingWals = emptyList()
                scheduleItems = emptyList()
                if (!accountState.isAuthenticated && BuildConfig.IS_DEMO_PACK_MODE && !accountController.hasPendingLogin()) {
                    disableCommunity()
                }
                withContext(Dispatchers.IO) {
                    todayStatusClient.loadCachedForScope(accountState.ownerScope)
                }
            }

            LaunchedEffect(accountState.ownerScope, bridgeRefreshTick, bridgeWellnessRefreshTick) {
                if (!accountState.isAuthenticated) uploadQueue.pauseForAccountSwitch()
                else uploadQueue.setActiveOwnerScope(accountState.ownerScope)
                refreshLocalCatalogAndHistory(accountState.ownerScope)
                if (accountState.isAuthenticated && (bridgeRefreshTick > 0 || bridgeWellnessRefreshTick > 0)) {
                    refreshTodayStatusBestEffort(force = true)
                }
            }

            val systemIsDark = androidx.compose.foundation.isSystemInDarkTheme()
            val effectiveDarkTheme = preferencesState.themeMode.resolveIsDark(systemIsDark)
            val latestDarkTheme by rememberUpdatedState(effectiveDarkTheme)
            val activeSkinWindowBgInt = remember(openPackHostState.activeSkin, effectiveDarkTheme) {
                val rawHex = openPackHostState.activeSkin?.entry
                    ?.tokensForMode(effectiveDarkTheme)
                    ?.get("window.background")
                val parsed = rawHex?.let { cn.cyclestop.cyclekit.packs.OpenPackValidator.parseColorRgba(it) }
                if (parsed != null) {
                    android.graphics.Color.rgb(
                        (parsed.r * 255.0).toInt().coerceIn(0, 255),
                        (parsed.g * 255.0).toInt().coerceIn(0, 255),
                        (parsed.b * 255.0).toInt().coerceIn(0, 255),
                    )
                } else {
                    EmbeddedPlatformWebViewController.backgroundColorForTheme(effectiveDarkTheme)
                }
            }
            LaunchedEffect(effectiveDarkTheme) {
                openPackHostManager.setResolvedDarkTheme(effectiveDarkTheme)
            }

            fun refreshAthleteProfileBestEffort(
                force: Boolean = false,
                cooldownMs: Long = 3_000L
            ) {
                if (!resolvedCloudConfig.capabilities.oauthLogin || !accountController.state.value.isAuthenticated) return
                val now = System.currentTimeMillis()
                if (!force && now - lastAthleteRefreshAtMs < cooldownMs) return
                lastAthleteRefreshAtMs = now
                coroutineScope.launch {
                    athleteRefreshInFlightCount += 1
                    try {
                        accountController.refreshAthleteProfile()
                    } finally {
                        athleteRefreshInFlightCount = (athleteRefreshInFlightCount - 1).coerceAtLeast(0)
                    }
                }
            }

            LaunchedEffect(accountState.isAuthenticated, accountState.ownerScope) {
                if (accountState.isAuthenticated) {
                    if (!accountState.profileLoaded) {
                        launch { accountController.refreshProfile() }
                    }
                    if (!accountState.athleteProfileLoaded) {
                        lastAthleteRefreshAtMs = System.currentTimeMillis()
                        launch {
                            athleteRefreshInFlightCount += 1
                            try {
                                accountController.refreshAthleteProfile()
                            } finally {
                                athleteRefreshInFlightCount = (athleteRefreshInFlightCount - 1).coerceAtLeast(0)
                            }
                        }
                    }
                    triggerCloudCatalogSync(force = false)
                    refreshTodayStatusBestEffort(force = false)
                }
            }

            LaunchedEffect(isOnline, accountState.isAuthenticated, accountState.ownerScope) {
                if (isOnline && accountState.isAuthenticated) {
                    if (!accountState.profileLoaded) {
                        launch { accountController.refreshProfile() }
                    }
                    if (!accountState.athleteProfileLoaded || accountState.athleteProfileStale) {
                        refreshAthleteProfileBestEffort(force = false, cooldownMs = 3_000L)
                    }
                    refreshTodayStatusBestEffort(force = false)
                }
            }

            LaunchedEffect(bridgeProfileRefreshTick) {
                if (bridgeProfileRefreshTick > 0) {
                    refreshAthleteProfileBestEffort(force = true)
                    refreshTodayStatusBestEffort(force = true)
                }
            }

            LaunchedEffect(activityResumeTick) {
                if (activityResumeTick > 0) {
                    refreshAthleteProfileBestEffort(force = false, cooldownMs = 10_000L)
                    refreshTodayStatusBestEffort(force = false)
                }
            }

            LaunchedEffect(squadView.connectionState) {
                if (squadView.connectionState == SquadConnectionState.IDLE ||
                    squadView.connectionState == SquadConnectionState.ERROR
                ) {
                    squadLaunchConfig = null
                    lastAutoLaunchedSquadKey = null
                }
            }

            LaunchedEffect(activeRide) {
                currentActiveRideConfigRef = activeRide
            }

            LaunchedEffect(effectiveDarkTheme, activeSkinWindowBgInt) {
                embeddedWebController.syncTheme(
                    darkTheme = effectiveDarkTheme,
                    backgroundColorInt = activeSkinWindowBgInt,
                )
            }

            LaunchedEffect(bridgeLogoutTick) {
                if (bridgeLogoutTick > 0) {
                    performFullLogout()
                }
            }

            LaunchedEffect(bridgeReviewActivityId) {
                val reviewId = bridgeReviewActivityId ?: return@LaunchedEffect
                bridgeReviewActivityIdState.value = null
                openCloudReview(reviewId)
            }

            LaunchedEffect(bridgeLaunchPayload, workouts) {
                val payload = bridgeLaunchPayload ?: return@LaunchedEffect
                bridgeLaunchWorkoutPayloadState.value = null
                val workoutId = payload.optString("workoutId", "").ifBlank {
                    payload.optString("workout_id", "")
                }.trim()
                val workoutSlug = payload.optString("workoutSlug", "").ifBlank {
                    payload.optString("workout_slug", "")
                }.trim()
                val plannedId = payload.optString("plannedWorkoutId", "").ifBlank {
                    payload.optString("planned_workout_id", "")
                }.trim().ifEmpty { null }
                val sceneId = payload.optString("sceneId", "").ifBlank {
                    payload.optString("worldId", "")
                }.trim().ifEmpty { null }
                val matched = workouts.firstOrNull { it.id == workoutId }
                    ?: workoutSlug.takeIf { it.isNotEmpty() }?.let { slug ->
                        workouts.firstOrNull { it.id.equals(slug, ignoreCase = true) }
                    }
                    ?: workouts.firstOrNull()
                if (matched != null) {
                    launchTarget = LaunchTarget.Workout(
                        workout = matched,
                        plannedWorkoutId = plannedId,
                        initialSceneId = sceneId
                    )
                }
            }

            LaunchedEffect(bridgeOpenTopSheetTab) {
                val tab = bridgeOpenTopSheetTab ?: return@LaunchedEffect
                bridgeOpenTopSheetTabState.value = null
                val resolved = TopSheetTab.fromWire(tab)
                activeTopSheetTab = resolved
                if (resolved == TopSheetTab.PULSE) {
                    refreshTodayStatusBestEffort(force = false)
                }
            }

            LaunchedEffect(bridgeOverlayStateUpdate) {
                val update = bridgeOverlayStateUpdate ?: return@LaunchedEffect
                bridgeOverlayStateUpdateState.value = null
                val (chName, open) = update
                val ch = CycleKitChannel.fromId(chName)
                if (ch != null) {
                    webChannelOverlays = if (open) {
                        webChannelOverlays + (ch to true)
                    } else {
                        webChannelOverlays - ch
                    }
                }
            }

            LaunchedEffect(bridgeLocalRideAction, localRecords) {
                val req = bridgeLocalRideAction ?: return@LaunchedEffect
                bridgeLocalRideActionState.value = null
                val (rideAction, activityId) = req
                val matched = localRecords.firstOrNull { it.id == activityId }
                when (rideAction) {
                    "upload" -> {
                        if (!accountState.isAuthenticated) {
                            showAccountDialog = true
                        } else if (matched != null) {
                            uploadQueue.enqueueExplicitUpload(
                                fitFilePath = matched.fitFilePath,
                                rideTitle = matched.title,
                                ownerScope = accountState.ownerScope,
                            )
                        } else {
                            showHistoryModal = true
                        }
                    }
                    "export" -> {
                        refreshLocalCatalogAndHistory()
                        showHistoryModal = true
                    }
                    "delete" -> {
                        deleteLocalRideAndSync(activityId = activityId)
                    }
                }
            }

            // Handle OAuth 2.1 callback URI and Intervals.icu App Link handoff
            // Note: darkTheme is read via rememberUpdatedState so theme sync never cancels an in-flight PKCE exchange.
            LaunchedEffect(pendingOAuthUri, showDebugLab) {
                val uri = pendingOAuthUri ?: return@LaunchedEffect
                if (!showDebugLab) {
                    val uriStr = uri.toString()
                    if (resolvedCloudConfig.capabilities.embeddedWeb && EmbeddedFetchAllowlist.isIntervalsCallbackUrl(uriStr)) {
                        val handoffUrl = embeddedWebController.handoffIntervalsCallback(
                            callbackUri = uri,
                            embedMode = EmbeddedPlatformUrls.EMBED_PARAM,
                            theme = EmbeddedPlatformUrls.themeValue(latestDarkTheme)
                        )
                        if (handoffUrl != null) {
                            embeddedErrorSummaryState.value = null
                            activeMeSubRoute = "/me/data-sources"
                            embeddedOverrideUrl = handoffUrl
                            embeddedOverrideChannel = null
                        }
                        pendingOAuthUri = null
                    } else {
                        val result = accountController.handleCallbackUri(uri)
                        pendingOAuthUri = null
                        if (result.isFailure && BuildConfig.IS_DEMO_PACK_MODE && !accountController.state.value.isAuthenticated) {
                            disableCommunity()
                        }
                        if (result.isSuccess) {
                            showAccountDialog = false
                            embeddedErrorSummaryState.value = null
                            embeddedIsLoadingState.value = false
                            embeddedWebGenerationState.intValue += 1
                        }
                    }
                }
            }

            fun persistSceneSelectionIfOpenPack(
                worldOrSegmentId: String?,
                route: CatalogRoute? = null,
            ) {
                if (route != null) {
                    val src = route.packSource ?: return
                    val packId = route.packId?.takeIf { it.isNotBlank() } ?: return
                    val packVersion = route.packVersion?.takeIf { it.isNotBlank() } ?: return
                    val packDigest = route.packDigest?.takeIf { it.isNotBlank() } ?: return
                    openPackHostManager.selectPack(
                        PackType.SCENE,
                        PackSelectionKey(
                            source = src,
                            type = PackType.SCENE,
                            id = packId,
                            version = packVersion,
                            digest = packDigest,
                        ),
                    )
                    return
                }
                val candidate = worldOrSegmentId?.trim().takeIf { !it.isNullOrEmpty() } ?: return
                val matched = openPackHostManager.sceneRegistry.findLaunchableBySegmentId(candidate)
                    ?: openPackHostManager.sceneRegistry.findByWorldOrSceneId(candidate)
                        ?.takeIf { it.source != PackSource.LOCAL }
                    ?: return
                openPackHostManager.selectPack(PackType.SCENE, matched.selectionKey)
            }

            fun startRideSession(config: ActiveRideConfig) {
                if (isStartingRide || activeRide != null) return
                val targetSegId = config.segmentId?.takeIf { it.isNotBlank() } ?: config.route?.segmentId
                persistSceneSelectionIfOpenPack(targetSegId ?: config.worldId, route = config.route)
                val segmentPayloadExists = if (config.kind == RideLaunchKind.ROUTE_SIM) {
                    catalogRepository.loadSegmentJsonForRoute(config.route, targetSegId) != null
                } else {
                    true
                }
                val safetyGate = openPackHostManager.evaluateLaunchSafetyGate(
                    launchKindName = config.kind.name,
                    route = config.route,
                    segmentJsonPresent = segmentPayloadExists,
                )
                if (!safetyGate.allowed) {
                    rideStartErrorCode = safetyGate.code ?: "SAFETY_GATE_BLOCKED"
                    rideStartErrorDetail = safetyGate.message ?: "基础安全数据缺失，已阻断发车"
                    rideStartPendingConfig = config
                    return
                }
                isStartingRide = true
                rideResult = null
                rideStartErrorCode = null
                rideStartErrorDetail = null
                rideStartPendingConfig = null
                val resolvedConfig = config.copy(
                    ftpWatts = if (config.ftpWatts > 0) config.ftpWatts else effectiveFtpWatts,
                    riderWeightKg = if (config.riderWeightKg > 0.0) config.riderWeightKg else effectiveRiderWeightKg
                )
                val launchJson = buildLightweightRideLaunchConfigJson(
                    config = resolvedConfig,
                    ownerScope = accountState.ownerScope
                )
                // Build 904: Align with iPadOS — enter RideCockpitScreen (with native Layer 0.5 cover &
                // WebView preload) immediately in parallel with `:ride` process startRideSession, and
                // roll back gracefully with an actionable error message if the ride service rejects start.
                lastKnownRideConfig = resolvedConfig
                activeRide = resolvedConfig
                pendingLaunch = null
                coroutineScope.launch {
                    try {
                        val rawResp = withContext(Dispatchers.IO) {
                            rideConnection.startRideSession(launchJson)
                        }
                        val respObj = runCatching { JSONObject(rawResp) }.getOrNull()
                        if (respObj == null || !respObj.optBoolean("ok", false)) {
                            val code = respObj?.optString("error", "START_RIDE_FAILED").orEmpty().ifBlank { "START_RIDE_FAILED" }
                            val detail = respObj?.optString("detail", rawResp).orEmpty().ifBlank { rawResp }
                            if (activeRide === resolvedConfig) {
                                activeRide = null
                            }
                            rideStartErrorCode = code
                            rideStartErrorDetail = detail
                            rideStartPendingConfig = resolvedConfig
                        }
                    } catch (e: Exception) {
                        if (activeRide === resolvedConfig) {
                            activeRide = null
                        }
                        rideStartErrorCode = "START_RIDE_EXCEPTION"
                        rideStartErrorDetail = e.message ?: "骑行服务启动失败，请重试"
                        rideStartPendingConfig = resolvedConfig
                    } finally {
                        isStartingRide = false
                    }
                }
            }

            fun resolveSquadRideConfig(
                routeId: String?,
                preferredRideKind: SquadRideKind? = null,
                explicitConfig: ActiveRideConfig? = null
            ): ActiveRideConfig {
                val normalizedRouteId = routeId?.trim().orEmpty()
                val isAlpine = normalizedRouteId.isEmpty() ||
                    normalizedRouteId == ALPINE_LAKESIDE_ROUTE_IDENTITY.routeId
                val matchedRoute = if (isAlpine) {
                    null
                } else {
                    routes.firstOrNull {
                        it.segmentId == normalizedRouteId ||
                            it.id == normalizedRouteId ||
                            it.worldId == normalizedRouteId
                    }
                }
                val authoritativeWorldId = matchedRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID
                val candidate = explicitConfig ?: squadLaunchConfig
                if (candidate != null) {
                    val routeMatches = explicitConfig != null ||
                        isAlpine ||
                        candidate.segmentId == normalizedRouteId ||
                        candidate.route?.segmentId == normalizedRouteId ||
                        candidate.kind == RideLaunchKind.WORKOUT_ERG
                    if (routeMatches) {
                        val resolvedFtp = if (candidate.ftpWatts > 0) candidate.ftpWatts else effectiveFtpWatts
                        val resolvedWeight = if (candidate.riderWeightKg > 0.0) {
                            candidate.riderWeightKg
                        } else {
                            effectiveRiderWeightKg
                        }
                        // Always anchor worldId/segmentId/route to the active room's authoritative route
                        // so a previous room's world can never leak into a new room.
                        return candidate.copy(
                            ftpWatts = resolvedFtp,
                            riderWeightKg = resolvedWeight,
                            worldId = authoritativeWorldId,
                            segmentId = matchedRoute?.segmentId,
                            route = matchedRoute
                        )
                    }
                }
                return if (isAlpine || preferredRideKind == SquadRideKind.WORKOUT || matchedRoute == null) {
                    val wk = candidate?.workout ?: workouts.firstOrNull()
                    ActiveRideConfig(
                        title = wk?.title ?: matchedRoute?.title ?: "多人训练",
                        kind = if (wk != null) RideLaunchKind.WORKOUT_ERG else RideLaunchKind.FREE_RIDE,
                        worldId = authoritativeWorldId,
                        segmentId = matchedRoute?.segmentId,
                        workout = wk,
                        route = matchedRoute,
                        initialViewportMode = RideViewportMode.THREE_D,
                        ftpWatts = effectiveFtpWatts,
                        intensityPercent = 100,
                        riderWeightKg = effectiveRiderWeightKg,
                        trainerDifficultyPercent = 100,
                        warmupEnabled = false,
                        controlMode = if (wk != null) "erg" else "free_ride"
                    )
                } else {
                    ActiveRideConfig(
                        title = matchedRoute.title,
                        kind = RideLaunchKind.ROUTE_SIM,
                        worldId = matchedRoute.worldId,
                        segmentId = matchedRoute.segmentId,
                        route = matchedRoute,
                        initialViewportMode = RideViewportMode.THREE_D,
                        ftpWatts = effectiveFtpWatts,
                        intensityPercent = 100,
                        riderWeightKg = effectiveRiderWeightKg,
                        trainerDifficultyPercent = 100,
                        warmupEnabled = false,
                        controlMode = "sim"
                    )
                }
            }

            fun runSquadAction(action: suspend () -> Unit) {
                squadBusy = true
                squadError = null
                coroutineScope.launch {
                    try {
                        withContext(Dispatchers.IO) { action() }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (err: SquadProtocolError) {
                        squadError = formatSquadErrorMessage(err.code, err.retryAfterSec)
                    } catch (err: Throwable) {
                        squadError = TokenRedactor.redactLogText(err.message ?: "多人小队操作失败")
                    } finally {
                        squadBusy = false
                    }
                }
            }

            LaunchedEffect(squadService) {
                squadService.rideStartedEvents.collect { event ->
                    val launchKey = "riding:${event.roomCode}"
                    if (activeRide == null && !isStartingRide && lastAutoLaunchedSquadKey != launchKey) {
                        lastAutoLaunchedSquadKey = launchKey
                        val cfg = resolveSquadRideConfig(squadService.state.value.routeId)
                        launchTarget = null
                        squadJoinOnlyTarget = null
                        squadError = null
                        startRideSession(cfg)
                    }
                }
            }

            // Catch-up safety net: if a staging rider reconnects into an already-RIDING room,
            // transition cleanly into the cockpit without getting stranded on the workbench.
            LaunchedEffect(squadView.isInRoom, squadView.roomPhase, squadView.roomCode, activeRide, isStartingRide) {
                val code = squadView.roomCode
                if (
                    code != null &&
                    squadView.isInRoom &&
                    squadView.roomPhase == SquadRoomPhase.RIDING &&
                    activeRide == null &&
                    !isStartingRide &&
                    lastAutoLaunchedSquadKey != "riding:$code"
                ) {
                    lastAutoLaunchedSquadKey = "riding:$code"
                    val cfg = resolveSquadRideConfig(squadView.routeId)
                    launchTarget = null
                    squadJoinOnlyTarget = null
                    squadError = null
                    startRideSession(cfg)
                }
            }

            LaunchedEffect(squadService) {
                squadService.kickedEvents.collect { event ->
                    squadLaunchConfig = null
                    squadError = null
                    squadKickedNotice = event.reason?.takeIf { it.isNotBlank() }?.let { reason ->
                        "你已被房主移出小队房间（$reason）"
                    } ?: "你已被房主移出小队房间。"
                }
            }

            fun recoverPendingWal() {
                coroutineScope.launch {
                    val raw = withContext(Dispatchers.IO) { rideConnection.recoverPendingWalJson() }
                    walRecoveryMessage = if (raw.isBlank()) {
                        "已触发 WAL 恢复检查，请查看本地骑行记录。"
                    } else {
                        "WAL 恢复完成：$raw"
                    }
                    refreshLocalCatalogAndHistory()
                }
            }

            val featuredRoute = remember(routes, openPackHostState.activeScene) {
                val activeSegId = openPackHostState.activeScene?.segmentId
                val activeWorldId = openPackHostState.activeScene?.entry?.worldId
                routes.firstOrNull {
                    (activeSegId != null && it.segmentId == activeSegId) ||
                        (activeWorldId != null && it.worldId == activeWorldId)
                }
                    ?: routes.firstOrNull { it.featured }
                    ?: routes.firstOrNull { it.worldId == CycleKit3dProtocol.DEFAULT_WORLD_ID }
                    ?: routes.firstOrNull()
            }

            val featuredSceneGroup = remember(sceneGroups, featuredRoute, openPackHostState.activeScene) {
                val activeWorldId = openPackHostState.activeScene?.entry?.worldId
                sceneGroups.firstOrNull { activeWorldId != null && it.sceneId == activeWorldId }
                    ?: run {
                        val targetWorld = featuredRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID
                        val resolved = SceneVisualRegistry.resolveSceneVisualId(targetWorld).id
                        sceneGroups.firstOrNull { it.sceneId == resolved || it.sceneId == targetWorld }
                            ?: sceneGroups.firstOrNull()
                    }
            }

            val isEngineActivityActive = rideState.activityState == "waiting_for_motion" ||
                rideState.activityState == "running" ||
                rideState.activityState == "paused"

            val isSquadCountdownActive = squadView.isInRoom && squadView.roomPhase == SquadRoomPhase.LAUNCHING
            val showLaunchModal = activeRide == null && (
                launchTarget != null ||
                    squadJoinOnlyTarget != null ||
                    squadView.isInStagingOrLaunching
                )

            val overlayStack = remember(
                activeTopSheetTab,
                showAvatarSheet,
                showRiderGarageSheet,
                showFeedbackSheet,
                showOflLicenseDialog,
                showLaunchModal,
                activeHomeQuickSheet,
                showMedalsWallSheet,
                squadView.isInStagingOrLaunching,
                isSquadCountdownActive,
                showSettingsModal,
                showHistoryModal,
                showNicknameDialog,
                activeMeSubRoute,
                webChannelOverlays,
                nativeChannelOverlays,
            ) {
                val shell = buildSet {
                    if (activeTopSheetTab != null) add(ShellOverlayId.TOP_SHEET)
                    if (showAvatarSheet || showRiderGarageSheet) add(ShellOverlayId.AVATAR_SHEET)
                    if (showFeedbackSheet) add(ShellOverlayId.FEEDBACK_MODAL)
                    if ((showLaunchModal || activeHomeQuickSheet != null) && !squadView.isInStagingOrLaunching) {
                        add(ShellOverlayId.LAUNCH_SHEET)
                    }
                    if (showMedalsWallSheet) add(ShellOverlayId.MEDALS_SHEET)
                    if (squadView.isInStagingOrLaunching) add(ShellOverlayId.STAGING_ROOM)
                    if (isSquadCountdownActive) add(ShellOverlayId.COUNTDOWN)
                    if (showSettingsModal || showOflLicenseDialog) add(ShellOverlayId.SETTINGS_MODAL)
                    if (showHistoryModal) add(ShellOverlayId.HISTORY_MODAL)
                    if (showNicknameDialog) add(ShellOverlayId.NICKNAME_DIALOG)
                    if (!activeMeSubRoute.isNullOrBlank()) add(ShellOverlayId.ME_SUBPAGE)
                }
                val mergedChannelOverlays = buildMap {
                    putAll(webChannelOverlays)
                    nativeChannelOverlays.forEach { (ch, open) ->
                        if (open) put(ch, true)
                    }
                }
                OverlayStackState(
                    shellOverlays = shell,
                    channelOverlays = mergedChannelOverlays,
                )
            }

            fun commitChannelSwitch(target: CycleKitChannel) {
                val leavingEmbeddedCloud = (selectedChannel.isEmbeddedCloud || !activeMeSubRoute.isNullOrBlank()) &&
                    !target.isEmbeddedCloud
                activeMeSubRoute = null
                if (embeddedOverrideChannel != null && target != embeddedOverrideChannel) {
                    embeddedOverrideUrl = null
                    embeddedOverrideChannel = null
                }
                selectedChannel = target
                if (leavingEmbeddedCloud) {
                    refreshAthleteProfileBestEffort(force = true)
                    refreshTodayStatusBestEffort(force = false)
                }
            }

            fun requestGuardedChannelSwitch(target: CycleKitChannel) {
                if (target.isEmbeddedCloud && !resolvedCloudConfig.capabilities.embeddedWeb) {
                    showAccountDialog = true
                    return
                }
                when (val resolution = overlayStack.resolveChannelSwitch(selectedChannel, target)) {
                    is ChannelSwitchResolution.NoOpSameChannel -> {
                        if (!activeMeSubRoute.isNullOrBlank()) {
                            activeMeSubRoute = null
                        }
                    }
                    is ChannelSwitchResolution.RequireSquadExitConfirm -> {
                        pendingGuardedMeSubRoute = null
                        pendingGuardedExitChannel = resolution.target
                    }
                    is ChannelSwitchResolution.SwitchImmediately -> {
                        commitChannelSwitch(resolution.target)
                    }
                }
            }

            fun requestOpenMeSubRoute(subRoute: String) {
                if (!resolvedCloudConfig.capabilities.embeddedWeb) {
                    showAccountDialog = true
                    return
                }
                if (overlayStack.isSquadExitGuarded()) {
                    pendingGuardedExitChannel = null
                    pendingGuardedMeSubRoute = subRoute
                } else {
                    embeddedErrorSummaryState.value = null
                    embeddedOverrideUrl = null
                    embeddedOverrideChannel = null
                    activeMeSubRoute = subRoute
                }
            }

            fun openCalendarForDate(dayIso: String?, openCourseStudio: Boolean = false) {
                val trimmed = dayIso?.trim().orEmpty()
                if (overlayStack.isSquadExitGuarded()) {
                    pendingGuardedMeSubRoute = null
                    pendingGuardedExitChannel = CycleKitChannel.CALENDAR
                    return
                }
                val origin = embeddedDocumentOrigin.ifBlank {
                    PlatformOriginResolver.resolveDocumentOrigin(applicationContext)
                }
                embeddedErrorSummaryState.value = null
                activeMeSubRoute = null
                if (trimmed.isNotEmpty() || openCourseStudio) {
                    embeddedOverrideUrl = EmbeddedPlatformUrls.calendarUrl(
                        darkTheme = preferencesState.darkTheme,
                        origin = origin,
                        focusDateIso = trimmed.takeIf { it.isNotEmpty() },
                        openCourseStudio = openCourseStudio,
                    )
                    embeddedOverrideChannel = CycleKitChannel.CALENDAR
                }
                commitChannelSwitch(CycleKitChannel.CALENDAR)
            }

            LaunchedEffect(bridgeNavigateChannel) {
                val nav = bridgeNavigateChannel ?: return@LaunchedEffect
                bridgeNavigateChannelState.value = null
                val (chName, subRoute, params) = nav
                if (chName == "me") {
                    requestOpenMeSubRoute(subRoute ?: "/me/data-sources")
                } else {
                    val target = CycleKitChannel.fromId(chName) ?: return@LaunchedEffect
                    val activityId = params["activityId"]?.takeIf { it.isNotBlank() }
                    val focusDate = params["date"]?.takeIf { it.isNotBlank() }
                    if (target == CycleKitChannel.ACTIVITIES && activityId != null) {
                        openCloudReview(activityId, from = params["from"] ?: "activitys")
                    } else if (target == CycleKitChannel.CALENDAR && focusDate != null) {
                        openCalendarForDate(focusDate)
                    } else {
                        requestGuardedChannelSwitch(target)
                    }
                }
            }

            // WebView focus occlusion guard, persistent visibility, and 3D GPU pause guard
            val isEmbeddedSurfaceVisible = activeRide == null &&
                rideResult == null &&
                !showDebugLab &&
                (selectedChannel.isEmbeddedCloud || !activeMeSubRoute.isNullOrBlank())
            LaunchedEffect(overlayStack, radialD1State, isEmbeddedSurfaceVisible, activeEmbeddedWebController) {
                val occluded = !isEmbeddedSurfaceVisible ||
                    overlayStack.isWebViewOccluded(isRadialExpanded = radialD1State != RadialD1State.IDLE)
                activeEmbeddedWebController.setOverlayOccluded(occluded)
                activeEmbeddedWebController.setWebViewVisible(isEmbeddedSurfaceVisible)
            }
            LaunchedEffect(activeRide != null, activeEmbeddedWebController) {
                openPackHostManager.setRideFrozen(activeRide != null)
                activeEmbeddedWebController.setRidePaused(activeRide != null)
            }

            // Bridge v2 Host -> Web real-time shell context push (zero tokens)
            LaunchedEffect(
                selectedChannel,
                activeMeSubRoute,
                rideState.trainerAddress,
                rideState.trainerModel,
                rideState.trainerSimSupported,
                rideState.controlDisabledReason,
                rideState.hrAddress,
                todayStatus,
                localRecords,
                scopedUploadTasks,
                effectiveFtpWatts,
                isOnline,
                embeddedWebGeneration,
            ) {
                val activeChId = if (!activeMeSubRoute.isNullOrBlank()) {
                    "me"
                } else if (selectedChannel.isEmbeddedCloud) {
                    selectedChannel.id
                } else {
                    "calendar"
                }
                val trainerDot = resolveTrainerDotState(rideState).name.lowercase(Locale.ROOT)
                val hrDot = resolveHrDotState(rideState).name.lowercase(Locale.ROOT)
                val pendingArr = LocalRideDeletionCoordinator.buildPendingLocalRidesJson(
                    records = localRecords,
                    scopedUploadTasks = scopedUploadTasks,
                )
                val pulseObj = todayStatus?.toShellContextPulseJson() ?: JSONObject().apply {
                    put("statusLabel", if (isOnline && accountState.isAuthenticated) "积累基线" else "离线模式")
                    put("statusTone", if (isOnline && accountState.isAuthenticated) "ok" else "neutral")
                    put("tsbText", "FTP ${effectiveFtpWatts}W")
                    put("riddenLoad", 0)
                    put("plannedRemainingLoad", 0)
                }
                val snapshot = JSONObject().apply {
                    put("version", 2)
                    put("activeChannel", activeChId)
                    put(
                        "devices",
                        JSONObject().apply {
                            put("trainerState", trainerDot)
                            put("trainerName", rideState.trainerModel ?: JSONObject.NULL)
                            put("trainerSimSupported", rideState.trainerSimSupported && rideState.controlDisabledReason == null)
                            put("hrState", hrDot)
                            put("hrName", rideState.hrAddress ?: JSONObject.NULL)
                        },
                    )
                    put("todayPulse", pulseObj)
                    put("localPendingRides", pendingArr)
                }
                val snapshotJson = snapshot.toString()
                latestShellContextJson = snapshotJson
                embeddedWebController.pushShellContext(snapshotJson)
            }

            // System BackHandler priority chain (Blueprint §1.5)
            BackHandler(
                enabled = activeRide == null && rideResult == null && !showDebugLab && (
                    overlayStack.isSquadExitGuarded() ||
                        activeTopSheetTab != null ||
                        showAvatarSheet ||
                        showRiderGarageSheet ||
                        showFeedbackSheet ||
                        showOflLicenseDialog ||
                        showAboutNoticesDialog ||
                        showSettingsModal ||
                        showHistoryModal ||
                        showNicknameDialog ||
                        showLaunchModal ||
                        activeHomeQuickSheet != null ||
                        showMedalsWallSheet ||
                        !activeMeSubRoute.isNullOrBlank() ||
                        selectedChannel.isEmbeddedCloud ||
                        selectedChannel != CycleKitChannel.TODAY
                    ),
            ) {
                when {
                    overlayStack.isSquadExitGuarded() -> {
                        pendingGuardedMeSubRoute = null
                        pendingGuardedExitChannel = CycleKitChannel.TODAY
                    }
                    showOflLicenseDialog -> showOflLicenseDialog = false
                    showAboutNoticesDialog -> showAboutNoticesDialog = false
                    showNicknameDialog -> showNicknameDialog = false
                    showFeedbackSheet -> showFeedbackSheet = false
                    showRiderGarageSheet -> showRiderGarageSheet = false
                    showSettingsModal -> showSettingsModal = false
                    showHistoryModal -> showHistoryModal = false
                    showAvatarSheet -> showAvatarSheet = false
                    activeTopSheetTab != null -> {
                        if (isScanningBle) {
                            isScanningBle = false
                            rideConnection.stopScan()
                        }
                        activeTopSheetTab = null
                    }
                    showLaunchModal -> {
                        launchTarget = null
                        launchBackSource = null
                        squadJoinOnlyTarget = null
                        squadError = null
                    }
                    showMedalsWallSheet -> {
                        showMedalsWallSheet = false
                    }
                    activeHomeQuickSheet != null -> {
                        activeHomeQuickSheet = null
                    }
                    !activeMeSubRoute.isNullOrBlank() -> activeMeSubRoute = null
                    selectedChannel.isEmbeddedCloud && embeddedWebController.canGoBack() -> {
                        embeddedWebController.goBack()
                    }
                    embeddedOverrideUrl != null -> {
                        embeddedOverrideUrl = null
                        embeddedOverrideChannel = null
                    }
                    selectedChannel != CycleKitChannel.TODAY -> {
                        requestGuardedChannelSwitch(CycleKitChannel.TODAY)
                    }
                }
            }

            val hostView = LocalView.current
            val hostConfig = LocalConfiguration.current
            val hostDensity = LocalDensity.current
            var cutoutLayoutTick by remember { mutableIntStateOf(0) }
            DisposableEffect(window.decorView) {
                val decor = window.decorView
                val layoutListener = android.view.View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                    cutoutLayoutTick += 1
                }
                decor.addOnLayoutChangeListener(layoutListener)
                onDispose {
                    decor.removeOnLayoutChangeListener(layoutListener)
                }
            }
            val physicalDisplayCutout = remember(hostConfig, hostDensity.density, cutoutLayoutTick) {
                extractPhysicalDisplayCutoutInfo(window.decorView, hostDensity.density)
            }
            val useDarkSystemBars = effectiveDarkTheme || activeRide != null
            SideEffect {
                val controller = WindowCompat.getInsetsController(window, hostView)
                controller.isAppearanceLightStatusBars = !useDarkSystemBars
                controller.isAppearanceLightNavigationBars = !useDarkSystemBars
                val barBg = if (activeRide != null) android.graphics.Color.parseColor("#0A0E14") else activeSkinWindowBgInt
                window.decorView.setBackgroundColor(barBg)
                @Suppress("DEPRECATION")
                window.statusBarColor = barBg
                @Suppress("DEPRECATION")
                window.navigationBarColor = barBg
            }

            CompositionLocalProvider(LocalPhysicalDisplayCutout provides physicalDisplayCutout) {
            val deviceMaxPixels = remember {
                val am = getSystemService(ACTIVITY_SERVICE) as? ActivityManager
                val memInfo = ActivityManager.MemoryInfo()
                am?.getMemoryInfo(memInfo)
                val gb = memInfo.totalMem.toDouble() / (1024.0 * 1024.0 * 1024.0)
                when {
                    gb > 0.0 && gb <= 4.5 -> GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
                    gb > 0.0 && gb <= 5.5 -> GraphicsSettingsResolver.MOBILE_BALANCED_MAX_PIXELS
                    else -> GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS
                }
            }
            CycleStopTheme(
                darkTheme = effectiveDarkTheme,
                activeSkinPack = openPackHostState.boundSkinForPolarity(effectiveDarkTheme)?.entry,
            ) {
                when {
                    // Full-screen Always-Dark Ride Cockpit
                    activeRide != null -> {
                        val currentConfig = activeRide!!
                        val preferredQualityTier = when (preferencesState.preferred3dQuality) {
                            Preferred3dQuality.LOW -> CycleKit3dQualityTier.TIER_1_LIGHT
                            Preferred3dQuality.STANDARD -> CycleKit3dQualityTier.TIER_2_STANDARD
                            Preferred3dQuality.HIGH -> CycleKit3dQualityTier.TIER_3_HIGH
                        }
                        val effectiveRideConfig = if (
                            preferencesState.defaultViewport == DefaultRideViewport.TWO_D &&
                            currentConfig.initialViewportMode == RideViewportMode.THREE_D
                        ) {
                            currentConfig.copy(initialViewportMode = RideViewportMode.TWO_D_HUD)
                        } else {
                            currentConfig
                        }
                        RideCockpitScreen(
                            config = effectiveRideConfig,
                            rideState = rideState,
                            thermalController = thermalController,
                            onSetErgWatts = { rideConnection.setErgTargetWatts(it) },
                            onSetSimGradePercent = { rideConnection.setSimGradePercent(it) },
                            onToggleFreeRide = { free ->
                                rideConnection.dispatchCommandJson(
                                    buildActivityModeCommand(
                                        freeRide = free,
                                        isSimMode = currentConfig.kind == RideLaunchKind.ROUTE_SIM
                                    )
                                )
                            },
                            onTogglePause = { paused ->
                                val method = if (paused) "activity.pause" else "activity.resume"
                                rideConnection.dispatchCommandJson("""{"method":"$method","params":{}}""")
                            },
                            onEnterSegment = {
                                rideConnection.dispatchCommandJson(buildSegmentEnterCommand())
                            },
                            onSetActivityIntensity = { pct ->
                                rideConnection.setActivityIntensity(pct)
                            },
                            onSetTrainerDifficulty = { pct ->
                                rideConnection.setTrainerDifficulty(pct)
                            },
                            onSkipWorkoutStep = {
                                rideConnection.skipWorkoutStep()
                            },
                            onReleaseGraceful = { rideConnection.releaseTrainerControlGraceful() },
                            onEndRideAndRelease = { peakW, avgW, avgHr ->
                                rideConnection.hideFloatingBikeComputer()
                                // 0ms fire-and-forget squad teardown so hardware release is never delayed.
                                squadService.leaveBestEffort()
                                squadLaunchConfig = null
                                coroutineScope.launch {
                                    val finishJson = withContext(Dispatchers.IO) {
                                        rideConnection.finishActiveRideAndRelease("user_end")
                                    }
                                    val summary = parseRideResultSummary(
                                        config = currentConfig,
                                        rideState = rideConnection.state.value,
                                        peakPowerW = peakW,
                                        avgPowerSamplesW = avgW,
                                        avgHrSamplesBpm = avgHr,
                                        finishResultJson = finishJson
                                    )
                                    val completedSceneId = SceneVisualRegistry.resolveSceneVisualId(currentConfig.worldId).id
                                    if (summary.fitFilePath.isNotBlank()) {
                                        withContext(Dispatchers.IO) {
                                            catalogRepository.writeRideSidecarMetadata(
                                                fitFilePath = summary.fitFilePath,
                                                id = summary.activityId,
                                                title = summary.title,
                                                durationSeconds = summary.durationSeconds,
                                                distanceMeters = summary.distanceMeters,
                                                avgPowerW = summary.avgPowerW,
                                                maxPowerW = summary.maxPowerW,
                                                avgHrBpm = summary.avgHrBpm,
                                                loadPoints = summary.loadPoints,
                                                worldId = currentConfig.worldId,
                                                ascentMeters = summary.totalAscentM,
                                                workoutId = currentConfig.workout?.id.orEmpty(),
                                            )
                                        }
                                    }
                                    lastRideSceneId = completedSceneId
                                    lastRideEndedAtLabel = LocalDateTime.now()
                                        .format(DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.US))
                                    if (currentConfig.kind == RideLaunchKind.ROUTE_SIM) {
                                        sessionEarnedSceneIds = sessionEarnedSceneIds + completedSceneId
                                    }
                                    activeRide = null
                                    rideResult = summary
                                    refreshLocalCatalogAndHistory()
                                }
                            },
                            onEndRideWithDetails = { details ->
                                rideConnection.hideFloatingBikeComputer()
                                squadService.leaveBestEffort()
                                squadLaunchConfig = null
                                coroutineScope.launch {
                                    val finishJson = withContext(Dispatchers.IO) {
                                        rideConnection.finishActiveRideAndRelease("user_end")
                                    }
                                    val summary = parseRideResultSummary(
                                        config = currentConfig,
                                        rideState = rideConnection.state.value,
                                        peakPowerW = details.peakPowerW,
                                        avgPowerSamplesW = details.avgPowerW,
                                        avgHrSamplesBpm = details.avgHrBpm,
                                        finishResultJson = finishJson,
                                        avgCadenceSamplesRpm = details.avgCadenceRpm,
                                        maxCadenceSamplesRpm = details.maxCadenceRpm,
                                        normalizedPowerSamplesW = details.normalizedPowerW,
                                        recordedEfforts = details.recordedEfforts
                                    )
                                    val completedSceneId = SceneVisualRegistry.resolveSceneVisualId(currentConfig.worldId).id
                                    if (summary.fitFilePath.isNotBlank()) {
                                        withContext(Dispatchers.IO) {
                                            catalogRepository.writeRideSidecarMetadata(
                                                fitFilePath = summary.fitFilePath,
                                                id = summary.activityId,
                                                title = summary.title,
                                                durationSeconds = summary.durationSeconds,
                                                distanceMeters = summary.distanceMeters,
                                                avgPowerW = summary.avgPowerW,
                                                maxPowerW = summary.maxPowerW,
                                                avgHrBpm = summary.avgHrBpm,
                                                loadPoints = summary.loadPoints,
                                                worldId = currentConfig.worldId,
                                                ascentMeters = summary.totalAscentM,
                                                workoutId = currentConfig.workout?.id.orEmpty(),
                                            )
                                        }
                                    }
                                    lastRideSceneId = completedSceneId
                                    lastRideEndedAtLabel = LocalDateTime.now()
                                        .format(DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.US))
                                    if (currentConfig.kind == RideLaunchKind.ROUTE_SIM) {
                                        sessionEarnedSceneIds = sessionEarnedSceneIds + completedSceneId
                                    }
                                    activeRide = null
                                    rideResult = summary
                                    refreshLocalCatalogAndHistory()
                                }
                            },
                            squadView = squadView,
                            onSquadHostSceneReadyAsync = {
                                withContext(Dispatchers.IO) {
                                    try {
                                        squadService.hostSceneReady()
                                        true
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (_: Throwable) {
                                        false
                                    }
                                }
                            },
                            onLeaveSquad = {
                                squadService.leaveBestEffort()
                                squadLaunchConfig = null
                            },
                            initialQualityTier = preferredQualityTier,
                            riderAppearance = preferencesState.riderAppearance,
                            activeRiderPack = openPackHostState.activeRiderBinding,
                            floatingOverlayActive = floatingOverlayActive,
                            onEnterFloatingOverlay = { overlayConfig ->
                                val started = rideConnection.showFloatingBikeComputer(overlayConfig)
                                if (started) {
                                    moveTaskToBack(true)
                                }
                                started
                            },
                            graphics = preferencesState.graphics,
                            graphicsRuntime = preferencesState.graphicsRuntime,
                            deviceMaxPixels = deviceMaxPixels,
                            onUpdateGraphics = { updated -> preferencesStore.setGraphics(updated) },
                            onRuntimeSnapshotChanged = { snap -> preferencesStore.setGraphicsRuntime(snap) },
                            onRecordRenderSummary = { summaryJson -> preferencesStore.recordRenderSummary(summaryJson) },
                            onPersistAtmosphere = { worldId, presetId ->
                                preferencesStore.setSceneAtmospherePreference(worldId, presetId)
                            },
                            activeHudPack = openPackHostState.activeHud?.entry,
                            activeHudPackId = openPackHostState.activeHud?.manifest?.id,
                            availableHudPacks = openPackHostManager.hudRegistry.listPacks(),
                            onSelectHudPack = { key ->
                                openPackHostManager.selectPack(cn.cyclestop.cyclekit.packs.PackType.HUD, key)
                            },
                            onReconnectTrainer = {
                                val addr = rideState.trainerAddress
                                if (!addr.isNullOrBlank()) {
                                    rideConnection.connectFtmsTrainer(addr)
                                }
                            },
                            onStartHrScan = { rideConnection.startScan() },
                            onStopHrScan = { rideConnection.stopScan() },
                            onHotConnectHr = { address ->
                                rideConnection.stopScan()
                                rideConnection.connectHrSensor(address)
                            },
                        )
                    }

                    activeRoamSession != null -> {
                        val roamCfg = activeRoamSession!!
                        SceneRoamScreen(
                            config = roamCfg,
                            thermalController = thermalController,
                            graphics = preferencesState.graphics,
                            riderAppearance = preferencesState.riderAppearance,
                            activeRiderPack = openPackHostState.activeRiderBinding,
                            atmospherePreferences = preferencesState.sceneAtmospherePreferences,
                            onPersistAtmosphere = { worldId, presetId ->
                                preferencesStore.setSceneAtmospherePreference(worldId, presetId)
                            },
                            onLaunchSegment = { group, segId ->
                                activeRoamSession = null
                                squadJoinOnlyTarget = null
                                squadError = null
                                launchBackSource = null
                                launchTarget = LaunchTarget.Segment(
                                    sceneGroup = group,
                                    initialSegmentId = segId,
                                )
                            },
                            onExit = { activeRoamSession = null },
                            deviceMaxPixels = deviceMaxPixels,
                            graphicsRuntime = preferencesState.graphicsRuntime,
                            onRuntimeSnapshotChanged = { snap -> preferencesStore.setGraphicsRuntime(snap) },
                        )
                    }

                    // Editorial Ride Result Settlement Screen
                    rideResult != null -> {
                        val summary = rideResult!!
                        val matchedRecord = when {
                            summary.fitFilePath.isNotBlank() ->
                                localRecords.firstOrNull { it.fitFilePath == summary.fitFilePath }
                            summary.activityId.isNotBlank() ->
                                localRecords.firstOrNull { it.id == summary.activityId }
                            else -> null
                        }
                        val enrichedSummary = if (matchedRecord != null) {
                            summary.copy(
                                fitFilePath = summary.fitFilePath.ifBlank { matchedRecord.fitFilePath },
                                fitSha256 = summary.fitSha256.ifBlank { matchedRecord.fitSha256 }
                            )
                        } else {
                            summary
                        }
                        RideResultScreen(
                            summary = enrichedSummary,
                            uploadTask = scopedUploadTasks[enrichedSummary.fitFilePath],
                            isAuthenticated = accountState.isAuthenticated,
                            onExplicitUpload = { path, title ->
                                if (!accountState.isAuthenticated) {
                                    showAccountDialog = true
                                } else {
                                    uploadQueue.enqueueExplicitUpload(
                                        fitFilePath = path,
                                        rideTitle = title,
                                        ownerScope = accountState.ownerScope
                                    )
                                }
                            },
                            onRetryUpload = { path -> uploadQueue.retryTask(path) },
                            onBackHome = {
                                rideResult = null
                                selectedChannel = CycleKitChannel.TODAY
                                refreshLocalCatalogAndHistory()
                            },
                            modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing),
                            sceneId = lastRideSceneId,
                            endedAtLabel = lastRideEndedAtLabel,
                            controlSafe = rideState.controlDisabledReason == null,
                            pendingUploadCount = pendingUploadCount,
                            onOpenCloudReview = { remoteId -> openCloudReview(remoteId) },
                            onOpenLocalHistory = { showHistoryModal = true },
                            onBackToCatalog = {
                                rideResult = null
                                selectedChannel = CycleKitChannel.COURSES
                            },
                            onReportDiagnostics = {
                                if (!BuildConfig.IS_DEMO_PACK_MODE) showFeedbackSheet = true
                            },
                            onDiscardRide = { onResult ->
                                val targetId = matchedRecord?.id
                                    ?: enrichedSummary.activityId.takeIf { it.isNotBlank() }
                                    ?: enrichedSummary.fitFilePath.takeIf { it.isNotBlank() }
                                        ?.let { java.io.File(it).nameWithoutExtension }
                                    ?: ""
                                if (targetId.isBlank()) {
                                    rideResult = null
                                    selectedChannel = CycleKitChannel.TODAY
                                    refreshLocalCatalogAndHistory()
                                    onResult(true, null)
                                } else {
                                    deleteLocalRideAndSync(targetId) { outcome ->
                                        val ok = outcome.ok ||
                                            outcome.status == "deleted" ||
                                            outcome.status == "already_deleted"
                                        if (ok) {
                                            rideResult = null
                                            selectedChannel = CycleKitChannel.TODAY
                                            refreshLocalCatalogAndHistory()
                                            onResult(true, null)
                                        } else {
                                            onResult(false, outcome.message?.takeIf { it.isNotBlank() } ?: "删除本地记录失败，请稍后重试")
                                        }
                                    }
                                }
                            }
                        )
                    }

                    // Debug-Only Lab Overlay (compile-time stripped in Release)
                    isDebugLabAvailable && showDebugLab -> {
                        DebugLabScreen(
                            rideState = rideState,
                            deviceBaseline = deviceBaseline,
                            thermalController = thermalController,
                            pendingOAuthUri = pendingOAuthUri,
                            onConsumeOAuthUri = { pendingOAuthUri = null },
                            onRequestPermissions = { requestRequiredBlePermissions() },
                            onStartScan = { rideConnection.startScan() },
                            onStopScan = { rideConnection.stopScan() },
                            onConnectTrainer = { rideConnection.connectFtmsTrainer(it) },
                            onConnectHr = { rideConnection.connectHrSensor(it) },
                            onSetErgWatts = { rideConnection.setErgTargetWatts(it) },
                            onReleaseGraceful = { rideConnection.releaseTrainerControlGraceful() },
                            onEndRideAndRelease = { rideConnection.endRideAndRelease() },
                            onMarkScreenOffStart = {
                                rideConnection.markScreenOffObservation(
                                    screenOn = true,
                                    note = "manual_marker_before_15m_screen_off"
                                )
                            },
                            onRefreshDiagnostics = { rideConnection.refreshDiagnostics() },
                            onExecuteDebugHook = { rideConnection.executeDebugHookJson(it) },
                            onDispatchCommandJson = { rideConnection.dispatchCommandJson(it) },
                            onCloseLab = { showDebugLab = false },
                            modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
                        )
                    }

                    // 6-Channel Tablet Rail Shell + Z2 D1 Arc Fan + Top-Right Light Pills + Persistent WebView
                    else -> {
                        val showingNativeChannel = !selectedChannel.isEmbeddedCloud && activeMeSubRoute.isNullOrBlank()
                        val vaulDepthActive = showLaunchModal || activeHomeQuickSheet != null || showMedalsWallSheet
                        val stageScale by animateFloatAsState(
                            targetValue = if (vaulDepthActive) 0.968f else 1f,
                            label = "vaul_stage_scale",
                        )
                        CycleKitRailShell(
                            modifier = Modifier
                                .graphicsLayer {
                                    scaleX = stageScale
                                    scaleY = stageScale
                                }
                                .clip(RoundedCornerShape(if (vaulDepthActive) 16.dp else 0.dp)),
                            activeChannel = selectedChannel,
                            onRequestSelectChannel = { channel -> requestGuardedChannelSwitch(channel) },
                            overlayStack = overlayStack,
                            rideState = rideState,
                            accountState = accountState,
                            preferencesState = preferencesState,
                            isEngineActivityActive = isEngineActivityActive,
                            isSquadCountdownActive = isSquadCountdownActive,
                            devicesOpen = activeTopSheetTab == TopSheetTab.DEVICES,
                            onOpenDevices = {
                                activeTopSheetTab = if (activeTopSheetTab == TopSheetTab.DEVICES) {
                                    null
                                } else {
                                    TopSheetTab.DEVICES
                                }
                            },
                            onToggleTheme = { preferencesStore.toggleDarkTheme() },
                            onOpenAvatarSheet = {
                                showAvatarSheet = true
                                refreshAthleteProfileBestEffort(force = false)
                            },
                            onRadialStateChanged = { radialD1State = it },
                            topRightChrome = if (showingNativeChannel) {
                                {
                                    TopRightLightPills(
                                        todaySnapshot = todayStatus,
                                        rideState = rideState,
                                        isAuthenticated = accountState.isAuthenticated,
                                        isOnline = isOnline,
                                        effectiveFtpWatts = effectiveFtpWatts,
                                        onOpenPulseTab = {
                                            activeTopSheetTab = TopSheetTab.PULSE
                                            refreshTodayStatusBestEffort(force = false)
                                        },
                                        onOpenDevicesTab = {
                                            activeTopSheetTab = TopSheetTab.DEVICES
                                        },
                                    )
                                }
                            } else {
                                null
                            },
                        ) { contentModifier ->
                            val resolvedOrigin = embeddedDocumentOrigin.ifBlank {
                                PlatformOriginResolver.resolveDocumentOrigin(applicationContext)
                            }
                            val embeddedTab = when {
                                !activeMeSubRoute.isNullOrBlank() -> EmbeddedPlatformTab.ME
                                selectedChannel == CycleKitChannel.ACTIVITIES -> EmbeddedPlatformTab.ACTIVITIES
                                selectedChannel == CycleKitChannel.PERFORMANCE -> EmbeddedPlatformTab.PERFORMANCE
                                else -> EmbeddedPlatformTab.CALENDAR
                            }
                            val showingEmbedded = selectedChannel.isEmbeddedCloud || !activeMeSubRoute.isNullOrBlank()

                            Box(modifier = contentModifier) {
                                // Persistent single WebView host kept alive across native channels when authenticated
                                if (resolvedCloudConfig.capabilities.embeddedWeb && (accountState.isAuthenticated || showingEmbedded)) {
                                    EmbeddedPlatformScreen(
                                        tab = embeddedTab,
                                        darkTheme = effectiveDarkTheme,
                                        isAuthenticated = accountState.isAuthenticated,
                                        webController = activeEmbeddedWebController,
                                        webViewGeneration = embeddedWebGeneration,
                                        platformOrigin = resolvedOrigin,
                                        backgroundColorInt = activeSkinWindowBgInt,
                                        meSubRoute = activeMeSubRoute,
                                        overrideUrl = if (
                                            activeMeSubRoute.isNullOrBlank() &&
                                            selectedChannel == embeddedOverrideChannel
                                        ) {
                                            embeddedOverrideUrl
                                        } else {
                                            null
                                        },
                                        isLoading = embeddedIsLoading,
                                        errorSummary = embeddedErrorSummary,
                                        localRideCount = localRecords.size,
                                        pendingUploadCount = pendingUploadCount,
                                        onSignIn = { showAccountDialog = true },
                                        onOpenLocalHistory = {
                                            refreshLocalCatalogAndHistory()
                                            showHistoryModal = true
                                        },
                                        onReload = { reloadEmbeddedPlatform() },
                                        onClearOverrideUrl = {
                                            embeddedOverrideUrl = null
                                            embeddedOverrideChannel = null
                                        },
                                        onCloseMeSubpage = { activeMeSubRoute = null },
                                        onGoHome = { requestGuardedChannelSwitch(CycleKitChannel.TODAY) },
                                        onGoCourse = { requestGuardedChannelSwitch(CycleKitChannel.COURSES) },
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .alpha(if (showingEmbedded) 1f else 0f),
                                    )
                                }

                                // Keep-alive CoursesScreen once visited (0px layout & 0 draw cost when hidden -> instant 0ms switch!)
                                val isCoursesActive = !showingEmbedded && selectedChannel == CycleKitChannel.COURSES
                                if (hasVisitedCourses || isCoursesActive) {
                                    CoursesScreen(
                                        workouts = workouts,
                                        localRecords = localRecords,
                                        favoriteWorkoutIds = preferencesState.favoriteWorkoutIds,
                                        isOnline = isOnline,
                                        isAuthenticated = accountState.isAuthenticated,
                                        isSyncingCatalog = isSyncingCatalog,
                                        plazaSnapshot = plazaCatalogSnapshot,
                                        onToggleFavorite = { workoutId ->
                                            preferencesStore.toggleFavoriteWorkout(workoutId)
                                        },
                                        onSelectWorkout = { workout ->
                                            squadJoinOnlyTarget = null
                                            squadError = null
                                            launchBackSource = null
                                            launchTarget = LaunchTarget.Workout(workout = workout)
                                        },
                                        onOpenPersonalCourses = {
                                            openCalendarForDate(dayIso = null, openCourseStudio = true)
                                        },
                                        onSyncCloudCatalog = { triggerCloudCatalogSync(force = true) },
                                        onOverlayStateChanged = { open ->
                                            nativeChannelOverlays = if (open) {
                                                nativeChannelOverlays + (CycleKitChannel.COURSES to true)
                                            } else {
                                                nativeChannelOverlays - CycleKitChannel.COURSES
                                            }
                                        },
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .layout { measurable, constraints ->
                                                if (isCoursesActive) {
                                                    val placeable = measurable.measure(constraints)
                                                    layout(placeable.width, placeable.height) {
                                                        placeable.place(0, 0)
                                                    }
                                                } else {
                                                    layout(0, 0) {}
                                                }
                                            },
                                    )
                                }

                                // Native Tier A channels render cleanly above the hidden keep-alive WebView & CoursesScreen
                                if (!showingEmbedded) {
                                    when (selectedChannel) {
                                        CycleKitChannel.TODAY -> HomeScreen(
                                            rideState = rideState,
                                            featuredRoute = featuredRoute,
                                            scheduleItems = scheduleItems,
                                            workouts = workouts,
                                            sceneGroups = sceneGroups,
                                            localRecords = localRecords,
                                            pendingWalRecords = pendingWals,
                                            pendingUploadCount = pendingUploadCount,
                                            walRecoveryMessage = walRecoveryMessage,
                                            preferencesState = preferencesState,
                                            activeSkinPresentation = openPackHostState.activeSkin?.let {
                                                cn.cyclestop.cyclekit.hudv2.SkinV2PresentationResolver.resolve(it)
                                            },
                                            activeSkinIsLocalFile = openPackHostState.activeSkin?.isLocalFilesystem == true,
                                            effectiveFtpWatts = effectiveFtpWatts,
                                            effectiveRiderWeightKg = effectiveRiderWeightKg,
                                            todaySnapshot = todayStatus,
                                            isOnline = isOnline,
                                            isAuthenticated = accountState.isAuthenticated,
                                            selectedCompanionSceneId = selectedTodayCompanionSceneId,
                                            onOpenCompanionScenes = {
                                                activeHomeQuickSheet = HomeQuickSheetKind.COMPANION_SCENES
                                            },
                                            onRecoverPendingWal = { recoverPendingWal() },
                                            onResumeActiveRide = {
                                                val fallbackCfg = lastKnownRideConfig ?: ActiveRideConfig(
                                                    title = featuredRoute?.title ?: "精选爬坡",
                                                    kind = RideLaunchKind.ROUTE_SIM,
                                                    worldId = featuredRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID,
                                                    segmentId = featuredRoute?.segmentId,
                                                    route = featuredRoute,
                                                    initialViewportMode = RideViewportMode.THREE_D,
                                                    ftpWatts = effectiveFtpWatts,
                                                    riderWeightKg = effectiveRiderWeightKg
                                                )
                                                activeRide = fallbackCfg
                                            },
                                            onStartFeatured3d = {
                                                launchBackSource = null
                                                val group = featuredSceneGroup
                                                if (group != null) {
                                                    launchTarget = LaunchTarget.Segment(
                                                        sceneGroup = group,
                                                        initialSegmentId = featuredRoute?.segmentId
                                                    )
                                                } else {
                                                    startRideSession(
                                                        ActiveRideConfig(
                                                            title = featuredRoute?.title ?: "精选爬坡",
                                                            kind = RideLaunchKind.ROUTE_SIM,
                                                            worldId = featuredRoute?.worldId ?: CycleKit3dProtocol.DEFAULT_WORLD_ID,
                                                            segmentId = featuredRoute?.segmentId,
                                                            route = featuredRoute,
                                                            initialViewportMode = RideViewportMode.THREE_D,
                                                            ftpWatts = effectiveFtpWatts,
                                                            riderWeightKg = effectiveRiderWeightKg
                                                        )
                                                    )
                                                }
                                            },
                                            onStartWorkoutLaunch = { workout, companionSceneId ->
                                                launchBackSource = null
                                                launchTarget = LaunchTarget.Workout(
                                                    workout = workout,
                                                    initialSceneId = companionSceneId,
                                                )
                                            },
                                            onStartSegmentLaunch = { group ->
                                                launchBackSource = null
                                                launchTarget = LaunchTarget.Segment(
                                                    sceneGroup = group,
                                                    initialSegmentId = group.defaultSegment.segmentId,
                                                )
                                            },
                                            onStartSessionLaunch = { session, companionSceneId ->
                                                launchBackSource = null
                                                val resolvedWorkout = TodayHomeModel.resolveDisplayWorkout(
                                                    session = session,
                                                    catalogWorkouts = workouts,
                                                    ftpWatts = effectiveFtpWatts,
                                                )
                                                launchTarget = LaunchTarget.Workout(
                                                    workout = resolvedWorkout,
                                                    plannedWorkoutId = session.id,
                                                    initialSceneId = companionSceneId,
                                                )
                                            },
                                            onOpenSegmentExplore = {
                                                activeHomeQuickSheet = HomeQuickSheetKind.SEGMENT_EXPLORE
                                            },
                                            onOpenRideAgain = {
                                                activeHomeQuickSheet = HomeQuickSheetKind.RIDE_AGAIN
                                            },
                                            onUploadLatestPendingRide = {
                                                val pendingRec = localRecords.firstOrNull { rec ->
                                                    scopedUploadTasks[rec.fitFilePath]?.status != FitUploadStatus.UPLOADED
                                                }
                                                if (!accountState.isAuthenticated) {
                                                    showAccountDialog = true
                                                } else if (pendingRec != null) {
                                                    uploadQueue.enqueueExplicitUpload(
                                                        fitFilePath = pendingRec.fitFilePath,
                                                        rideTitle = pendingRec.title,
                                                        ownerScope = accountState.ownerScope,
                                                    )
                                                } else {
                                                    showHistoryModal = true
                                                }
                                            },
                                            onOpenRecentReview = {
                                                val uploadedRemoteId = localRecords.firstNotNullOfOrNull { rec ->
                                                    scopedUploadTasks[rec.fitFilePath]?.remoteActivityId?.takeIf { it.isNotBlank() }
                                                }
                                                if (uploadedRemoteId != null) {
                                                    openCloudReview(uploadedRemoteId)
                                                } else {
                                                    refreshLocalCatalogAndHistory()
                                                    showHistoryModal = true
                                                }
                                            },
                                            onOpenCalendarForDate = { dayIso ->
                                                openCalendarForDate(dayIso)
                                            },
                                            onNavigateToCatalog = {
                                                requestGuardedChannelSwitch(CycleKitChannel.COURSES)
                                            },
                                            modifier = Modifier.fillMaxSize()
                                        )

                                        CycleKitChannel.COURSES -> Unit

                                        CycleKitChannel.SEGMENTS -> SegmentsScreen(
                                            sceneGroups = sceneGroups,
                                            earnedSceneIds = earnedSceneIds,
                                            localRecords = localRecords,
                                            externalFocusSceneId = segmentDetailFocusSceneId,
                                            onConsumeExternalFocusScene = { segmentDetailFocusSceneId = null },
                                            onOpenMedalsWall = { showMedalsWallSheet = true },
                                            onLaunchSegment = { group, segId ->
                                                squadJoinOnlyTarget = null
                                                squadError = null
                                                launchBackSource = null
                                                launchTarget = LaunchTarget.Segment(
                                                    sceneGroup = group,
                                                    initialSegmentId = segId,
                                                )
                                            },
                                            onRoamSegment = if (preferencesState.sceneRoamEnabled) {
                                                { group, segId ->
                                                    if (activeRide == null) {
                                                        val route = group.segments.firstOrNull { it.segmentId == segId }
                                                            ?: group.defaultSegment
                                                        persistSceneSelectionIfOpenPack(
                                                            worldOrSegmentId = route.segmentId,
                                                            route = route,
                                                        )
                                                        showSettingsModal = false
                                                        launchTarget = null
                                                        activeHomeQuickSheet = null
                                                        activeRoamSession = SceneRoamSessionConfig(
                                                            group = group,
                                                            route = route,
                                                            worldId = route.worldId,
                                                            initialAtmosphereId = SceneWeatherCatalog.resolveWeatherIdForWorld(
                                                                route.worldId,
                                                                null,
                                                                preferencesState.sceneAtmospherePreferences,
                                                            ),
                                                        )
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                            atmospherePreferences = preferencesState.sceneAtmospherePreferences,
                                            onPersistAtmosphere = { worldId, presetId ->
                                                preferencesStore.setSceneAtmospherePreference(worldId, presetId)
                                            },
                                            isLowQuality = run {
                                                val autoBase = GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
                                                val activeBase = GraphicsSettingsResolver.activeBasePreset(preferencesState.graphics, autoBase)
                                                val detail = when (preferencesState.graphics.sceneDetail) {
                                                    cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.FOLLOW_PRESET ->
                                                        GraphicsSettingsResolver.defaultSceneDetail(activeBase)
                                                    cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.LOW ->
                                                        cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.LOW
                                                    cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.MEDIUM ->
                                                        cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.MEDIUM
                                                    cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.HIGH ->
                                                        cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.HIGH
                                                }
                                                activeBase != cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset.HIGH ||
                                                    detail != cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.HIGH ||
                                                    preferencesState.graphics.renderEngine == RenderEnginePreference.WEBGPU_COMPAT
                                            },
                                            onDetailOverlayChanged = { open ->
                                                nativeChannelOverlays = if (open) {
                                                    nativeChannelOverlays + (CycleKitChannel.SEGMENTS to true)
                                                } else {
                                                    nativeChannelOverlays - CycleKitChannel.SEGMENTS
                                                }
                                            },
                                            onOpenExternalUrl = { url ->
                                                BrowserAuthLauncher.launch(this@MainActivity, url)
                                            },
                                            activeSceneSelection = openPackHostState.activeScene?.selectionKey,
                                            onSelectScenePack = { key ->
                                                openPackHostManager.selectPack(PackType.SCENE, key)
                                            },
                                            modifier = Modifier.fillMaxSize(),
                                        )

                                        else -> Unit
                                    }
                                }
                            }
                        }
                    }
                }

                // Unified LaunchModalDialog (Solo Workout/Segment & Multiplayer Squad Staging/Join)
                val activeLaunchTarget = launchTarget
                val activeSquadJoinOnly = squadJoinOnlyTarget
                if (showLaunchModal) {
                    val isFav = when (activeLaunchTarget) {
                        is LaunchTarget.Workout -> preferencesState.favoriteWorkoutIds.contains(activeLaunchTarget.workout.id)
                        is LaunchTarget.Segment, null -> false
                    }
                    val resolvedTrainerName = listOfNotNull(
                        rideState.trainerManufacturer?.takeIf { it.isNotBlank() },
                        rideState.trainerModel?.takeIf { it.isNotBlank() }
                    ).joinToString(" ").ifBlank {
                        rideState.scannedDevices
                            .firstOrNull { it.address == rideState.trainerAddress }
                            ?.name
                            ?.takeIf { it.isNotBlank() }
                            ?: rideState.trainerAddress
                            ?: "智能骑行台"
                    }
                    val routeIdentityResolver: (CatalogRoute?) -> cn.cyclestop.cyclekit.squad.SquadRouteIdentity = { route ->
                        resolveRouteIdentity(
                            routeId = route?.segmentId,
                            revision = route?.revision ?: 1,
                            contentHash = route?.contentHash
                        )
                    }
                    val handleCreateSquad: (cn.cyclestop.cyclekit.squad.SquadCreateRequest) -> Unit = { req ->
                        runSquadAction { squadService.createRoom(req) }
                    }
                    val handleInspectSquad: suspend (String) -> Result<cn.cyclestop.cyclekit.squad.SquadInspectResult> = { code ->
                        withContext(Dispatchers.IO) {
                            try {
                                Result.success(squadService.inspectRoom(code))
                            } catch (e: CancellationException) {
                                throw e
                            } catch (err: Throwable) {
                                Result.failure(err)
                            }
                        }
                    }
                    val handleJoinSquadWithConfig: (cn.cyclestop.cyclekit.squad.SquadJoinRequest, ActiveRideConfig?) -> Unit = { req, explicitCfg ->
                        runSquadAction {
                            val joined = squadService.joinRoom(req)
                            if (joined.roomPhase == SquadRoomPhase.RIDING) {
                                val cfg = resolveSquadRideConfig(
                                    routeId = joined.routeId,
                                    preferredRideKind = req.rideKind,
                                    explicitConfig = explicitCfg
                                )
                                val roomCode = joined.roomCode ?: req.roomCode
                                withContext(Dispatchers.Main) {
                                    if (cfg.ftpWatts > 0 && effectiveFtp.source == EffectiveFtpSource.LOCAL_PREFERENCE) {
                                        preferencesStore.setFtpWatts(cfg.ftpWatts)
                                    }
                                    val launchKey = "riding:$roomCode"
                                    if (activeRide == null && !isStartingRide && lastAutoLaunchedSquadKey != launchKey) {
                                        lastAutoLaunchedSquadKey = launchKey
                                        launchTarget = null
                                        squadJoinOnlyTarget = null
                                        squadError = null
                                        startRideSession(cfg)
                                    }
                                }
                            }
                        }
                    }
                    val handleJoinSquad: (cn.cyclestop.cyclekit.squad.SquadJoinRequest) -> Unit = { req ->
                        handleJoinSquadWithConfig(req, null)
                    }
                    val handleSquadSetReady: (cn.cyclestop.cyclekit.squad.SquadSetReadyRequest) -> Unit = { req ->
                        runSquadAction { squadService.setReady(req) }
                    }
                    val handleSquadUpsertPacer: (cn.cyclestop.cyclekit.squad.SquadPacerUpsertRequest) -> Unit = { req ->
                        runSquadAction { squadService.upsertPacer(req) }
                    }
                    val handleSquadKick: (cn.cyclestop.cyclekit.squad.SquadKickRequest) -> Unit = { req ->
                        runSquadAction { squadService.kick(req) }
                    }
                    val handleSquadStartRide: () -> Unit = {
                        runSquadAction { squadService.startRide() }
                    }
                    val handleSquadLeaveRoom: () -> Unit = {
                        squadService.leaveBestEffort()
                        squadLaunchConfig = null
                        squadError = null
                    }
                    val handleDismissLaunch: () -> Unit = {
                        launchTarget = null
                        launchBackSource = null
                        squadJoinOnlyTarget = null
                        squadError = null
                    }
                    LaunchModalDialog(
                        target = activeLaunchTarget,
                        sceneGroups = sceneGroups,
                        earnedSceneIds = earnedSceneIds,
                        defaultFtpWatts = effectiveFtpWatts,
                        defaultRiderWeightKg = effectiveRiderWeightKg,
                        trainerConnected = rideState.trainerAddress != null,
                        trainerName = resolvedTrainerName,
                        hrConnected = rideState.hrAddress != null,
                        simSupported = rideState.trainerSimSupported && rideState.controlDisabledReason == null,
                        isFavorite = isFav,
                        onToggleFavorite = if (activeLaunchTarget is LaunchTarget.Workout) {
                            { workoutId: String -> preferencesStore.toggleFavoriteWorkout(workoutId) }
                        } else {
                            null
                        },
                        onDismiss = handleDismissLaunch,
                        onOpenDevicesForPendingLaunch = { req ->
                            pendingLaunch = req
                            launchTarget = null
                            squadJoinOnlyTarget = null
                            activeTopSheetTab = TopSheetTab.DEVICES
                        },
                        onOpenDevices = {
                            activeTopSheetTab = TopSheetTab.DEVICES
                        },
                        onStartRide = { config ->
                            if (effectiveFtp.source == EffectiveFtpSource.LOCAL_PREFERENCE) {
                                preferencesStore.setFtpWatts(config.ftpWatts)
                            }
                            launchTarget = null
                            squadJoinOnlyTarget = null
                            pendingLaunch = null
                            startRideSession(config)
                        },
                        initialSquadMode = activeLaunchTarget == null || squadView.isInStagingOrLaunching,
                        initialRoomCode = activeSquadJoinOnly?.initialRoomCode ?: squadView.roomCode.orEmpty(),
                        isOnline = isOnline,
                        isAuthenticated = accountState.isAuthenticated,
                        squadView = squadView,
                        squadError = squadError,
                        squadBusy = squadBusy,
                        workouts = workouts,
                        onCreateSquadRoom = handleCreateSquad,
                        onInspectSquadRoom = handleInspectSquad,
                        onJoinSquadRoom = handleJoinSquad,
                        onJoinSquadRoomWithConfig = handleJoinSquadWithConfig,
                        onSquadSetReady = handleSquadSetReady,
                        onSquadUpsertPacer = handleSquadUpsertPacer,
                        onSquadKick = handleSquadKick,
                        onSquadStartRide = handleSquadStartRide,
                        onSquadLeaveRoom = handleSquadLeaveRoom,
                        onSquadRequestLogin = { showAccountDialog = true },
                        onSquadLaunchConfigChange = { squadLaunchConfig = it },
                        resolveRouteIdentityOverride = routeIdentityResolver,
                        atmospherePreferences = preferencesState.sceneAtmospherePreferences,
                        onPersistAtmosphere = { worldId, presetId ->
                            preferencesStore.setSceneAtmospherePreference(worldId, presetId)
                        },
                        isLowQuality = run {
                            val autoBase = GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
                            val activeBase = GraphicsSettingsResolver.activeBasePreset(preferencesState.graphics, autoBase)
                            val detail = when (preferencesState.graphics.sceneDetail) {
                                cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.FOLLOW_PRESET ->
                                    GraphicsSettingsResolver.defaultSceneDetail(activeBase)
                                cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.LOW ->
                                    cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.LOW
                                cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.MEDIUM ->
                                    cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.MEDIUM
                                cn.cyclestop.cyclekit.ui.theme.SceneDetailPreference.HIGH ->
                                    cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.HIGH
                            }
                            activeBase != cn.cyclestop.cyclekit.ui.theme.BaseGraphicsPreset.HIGH ||
                                detail != cn.cyclestop.cyclekit.ui.theme.EffectiveSceneDetail.HIGH ||
                                preferencesState.graphics.renderEngine == RenderEnginePreference.WEBGPU_COMPAT
                        },
                        backLabel = when (launchBackSource) {
                            HomeQuickSheetKind.SEGMENT_EXPLORE -> "重选赛段"
                            HomeQuickSheetKind.RIDE_AGAIN -> "返回再次重温"
                            HomeQuickSheetKind.COMPANION_SCENES, null -> null
                        },
                        onBackToPicker = launchBackSource?.let { source ->
                            {
                                launchTarget = null
                                squadJoinOnlyTarget = null
                                launchBackSource = null
                                activeHomeQuickSheet = source
                            }
                        },
                    )
                }

                // Today Quick Picker Vaul Bottom Sheets (赛段探索 / 再次重温)
                when (activeHomeQuickSheet) {
                    HomeQuickSheetKind.SEGMENT_EXPLORE -> SegmentExploreBottomSheet(
                        sceneGroups = sceneGroups,
                        earnedSceneIds = earnedSceneIds,
                        onSelectSegment = { group ->
                            persistSceneSelectionIfOpenPack(
                                worldOrSegmentId = group.defaultSegment.segmentId,
                                route = group.defaultSegment,
                            )
                            activeHomeQuickSheet = null
                            launchBackSource = HomeQuickSheetKind.SEGMENT_EXPLORE
                            launchTarget = LaunchTarget.Segment(
                                sceneGroup = group,
                                initialSegmentId = group.defaultSegment.segmentId,
                            )
                        },
                        onNavigateAllSegments = {
                            requestGuardedChannelSwitch(CycleKitChannel.SEGMENTS)
                        },
                        onDismiss = { activeHomeQuickSheet = null },
                    )

                    HomeQuickSheetKind.RIDE_AGAIN -> RideAgainBottomSheet(
                        localRecords = localRecords,
                        workouts = workouts,
                        sceneGroups = sceneGroups,
                        effectiveFtpWatts = effectiveFtpWatts,
                        onSelectWorkout = { workout ->
                            activeHomeQuickSheet = null
                            launchBackSource = HomeQuickSheetKind.RIDE_AGAIN
                            launchTarget = LaunchTarget.Workout(workout = workout)
                        },
                        onSelectSegment = { group ->
                            activeHomeQuickSheet = null
                            launchBackSource = HomeQuickSheetKind.RIDE_AGAIN
                            launchTarget = LaunchTarget.Segment(
                                sceneGroup = group,
                                initialSegmentId = group.defaultSegment.segmentId,
                            )
                        },
                        onNavigateAllWorkouts = {
                            requestGuardedChannelSwitch(CycleKitChannel.COURSES)
                        },
                        onNavigateAllSegments = {
                            requestGuardedChannelSwitch(CycleKitChannel.SEGMENTS)
                        },
                        onDismiss = { activeHomeQuickSheet = null },
                    )

                    HomeQuickSheetKind.COMPANION_SCENES -> CompanionSceneQuickSheet(
                        sceneGroups = sceneGroups,
                        selectedSceneId = selectedTodayCompanionSceneId,
                        onSelectSceneId = { sceneId ->
                            selectedTodayCompanionSceneId = sceneId
                            persistSceneSelectionIfOpenPack(sceneId)
                        },
                        onDismiss = { activeHomeQuickSheet = null },
                    )

                    null -> Unit
                }

                // 5x2 Metal Medals Wall Vaul Bottom Sheet (triggered from Segments topbar 🏅 X/10)
                if (showMedalsWallSheet) {
                    MedalsWallSheet(
                        sceneGroups = sceneGroups,
                        earnedSceneIds = earnedSceneIds,
                        onSelectScene = { group ->
                            segmentDetailFocusSceneId = group.sceneId
                            if (selectedChannel != CycleKitChannel.SEGMENTS) {
                                requestGuardedChannelSwitch(CycleKitChannel.SEGMENTS)
                            }
                        },
                        onDismiss = { showMedalsWallSheet = false },
                    )
                }

                // Authoritative Top Pull-Down Sheet (Today Pulse + Full BLE Devices State Machine)
                val currentTopTab = activeTopSheetTab
                if (currentTopTab != null) {
                    TopPullDownSheet(
                        selectedTab = currentTopTab,
                        onSelectTab = { nextTab ->
                            activeTopSheetTab = nextTab
                            if (nextTab == TopSheetTab.PULSE) {
                                refreshTodayStatusBestEffort(force = false)
                            }
                        },
                        todaySnapshot = todayStatus,
                        isAuthenticated = accountState.isAuthenticated,
                        isOnline = isOnline,
                        isRefreshingToday = isRefreshingTodayStatus,
                        effectiveFtpWatts = effectiveFtpWatts,
                        effectiveRiderWeightKg = effectiveRiderWeightKg,
                        rideState = rideState,
                        pendingLaunch = pendingLaunch,
                        isScanning = isScanningBle,
                        onRefreshToday = { refreshTodayStatusBestEffort(force = true) },
                        onSignIn = {
                            if (!BuildConfig.IS_DEMO_PACK_MODE && resolvedCloudConfig.capabilities.oauthLogin) {
                                accountController.startLogin(this@MainActivity)
                            } else {
                                showAccountDialog = true
                            }
                        },
                        onRequestPermissions = { requestRequiredBlePermissions() },
                        onStartScan = {
                            isScanningBle = true
                            if (resolvedCloudConfig.isRigSimActive) {
                                rideConnection.dispatchCommandJson(
                                    RigSimContract.buildAutoConnectCommandJson(includeHr = true)
                                )
                            }
                            rideConnection.startScan()
                        },
                        onStopScan = {
                            isScanningBle = false
                            rideConnection.stopScan()
                        },
                        onConnectTrainer = { rideConnection.connectFtmsTrainer(it) },
                        onConnectHr = { rideConnection.connectHrSensor(it) },
                        onConnectCps = { rideConnection.connectCpsSensor(it) },
                        onConnectCsc = { rideConnection.connectCscSensor(it) },
                        onSetControllableEnabled = { rideConnection.setControllableEnabled(it) },
                        onSetSafetyMaxErgWatts = { rideConnection.setSafetyMaxErgWatts(it) },
                        onDisconnectDevice = { addr -> rideConnection.disconnectDevice(addr) },
                        onDisconnectAll = { rideConnection.disconnectAll() },
                        onContinuePendingLaunch = { cfg ->
                            if (cfg.ftpWatts > 0 && effectiveFtp.source == EffectiveFtpSource.LOCAL_PREFERENCE) {
                                preferencesStore.setFtpWatts(cfg.ftpWatts)
                            }
                            activeTopSheetTab = null
                            pendingLaunch = null
                            startRideSession(cfg)
                        },
                        onClearPendingLaunch = { pendingLaunch = null },
                        onDismiss = {
                            if (isScanningBle) {
                                isScanningBle = false
                                rideConnection.stopScan()
                            }
                            activeTopSheetTab = null
                        },
                    )
                }

                // Independent QY Avatar Personal & System Vaul Sheet
                if (showAvatarSheet) {
                    AvatarAccountSheet(
                        accountState = accountState,
                        isOnline = isOnline,
                        effectiveFtpWatts = effectiveFtpWatts,
                        effectiveRiderWeightKg = effectiveRiderWeightKg,
                        riderAppearance = preferencesState.riderAppearance,
                        pendingLocalFitCount = pendingUploadCount,
                        pendingWalCount = pendingWals.size,
                        isLogoutDisabled = isEngineActivityActive || isSquadCountdownActive || squadView.isInStagingOrLaunching,
                        showUpdateDot = false,
                        onRetryCloudConnection = {
                            refreshAthleteProfileBestEffort(force = true)
                            refreshTodayStatusBestEffort(force = true)
                        },
                        onLoginClick = { showAccountDialog = true },
                        onLogoutClick = { performFullLogout() },
                        onEditNickname = { if (!BuildConfig.IS_DEMO_PACK_MODE) showNicknameDialog = true },
                        onOpenRiderGarage = { showRiderGarageSheet = true },
                        onOpenMeSubRoute = { subRoute -> requestOpenMeSubRoute(subRoute) },
                        onOpenLocalHistory = {
                            refreshLocalCatalogAndHistory()
                            showHistoryModal = true
                        },
                        onOpenSettings = {
                            refreshAthleteProfileBestEffort(force = false)
                            showSettingsModal = true
                        },
                        onOpenFeedback = { if (!BuildConfig.IS_DEMO_PACK_MODE) showFeedbackSheet = true },
                        onOpenOflLicense = { showOflLicenseDialog = true },
                        onOpenAboutAndNotices = { showAboutNoticesDialog = true },
                        onDismiss = { showAvatarSheet = false },
                    )
                }

                // Native 2D Rider Garage Sheet (persisted & forwarded into 3D ride WebView)
                if (showRiderGarageSheet) {
                    RiderGarageSheet(
                        currentAppearance = preferencesState.riderAppearance,
                        onSave = { updated -> preferencesStore.setRiderAppearance(updated) },
                        onDismiss = { showRiderGarageSheet = false },
                        riderPacks = openPackHostState.snapshot.riders,
                        activeRiderPack = openPackHostState.activeRider,
                        activeRiderBinding = openPackHostState.activeRiderBinding,
                        activeRiderSelection = openPackHostState.activeRider?.selectionKey,
                        rideFrozen = openPackHostState.rideFrozen,
                        riderFallbackNotice = openPackHostState.fallbackNotices[PackType.RIDER],
                        onSelectRiderPack = { key -> openPackHostManager.selectPack(PackType.RIDER, key) },
                        onOpenExternalUrl = { url -> BrowserAuthLauncher.launch(this@MainActivity, url) },
                    )
                }

                // Feedback & Redacted Diagnostics Sheet
                if (showFeedbackSheet) {
                    FeedbackSheet(
                        context = this@MainActivity,
                        rideState = rideState,
                        isAuthenticated = accountState.isAuthenticated,
                        feedbackClient = feedbackClient,
                        onDismiss = { showFeedbackSheet = false },
                        recentRenderSummaries = preferencesState.recentRenderSummaries,
                    )
                }

                // Independent About / Acknowledgments & THIRD_PARTY_NOTICES Dialog
                if (showAboutNoticesDialog) {
                    val oflTextForAbout = remember {
                        CycleStopFontProvider.oflLicenseRawResId?.let { resId ->
                            runCatching {
                                resources.openRawResource(resId)
                                    .bufferedReader(Charsets.UTF_8)
                                    .use { it.readText() }
                            }.getOrNull()
                        }
                    }
                    OpenPacksAboutDialog(
                        hostState = openPackHostState,
                        oflLicenseText = oflTextForAbout,
                        onOpenExternalUrl = { url -> BrowserAuthLauncher.launch(this@MainActivity, url) },
                        onDismiss = { showAboutNoticesDialog = false },
                    )
                }

                // SIL OFL-1.1 Open Font License Viewer Dialog (official mode only)
                if (showOflLicenseDialog) {
                    val licenseText = remember {
                        CycleStopFontProvider.oflLicenseRawResId?.let { resId ->
                            runCatching {
                                resources.openRawResource(resId)
                                    .bufferedReader(Charsets.UTF_8)
                                    .use { it.readText() }
                            }.getOrNull()
                        } ?: "当前公开示范模式仅使用系统字体，不包含捆绑字体文件。"
                    }
                    AlertDialog(
                        onDismissRequest = { showOflLicenseDialog = false },
                        title = { Text("开源字体许可（SIL OFL-1.1）", fontWeight = FontWeight.Bold) },
                        text = {
                            Column(
                                modifier = Modifier
                                    .heightIn(max = 360.dp)
                                    .verticalScroll(rememberScrollState()),
                            ) {
                                Text(text = licenseText, fontSize = 11.sp, lineHeight = 16.sp)
                            }
                        },
                        confirmButton = {
                            TextButton(onClick = { showOflLicenseDialog = false }) {
                                Text("关闭")
                            }
                        },
                    )
                }

                // Global Settings & Diagnostics Modal
                if (showSettingsModal) {
                    SettingsModalDialog(
                        ftpWatts = preferencesState.ftpWatts,
                        riderWeightKg = preferencesState.riderWeightKg,
                        darkTheme = effectiveDarkTheme,
                        heroArt = preferencesState.heroArt,
                        rideState = rideState,
                        showDebugLabEntry = isDebugLabAvailable,
                        onSetFtpWatts = { preferencesStore.setFtpWatts(it) },
                        onSetRiderWeightKg = { preferencesStore.setRiderWeightKg(it) },
                        onSetDarkTheme = { preferencesStore.setDarkTheme(it) },
                        onSetHeroArt = { preferencesStore.setHeroArt(it) },
                        onSetControllableEnabled = { rideConnection.setControllableEnabled(it) },
                        onSetSafetyMaxErgWatts = { rideConnection.setSafetyMaxErgWatts(it) },
                        onOpenDebugLab = {
                            showSettingsModal = false
                            showDebugLab = true
                        },
                        onDismiss = { showSettingsModal = false },
                        effectiveFtp = effectiveFtp,
                        effectiveRiderWeight = effectiveWeight,
                        athleteFtpOutOfRange = accountState.athleteFtpOutOfRange,
                        isAuthenticated = accountState.isAuthenticated,
                        isRefreshingAthleteProfile = isRefreshingAthleteProfile,
                        onRefreshAthleteProfile = { refreshAthleteProfileBestEffort(force = true) },
                        preferred3dQuality = preferencesState.preferred3dQuality,
                        onSetPreferred3dQuality = { preferencesStore.setPreferred3dQuality(it) },
                        defaultViewport = preferencesState.defaultViewport,
                        onSetDefaultViewport = { preferencesStore.setDefaultViewport(it) },
                        onOpenOflLicense = {
                            showSettingsModal = false
                            showOflLicenseDialog = true
                        },
                        sceneRoamEnabled = preferencesState.sceneRoamEnabled,
                        onSetSceneRoamEnabled = { preferencesStore.setSceneRoamEnabled(it) },
                        onStartSceneRoam = if (preferencesState.sceneRoamEnabled) {
                            sceneGroups.firstOrNull()?.let { defaultGroup ->
                                {
                                    if (activeRide == null) {
                                        val route = defaultGroup.defaultSegment
                                        persistSceneSelectionIfOpenPack(
                                            worldOrSegmentId = route.segmentId,
                                            route = route,
                                        )
                                        showSettingsModal = false
                                        launchTarget = null
                                        activeHomeQuickSheet = null
                                        activeRoamSession = SceneRoamSessionConfig(
                                            group = defaultGroup,
                                            route = route,
                                            worldId = route.worldId,
                                            initialAtmosphereId = SceneWeatherCatalog.resolveWeatherIdForWorld(
                                                route.worldId,
                                                null,
                                                preferencesState.sceneAtmospherePreferences,
                                            ),
                                        )
                                    }
                                }
                            }
                        } else {
                            null
                        },
                        graphics = preferencesState.graphics,
                        graphicsRuntime = preferencesState.graphicsRuntime,
                        deviceMaxPixels = deviceMaxPixels,
                        isRideActive = activeRide != null,
                        onUpdateGraphics = { updated -> preferencesStore.setGraphics(updated) },
                        skinPacks = openPackHostState.snapshot.skins,
                        activeSkinSelection = openPackHostState.activeSkin?.selectionKey,
                        lightSkinSelection = openPackHostState.lightSkin?.selectionKey,
                        darkSkinSelection = openPackHostState.darkSkin?.selectionKey,
                        themeMode = preferencesState.themeMode,
                        onSetThemeMode = { mode -> preferencesStore.setThemeMode(mode, systemIsDark) },
                        onSelectSkinForSlot = { isDarkSlot, key -> openPackHostManager.selectSkinForSlot(isDarkSlot, key) },
                        skinFallbackNotice = openPackHostState.fallbackNotices[PackType.SKIN],
                        onSelectSkinPack = { key -> openPackHostManager.selectPack(PackType.SKIN, key) },
                        hudPacks = openPackHostState.snapshot.huds,
                        activeHudSelection = openPackHostState.activeHud?.selectionKey,
                        hudFallbackNotice = openPackHostState.fallbackNotices[PackType.HUD],
                        onSelectHudPack = { key -> openPackHostManager.selectPack(PackType.HUD, key) },
                        onOpenAboutAndNotices = {
                            showSettingsModal = false
                            showAboutNoticesDialog = true
                        },
                        onOpenExternalUrl = { url -> BrowserAuthLauncher.launch(this@MainActivity, url) },
                    )
                }

                // Local Ride Records & FIT Upload Modal
                if (showHistoryModal) {
                    HistoryModalDialog(
                        records = localRecords,
                        pendingWalRecords = pendingWals,
                        uploadTasks = scopedUploadTasks,
                        onRefresh = { refreshLocalCatalogAndHistory() },
                        onRecoverPendingWal = { recoverPendingWal() },
                        onExplicitUpload = { rec ->
                            if (!accountState.isAuthenticated) {
                                showAccountDialog = true
                            } else {
                                uploadQueue.enqueueExplicitUpload(
                                    fitFilePath = rec.fitFilePath,
                                    rideTitle = rec.title,
                                    ownerScope = accountState.ownerScope
                                )
                            }
                        },
                        onRetryUpload = { path -> uploadQueue.retryTask(path) },
                        onDeleteRecord = { rec -> deleteLocalRideAndSync(activityId = rec.id) },
                        onOpenCloudReview = { remoteId -> openCloudReview(remoteId) },
                        onDismiss = { showHistoryModal = false }
                    )
                }

                // Ride Start Guard Dialog
                if (rideStartErrorCode != null) {
                    val errCode = rideStartErrorCode!!
                    val errDetail = rideStartErrorDetail.orEmpty()
                    val pendingCfg = rideStartPendingConfig
                    when (errCode) {
                        RideStartOrchestrator.ERROR_TRAINER_NOT_CONNECTED -> {
                            AlertDialog(
                                onDismissRequest = {
                                    rideStartErrorCode = null
                                    rideStartErrorDetail = null
                                },
                                title = { Text("请先连接骑行台", fontWeight = FontWeight.Bold) },
                                text = { Text(errDetail) },
                                confirmButton = {
                                    Button(
                                        onClick = {
                                            rideStartErrorCode = null
                                            rideStartErrorDetail = null
                                            if (pendingCfg != null) {
                                                pendingLaunch = PendingLaunchRequest(
                                                    kind = pendingCfg.kind,
                                                    title = pendingCfg.title,
                                                    sceneLabel = pendingCfg.worldId,
                                                    config = pendingCfg
                                                )
                                            }
                                            activeTopSheetTab = TopSheetTab.DEVICES
                                        }
                                    ) {
                                        Text("去连接设备")
                                    }
                                },
                                dismissButton = {
                                    TextButton(
                                        onClick = {
                                            rideStartErrorCode = null
                                            rideStartErrorDetail = null
                                        }
                                    ) {
                                        Text("取消")
                                    }
                                }
                            )
                        }

                        RideStartOrchestrator.ERROR_ACTIVITY_ALREADY_ACTIVE -> {
                            AlertDialog(
                                onDismissRequest = {
                                    rideStartErrorCode = null
                                    rideStartErrorDetail = null
                                },
                                title = { Text("已有进行中的骑行会话", fontWeight = FontWeight.Bold) },
                                text = { Text(errDetail) },
                                confirmButton = {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        OutlinedButton(
                                            onClick = {
                                                rideStartErrorCode = null
                                                rideStartErrorDetail = null
                                                coroutineScope.launch {
                                                    withContext(Dispatchers.IO) {
                                                        rideConnection.finishActiveRideAndRelease("user_reset_active")
                                                    }
                                                    refreshLocalCatalogAndHistory()
                                                }
                                            }
                                        ) {
                                            Text("结束并卸阻旧会话")
                                        }
                                        val resumeCfg = lastKnownRideConfig ?: pendingCfg
                                        if (resumeCfg != null) {
                                            Button(
                                                onClick = {
                                                    rideStartErrorCode = null
                                                    rideStartErrorDetail = null
                                                    activeRide = resumeCfg
                                                }
                                            ) {
                                                Text("恢复进入座舱")
                                            }
                                        }
                                    }
                                },
                                dismissButton = {
                                    TextButton(
                                        onClick = {
                                            rideStartErrorCode = null
                                            rideStartErrorDetail = null
                                        }
                                    ) {
                                        Text("取消")
                                    }
                                }
                            )
                        }

                        else -> {
                            AlertDialog(
                                onDismissRequest = {
                                    rideStartErrorCode = null
                                    rideStartErrorDetail = null
                                },
                                title = { Text("开骑启动失败", fontWeight = FontWeight.Bold) },
                                text = { Text("$errCode: $errDetail") },
                                confirmButton = {
                                    TextButton(
                                        onClick = {
                                            rideStartErrorCode = null
                                            rideStartErrorDetail = null
                                        }
                                    ) {
                                        Text("知道了")
                                    }
                                }
                            )
                        }
                    }
                }

                // Account Nickname Editor Dialog (Desktop Design v2 parity)
                if (showNicknameDialog) {
                    AccountNicknameDialog(
                        currentNickname = accountState.displayName,
                        isAuthenticated = accountState.isAuthenticated,
                        onSave = { newName ->
                            val result = accountController.updateNickname(newName)
                            if (result.isSuccess) {
                                squadService.notifyProfileUpdated()
                            }
                            result
                        },
                        onDismiss = { showNicknameDialog = false }
                    )
                }

                // Guarded Squad Exit Confirmation Dialog (Staging Room / 8s Countdown channel switch protection)
                if (pendingGuardedExitChannel != null || pendingGuardedMeSubRoute != null) {
                    val targetCh = pendingGuardedExitChannel
                    val targetMe = pendingGuardedMeSubRoute
                    AlertDialog(
                        onDismissRequest = {
                            pendingGuardedExitChannel = null
                            pendingGuardedMeSubRoute = null
                        },
                        title = { Text("确认退出当前团骑房间？", fontWeight = FontWeight.Bold) },
                        text = { Text("切换页面将离开当前多人团骑房间并取消发车准备。") },
                        confirmButton = {
                            Button(
                                onClick = {
                                    pendingGuardedExitChannel = null
                                    pendingGuardedMeSubRoute = null
                                    squadService.leaveBestEffort()
                                    squadLaunchConfig = null
                                    launchTarget = null
                                    squadJoinOnlyTarget = null
                                    squadError = null
                                    if (targetMe != null) {
                                        activeMeSubRoute = targetMe
                                    } else if (targetCh != null) {
                                        commitChannelSwitch(targetCh)
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = CycleStopTheme.colors.red),
                            ) {
                                Text("确认退出", color = Color.White, fontWeight = FontWeight.Bold)
                            }
                        },
                        dismissButton = {
                            TextButton(
                                onClick = {
                                    pendingGuardedExitChannel = null
                                    pendingGuardedMeSubRoute = null
                                },
                            ) {
                                Text("留在房间")
                            }
                        },
                    )
                }

                // Multiplayer Squad Kicked Notice Dialog
                val kickedMsg = squadKickedNotice
                if (kickedMsg != null) {
                    AlertDialog(
                        onDismissRequest = { squadKickedNotice = null },
                        title = { Text("已离开多人小队", fontWeight = FontWeight.Bold) },
                        text = { Text(kickedMsg) },
                        confirmButton = {
                            TextButton(onClick = { squadKickedNotice = null }) {
                                Text("知道了")
                            }
                        }
                    )
                }

                // OAuth 2.1 Account Dialog (triggered when unauthenticated user clicks Upload)
                if (showAccountDialog) {
                    AccountSessionDialog(
                        accountState = accountState,
                        oauthLoginEnabled = BuildConfig.IS_DEMO_PACK_MODE || resolvedCloudConfig.capabilities.oauthLogin,
                        cloudMode = resolvedCloudConfig.cloudMode,
                        onLogin = {
                            if (BuildConfig.IS_DEMO_PACK_MODE) enableCommunity()
                            if (resolvedCloudConfig.capabilities.oauthLogin) {
                                val launched = accountController.startLogin(this@MainActivity)
                                if (launched is BrowserAuthLauncher.LaunchResult.Failed && BuildConfig.IS_DEMO_PACK_MODE) disableCommunity()
                            }
                        },
                        onRefresh = {
                            if (resolvedCloudConfig.capabilities.oauthLogin) {
                                coroutineScope.launch {
                                    accountController.refreshNow()
                                    accountController.refreshProfile()
                                    accountController.refreshAthleteProfile()
                                }
                            }
                        },
                        onLogout = {
                            performFullLogout()
                        },
                        onDismiss = {
                            if (!accountState.isAuthenticated && BuildConfig.IS_DEMO_PACK_MODE) {
                                accountController.cancelLogin()
                                disableCommunity()
                            }
                            accountController.clearError()
                            showAccountDialog = false
                        }
                    )
                }
            }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        rideConnection.bind()
    }

    override fun onResume() {
        super.onResume()
        activityResumeTickState.intValue += 1
        // Always dismiss the floating bike computer when MainActivity returns to foreground
        // (via overlay Restore button, persistent ride notification, or Recents) and resume 3D.
        rideConnection.hideFloatingBikeComputer()
    }

    override fun onStop() {
        super.onStop()
        rideConnection.unbind()
    }

    override fun onDestroy() {
        super.onDestroy()
        unregisterNetworkMonitor()
        runCatching { localRideDeleteScope.cancel() }
        runCatching { squadService.dispose() }
        runCatching { embeddedWebControllerState.value?.destroyCurrentWebView() }
        runCatching { embeddedBridge.dispose() }
        runCatching { uploadQueue.close() }
    }

    private fun deleteLocalRideAndSync(
        activityId: String,
        onComplete: ((LocalRideActionBridgeOutcome) -> Unit)? = null,
    ) {
        val ownerScope = accountController.state.value.ownerScope
        val generation = accountController.generation
        localRideDeleteScope.launch {
            val outcome = localRideDeletionCoordinator.deleteAndRescan(
                activityId = activityId,
                ownerScope = ownerScope,
                isRecording = { _, _ ->
                    val st = rideConnection.state.value.activityState
                    currentActiveRideConfigRef != null &&
                        (st == "running" || st == "paused" || st == "created" || st == "waiting_for_motion" || st == "ending")
                },
            )
            mainHandler.post {
                if (accountController.state.value.ownerScope != ownerScope || generation != accountController.generation) return@post
                localRecordsState.value = outcome.updatedRecords
                pendingWalsState.value = outcome.updatedWals
                pushUpdatedPendingLocalRidesToWeb(outcome.pendingLocalRidesJson)
                onComplete?.invoke(outcome.bridgeOutcome)
            }
        }
    }

    private fun pushUpdatedPendingLocalRidesToWeb(pendingArr: JSONArray) {
        val controller = embeddedWebControllerState.value ?: return
        val base = latestShellContextJson?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        base.put("localPendingRides", pendingArr)
        val nextJson = base.toString()
        latestShellContextJson = nextJson
        controller.pushShellContext(nextJson)
    }

    private fun extractPhysicalDisplayCutoutInfo(
        decorView: android.view.View,
        density: Float,
    ): PhysicalDisplayCutoutInfo {
        val safeDensity = density.coerceAtLeast(1f)
        val rootCutout = decorView.rootWindowInsets?.displayCutout
        val displayCutout = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            runCatching { display?.cutout }.getOrNull()
        } else {
            null
        }
        val leftPx = maxOf(
            rootCutout?.safeInsetLeft ?: 0,
            displayCutout?.safeInsetLeft ?: 0,
        )
        val rightPx = maxOf(
            rootCutout?.safeInsetRight ?: 0,
            displayCutout?.safeInsetRight ?: 0,
        )
        val leftRect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            rootCutout?.boundingRectLeft?.takeIf { !it.isEmpty }
                ?: displayCutout?.boundingRectLeft?.takeIf { !it.isEmpty }
        } else {
            null
        }
        if (leftPx <= 0 && rightPx <= 0 && leftRect == null) {
            return PhysicalDisplayCutoutInfo.NONE
        }
        val effectiveLeftPx = maxOf(leftPx, leftRect?.width() ?: 0)
        return PhysicalDisplayCutoutInfo(
            leftInsetDp = effectiveLeftPx / safeDensity,
            leftHoleTopDp = if (leftRect != null) leftRect.top / safeDensity else 0f,
            leftHoleBottomDp = if (leftRect != null) leftRect.bottom / safeDensity else 0f,
            rightInsetDp = rightPx / safeDensity,
        )
    }

    private fun registerNetworkMonitor() {
        val cm = applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        connectivityManager = cm
        if (cm == null) {
            isOnlineState.value = true
            return
        }
        fun refreshOnline(): Boolean {
            val active = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(active) ?: return false
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        }
        isOnlineState.value = runCatching { refreshOnline() }.getOrDefault(true)
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post { isOnlineState.value = true }
            }

            override fun onLost(network: Network) {
                mainHandler.post {
                    isOnlineState.value = runCatching { refreshOnline() }.getOrDefault(false)
                }
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                val hasInternet = networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                mainHandler.post { isOnlineState.value = hasInternet }
            }
        }
        networkCallback = cb
        runCatching { cm.registerDefaultNetworkCallback(cb) }
    }

    private fun unregisterNetworkMonitor() {
        val cm = connectivityManager
        val cb = networkCallback
        networkCallback = null
        connectivityManager = null
        if (cm != null && cb != null) {
            runCatching { cm.unregisterNetworkCallback(cb) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        rideConnection.hideFloatingBikeComputer()
        PlatformOriginResolver.applyLaunchIntentOverride(applicationContext, intent)
        captureOAuthCallbackIfPresent(intent)
    }

    private fun captureOAuthCallbackIfPresent(intent: Intent?) {
        val data = intent?.data ?: return
        val raw = data.toString()
        if ((accountController.hasPendingLogin() && MobileOAuthClient.isCycleKitOAuthCallbackUri(raw)) ||
            (resolvedCloudConfig.capabilities.embeddedWeb && EmbeddedFetchAllowlist.isIntervalsCallbackUrl(raw))) {
            pendingOAuthUriState.value = data
        }
    }

    private fun requestRequiredBlePermissions() {
        // In RigSim mode, never request physical Bluetooth permissions or touch system BLE stack.
        if (resolvedCloudConfig.isRigSimActive) {
            rideConnection.refreshDiagnostics()
            return
        }
        val permissions = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                add(Manifest.permission.BLUETOOTH_SCAN)
                add(Manifest.permission.BLUETOOTH_CONNECT)
            } else {
                add(Manifest.permission.ACCESS_FINE_LOCATION)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permissionLauncher.launch(permissions.toTypedArray())
    }
}

@Composable
private fun AccountSessionDialog(
    accountState: AccountSessionState,
    oauthLoginEnabled: Boolean = true,
    cloudMode: AndroidCloudMode = AndroidCloudMode.OFFICIAL,
    onLogin: () -> Unit,
    onRefresh: () -> Unit,
    onLogout: () -> Unit,
    onDismiss: () -> Unit
) {
    val cs = CycleStopTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                text = if (cloudMode == AndroidCloudMode.OFFLINE) "离线访客模式（NoCloud）" else "CycleStop 账号（OAuth 2.1）",
                fontWeight = FontWeight.Bold
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (BuildConfig.IS_DEMO_PACK_MODE) Text(cn.cyclestop.cyclekit.auth.CommunityOAuthConfig.LABEL)
                Text("当前身份：${accountState.displayName}（${if (accountState.isAuthenticated) "已登录" else "离线游客"}）")
                Text("数据域：${accountState.ownerScope}", fontSize = 12.sp, color = cs.ink2)
                if (cloudMode == AndroidCloudMode.OFFLINE) {
                    Text(
                        text = "当前离线。登录后可同步课程与计划，只有主动选择上传才会发送骑行文件。",
                        fontSize = 12.sp,
                        color = cs.ink2
                    )
                } else {
                    if (!accountState.tokenMaskedPreview.isNullOrBlank()) {
                        Text("凭证摘要：${accountState.tokenMaskedPreview}", fontSize = 12.sp, color = cs.ink2)
                    }
                    if (!accountState.lastError.isNullOrBlank()) {
                        Text("提示：${accountState.lastError}", fontSize = 12.sp, color = cs.red)
                    }
                    Text(
                        text = "离线游客也可 100% 离线骑行并保存本地 .fit 文件；登录后可在结算页或训练记录页显式上传至云端。",
                        fontSize = 12.sp,
                        color = cs.ink2
                    )
                }
            }
        },
        confirmButton = {
            if (!oauthLoginEnabled) {
                TextButton(onClick = onDismiss) {
                    Text("知道了")
                }
            } else if (accountState.isAuthenticated) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onRefresh, enabled = !accountState.isBusy) {
                        Text("刷新令牌")
                    }
                    Button(
                        onClick = onLogout,
                        enabled = !accountState.isBusy,
                        colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = Color.White)
                    ) {
                        Text("安全登出")
                    }
                }
            } else {
                Button(
                    onClick = onLogin,
                    enabled = !accountState.isBusy,
                    colors = ButtonDefaults.buttonColors(containerColor = cs.red, contentColor = Color.White)
                ) {
                    Text("登录 CycleStop")
                }
            }
        },
        dismissButton = {
            if (oauthLoginEnabled) {
                TextButton(onClick = onDismiss) {
                    Text("关闭")
                }
            }
        }
    )
}
