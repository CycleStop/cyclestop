import CycleStopCore
import SwiftUI
import UIKit
import WebKit

/// Persistent singleton `WKWebView` controller for B-class cloud channels (`日历 / 活动 / 功率 / /me/*`).
///
/// Key invariants:
/// - Injects Bridge v2 at `.atDocumentStart` (`forMainFrameOnly: true`) via `NativeFetchProxyBridge`.
/// - Uses `CustomEvent('cyclestop:host-navigate')` for 0ms client-side SPA switching without reload flash.
/// - Always sets `window.__cyclestopShellContext = detail` BEFORE `window.dispatchEvent(new CustomEvent('cyclestop:shell-context', ...))`
///   to prevent the first-paint race where React mounts after the initial event fires.
/// - Strictly writes `data-cs-theme` (never `data-theme`) and `localStorage['cyclestop.theme']`.
/// - Recovers gracefully on `webViewWebContentProcessDidTerminate` without crashing the host app.
@MainActor
final class EmbeddedPlatformWebViewController: NSObject, ObservableObject, WKNavigationDelegate {
    private let bridge: NativeFetchProxyBridge
    private var originConfig: PlatformOriginConfiguration

    @Published private(set) var isLoading: Bool = false
    @Published private(set) var lastErrorSummary: String?
    @Published private(set) var generation: Int = 0

    private weak var attachedWebView: WKWebView?
    private var urlObservation: NSKeyValueObservation?
    private var currentDarkTheme: Bool = false
    private var currentBackgroundColor: UIColor?
    private var pageReadyForSpa: Bool = false
    private var hasLoadedAnyPage: Bool = false
    private var lastLoadedUrl: String
    private var currentSpaUrl: String
    private var pendingInitialUrl: String?
    private(set) var latestShellContextJson: String?
    /// Optional test sink observing immediate `cyclestop:native-data-changed` dispatches without requiring a live `WKWebView`.
    var testNativeDataChangedSink: ((NativeDataChangedEventPayload) -> Void)?
    /// Optional readiness override for unit testing live vs unmounted `dispatchNativeDataChanged` behavior.
    var testWebViewReadyOverride: Bool?
    /// Read-only access to the latest serialized shell context snapshot (for cold-mount replay verification in tests).
    var latestShellContextSnapshotJsonForTesting: String? { latestShellContextJson }
    var isWebViewReadyForLiveEvents: Bool { testWebViewReadyOverride ?? (attachedWebView != nil && pageReadyForSpa) }

    var onSyncThemeFromWeb: ((String) -> Void)? {
        didSet { bridge.onSyncTheme = onSyncThemeFromWeb }
    }
    var onOverlayStateFromWeb: ((String, Bool) -> Void)? {
        didSet { bridge.onOverlayState = onOverlayStateFromWeb }
    }
    var onNavigateChannelFromWeb: ((String, String?) -> Void)? {
        didSet { bridge.onNavigateChannel = onNavigateChannelFromWeb }
    }
    var onOpenActivityReviewFromWeb: ((String) -> Void)? {
        didSet { bridge.onOpenActivityReview = onOpenActivityReviewFromWeb }
    }
    var onOpenTopSheetFromWeb: ((String) -> Void)? {
        didSet { bridge.onOpenTopSheet = onOpenTopSheetFromWeb }
    }
    var onRequestReauthFromWeb: (() -> Void)? {
        didSet { bridge.onRequestReauth = onRequestReauthFromWeb }
    }
    var onSessionRevokedFromBridge: (() -> Void)? {
        didSet { bridge.onSessionRevoked = onSessionRevokedFromBridge }
    }
    var onRequestLogoutFromWeb: (() -> Void)? {
        didSet { bridge.onRequestLogout = onRequestLogoutFromWeb }
    }
    var onLocalRideActionFromWeb: ((String, String) async -> LocalRideActionBridgeOutcome)? {
        didSet { bridge.onLocalRideActionAsync = onLocalRideActionFromWeb }
    }

    init(bridge: NativeFetchProxyBridge, originConfig: PlatformOriginConfiguration) {
        self.bridge = bridge
        self.originConfig = originConfig
        let defaultUrl = EmbeddedPlatformUrls.calendarUrl(darkTheme: false, origin: originConfig.documentOrigin)
        self.lastLoadedUrl = defaultUrl
        self.currentSpaUrl = defaultUrl
        super.init()
    }

