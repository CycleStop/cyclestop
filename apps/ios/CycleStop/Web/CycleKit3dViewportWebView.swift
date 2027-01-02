import CycleStopCore
import Foundation
import Observation
import SwiftUI
import UIKit
import WebKit

private final class StoppedSchemeTaskRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: Set<ObjectIdentifier> = []

    func clear(_ id: ObjectIdentifier) {
        lock.lock()
        ids.remove(id)
        lock.unlock()
    }

    func markStopped(_ id: ObjectIdentifier) {
        lock.lock()
        ids.insert(id)
        lock.unlock()
    }

    func isStopped(_ id: ObjectIdentifier) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return ids.contains(id)
    }

    func consumeStopped(_ id: ObjectIdentifier) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return ids.remove(id) != nil
    }
}

/// Zero-network offline `WKURLSchemeHandler` serving bundled `cyclekit-3d/` WebGL assets under
/// `cyclestop-3d://app/` with explicit MIME types (`.glb`, `.hdr`, `.webp`, `.js`, `.wasm`, `.ktx2`).
///
/// Disk reads execute asynchronously on a dedicated concurrent I/O queue while strictly respecting
/// `WKURLSchemeHandler` task cancellation (`stop`) before dispatching `didReceive`/`didFinish` on Main.
final class CycleKit3dSchemeHandler: NSObject, WKURLSchemeHandler, @unchecked Sendable {
    static let scheme = "cyclestop-3d"
    static let host = "app"
    static let baseUrlString = "\(scheme)://\(host)/"

    private let bundleRootURL: URL?
    private let assetQueue = DispatchQueue(
        label: "cn.cyclestop.cyclekit.3d-assets",
        qos: .userInitiated,
        attributes: .concurrent
    )
    nonisolated private let stoppedTasks = StoppedSchemeTaskRegistry()

    init(bundle: Bundle = .main) {
        self.bundleRootURL = bundle.resourceURL?.appendingPathComponent("cyclekit-3d", isDirectory: true)
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        let taskId = ObjectIdentifier(urlSchemeTask as AnyObject)
        stoppedTasks.clear(taskId)

        guard let url = urlSchemeTask.request.url,
              url.scheme?.lowercased() == Self.scheme,
              url.host?.lowercased() == Self.host else {
            finishWithStatusOnMain(403, url: urlSchemeTask.request.url, task: urlSchemeTask, taskId: taskId)
            return
        }

        let rawPath = url.path.isEmpty || url.path == "/" ? "index.html" : url.path
        guard let safeRelPath = CycleKit3dProtocolBuilder.sanitizeAssetPath(rawPath),
              let root = bundleRootURL else {
            finishWithStatusOnMain(404, url: url, task: urlSchemeTask, taskId: taskId)
            return
        }

        let targetURL = root.appendingPathComponent(safeRelPath).standardizedFileURL
        let rootStd = root.standardizedFileURL
        guard targetURL.path.hasPrefix(rootStd.path) else {
            finishWithStatusOnMain(404, url: url, task: urlSchemeTask, taskId: taskId)
            return
        }

        let mime = CycleKit3dProtocolBuilder.resolveMimeType(forPath: safeRelPath)
        let registry = stoppedTasks
        nonisolated(unsafe) let capturedTask = urlSchemeTask
        assetQueue.async { [weak self] in
            if registry.isStopped(taskId) {
                registry.clear(taskId)
                return
            }

            let fileData = try? Data(contentsOf: targetURL, options: .mappedIfSafe)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                guard !registry.consumeStopped(taskId) else { return }
                guard let data = fileData else {
                    self.finishWithStatusImmediate(404, url: url, task: capturedTask)
                    return
                }
                let headers: [String: String] = [
                    "Content-Type": mime.hasPrefix("text/") || mime == "application/json" || mime == "application/javascript"
                        ? "\(mime); charset=utf-8"
                        : mime,
                    "Content-Length": "\(data.count)",
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Methods": "GET, OPTIONS",
                    "Access-Control-Allow-Headers": "*",
                    "Cross-Origin-Resource-Policy": "cross-origin",
                    "Cache-Control": CycleKit3dProtocolBuilder.cacheControlHeader(forAssetPath: safeRelPath)
                ]
                if let response = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: headers
                ) {
                    capturedTask.didReceive(response)
                    capturedTask.didReceive(data)
                    capturedTask.didFinish()
                } else {
                    capturedTask.didFailWithError(URLError(.cannotLoadFromNetwork))
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        let taskId = ObjectIdentifier(urlSchemeTask as AnyObject)
        stoppedTasks.markStopped(taskId)
    }

    private func finishWithStatusOnMain(_ status: Int, url: URL?, task: any WKURLSchemeTask, taskId: ObjectIdentifier) {
        guard !stoppedTasks.consumeStopped(taskId) else { return }
        finishWithStatusImmediate(status, url: url, task: task)
    }

    private func finishWithStatusImmediate(_ status: Int, url: URL?, task: any WKURLSchemeTask) {
        let fallbackUrl = url ?? URL(string: Self.baseUrlString)!
        let body = Data("status \(status)".utf8)
        let res = HTTPURLResponse(
            url: fallbackUrl,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "text/plain; charset=utf-8", "Content-Length": "\(body.count)"]
        )!
        task.didReceive(res)
        task.didReceive(body)
        task.didFinish()
    }
}