    /// Sets an explicit canonical initial URL to be loaded as soon as `makeWebView` mounts
    /// (e.g. waking a ride-released `WKWebView` directly onto `/performance/activity?activityId=...`).
    func prepareInitialUrl(_ urlString: String, darkTheme: Bool) {
        currentDarkTheme = darkTheme
        let canonical = canonicalize(urlString, darkTheme: darkTheme)
        pendingInitialUrl = canonical
        lastLoadedUrl = canonical
        currentSpaUrl = canonical
    }

    func makeWebView(initialUrl: String, darkTheme: Bool, backgroundColor: UIColor? = nil) -> WKWebView {
        detachAttachedWebView(preserveUrl: false)
        currentDarkTheme = darkTheme
        if let backgroundColor {
            currentBackgroundColor = backgroundColor
        }
        pageReadyForSpa = false

        let userContent = WKUserContentController()
        userContent.add(
            WeakScriptMessageHandler(delegate: bridge),
            name: CycleKitAuthConstants.webMessageBridgeName
        )
        let bridgeScript = WKUserScript(
            source: NativeFetchProxyBridge.buildDocumentStartScript(),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        userContent.addUserScript(bridgeScript)

        let config = WKWebViewConfiguration()
        config.userContentController = userContent
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        // Full-bleed solid backing eliminates unnecessary CoreAnimation alpha compositing over 5.6M pixels.
        webView.isOpaque = true
        applyBackgroundColor(to: webView, darkTheme: darkTheme, backgroundColor: backgroundColor)
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        attachedWebView = webView
        bridge.replyWebView = webView
        urlObservation = webView.observe(\.url, options: [.new]) { [weak self] _, change in
            let observed = change.newValue??.absoluteString
            Task { @MainActor [weak self] in
                self?.handleObservedWebViewUrl(observed)
            }
        }

        let requestedUrl = pendingInitialUrl ?? initialUrl
        pendingInitialUrl = nil
        let safeUrl = canonicalize(requestedUrl, darkTheme: darkTheme)

        lastLoadedUrl = safeUrl
        currentSpaUrl = safeUrl
        hasLoadedAnyPage = true
        if let url = URL(string: safeUrl) {
            isLoading = true
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func reconfigureOrigin(_ nextConfig: PlatformOriginConfiguration, darkTheme: Bool) {
        detachAttachedWebView(preserveUrl: false)
        originConfig = nextConfig
        bridge.updateOriginConfig(nextConfig)
        currentDarkTheme = darkTheme
        pageReadyForSpa = false
        pendingInitialUrl = nil
        let defaultUrl = EmbeddedPlatformUrls.calendarUrl(darkTheme: darkTheme, origin: nextConfig.documentOrigin)
        lastLoadedUrl = defaultUrl
        currentSpaUrl = defaultUrl
        generation += 1
    }

    func setOverlayOccluded(_ occluded: Bool) {
        attachedWebView?.isUserInteractionEnabled = !occluded
        attachedWebView?.accessibilityElementsHidden = occluded
    }

    func navigate(to urlString: String, forceReload: Bool = false) {
        guard EmbeddedFetchAllowlist.isSamePlatformOrigin(
            candidateUrl: urlString,
            platformOrigin: originConfig.documentOrigin,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        ) else {
            return
        }

        let canonicalTarget = canonicalize(urlString, darkTheme: currentDarkTheme)
        guard let webView = attachedWebView else {
            pendingInitialUrl = canonicalTarget
            lastLoadedUrl = canonicalTarget
            currentSpaUrl = canonicalTarget
            return
        }

        let liveUrl = webView.url?.absoluteString ?? currentSpaUrl
        if !forceReload && pageReadyForSpa && EmbeddedPlatformUrls.routesMatchSemantically(canonicalTarget, liveUrl) {
            lastLoadedUrl = canonicalTarget
            return
        }

        if !forceReload, pageReadyForSpa, let pathAndQuery = extractPathAndQuery(canonicalTarget) {
            lastLoadedUrl = canonicalTarget
            webView.callAsyncJavaScript(
                Self.buildHostNavigateAsyncScriptBody(),
                arguments: [
                    "targetPath": pathAndQuery,
                    "replace": false
                ],
                in: nil,
                in: .page
            ) { [weak self, weak webView] result in
                Task { @MainActor in
                    guard let self, let webView, self.attachedWebView === webView else { return }
                    let handled: Bool
                    switch result {
                    case .success(let value):
                        handled = (value as? String) == "handled"
                    case .failure:
                        handled = false
                    }
                    if handled {
                        if let observed = webView.url?.absoluteString,
                           EmbeddedFetchAllowlist.isSamePlatformOrigin(
                               candidateUrl: observed,
                               platformOrigin: self.originConfig.documentOrigin,
                               allowLoopbackHttp: self.originConfig.allowLoopbackHttp,
                               allowLanDebugHost: self.originConfig.allowLanDebugHost
                           ) {
                            self.currentSpaUrl = observed
                        } else {
                            self.currentSpaUrl = canonicalTarget
                        }
                    } else if let fallbackUrl = URL(string: canonicalTarget) {
                        self.pageReadyForSpa = false
                        self.isLoading = true
                        webView.load(URLRequest(url: fallbackUrl))
                    }
                }
            }
            return
        }

        lastLoadedUrl = canonicalTarget
        currentSpaUrl = canonicalTarget
        pageReadyForSpa = false
        if let url = URL(string: canonicalTarget) {
            isLoading = true
            webView.load(URLRequest(url: url))
        }
    }

    /// Writes `window.__cyclestopShellContext = detail` BEFORE dispatching `cyclestop:shell-context`
    /// so SPA views mounting asynchronously never miss the latest hardware/pulse snapshot.
    /// Sanitizes string fields BEFORE serialization (never running raw line-regex over serialized JSON)
    /// and verifies valid JSON before caching or injecting.
    func pushShellContext(_ snapshotJson: String) {
        guard let sanitizedJson = EmbeddedShellContextBuilder.sanitizeSerializedContextJson(snapshotJson) else {
            return
        }
        latestShellContextJson = sanitizedJson
        guard let webView = attachedWebView,
              let currentUrl = webView.url?.absoluteString,
              EmbeddedFetchAllowlist.isSamePlatformOrigin(
                  candidateUrl: currentUrl,
                  platformOrigin: originConfig.documentOrigin,
                  allowLoopbackHttp: originConfig.allowLoopbackHttp,
                  allowLanDebugHost: originConfig.allowLanDebugHost
              ) else {
            return
        }
        webView.evaluateJavaScript(Self.buildShellContextScript(sanitizedJson))
    }

    /// Dispatches `CustomEvent('cyclestop:native-data-changed', { detail })` immediately ONLY when
    /// a same-origin `WKWebView` is currently attached and SPA-ready. Never recreates or wakes a
    /// ride-released `WKWebView` (cold-mount replay is handled via `latestShellContextJson`).
    @discardableResult
    func dispatchNativeDataChanged(_ event: NativeDataChangedEventPayload) -> Bool {
        guard let eventJson = event.toJsonString() else { return false }
        if let sink = testNativeDataChangedSink {
            guard isWebViewReadyForLiveEvents else { return false }
            sink(event)
            return true
        }
        guard pageReadyForSpa,
              let webView = attachedWebView,
              let currentUrl = webView.url?.absoluteString,
              EmbeddedFetchAllowlist.isSamePlatformOrigin(
                  candidateUrl: currentUrl,
                  platformOrigin: originConfig.documentOrigin,
                  allowLoopbackHttp: originConfig.allowLoopbackHttp,
                  allowLanDebugHost: originConfig.allowLanDebugHost
              ) else {
            return false
        }
        webView.evaluateJavaScript(Self.buildNativeDataChangedScript(eventJson))
        return true
    }

    /// Dispatches `CustomEvent('cyclestop:auth-changed', { detail: { authenticated } })` to a live
    /// same-origin SPA so `MainControlProvider` can recover without flicker when auth state changes.
    func dispatchAuthChanged(authenticated: Bool) {
        guard let webView = attachedWebView,
              let currentUrl = webView.url?.absoluteString,
              EmbeddedFetchAllowlist.isSamePlatformOrigin(
                  candidateUrl: currentUrl,
                  platformOrigin: originConfig.documentOrigin,
                  allowLoopbackHttp: originConfig.allowLoopbackHttp,
                  allowLanDebugHost: originConfig.allowLanDebugHost
              ) else {
            return
        }
        webView.evaluateJavaScript(Self.buildAuthChangedScript(authenticated: authenticated))
    }

    func syncTheme(darkTheme: Bool, backgroundColor: UIColor? = nil) {
        currentDarkTheme = darkTheme
        if let backgroundColor {
            currentBackgroundColor = backgroundColor
        }
        lastLoadedUrl = canonicalize(lastLoadedUrl, darkTheme: darkTheme)
        if let pending = pendingInitialUrl {
            pendingInitialUrl = canonicalize(pending, darkTheme: darkTheme)
        }
        guard let webView = attachedWebView else { return }
        applyBackgroundColor(to: webView, darkTheme: darkTheme, backgroundColor: backgroundColor)
        if let currentUrl = webView.url?.absoluteString,
           EmbeddedFetchAllowlist.isSamePlatformOrigin(
               candidateUrl: currentUrl,
               platformOrigin: originConfig.documentOrigin,
               allowLoopbackHttp: originConfig.allowLoopbackHttp,
               allowLanDebugHost: originConfig.allowLanDebugHost
           ) {
            webView.evaluateJavaScript(Self.buildThemeSyncScript(darkTheme: darkTheme))
        }
    }

    /// Returns a strictly sanitized diagnostic snapshot for WKWebView & native fetch bridge
    /// (path + non-sensitive query key names only; zero full URLs, activity IDs, tokens, or stale pre-mount URLs).
    func buildDiagnosticSnapshot(cloudWebViewMounted: Bool) -> WebBridgeDiagnosticSnapshot {
        let hasActiveOrPriorLoad = hasLoadedAnyPage || attachedWebView != nil
        let rawUrl = hasActiveOrPriorLoad ? (attachedWebView?.url?.absoluteString ?? lastLoadedUrl) : nil
        let redactedUrl = rawUrl.map { TokenRedactor.redactUrlPathAndQueryKeys($0) }
        let embedMode: String? = rawUrl.flatMap {
            Self.extractSafeEmbedMode(from: $0) ?? Self.extractSafeEmbedMode(from: lastLoadedUrl)
        }
        return WebBridgeDiagnosticSnapshot(
            cloudWebViewMounted: cloudWebViewMounted,
            webViewGeneration: generation,
            lastLoadedUrlRedacted: (redactedUrl?.isEmpty == false) ? redactedUrl : nil,
            lastEmbedMode: embedMode,
            lastBootstrapStatus: bridge.lastBootstrapStatus,
            recentBridgeFetchSummary: bridge.recentFetchDiagnostics()
        )
    }

    private static func extractSafeEmbedMode(from rawUrl: String) -> String? {
        guard let components = URLComponents(string: rawUrl),
              let value = components.queryItems?.first(where: { $0.name.lowercased() == "embed" })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased(),
              ["ipad", "desktop", "mobile", "none", "web"].contains(value) else {
            return nil
        }
        return value
    }

    /// Returns the explicit pending target or last visited same-origin cloud URL, ALWAYS canonicalized
    /// with `embed=ipad` and current `theme=<light|dark>` (preserving `activityId`/`from`/etc.).
    func resolvedRestoreUrl(darkTheme: Bool) -> String {
        let candidate = pendingInitialUrl ?? lastLoadedUrl
        return canonicalize(candidate, darkTheme: darkTheme)
    }

    /// Saves the canonicalized current cloud route (preserving `embed=ipad&theme=...` + business query)
    /// and tears down the live `WKWebView` before entering the 3D Ride Cockpit so 4GB iPads never run
    /// two concurrent `WebKit.WebContent` processes.
    func suspendAndReleaseForRide() {
        pageReadyForSpa = false
        isLoading = false
        bridge.cancelAll()
        detachAttachedWebView(preserveUrl: true)
    }

    func clearAllWebStateOnLogout() {
        pageReadyForSpa = false
        hasLoadedAnyPage = false
        isLoading = false
        lastErrorSummary = nil
        pendingInitialUrl = nil
        latestShellContextJson = nil
        bridge.cancelAll()
        bridge.clearDiagnostics()
        detachAttachedWebView(preserveUrl: false)
        let defaultUrl = EmbeddedPlatformUrls.calendarUrl(darkTheme: currentDarkTheme, origin: originConfig.documentOrigin)
        lastLoadedUrl = defaultUrl
        currentSpaUrl = defaultUrl
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {}
        generation += 1
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard navigationAction.targetFrame?.isMainFrame == true else {
            return .allow
        }
        let target = navigationAction.request.url?.absoluteString ?? ""
        if target == "about:blank" {
            return .allow
        }
        if EmbeddedFetchAllowlist.isSamePlatformOrigin(
            candidateUrl: target,
            platformOrigin: originConfig.documentOrigin,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        ) {
            currentSpaUrl = target
            lastLoadedUrl = canonicalize(target, darkTheme: currentDarkTheme)
            return .allow
        }
        if EmbeddedFetchAllowlist.isAllowedHttpsExternalUrl(target), let url = URL(string: target) {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard attachedWebView === webView else { return }
        isLoading = false
        lastErrorSummary = nil
        if let url = webView.url?.absoluteString,
           EmbeddedFetchAllowlist.isSamePlatformOrigin(
               candidateUrl: url,
               platformOrigin: originConfig.documentOrigin,
               allowLoopbackHttp: originConfig.allowLoopbackHttp,
               allowLanDebugHost: originConfig.allowLanDebugHost
           ) {
            currentSpaUrl = url
            lastLoadedUrl = canonicalize(url, darkTheme: currentDarkTheme)
            pageReadyForSpa = true
            webView.evaluateJavaScript(Self.buildThemeSyncScript(darkTheme: currentDarkTheme))
            if let ctx = latestShellContextJson {
                webView.evaluateJavaScript(Self.buildShellContextScript(ctx))
            }
            #if DEBUG
            onPageDidFinishSameOrigin?(url)
            #endif
        }
    }

    #if DEBUG
    var onPageDidFinishSameOrigin: ((String) -> Void)?

    /// Executes an automated Bridge v2 self-test inside the loaded same-origin WebView and
    /// calls back with a JSON dictionary containing `pingBridge()`, `data-cs-theme`,
    /// `data-embed-mode`, and `cyclestop:host-navigate` 0ms transition verification.
    func runDebugBridgeProbe(completion: @escaping ([String: Any]) -> Void) {
        guard let webView = attachedWebView else {
            completion(["error": "no_attached_webview"])
            return
        }
        let triggerScript = """
        (function() {
          var bridge = window.cyclestopDesktop;
          var root = document.documentElement;
          var appEl = document.getElementById('app');
          var base = {
            url: window.location.href,
            hasDesktopBridge: Boolean(bridge),
            hasNativeFetch: typeof window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)NativeFetch === 'function',
            bridgeVersion: bridge ? bridge.bridgeVersion : 0,
            authMode: bridge ? bridge.authMode : 'none',
            platform: bridge ? bridge.platform : 'none',
            dataCsTheme: root ? root.getAttribute('data-cs-theme') : null,
            dataEmbedMode: root ? root.getAttribute('data-embed-mode') : null,
            appHtmlLen: appEl ? appEl.innerHTML.length : 0,
            bodyTextSample: (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120)
          };
          window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)M0ProbeResult = JSON.stringify(base);
          if (bridge && typeof bridge.pingBridge === 'function') {
            bridge.pingBridge().then(function(pong) {
              base.pingOk = true;
              base.pong = pong;
              window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)M0ProbeResult = JSON.stringify(base);
            }).catch(function(err) {
              base.pingOk = false;
              base.pingError = String(err && err.message || err);
              window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)M0ProbeResult = JSON.stringify(base);
            });
          }
          return window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)M0ProbeResult;
        })();
        """
        webView.evaluateJavaScript(triggerScript) { [weak webView] _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak webView] in
                webView?.evaluateJavaScript("window.\(CycleKitAuthConstants.javaScriptSymbolPrefix)M0ProbeResult || '{}'") { result, _ in
                    guard let raw = result as? String,
                          let data = raw.data(using: .utf8),
                          let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                        completion(["error": "invalid_probe_json"])
                        return
                    }
                    completion(dict)
                }
            }
        }
    }
    #endif

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard attachedWebView === webView else { return }
        pageReadyForSpa = false
        isLoading = false
        lastErrorSummary = TokenRedactor.redactLogText(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard attachedWebView === webView else { return }
        pageReadyForSpa = false
        bridge.cancelAll()
        detachAttachedWebView(preserveUrl: true)
        generation += 1
    }

    // MARK: - Helpers

    private func handleObservedWebViewUrl(_ rawUrl: String?) {
        guard let rawUrl,
              EmbeddedFetchAllowlist.isSamePlatformOrigin(
                  candidateUrl: rawUrl,
                  platformOrigin: originConfig.documentOrigin,
                  allowLoopbackHttp: originConfig.allowLoopbackHttp,
                  allowLanDebugHost: originConfig.allowLanDebugHost
              ) else {
            return
        }
        currentSpaUrl = rawUrl
        lastLoadedUrl = canonicalize(rawUrl, darkTheme: currentDarkTheme)
    }

    private func detachAttachedWebView(preserveUrl: Bool) {
        urlObservation?.invalidate()
        urlObservation = nil
        if let webView = attachedWebView {
            if preserveUrl,
               let current = webView.url?.absoluteString,
               EmbeddedFetchAllowlist.isSamePlatformOrigin(
                   candidateUrl: current,
                   platformOrigin: originConfig.documentOrigin,
                   allowLoopbackHttp: originConfig.allowLoopbackHttp,
                   allowLanDebugHost: originConfig.allowLanDebugHost
               ) {
                let canonical = canonicalize(current, darkTheme: currentDarkTheme)
                lastLoadedUrl = canonical
                currentSpaUrl = canonical
            }
            webView.stopLoading()
            webView.navigationDelegate = nil
            webView.loadHTMLString("", baseURL: nil)
            webView.configuration.userContentController.removeScriptMessageHandler(
                forName: CycleKitAuthConstants.webMessageBridgeName
            )
        }
        attachedWebView = nil
        bridge.replyWebView = nil
    }

    private func canonicalize(_ rawUrl: String, darkTheme: Bool) -> String {
        EmbeddedPlatformUrls.canonicalizeEmbeddedUrl(
            rawUrl,
            darkTheme: darkTheme,
            origin: originConfig.documentOrigin,
            allowLoopbackHttp: originConfig.allowLoopbackHttp,
            allowLanDebugHost: originConfig.allowLanDebugHost
        )
    }

    private func applyBackgroundColor(to webView: WKWebView, darkTheme: Bool, backgroundColor: UIColor? = nil) {
        let fallback = darkTheme
            ? UIColor(red: 15.0 / 255.0, green: 18.0 / 255.0, blue: 24.0 / 255.0, alpha: 1.0) // #0F1218
            : UIColor(red: 246.0 / 255.0, green: 245.0 / 255.0, blue: 240.0 / 255.0, alpha: 1.0) // #F6F5F0
        let color = backgroundColor ?? currentBackgroundColor ?? fallback
        webView.isOpaque = true
        webView.backgroundColor = color
        webView.scrollView.backgroundColor = color
    }

    private func extractPathAndQuery(_ urlStr: String) -> String? {
        guard let components = URLComponents(string: urlStr),
              components.percentEncodedPath.hasPrefix("/") else {
            return nil
        }
        let q = components.percentEncodedQuery.map { "?\($0)" } ?? ""
        return "\(components.percentEncodedPath)\(q)"
    }

    static func buildThemeSyncScript(darkTheme: Bool) -> String {
        let mode = EmbeddedPlatformUrls.themeValue(darkTheme: darkTheme)
        return """
        (function() {
          try {
            var root = document.documentElement;
            if (root) {
              root.setAttribute('data-cs-theme', '\(mode)');
              root.style.colorScheme = '\(mode)';
            }
            try { localStorage.setItem('cyclestop.theme', '\(mode)'); } catch (_) {}
            window.dispatchEvent(new CustomEvent('cyclestop:theme-change', { detail: { theme: '\(mode)' } }));
          } catch (_) {}
        })();
        """
    }

    static func buildShellContextScript(_ snapshotJson: String) -> String {
        let quoted = NativeFetchProxyBridge.jsStringLiteral(snapshotJson) ?? "\"{}\""
        return """
        (function() {
          try {
            var detail = JSON.parse(\(quoted));
            window.__cyclestopShellContext = detail;
            window.__cyclestopNativeShellContext = detail;
            window.dispatchEvent(new CustomEvent('cyclestop:shell-context', { detail: detail }));
          } catch (_) {}
        })();
        """
    }

    static func buildNativeDataChangedScript(_ eventJson: String) -> String {
        let quoted = NativeFetchProxyBridge.jsStringLiteral(eventJson) ?? "\"{}\""
        return """
        (function() {
          try {
            var detail = JSON.parse(\(quoted));
            window.dispatchEvent(new CustomEvent('cyclestop:native-data-changed', { detail: detail }));
          } catch (_) {}
        })();
        """
    }

    static func buildAuthChangedScript(authenticated: Bool) -> String {
        """
        (function() {
          try {
            window.dispatchEvent(new CustomEvent('cyclestop:auth-changed', {
              detail: { authenticated: \(authenticated ? "true" : "false") }
            }));
          } catch (_) {}
        })();
        """
    }

    /// Async JS function body executed via `WKWebView.callAsyncJavaScript` with `targetPath` and `replace`.
    /// Recognizes `ev.defaultPrevented` immediately, then awaits one microtask and compares normalized
    /// pathname + business query parameters (ignoring `embed`/`theme` stripped by `sanitizeMainNext`).
    static func buildHostNavigateAsyncScriptBody() -> String {
        """
        try {
          const ev = new CustomEvent('cyclestop:host-navigate', {
            cancelable: true,
            detail: { path: targetPath, replace: Boolean(replace) }
          });
          window.dispatchEvent(ev);
          if (ev.defaultPrevented) {
            return 'handled';
          }
          await Promise.resolve();
          const expected = new URL(targetPath, window.location.origin);
          const current = new URL(window.location.href);
          const normPath = (p) => (p.length > 1 && p.endsWith('/')) ? p.slice(0, -1) : p;
          if (normPath(current.pathname) !== normPath(expected.pathname)) {
            return 'unhandled';
          }
          for (const [k, v] of expected.searchParams.entries()) {
            const lower = k.toLowerCase();
            if (lower === 'embed' || lower === 'theme') continue;
            if (current.searchParams.get(k) !== v) {
              return 'unhandled';
            }
          }
          return 'handled';
        } catch (_) {
          return 'unhandled';
        }
        """
    }
}

struct EmbeddedPlatformWebViewHost: UIViewRepresentable {
    @ObservedObject var controller: EmbeddedPlatformWebViewController
    let initialUrl: String
    let darkTheme: Bool
    var backgroundColor: UIColor? = nil

    func makeUIView(context: Context) -> WKWebView {
        controller.makeWebView(initialUrl: initialUrl, darkTheme: darkTheme, backgroundColor: backgroundColor)
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        // Updates are driven imperatively by `EmbeddedPlatformWebViewController` to keep 0ms SPA state intact.
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: ()) {
        uiView.stopLoading()
        uiView.navigationDelegate = nil
        uiView.configuration.userContentController.removeScriptMessageHandler(
            forName: CycleKitAuthConstants.webMessageBridgeName
        )
    }
}

/// Authoritative coordinator unifying Keychain vault reconciliation, explicit cloud navigation
/// intents (e.g. post-ride deep review `activityDetailUrl`), and single-consumption `authSessionEpoch`
/// transitions so SwiftUI `.onChange(of: authManager.authSessionEpoch)` can NEVER overwrite an
/// explicit detail URL back to a default channel list URL or trigger duplicate bootstrap reloads.
@MainActor
final class CloudWebNavigationCoordinator: ObservableObject {
    @Published private(set) var cloudWebViewMounted: Bool = false
    @Published private(set) var pendingCloudTargetUrl: String?
    @Published private(set) var lastEmbeddedChannel: CycleKitChannel = .activities

    private(set) var lastConsumedAuthSessionEpoch: Int
    /// Session-scoped native `.fit` upload invalidation state (non-published to keep zero SwiftUI redraw overhead).
    private(set) var nativeDataInvalidation: NativeDataInvalidationState