/// Manages the offline 3D `WKWebView` lifecycle, `boot_ready` + `MessageChannel` bridge handshake,
/// zero-JSON direct `window.__p3dPose(...)` fast path (with JSON fallback), thermal dynamic FPS cap,
/// and synchronous GPU teardown.
@MainActor
@Observable
final class CycleKit3dViewportController: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    private(set) var loadState: CycleKit3dViewportLoadState = .loading
    private(set) var isReady: Bool = false
    private(set) var hudOnly = false
    private(set) var currentFps: Double = 0
    private(set) var rendererName: String = ""
    private(set) var glslErrorCount: Int = 0
    private(set) var lastStatusMessage: String = "正在加载 3D 骑行场景…"
    private(set) var loadingStatus: CycleKit3dLoadingStatus? = nil
    private(set) var loadExpectation: CycleKit3dLoadExpectationSignal = CycleKit3dLoadingFoundation.predictExpectation(
        sceneComplexity: .medium,
        cacheWarmth: .cold,
        isMobile: true
    )
    private(set) var loadStartedAt: Date = Date()
    private(set) var runtimeSnapshot: GraphicsRuntimeSnapshot = GraphicsRuntimeSnapshot(
        resolvedAutoPreset: GraphicsSettingsResolver.defaultAutoPreset(physicalMemoryBytes: ProcessInfo.processInfo.physicalMemory)
    )
    @ObservationIgnored var onRuntimeSnapshotUpdate: ((GraphicsRuntimeSnapshot) -> Void)?
    @ObservationIgnored var onRenderSummary: ((RideRenderSummary) -> Void)?
    @ObservationIgnored private var activeWarmKey: String = ""
    @ObservationIgnored private var activeSceneQualityKey: String = ""
    private static let offline3dDataStoreIdentifier = UUID(uuidString: "7B8D4E2A-9C31-4F68-A510-2E9D3B8C4F10")!

    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored private var activeWorldId: String = "csp-synth-short-climb"
    @ObservationIgnored private var activeSceneWeatherId: String? = nil
    @ObservationIgnored internal private(set) var lastLoadedUrlString: String? = nil
    private(set) var activeTier: Int = 2
    @ObservationIgnored private var activeCameraMode: String = "chase"
    @ObservationIgnored private var activeGraphics: GraphicsPreferences?
    @ObservationIgnored private var lockedRenderEngine: RenderEnginePreference = .auto
    @ObservationIgnored private var activeViewportSize: CGSize = CGSize(width: 1180, height: 820)
    @ObservationIgnored private var activeDisplayScale: Double = 2.0
    @ObservationIgnored private var memoryPressureActive: Bool = false
    /// P1-04: Session-level failure/memory tier ceiling (e.g. 1 after SCENE_FAILURE or memory warning).
    /// Persists across rotations, thermal updates, and WebContent process restarts until a fresh ride load.
    @ObservationIgnored private var sessionDowngradedTier: Int? = nil
    @ObservationIgnored private var distanceScenery = false
    @ObservationIgnored private var activeHudBottomInset: Double = 0
    @ObservationIgnored private var lastSentHudBottomInset: Double?
    /// Highest JS-allocated canvas generation known to be invalidated/superseded.
    /// JS (`viewportController.ts`) is the sole allocator of `renderGeneration`; Swift never
    /// pre-increments an imaginary next generation on `context_lost` or quality tier changes.
    @ObservationIgnored private var invalidatedGeneration: Int = 0
    /// Highest JS-allocated canvas generation that has reached `.firstFrameVisible` (`ready`).
    @ObservationIgnored private var activeGeneration: Int = 0
    /// Highest JS-allocated canvas generation observed mounting or active (starts at 1 for initial load).
    @ObservationIgnored private var currentMountingGeneration: Int = 0
    @ObservationIgnored var loadingWatchdogTimeout: Duration = .seconds(18)
    @ObservationIgnored private var activeAppearance: RiderAppearanceState = .default
    @ObservationIgnored private var activeRiderPack: RiderPackRuntimeBinding? = nil
    @ObservationIgnored private var portConnected: Bool = false
    @ObservationIgnored private var handshakeStarted: Bool = false
    @ObservationIgnored private var supportsFastPose: Bool = false
    @ObservationIgnored private var supportsGatesV1: Bool = false
    @ObservationIgnored private var latestGatePlanJson: String? = nil
    @ObservationIgnored private var pendingMessages: [String] = []
    @ObservationIgnored private var latestPendingPose: (delta: ParsedTelemetryDelta, useRouteS: Bool, tsMs: Int64)?
    @ObservationIgnored private var lastPoseSentMs: Int64 = 0
    @ObservationIgnored private var fallbackHandshakeTask: Task<Void, Never>?
    @ObservationIgnored private var loadingWatchdogTask: Task<Void, Never>?
    @ObservationIgnored nonisolated(unsafe) private var thermalObserver: (any NSObjectProtocol)?
    @ObservationIgnored private var lastAppliedThermalFpsCap: Int?
    @ObservationIgnored private var isTornDown: Bool = false
    @ObservationIgnored private var holdCoverForTesting: Bool = false
    @ObservationIgnored private var paused = false
    @ObservationIgnored private var navigationGeneration = 0
    @ObservationIgnored private var lastTermination: TimeInterval?

    override init() {
        let contentController = WKUserContentController()
        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        if #available(iOS 17.0, *) {
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier: Self.offline3dDataStoreIdentifier)
        } else {
            config.websiteDataStore = .default()
        }
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(CycleKit3dSchemeHandler(), forURLScheme: CycleKit3dSchemeHandler.scheme)

        // Inject MessageChannel bridge + boot_ready detector at document start
        let bridgeScript = WKUserScript(
            source: Self.iosMessageChannelBridgeJS,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(bridgeScript)

        let wv = WKWebView(frame: .zero, configuration: config)
        let darkBg = UIColor(red: 10.0 / 255.0, green: 14.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0) // #0A0E14
        // Layer 0 full-bleed opaque surface eliminates 5.6M-pixel CoreAnimation alpha blending per frame.
        wv.isOpaque = true
        wv.backgroundColor = darkBg
        wv.underPageBackgroundColor = darkBg
        wv.scrollView.backgroundColor = darkBg
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        self.webView = wv

        super.init()
        wv.navigationDelegate = self
        contentController.add(WeakScriptMessageHandler(delegate: self), name: "cyclekit3dOut")
        installThermalObserver()
    }

    deinit {
        if let observer = thermalObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func invalidateScene() {
        isReady = false
        currentFps = 0
        rendererName = ""
    }

    func load(
        worldId: String,
        qualityTier: Int = 2,
        cameraMode: String = "chase",
        distanceScenery: Bool = false,
        appearance: RiderAppearanceState = .default,
        riderPack: RiderPackRuntimeBinding? = nil,
        hudBottomInsetFraction: Double = 0,
        holdLoadingCover: Bool = false,
        graphics: GraphicsPreferences? = nil,
        viewportSize: CGSize = CGSize(width: 1180, height: 820),
        displayScale: Double = 2.0,
        preserveSessionDowngrade: Bool = false,
        sceneWeatherId: String? = nil
    ) {
        let canonicalWorld = CycleKit3dProtocolBuilder.canonicalWorldId(for: worldId)
        navigationGeneration += 1
        isTornDown = false
        hudOnly = false
        holdCoverForTesting = holdLoadingCover
        activeWorldId = canonicalWorld
        activeSceneWeatherId = SceneWeatherCatalog.resolvedWeatherId(
            forWorldId: canonicalWorld,
            selectedWeatherId: sceneWeatherId
        )
        activeGraphics = graphics
        if let graphics {
            lockedRenderEngine = graphics.renderEngine
        }
        if !preserveSessionDowngrade {
            sessionDowngradedTier = nil
            memoryPressureActive = false
        }
        activeViewportSize = viewportSize.width > 0 && viewportSize.height > 0 ? viewportSize : CGSize(width: 1180, height: 820)
        activeDisplayScale = max(1.0, displayScale.isFinite ? displayScale : 2.0)

        let resolvedPlan = currentResolvedPlan()
        let fallbackTier = min(qualityTier, sessionDowngradedTier ?? qualityTier)
        activeTier = min(max(resolvedPlan?.qualityTier ?? fallbackTier, 1), 3)
        activeCameraMode = cameraMode
        self.distanceScenery = distanceScenery
        activeHudBottomInset = Self.normalizeHudBottomInset(hudBottomInsetFraction)
        lastSentHudBottomInset = nil
        invalidatedGeneration = 0
        activeGeneration = 0
        currentMountingGeneration = 1
        activeAppearance = appearance
        activeRiderPack = riderPack
        portConnected = false
        handshakeStarted = false
        supportsFastPose = false
        supportsGatesV1 = false
        invalidateScene()
        loadingStatus = nil
        loadStartedAt = Date()
        loadState = .loading
        lastAppliedThermalFpsCap = nil
        pendingMessages.removeAll()
        latestPendingPose = nil
        fallbackHandshakeTask?.cancel()
        fallbackHandshakeTask = nil
        startLoadingWatchdog()
        lastStatusMessage = "正在加载 3D 骑行场景…"

        let appBuild = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "0"
        let osVer = ProcessInfo.processInfo.operatingSystemVersionString
        let qualityKey = graphics?.preset.rawValue ?? "tier\(activeTier)"
        let warmKey = CycleKit3dLoadingFoundation.buildShaderWarmKey(
            appBuild: appBuild,
            osVersion: osVer,
            gpuTier: lockedRenderEngine.rawValue,
            worldId: canonicalWorld,
            qualityKey: qualityKey
        )
        let sceneQualityKey = CycleKit3dLoadingFoundation.buildSceneQualityKey(
            worldId: canonicalWorld,
            qualityKey: qualityKey
        )
        activeWarmKey = warmKey
        activeSceneQualityKey = sceneQualityKey
        let history = CycleKit3dLoadingHistoryStore.shared.read()
        let cacheWarmth: CycleKit3dCacheWarmth = history.warmKeys.contains(warmKey) ? .warm : .cold
        let physMem = ProcessInfo.processInfo.physicalMemory
        let isLowRam = physMem > 0 && physMem <= 4_800_000_000
        let hasHeavyVisuals = (resolvedPlan?.basePreset == .high && (resolvedPlan?.maxPixels ?? 0) > GraphicsSettingsResolver.mobilePowerSaverMaxPixels)
            || (resolvedPlan?.effectiveEffects.waterReflections == true)
        let sceneComplexity = CycleKit3dLoadingFoundation.inferSceneComplexity(
            totalTrackMeters: nil,
            hasHeavyVisuals: hasHeavyVisuals
        )
        loadExpectation = CycleKit3dLoadingFoundation.predictExpectation(
            sceneComplexity: sceneComplexity,
            cacheWarmth: cacheWarmth,
            isLowRamDevice: isLowRam,
            isMobile: true,
            hasHeavyVisuals: hasHeavyVisuals,
            effectiveEngine: lockedRenderEngine.rawValue,
            emaStartupMs: history.emaBySceneKey[sceneQualityKey]
        )

        let encodedWorld = canonicalWorld.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? canonicalWorld
        let encodedCamera = cameraMode.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "chase"
        let insetParam = String(format: "%.4f", activeHudBottomInset)
        let projection = distanceScenery ? "&projection=distance" : ""
        let appearanceQuery = CycleKit3dProtocolBuilder.buildRiderAppearanceQuerySuffix(appearance: appearance)
        var extraQuery = "&platform=ipados"
        if let info = Bundle.main.infoDictionary {
            if let v = info["CFBundleShortVersionString"] as? String { extraQuery += "&appVersion=\(v)" }
            if let b = info["CFBundleVersion"] as? String { extraQuery += "&buildNumber=\(b)" }
        }
        if let graphics, let plan = resolvedPlan {
            extraQuery += "&engine=\(lockedRenderEngine.rawValue)"
            extraQuery += "&shadows=\(plan.effectiveEffects.shadows ? 1 : 0)"
            extraQuery += "&wind=\(plan.effectiveEffects.windParticles ? 1 : 0)"
            extraQuery += "&waterRefl=\(plan.effectiveEffects.waterReflections ? 1 : 0)"
            extraQuery += "&msaa=\(plan.effectiveEffects.msaa ? 1 : 0)"
            extraQuery += "&dynRes=\(plan.dynamicResolution ? 1 : 0)"
            extraQuery += "&fpsCap=\(plan.effectiveFpsCap)"
            extraQuery += "&maxPixels=\(plan.maxPixels)"
            extraQuery += "&deviceMaxPixels=\(plan.maxPixels)"
            extraQuery += String(format: "&dprCap=%.2f", plan.dprCap)
            extraQuery += "&shadowMapCap=\(plan.shadowMapCap)"
            extraQuery += "&sceneDetail=\(plan.effectiveSceneDetail.rawValue)"
            extraQuery += "&resPreset=\(graphics.resolutionPreset.rawValue)"
            extraQuery += "&preset=\(graphics.preset.rawValue)"
            extraQuery += "&basePreset=\(plan.basePreset.rawValue)"
        }
        let weatherQuery = SceneWeatherCatalog.querySuffix(
            forWorldId: canonicalWorld,
            selectedWeatherId: activeSceneWeatherId
        )
        let urlString = "\(CycleKit3dSchemeHandler.baseUrlString)index.html?world=\(encodedWorld)&tier=\(activeTier)&camera=\(encodedCamera)&hudBottomInset=\(insetParam)\(projection)\(appearanceQuery)\(weatherQuery)\(extraQuery)"
        lastLoadedUrlString = urlString
        guard !holdCoverForTesting else { return }
        if let url = URL(string: urlString) {
            webView.load(URLRequest(url: url))
        }
    }

    private func currentResolvedPlan() -> ResolvedMobileGraphicsPlan? {
        guard let graphics = activeGraphics else { return nil }
        var effectiveInput = graphics
        effectiveInput.renderEngine = lockedRenderEngine
        let memBytes = ProcessInfo.processInfo.physicalMemory
        var deviceCeiling = GraphicsSettingsResolver.deviceMaxPixels(physicalMemoryBytes: memBytes)
        if let downgraded = sessionDowngradedTier {
            if downgraded <= 1 {
                deviceCeiling = min(deviceCeiling, GraphicsSettingsResolver.mobilePowerSaverMaxPixels)
            } else if downgraded == 2 {
                deviceCeiling = min(deviceCeiling, GraphicsSettingsResolver.mobileBalancedMaxPixels)
            }
        }
        return GraphicsSettingsResolver.resolveEffectivePlan(
            graphics: effectiveInput,
            runtime: runtimeSnapshot,
            viewportWidth: Double(activeViewportSize.width),
            viewportHeight: Double(activeViewportSize.height),
            scale: activeDisplayScale,
            deviceMaxPixels: deviceCeiling,
            thermalStateRaw: ProcessInfo.processInfo.thermalState.rawValue,
            memoryPressureActive: memoryPressureActive
        )
    }

    internal func buildActiveConfigMessageJson() -> String {
        let info = Bundle.main.infoDictionary
        let appVer = info?["CFBundleShortVersionString"] as? String
        let buildNum = info?["CFBundleVersion"] as? String
        let weatherWire = SceneWeatherCatalog.resolveWireParams(
            forWorldId: activeWorldId,
            selectedWeatherId: activeSceneWeatherId
        )
        if let graphics = activeGraphics, let plan = currentResolvedPlan() {
            return CycleKit3dProtocolBuilder.buildConfigMessageJson(
                worldId: activeWorldId,
                qualityTier: plan.qualityTier,
                cameraMode: activeCameraMode,
                appearance: activeAppearance,
                fpsCapOverride: plan.effectiveFpsCap,
                graphics: graphics,
                resolvedPlan: plan,
                appVersion: appVer,
                buildNumber: buildNum,
                laoshanSummer: weatherWire.laoshanSummer,
                longjingSpring: weatherWire.longjingSpring,
                sayramSeason: weatherWire.sayramSeason,
                riderPack: activeRiderPack
            )
        }
        return CycleKit3dProtocolBuilder.buildConfigMessageJson(
            worldId: activeWorldId,
            qualityTier: activeTier,
            cameraMode: activeCameraMode,
            appearance: activeAppearance,
            fpsCapOverride: Self.currentThermalFpsCap(),
            appVersion: appVer,
            buildNumber: buildNum,
            laoshanSummer: weatherWire.laoshanSummer,
            longjingSpring: weatherWire.longjingSpring,
            sayramSeason: weatherWire.sayramSeason,
            riderPack: activeRiderPack
        )
    }

    func updateGraphics(_ nextGraphics: GraphicsPreferences, viewportSize: CGSize? = nil) {
        if let vp = viewportSize, vp.width > 0, vp.height > 0 {
            activeViewportSize = vp
        }
        guard !isTornDown else { return }
        // P1-03: Expensive rendering parameters are locked for the active ride ("下次骑行生效").
        // Only recover from hudOnly (crashed 3D) via full load; never pre-invalidate or destroy a live canvas.
        if hudOnly {
            activeGraphics = nextGraphics
            let plan = currentResolvedPlan()
            activeTier = plan?.qualityTier ?? activeTier
            load(
                worldId: activeWorldId,
                qualityTier: activeTier,
                cameraMode: activeCameraMode,
                distanceScenery: distanceScenery,
                appearance: activeAppearance,
                riderPack: activeRiderPack,
                hudBottomInsetFraction: activeHudBottomInset,
                graphics: nextGraphics,
                viewportSize: activeViewportSize,
                displayScale: activeDisplayScale,
                sceneWeatherId: activeSceneWeatherId
            )
            return
        }
        // Keep activeGraphics locked to session settings; only safe live fields (like showFps) update outside WebView.
        applyThermalFpsCapIfNeeded(force: false)
    }

    func updateViewportSize(_ newSize: CGSize) {
        guard newSize.width > 0, newSize.height > 0 else { return }
        let changed = abs(newSize.width - activeViewportSize.width) > 4 || abs(newSize.height - activeViewportSize.height) > 4
        activeViewportSize = newSize
        guard changed, activeGraphics != nil, !isTornDown, portConnected else { return }
        enqueueOrSend(buildActiveConfigMessageJson())
    }

    func flushRenderSummary() {
        guard !isTornDown, portConnected else { return }
        enqueueOrSend(CycleKit3dProtocolBuilder.buildFlushRenderSummaryJson())
    }

    private static func normalizeHudBottomInset(_ raw: Double) -> Double {
        guard raw.isFinite else { return 0 }
        let clamped = min(max(raw, 0), 0.36)
        return clamped < 0.001 ? 0.0 : clamped
    }

    func setHudBottomInsetFraction(_ fraction: Double) {
        let normalized = Self.normalizeHudBottomInset(fraction)
        let changed = abs(normalized - activeHudBottomInset) > 0.0005
            || (normalized == 0.0 && activeHudBottomInset != 0.0)
        activeHudBottomInset = normalized
        if changed || lastSentHudBottomInset == nil || abs(normalized - (lastSentHudBottomInset ?? -1)) > 0.0005 {
            applyHudBottomInsetIfNeeded(force: normalized == 0.0)
        }
    }

    private func applyHudBottomInsetIfNeeded(force: Bool = false) {
        guard !isTornDown, portConnected else { return }
        if !force, let lastSent = lastSentHudBottomInset, abs(lastSent - activeHudBottomInset) <= 0.0005 {
            return
        }
        lastSentHudBottomInset = activeHudBottomInset
        let js = String(
            format: "window.__cyclekitMobile3d && window.__cyclekitMobile3d.setHudBottomInset && window.__cyclekitMobile3d.setHudBottomInset(%.4f);",
            activeHudBottomInset
        )
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func invalidateCurrentCanvasAndShowLoading(
        invalidatedGen: Int? = nil,
        statusMessage: String
    ) {
        let floorGen = invalidatedGen ?? max(activeGeneration, currentMountingGeneration)
        invalidatedGeneration = max(invalidatedGeneration, floorGen)
        if let invalidatedGen {
            currentMountingGeneration = max(currentMountingGeneration, invalidatedGen)
        }
        invalidateScene()
        loadingStatus = nil
        loadStartedAt = Date()
        loadState = .loading
        lastStatusMessage = statusMessage
        startLoadingWatchdog()
    }

    private func startLoadingWatchdog() {
        loadingWatchdogTask?.cancel()
        let timeout = loadingWatchdogTimeout
        loadingWatchdogTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: timeout)
            guard let self, !Task.isCancelled, !self.isTornDown, !self.isReady else { return }
            if case .loading = self.loadState {
                self.loadState = .degraded(reason: "3D 场景准备耗时较长，可继续等待或切换极简视图骑行")
                self.lastStatusMessage = "3D 场景准备耗时较长…"
            }
        }
    }

    private func markFirstFrameVisible(renderer: String?) {
        guard !holdCoverForTesting else { return }
        loadingWatchdogTask?.cancel()
        loadingWatchdogTask = nil
        isReady = true
        loadState = .firstFrameVisible
        if let renderer, !renderer.isEmpty {
            rendererName = renderer
        } else if rendererName.isEmpty {
            rendererName = "WebGL"
        }
        lastStatusMessage = "3D 渲染就绪 · \(rendererName)"
    }

    func sendPose(_ delta: ParsedTelemetryDelta, useRouteS: Bool) {
        guard !isTornDown, !hudOnly else { return }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        // Throttle pose dispatch to <= 20Hz (48ms) matching Android LatestWinsPoseRelay
        guard nowMs - lastPoseSentMs >= 48 else { return }
        lastPoseSentMs = nowMs

        // Pause 20Hz evaluateJavaScript pose traffic while WebView is compiling 3D shaders/scenes;
        // retain only the freshest pose and flush it immediately once `ready` confirms first frame.
        if !portConnected || !isReady {
            latestPendingPose = (delta, useRouteS, nowMs)
            return
        }
        dispatchPose(delta, useRouteS: useRouteS, tsMs: nowMs)
    }

    func setCameraMode(_ mode: String) {
        activeCameraMode = mode
        enqueueOrSend(CycleKit3dProtocolBuilder.buildSetCameraJson(cameraMode: mode))
    }

    func setSceneWeather(_ weatherId: String?) {
        let resolved = SceneWeatherCatalog.resolvedWeatherId(
            forWorldId: activeWorldId,
            selectedWeatherId: weatherId
        )
        guard resolved != activeSceneWeatherId else { return }
        activeSceneWeatherId = resolved
        guard !isTornDown else { return }
        if hudOnly {
            load(
                worldId: activeWorldId,
                qualityTier: activeTier,
                cameraMode: activeCameraMode,
                distanceScenery: distanceScenery,
                appearance: activeAppearance,
                riderPack: activeRiderPack,
                hudBottomInsetFraction: activeHudBottomInset,
                graphics: activeGraphics,
                viewportSize: activeViewportSize,
                displayScale: activeDisplayScale,
                preserveSessionDowngrade: true,
                sceneWeatherId: activeSceneWeatherId
            )
            return
        }
        invalidateCurrentCanvasAndShowLoading(statusMessage: "正在切换场景天气…")
        enqueueOrSend(buildActiveConfigMessageJson())
        applyThermalFpsCapIfNeeded(force: true)
    }

    func updateQualityTier(_ tier: Int) {
        let clamped = min(max(tier, 1), 3)
        guard !isTornDown else { return }
        if hudOnly {
            load(
                worldId: activeWorldId,
                qualityTier: clamped,
                cameraMode: activeCameraMode,
                distanceScenery: distanceScenery,
                appearance: activeAppearance,
                riderPack: activeRiderPack,
                hudBottomInsetFraction: activeHudBottomInset,
                sceneWeatherId: activeSceneWeatherId
            )
            return
        }
        guard clamped != activeTier else { return }
        sessionDowngradedTier = clamped < 3 ? clamped : nil
        activeTier = min(max(currentResolvedPlan()?.qualityTier ?? clamped, 1), 3)
        invalidateCurrentCanvasAndShowLoading(statusMessage: "正在切换画质档位…")
        // P1-04: Send the unified active config plan (already constrained by sessionDowngradedTier).
        enqueueOrSend(buildActiveConfigMessageJson())
        applyThermalFpsCapIfNeeded(force: true)
    }

    // 保留骑行和姿态通道，在同一页面上切换到轻量资源。连续告警不重复重建，绝不改写用户偏好。
    func receiveMemoryWarning() {
        let alreadyActive = memoryPressureActive
        memoryPressureActive = true
        sessionDowngradedTier = 1
        guard !isTornDown, !hudOnly, !alreadyActive else { return }
        activeTier = 1
        enqueueOrSend(buildActiveConfigMessageJson())
        applyThermalFpsCapIfNeeded(force: true)
        lastStatusMessage = "内存紧张，已切换轻量画质"
    }

    func setPaused(_ paused: Bool) {
        self.paused = paused
        enqueueOrSend(CycleKit3dProtocolBuilder.buildControlJson(action: paused ? "pause" : "resume"))
    }

    func updateSquadPeers(_ peers: [SquadLiveRankEntry], selfSlot: Int?, active: Bool, segmentId: String?) {
        guard !isTornDown else { return }
        let json = CycleKit3dProtocolBuilder.buildSquadPeersJson(
            selfSlot: selfSlot,
            active: active,
            peers: peers,
            localSegmentId: segmentId
        )
        enqueueOrSend(json)
    }

    func sendGatePlan(_ plan: CycleKit3dGatePlanMessage) {
        guard !isTornDown, !hudOnly else { return }
        let json = plan.toJsonString()
        latestGatePlanJson = json
        guard supportsGatesV1 else { return }
        enqueueOrSend(json)
    }

    func sendGateStep(_ step: CycleKit3dGateStepMessage) {
        guard !isTornDown, !hudOnly, supportsGatesV1 else { return }
        enqueueOrSend(step.toJsonString())
    }

    /// Synchronously triggers JS Three.js renderer + WebGL context disposal, clears the page to reclaim
    /// WebContent GPU buffers immediately, and removes the script message handler.
    func teardown() {
        guard !isTornDown else { return }
        isTornDown = true
        invalidateScene()
        activeHudBottomInset = 0
        lastSentHudBottomInset = nil
        lastStatusMessage = "3D 场景已关闭"
        if runtimeSnapshot.snapshotType == .live || runtimeSnapshot.effectiveEngine != nil {
            var finalSnap = runtimeSnapshot
            finalSnap.sessionActive = false
            finalSnap.snapshotType = .lastTrial
            runtimeSnapshot = finalSnap
            onRuntimeSnapshotUpdate?(finalSnap)
        }
        portConnected = false
        handshakeStarted = false
        supportsFastPose = false
        fallbackHandshakeTask?.cancel()
        fallbackHandshakeTask = nil
        loadingWatchdogTask?.cancel()
        loadingWatchdogTask = nil
        pendingMessages.removeAll()
        latestPendingPose = nil

        if let observer = thermalObserver {
            NotificationCenter.default.removeObserver(observer)
            thermalObserver = nil
        }

        let wv = webView
        var finalized = false
        let finalizeTeardown: @MainActor () -> Void = {
            guard !finalized else { return }
            finalized = true
            wv.stopLoading()
            wv.loadHTMLString("", baseURL: nil)
            wv.configuration.userContentController.removeScriptMessageHandler(forName: "cyclekit3dOut")
        }

        // Let Three.js renderer.dispose() + WebGL context loss finish in WebContent before blanking the page.
        wv.evaluateJavaScript(
            "window.__cyclekitMobile3d && window.__cyclekitMobile3d.dispose && window.__cyclekitMobile3d.dispose();"
        ) { _, _ in
            Task { @MainActor in
                finalizeTeardown()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
            Task { @MainActor in
                finalizeTeardown()
            }
        }
    }

    // MARK: - Private Pose & Handshake Helpers

    private func dispatchPose(_ delta: ParsedTelemetryDelta, useRouteS: Bool, tsMs: Int64) {
        let routeS = useRouteS ? delta.routeSMeters : nil
        let segmentId = useRouteS ? delta.activeRouteId : nil
        let turn: Double? = delta.lapPhase == "turnaround" ? (delta.turnaroundProgress ?? 0) : nil
        if supportsFastPose {
            // 保留旧版九标量入口。赛段骑行追加受限 ID 与可选的掉头进度，无 JSON 编解码。
            let js = CycleKit3dProtocolBuilder.buildFastPoseJsCall(
                seq: max(1, delta.seq),
                speedMps: delta.speedMps,
                powerW: delta.powerW,
                cadenceRpm: delta.cadenceRpm,
                gradePct: delta.gradePct,
                distanceM: delta.distanceM,
                routeSMeters: routeS,
                elapsedS: delta.elapsedS,
                tsMs: tsMs,
                segmentId: segmentId,
                turnaroundProgress: turn
            )
            webView.evaluateJavaScript(js, completionHandler: nil)
            return
        }

        let json = CycleKit3dProtocolBuilder.buildPoseMessageJson(
            seq: max(1, delta.seq),
            speedMps: delta.speedMps,
            powerW: delta.powerW,
            cadenceRpm: delta.cadenceRpm,
            gradePct: delta.gradePct,
            distanceM: delta.distanceM,
            routeSMeters: routeS,
            elapsedS: delta.elapsedS,
            tsMs: tsMs,
            segmentId: segmentId,
            turnaroundProgress: turn
        )
        deliverToPage(json)
    }

    private func performPortHandshakeIfNeeded() {
        guard !isTornDown, !handshakeStarted else { return }
        handshakeStarted = true
        fallbackHandshakeTask?.cancel()
        fallbackHandshakeTask = nil

        let generation = navigationGeneration
        webView.evaluateJavaScript("window.__iosCycleKit3dConnect && window.__iosCycleKit3dConnect();") { [weak self] result, _ in
            Task { @MainActor [weak self] in
                guard let self, !self.isTornDown, self.navigationGeneration == generation else { return }
                guard let dict = result as? [String: Any], dict["connected"] as? Bool == true else {
                    self.retainHud("无法连接 3D 视口")
                    return
                }
                self.supportsFastPose = dict["fastPose"] as? Bool ?? false
                self.portConnected = true
                // P1-04: Handshake config MUST use the exact same unified resolved plan as the boot URL
                // (never reverting shadows/DPR/fpsCap to legacy tier defaults).
                let configJson = self.buildActiveConfigMessageJson()
                self.deliverToPage(configJson)
                for msg in self.pendingMessages {
                    self.deliverToPage(msg)
                }
                self.pendingMessages.removeAll()
                if self.supportsGatesV1, let planJson = self.latestGatePlanJson {
                    self.deliverToPage(planJson)
                }
                if self.paused {
                    self.deliverToPage(CycleKit3dProtocolBuilder.buildControlJson(action: "pause"))
                }
                if self.isReady, let pendingPose = self.latestPendingPose {
                    self.latestPendingPose = nil
                    self.dispatchPose(pendingPose.delta, useRouteS: pendingPose.useRouteS, tsMs: pendingPose.tsMs)
                }
                self.applyThermalFpsCapIfNeeded(force: true)
                self.applyHudBottomInsetIfNeeded(force: true)
            }
        }
    }

    private func enqueueOrSend(_ json: String) {
        guard !isTornDown, !hudOnly else { return }
        guard portConnected else {
            if pendingMessages.count >= 8 { pendingMessages.removeFirst() }
            pendingMessages.append(json)
            return
        }
        deliverToPage(json)
    }

    private func deliverToPage(_ json: String) {
        guard let encodedData = try? JSONSerialization.data(withJSONObject: [json]),
              let encodedArr = String(data: encodedData, encoding: .utf8),
              encodedArr.count >= 2 else { return }
        let literal = String(encodedArr.dropFirst().dropLast())
        webView.evaluateJavaScript("window.__iosCycleKit3dSend && window.__iosCycleKit3dSend(\(literal));", completionHandler: nil)
    }

    private func installThermalObserver() {
        guard thermalObserver == nil else { return }
        thermalObserver = NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.applyThermalFpsCapIfNeeded(force: false)
            }
        }
    }

    private func applyThermalFpsCapIfNeeded(force: Bool) {
        guard !isTornDown, portConnected else { return }
        let thermalCap = Self.currentThermalFpsCap()
        let userCap = min(60, activeGraphics?.targetFps.numericFps ?? 60)
        let nextCap = min(userCap, thermalCap)
        guard force || nextCap != lastAppliedThermalFpsCap else { return }
        lastAppliedThermalFpsCap = nextCap
        webView.evaluateJavaScript(
            "window.__cyclekitMobile3d && window.__cyclekitMobile3d.setFpsCap && window.__cyclekitMobile3d.setFpsCap(\(nextCap));",
            completionHandler: nil
        )
    }

    private func applyRuntimeSnapshotFields(from obj: [String: Any], isStats: Bool) {
        var next = runtimeSnapshot
        next.sessionActive = true
        next.snapshotType = .live
        next.sampledAt = ISO8601DateFormatter().string(from: Date())
        next.requestedEngine = lockedRenderEngine
        if let eng = obj["effectiveEngine"] as? String, !eng.isEmpty {
            next.effectiveEngine = eng
        } else if next.effectiveEngine == nil {
            let lower = rendererName.lowercased()
            if lower.contains("compat") { next.effectiveEngine = "webgpu_compat" }
            else if lower.contains("webgpu") { next.effectiveEngine = "webgpu" }
            else if !lower.isEmpty { next.effectiveEngine = "webgl2" }
        }
        if let fallback = obj["engineFallbackTriggered"] as? Bool {
            next.engineFallbackTriggered = fallback
        }
        if let caps = obj["engineCapabilities"] as? [String: Any] {
            next.engineCapabilities = EngineCapabilities(
                shadowsSupported: (caps["shadowsSupported"] as? Bool) ?? true,
                windParticlesSupported: (caps["windParticlesSupported"] as? Bool) ?? true,
                waterReflectionsSupported: (caps["waterReflectionsSupported"] as? Bool) ?? true,
                msaaSupported: (caps["msaaSupported"] as? Bool) ?? true
            )
        } else {
            next.engineCapabilities = GraphicsSettingsResolver.inferCapabilities(
                requestedEngine: lockedRenderEngine,
                effectiveEngine: next.effectiveEngine
            )
        }
        if let tw = (obj["targetBufferWidth"] as? NSNumber)?.intValue, tw > 0 { next.targetBufferWidth = tw }
        if let th = (obj["targetBufferHeight"] as? NSNumber)?.intValue, th > 0 { next.targetBufferHeight = th }
        if let aw = (obj["actualBufferWidth"] as? NSNumber)?.intValue, aw > 0 { next.actualBufferWidth = aw }
        if let ah = (obj["actualBufferHeight"] as? NSNumber)?.intValue, ah > 0 { next.actualBufferHeight = ah }
        if let cap = (obj["effectiveFpsCap"] as? NSNumber)?.intValue, cap > 0 {
            next.effectiveFpsCap = cap
        } else if let applied = lastAppliedThermalFpsCap {
            next.effectiveFpsCap = applied
        }
        if isStats, let fps = (obj["fps"] as? NSNumber)?.doubleValue, fps.isFinite {
            next.measuredFps = (fps * 10.0).rounded() / 10.0
        }
        if let p95 = (obj["p95FrameMs"] as? NSNumber)?.intValue { next.p95FrameMs = p95 }
        if let long100 = (obj["longFrameCountOver100ms"] as? NSNumber)?.intValue {
            next.longFrameCountOver100ms = long100
        }
        if let dyn = obj["dynamicScaleActive"] as? Bool { next.dynamicScaleActive = dyn }
        var reasons = (obj["restrictionReasons"] as? [String]) ?? []
        if memoryPressureActive && !reasons.contains("MEMORY_PRESSURE") {
            reasons.append("MEMORY_PRESSURE")
        }
        if Self.currentThermalFpsCap() < min(60, activeGraphics?.targetFps.numericFps ?? 60)
            && !reasons.contains("THERMAL_THROTTLE") {
            reasons.append("THERMAL_THROTTLE")
        }
        next.restrictionReasons = reasons
        runtimeSnapshot = next
        onRuntimeSnapshotUpdate?(next)
    }

    private static func currentThermalFpsCap() -> Int {
        CycleKit3dProtocolBuilder.thermalFpsCap(forThermalStateRaw: ProcessInfo.processInfo.thermalState.rawValue)
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        // Allow `about:blank` during teardown cleanup and strict `cyclestop-3d://app/*` offline assets.
        if let url = navigationAction.request.url {
            if url.absoluteString == "about:blank" {
                decisionHandler(.allow)
                return
            }
            if url.scheme?.lowercased() == CycleKit3dSchemeHandler.scheme,
               url.host?.lowercased() == CycleKit3dSchemeHandler.host {
                decisionHandler(.allow)
                return
            }
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !isTornDown else { return }
        guard webView.url?.scheme?.lowercased() == CycleKit3dSchemeHandler.scheme else { return }
        guard !handshakeStarted else { return }
        // Fallback safety timeout when legacy bundle does not emit `boot_ready` immediately.
        fallbackHandshakeTask?.cancel()
        fallbackHandshakeTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            self?.performPortHandshakeIfNeeded()
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        guard !isTornDown else { return }
        loadingWatchdogTask?.cancel()
        loadingWatchdogTask = nil
        loadState = .failed(reason: "本地 3D 场景载入失败，请切换极简视图继续骑行")
        lastStatusMessage = "3D 场景载入失败"
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        guard !isTornDown else { return }
        loadingWatchdogTask?.cancel()
        loadingWatchdogTask = nil
        loadState = .failed(reason: "本地 3D 场景载入受阻，请切换极简视图继续骑行")
        lastStatusMessage = "3D 场景载入受阻"
    }

    private func retainHud(_ reason: String) {
        guard !isTornDown else { return }
        loadingWatchdogTask?.cancel()
        loadingWatchdogTask = nil
        invalidateScene()
        loadState = .failed(reason: reason)
        guard !hudOnly else {
            lastStatusMessage = reason
            return
        }
        hudOnly = true
        portConnected = false
        supportsFastPose = false
        navigationGeneration += 1
        fallbackHandshakeTask?.cancel()
        fallbackHandshakeTask = nil
        latestPendingPose = nil
        pendingMessages.removeAll()
        lastStatusMessage = reason
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !isTornDown, !hudOnly else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if let lastTermination, now - lastTermination < 300 {
            retainHud("3D 渲染进程重复退出，已保留骑行仪表")
            return
        }
        lastTermination = now
        let nextDowngradedTier = max(1, activeTier - 1)
        sessionDowngradedTier = min(sessionDowngradedTier ?? nextDowngradedTier, nextDowngradedTier)
        load(
            worldId: activeWorldId,
            qualityTier: nextDowngradedTier,
            cameraMode: activeCameraMode,
            distanceScenery: distanceScenery,
            appearance: activeAppearance,
            riderPack: activeRiderPack,
            hudBottomInsetFraction: activeHudBottomInset,
            graphics: activeGraphics,
            viewportSize: activeViewportSize,
            displayScale: activeDisplayScale,
            preserveSessionDowngrade: true,
            sceneWeatherId: activeSceneWeatherId
        )
        lastStatusMessage = "3D 渲染进程已恢复重启…"
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "cyclekit3dOut",
              let raw = message.body as? String else {
            return
        }
        handleOutboundMessageJson(raw)
    }

    func handleOutboundMessageJson(_ raw: String) {
        guard !isTornDown,
              let data = raw.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }
        receiveViewportMessage(obj)
    }

    func receiveViewportMessage(_ obj: [String: Any]) {
        guard !isTornDown, let type = obj["type"] as? String else { return }
        let msgGen = (obj["generation"] as? NSNumber)?.intValue
        // Port messages sent before a world or quality change can still be in flight.
        if type == "ready" || type == "stats" {
            if let world = obj["worldId"] as? String, world != activeWorldId { return }
            if let tier = (obj["tier"] as? NSNumber)?.intValue, tier != activeTier { return }
        }
        switch type {
        case "boot_ready":
            if let fast = obj["fastPose"] as? Bool {
                supportsFastPose = fast
            }
            if let gates = obj["gatesV1"] as? Bool, gates {
                supportsGatesV1 = true
            }
            // Note: boot_ready only signals JS bridge readiness, NEVER first-frame visibility.
            performPortHandshakeIfNeeded()
        case "loading_status":
            if let gen = msgGen, gen <= invalidatedGeneration {
                return
            }
            if let parsed = CycleKit3dLoadingStatus.parse(from: obj) {
                let merged = parsed.mergedMonotonically(withPrevious: loadingStatus)
                loadingStatus = merged
                lastStatusMessage = merged.labelZh
            }
        case "rebuilding":
            if let gen = msgGen {
                // Ignore stale rebuilding events from already-invalidated generations.
                guard gen > invalidatedGeneration else { return }
                // Any generation strictly older than the new JS-allocated rebuild is now superseded.
                invalidatedGeneration = max(invalidatedGeneration, gen - 1)
                currentMountingGeneration = max(currentMountingGeneration, gen)
            }
            hudOnly = false
            invalidateScene()
            loadingStatus = nil
            loadStartedAt = Date()
            loadState = .loading
            lastStatusMessage = "正在重建 3D 骑行场景…"
            startLoadingWatchdog()
        case "context_lost":
            // WebGL context loss invalidates the dying canvas generation; never pre-increment a guessed
            // next generation so both terminal CONTEXT_LOST_LIMIT (same dying gen) and backoff-merged
            // quality switches (single JS-allocated next gen) remain strictly consistent.
            invalidateCurrentCanvasAndShowLoading(
                invalidatedGen: msgGen,
                statusMessage: "3D 渲染上下文恢复中…"
            )
        case "ready":
            if let gen = msgGen {
                if gen <= invalidatedGeneration {
                    // Drop stale ready emitted by a superseded or lost canvas generation.
                    return
                }
                activeGeneration = max(activeGeneration, gen)
                currentMountingGeneration = max(currentMountingGeneration, gen)
            }
            hudOnly = false
            if let fast = obj["fastPose"] as? Bool {
                supportsFastPose = fast
            } else if !supportsFastPose {
                webView.evaluateJavaScript("typeof window.__p3dPose === 'function'") { [weak self] result, _ in
                    Task { @MainActor [weak self] in
                        if let supported = result as? Bool, supported {
                            self?.supportsFastPose = true
                        }
                    }
                }
            }
            if let gates = obj["gatesV1"] as? Bool, gates {
                supportsGatesV1 = true
                if let planJson = latestGatePlanJson, portConnected {
                    deliverToPage(planJson)
                }
            }
            markFirstFrameVisible(renderer: obj["renderer"] as? String)
            if portConnected, let pendingPose = latestPendingPose {
                latestPendingPose = nil
                dispatchPose(pendingPose.delta, useRouteS: pendingPose.useRouteS, tsMs: pendingPose.tsMs)
            }
            let reportedStartupMs = (obj["startupMs"] as? NSNumber)?.intValue
                ?? max(100, Int(Date().timeIntervalSince(loadStartedAt) * 1000))
            if !activeWarmKey.isEmpty, !activeSceneQualityKey.isEmpty {
                CycleKit3dLoadingHistoryStore.shared.record(
                    warmKey: activeWarmKey,
                    sceneQualityKey: activeSceneQualityKey,
                    startupMs: reportedStartupMs
                )
            }
            if let stageTimings = obj["stageTimingsMs"] as? [String: Any] {
                print("[CycleKit3dTiming] world=\(activeWorldId) tier=\(activeTier) startupMs=\(reportedStartupMs) stages=\(stageTimings)")
            }
            applyRuntimeSnapshotFields(from: obj, isStats: false)
            applyThermalFpsCapIfNeeded(force: true)
            applyHudBottomInsetIfNeeded(force: true)
        case "stats":
            if let gen = msgGen, gen <= invalidatedGeneration {
                return
            }
            // Never allow early `stats` to prematurely reveal the 3D cover before current-generation `ready`.
            guard isReady else { return }
            if let fps = (obj["fps"] as? NSNumber)?.doubleValue { currentFps = fps }
            if let errs = (obj["glslErrors"] as? NSNumber)?.intValue { glslErrorCount = errs }
            if let rn = obj["rendererName"] as? String, !rn.isEmpty { rendererName = rn }
            applyRuntimeSnapshotFields(from: obj, isStats: true)
        case "render_summary":
            if let summaryDict = obj["summary"] as? [String: Any],
               let data = try? JSONSerialization.data(withJSONObject: summaryDict),
               let decoded = try? JSONDecoder().decode(RideRenderSummary.self, from: data) {
                let sanitized = GraphicsSettingsResolver.sanitizeRenderSummary(decoded)
                onRenderSummary?(sanitized)
            }
        case "error":
            if let world = obj["worldId"] as? String, world != activeWorldId { return }
            if let tier = (obj["tier"] as? NSNumber)?.intValue, tier != activeTier { return }
            let code = (obj["code"] as? String) ?? ""
            let mountFailed = code == "VIEWPORT_MOUNT_ERROR" || code == "SCENE_FAILURE"
            let isFatal = mountFailed || code == "CONTEXT_LOST_LIMIT"
            if isFatal {
                // Accept fatal errors from the active or dying generation (including `errGen == invalidatedGeneration`),
                // while rejecting stale errors from an ancient generation already superseded by a newer canvas.
                if let gen = msgGen, gen < max(activeGeneration, currentMountingGeneration) {
                    return
                }
                if let gen = msgGen {
                    invalidatedGeneration = max(invalidatedGeneration, gen)
                }
                if mountFailed && obj["tier"] != nil && activeTier > 1 && !hudOnly {
                    updateQualityTier(1)
                    lastStatusMessage = "3D 场景初始化失败，正在尝试轻量画质…"
                    return
                }
                let msg = (obj["message"] as? String) ?? "3D 渲染暂不可用，可一键切换极简视图继续骑行"
                retainHud(msg)
            } else {
                let msg = (obj["message"] as? String) ?? "WebGL error"
                lastStatusMessage = "3D 提示：\(msg)"
            }
        default:
            break
        }
    }

    private static let iosMessageChannelBridgeJS = """
    (function() {
      if (window.__iosCycleKit3dBridgeInstalled) return;
      window.__iosCycleKit3dBridgeInstalled = true;
      var hostPort = null;
      window.__iosCycleKit3dConnect = function() {
        try {
          if (hostPort) {
            try { hostPort.close(); } catch (_) {}
          }
          var ch = new MessageChannel();
          hostPort = ch.port1;
          hostPort.onmessage = function(ev) {
            try {
              var raw = (typeof ev.data === 'string') ? ev.data : JSON.stringify(ev.data);
              window.webkit.messageHandlers.cyclekit3dOut.postMessage(raw);
            } catch (_) {}
          };
          hostPort.start && hostPort.start();
          window.postMessage('cyclekit-3d-port-init', '*', [ch.port2]);
          return { connected: true, fastPose: typeof window.__p3dPose === 'function' };
        } catch (_) {
          return { connected: false, fastPose: false };
        }
      };
      window.__iosCycleKit3dSend = function(jsonStr) {
        if (!hostPort) return false;
        try {
          hostPort.postMessage(jsonStr);
          return true;
        } catch (_) {
          return false;
        }
      };
      window.addEventListener('message', function(ev) {
        try {
          if (ev && ev.data && (ev.data === 'cyclekit-3d-boot-ready' || ev.data.type === 'boot_ready')) {
            window.webkit.messageHandlers.cyclekit3dOut.postMessage(JSON.stringify({
              type: 'boot_ready',
              fastPose: typeof window.__p3dPose === 'function',
              gatesV1: Boolean(ev.data && ev.data.gatesV1)
            }));
          }
        } catch (_) {}
      });
    })();
    """
}

struct CycleKit3dWebViewHost: UIViewRepresentable {
    let controller: CycleKit3dViewportController

    func makeUIView(context: Context) -> WKWebView {
        controller.webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        // State pushed over fast-path JS / MessageChannel without tearing down WebGL context
    }
}