    init(initialAuthSessionEpoch: Int = 0) {
        self.lastConsumedAuthSessionEpoch = initialAuthSessionEpoch
        self.nativeDataInvalidation = NativeDataInvalidationState(sessionEpoch: initialAuthSessionEpoch)
    }

    /// Records a confirmed cloud `.fit` upload for the active authenticated session.
    /// - Rejects uploads whose `capturedSessionEpoch` no longer matches `authManager.authSessionEpoch` or when logged out.
    /// - Dispatches `cyclestop:native-data-changed` immediately ONLY if the cloud `WKWebView` is mounted & ready.
    /// - Never wakes or remounts a ride-released `WKWebView`; caller must still push updated shell context for cold-mount replay.
    @discardableResult
    func recordFitUploadSucceeded(
        cloudActivityId: String?,
        capturedSessionEpoch: Int,
        authManager: OAuthSessionManager,
        webController: EmbeddedPlatformWebViewController
    ) -> NativeDataChangedEventPayload? {
        guard let event = nativeDataInvalidation.recordFitUploadSucceeded(
            cloudActivityId: cloudActivityId,
            capturedSessionEpoch: capturedSessionEpoch,
            currentSessionEpoch: authManager.authSessionEpoch,
            isAuthenticated: authManager.isAuthenticated
        ) else {
            return nil
        }
        if cloudWebViewMounted {
            _ = webController.dispatchNativeDataChanged(event)
        }
        return event
    }

    func resetNativeDataInvalidation(forSessionEpoch sessionEpoch: Int) {
        nativeDataInvalidation.reset(forSessionEpoch: sessionEpoch)
    }

    struct NavigationOutcome: Equatable {
        let didConsumeAuthRecoveryEpoch: Bool
        let mountedNow: Bool
        let resolvedUrl: String?
    }

    /// Unified entry point for mounting/navigating to any embedded cloud channel or explicit deep-link URL.
    @discardableResult
    func ensureCloudWebViewMountedAndNavigate(
        channel: CycleKitChannel,
        explicitUrl: String? = nil,
        defaultChannelUrl: String?,
        forceReload: Bool = false,
        darkTheme: Bool,
        authManager: OAuthSessionManager,
        webController: EmbeddedPlatformWebViewController
    ) -> NavigationOutcome {
        if channel.isEmbeddedCloud {
            lastEmbeddedChannel = channel
        }
        guard let fallbackTargetUrl = explicitUrl ?? defaultChannelUrl else {
            return NavigationOutcome(didConsumeAuthRecoveryEpoch: false, mountedNow: false, resolvedUrl: nil)
        }

        if !authManager.isAuthenticated {
            if let explicitUrl {
                pendingCloudTargetUrl = explicitUrl
            }
            _ = authManager.reconcileSessionFromVault(trigger: "enter_cloud_\(channel.rawValue)")
        }

        guard authManager.isAuthenticated else {
            pendingCloudTargetUrl = explicitUrl
            cloudWebViewMounted = false
            return NavigationOutcome(didConsumeAuthRecoveryEpoch: false, mountedNow: false, resolvedUrl: nil)
        }

        // Atomically consume any authSessionEpoch increment triggered by reconcile above so the
        // subsequent SwiftUI `.onChange(of: authManager.authSessionEpoch)` callback is a clean no-op
        // and NEVER overwrites an explicit activityDetailUrl with a default channel list URL.
        var consumedAuthEpoch = false
        if authManager.authSessionEpoch != lastConsumedAuthSessionEpoch {
            lastConsumedAuthSessionEpoch = authManager.authSessionEpoch
            nativeDataInvalidation.reset(forSessionEpoch: authManager.authSessionEpoch)
            consumedAuthEpoch = true
        }

        let effectiveTargetUrl = explicitUrl ?? pendingCloudTargetUrl ?? fallbackTargetUrl
        pendingCloudTargetUrl = nil

        let wasMounted = cloudWebViewMounted
        if !wasMounted {
            webController.prepareInitialUrl(effectiveTargetUrl, darkTheme: darkTheme)
            cloudWebViewMounted = true
            return NavigationOutcome(
                didConsumeAuthRecoveryEpoch: consumedAuthEpoch,
                mountedNow: true,
                resolvedUrl: effectiveTargetUrl
            )
        } else {
            webController.navigate(to: effectiveTargetUrl, forceReload: forceReload || consumedAuthEpoch)
            return NavigationOutcome(
                didConsumeAuthRecoveryEpoch: consumedAuthEpoch,
                mountedNow: false,
                resolvedUrl: effectiveTargetUrl
            )
        }
    }

    /// Handles SwiftUI `.onChange(of: authManager.authSessionEpoch)` idempotently (each epoch consumed at most once).
    /// Returns `true` iff this epoch was newly consumed and the caller should perform post-auth sync/refresh.
    @discardableResult
    func handleAuthSessionEpochChanged(
        authManager: OAuthSessionManager,
        activeChannel: CycleKitChannel,
        defaultChannelUrl: String?,
        darkTheme: Bool,
        webController: EmbeddedPlatformWebViewController
    ) -> Bool {
        let currentEpoch = authManager.authSessionEpoch
        guard currentEpoch != lastConsumedAuthSessionEpoch else {
            return false
        }
        lastConsumedAuthSessionEpoch = currentEpoch
        nativeDataInvalidation.reset(forSessionEpoch: currentEpoch)

        if authManager.isAuthenticated {
            if activeChannel.isEmbeddedCloud {
                let targetUrl: String?
                if let explicit = pendingCloudTargetUrl {
                    targetUrl = explicit
                } else if cloudWebViewMounted {
                    targetUrl = webController.resolvedRestoreUrl(darkTheme: darkTheme)
                } else {
                    targetUrl = defaultChannelUrl
                }
                pendingCloudTargetUrl = nil
                if let targetUrl {
                    if cloudWebViewMounted {
                        webController.dispatchAuthChanged(authenticated: true)
                        webController.navigate(to: targetUrl, forceReload: true)
                    } else {
                        webController.prepareInitialUrl(targetUrl, darkTheme: darkTheme)
                        cloudWebViewMounted = true
                    }
                }
            } else if cloudWebViewMounted {
                webController.dispatchAuthChanged(authenticated: true)
            }
        } else {
            clearWebStateOnLogout(webController: webController)
        }
        return true
    }

    func suspendForRide(webController: EmbeddedPlatformWebViewController) {
        webController.suspendAndReleaseForRide()
        cloudWebViewMounted = false
    }

    func clearWebStateOnLogout(webController: EmbeddedPlatformWebViewController) {
        cloudWebViewMounted = false
        pendingCloudTargetUrl = nil
        nativeDataInvalidation.reset(forSessionEpoch: lastConsumedAuthSessionEpoch)
        webController.clearAllWebStateOnLogout()
    }
}
