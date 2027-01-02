package cn.cyclestop.cyclekit.auth

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.net.URI

/**
 * Controller for the M-Auth-B / Bridge v2 embedded Platform WebView (`?embed=ipad`).
 *
 * Security & resilience invariants:
 * - Strictly uses `WebViewCompat.addWebMessageListener` + `addDocumentStartJavaScript` scoped
 *   exclusively to `allowedOriginRules` (NEVER `@JavascriptInterface`).
 * - Intercepts `https://sync.example.invalid` navigation to launch Custom Tabs / system browser and
 *   supports App Link callback handoff back into this authenticated WebView.
 * - Overrides `onRenderProcessGone` returning `true` to prevent UI process termination and
 *   triggers graceful WebView reconstruction.
 * - Raw tokens never touch WebView JS, DOM storage, or cookies.
 * - Provides [setOverlayOccluded] focus/accessibility lock, [pushShellContext] event dispatch,
 *   same-origin SPA `cyclestop:host-navigate` transitions, and persistent keep-alive visibility.
 */
class EmbeddedPlatformWebViewController(
    private val bridge: NativeFetchProxyBridge,
    private val platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val allowLoopbackHttp: Boolean = false,
    private val onLaunchExternalBrowser: (url: String, isIntervalsOAuth: Boolean) -> Unit,
    private val onRenderProcessCrashed: (didCrash: Boolean) -> Unit,
    private val onPageStateChanged: (url: String?, isLoading: Boolean, errorSummary: String?) -> Unit = { _, _, _ -> },
    private val onVisitedUrlChanged: (url: String) -> Unit = {},
    private val onDiagnosticEvent: (String) -> Unit = {},
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val normalizedPlatformOrigin: String =
        EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin, allowLoopbackHttp = allowLoopbackHttp)
            ?: CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN
    private val allowedOriginRules: Set<String> = setOf(normalizedPlatformOrigin)

    @Volatile
    private var attachedWebView: WebView? = null
    private var documentStartScriptHandler: ScriptHandler? = null

    @Volatile
    private var currentDarkTheme: Boolean = false

    @Volatile
    private var currentBackgroundColorInt: Int? = null

    @Volatile
    private var pageReadyForSpa: Boolean = false

    @Volatile
    private var isOverlayOccludedState: Boolean = false

    @Volatile
    private var isSurfaceVisible: Boolean = true

    @Volatile
    private var latestShellContextJson: String? = null

    @Volatile
    var lastLoadedUrl: String = "$normalizedPlatformOrigin/?embed=ipad"
        private set

    @SuppressLint("SetJavaScriptEnabled")
    fun createConfiguredWebView(
        context: Context,
        initialUrl: String,
        darkTheme: Boolean = currentDarkTheme,
        backgroundColorInt: Int? = currentBackgroundColorInt,
    ): WebView {
        currentDarkTheme = darkTheme
        if (backgroundColorInt != null) {
            currentBackgroundColorInt = backgroundColorInt
        }
        pageReadyForSpa = false
        val safeInitialUrl = if (
            EmbeddedFetchAllowlist.isSamePlatformOrigin(
                candidateUrl = initialUrl,
                platformOrigin = normalizedPlatformOrigin,
                allowLoopbackHttp = allowLoopbackHttp,
            )
        ) {
            initialUrl
        } else {
            "$normalizedPlatformOrigin/?embed=ipad&theme=${themeValueFor(darkTheme)}"
        }
        lastLoadedUrl = safeInitialUrl

        val resolvedBgColor = backgroundColorInt ?: currentBackgroundColorInt ?: backgroundColorForTheme(darkTheme)
        val webView = WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(resolvedBgColor)
            visibility = if (isSurfaceVisible) View.VISIBLE else View.INVISIBLE
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = false
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                setSupportMultipleWindows(false)
                javaScriptCanOpenWindowsAutomatically = false
                useWideViewPort = true
                loadWithOverviewMode = true
                cacheMode = WebSettings.LOAD_DEFAULT
            }
        }
        applyOcclusionLock(webView, isOverlayOccludedState)

        // Security: never attach @JavascriptInterface. Use origin-scoped WebMessageListener only.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView,
                CycleKitAuthConstants.WEB_MESSAGE_BRIDGE_NAME,
                allowedOriginRules,
            ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
                val raw = message.data ?: return@addWebMessageListener
                bridge.onWebMessage(
                    rawMessage = raw,
                    sourceOrigin = sourceOrigin.toString(),
                    isMainFrame = isMainFrame,
                    replySender = BridgeMessageSender { replyJson ->
                        mainHandler.post {
                            runCatching { replyProxy.postMessage(replyJson) }
                        }
                    },
                )
            }
        } else {
            onDiagnosticEvent("WARN: WebViewFeature.WEB_MESSAGE_LISTENER unsupported on this WebView")
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            documentStartScriptHandler = WebViewCompat.addDocumentStartJavaScript(
                webView,
                DocumentStartBridgeScript.build(CycleKitAuthConstants.WEB_MESSAGE_BRIDGE_NAME),
                allowedOriginRules,
            )
        } else {
            onDiagnosticEvent("WARN: WebViewFeature.DOCUMENT_START_SCRIPT unsupported on this WebView")
        }

        webView.webChromeClient = object : WebChromeClient() {}
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                if (!request.isForMainFrame) {
                    return false
                }
                val targetUrl = request.url?.toString().orEmpty()
                if (EmbeddedFetchAllowlist.isSamePlatformOrigin(targetUrl, normalizedPlatformOrigin, allowLoopbackHttp)) {
                    lastLoadedUrl = targetUrl
                    return false
                }
                if (EmbeddedFetchAllowlist.isIntervalsAuthorizeUrl(targetUrl)) {
                    onDiagnosticEvent("Intercepted Intervals.icu OAuth URL -> launching Custom Tabs / browser")
                    onLaunchExternalBrowser(targetUrl, true)
                    return true
                }
                if (EmbeddedFetchAllowlist.isAllowedHttpsExternalUrl(targetUrl)) {
                    onDiagnosticEvent("Intercepted external HTTPS URL -> launching external browser")
                    onLaunchExternalBrowser(targetUrl, false)
                    return true
                }
                onDiagnosticEvent("Blocked non-HTTPS or disallowed WebView navigation")
                return true
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (attachedWebView !== view || url.isNullOrBlank()) return
                if (EmbeddedFetchAllowlist.isSamePlatformOrigin(url, normalizedPlatformOrigin, allowLoopbackHttp)) {
                    lastLoadedUrl = withUpdatedThemeQueryParam(url, currentDarkTheme)
                    onVisitedUrlChanged(url)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (attachedWebView !== view) return
                if (url != null && EmbeddedFetchAllowlist.isSamePlatformOrigin(url, normalizedPlatformOrigin, allowLoopbackHttp)) {
                    lastLoadedUrl = withUpdatedThemeQueryParam(url, currentDarkTheme)
                    pageReadyForSpa = true
                    onVisitedUrlChanged(url)
                    // Re-sync theme & latest shell context snapshot after document load.
                    runCatching { view.evaluateJavascript(buildThemeSyncScript(currentDarkTheme), null) }
                    latestShellContextJson?.let { ctxJson ->
                        runCatching { view.evaluateJavascript(buildShellContextScript(ctxJson), null) }
                    }
                }
                onPageStateChanged(url, false, null)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (attachedWebView !== view) return
                if (request.isForMainFrame) {
                    pageReadyForSpa = false
                    onPageStateChanged(
                        request.url?.toString(),
                        false,
                        "HTTP/Net error ${error.errorCode}: ${error.description}",
                    )
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                val didCrash = detail.didCrash()
                val wasCurrent = attachedWebView === view
                onDiagnosticEvent("WebView render process gone (didCrash=$didCrash, current=$wasCurrent) -> graceful rebuild")
                if (wasCurrent) {
                    pageReadyForSpa = false
                    bridge.cancelAll()
                }
                detachAndDestroy(view)
                if (wasCurrent) {
                    onRenderProcessCrashed(didCrash)
                }
                // Always return true so the host UI process is NOT killed by Android.
                return true
            }
        }

        attachedWebView = webView
        onPageStateChanged(safeInitialUrl, true, null)
        webView.loadUrl(safeInitialUrl)
        return webView
    }

    fun hasAttachedWebView(): Boolean = attachedWebView != null

    /**
     * Locks or unlocks focus and accessibility traversal on the embedded WebView when native
     * Compose sheets, modals, or `D1` radial controls occlude the stage (Blueprint §1.5).
     */
    fun setOverlayOccluded(occluded: Boolean) {
        isOverlayOccludedState = occluded
        mainHandler.post {
            val view = attachedWebView ?: return@post
            applyOcclusionLock(view, occluded)
        }
    }

    /**
     * Keeps the single persistent WebView mounted (`View.INVISIBLE`) while viewing native channels
     * (`今日 / 课程 / 赛段`) so switching back to cloud channels renders in 0ms without white-screen flash.
     */
    fun setWebViewVisible(visible: Boolean) {
        isSurfaceVisible = visible
        mainHandler.post {
            val view = attachedWebView ?: return@post
            val nextVis = if (visible) View.VISIBLE else View.INVISIBLE
            if (view.visibility != nextVis) {
                view.visibility = nextVis
            }
            if (!visible) {
                view.clearFocus()
            }
        }
    }

    /**
     * Pauses WebView JS/rendering timers during full-screen 3D Ride Cockpit sessions to preserve
     * GPU/memory budget, and resumes when leaving the cockpit.
     */
    fun setRidePaused(paused: Boolean) {
        mainHandler.post {
            val view = attachedWebView ?: return@post
            runCatching {
                if (paused) view.onPause() else view.onResume()
            }
        }
    }

    fun canGoBack(): Boolean = attachedWebView?.canGoBack() == true

    fun goBack(): Boolean {
        val view = attachedWebView ?: return false
        if (!view.canGoBack()) return false
        mainHandler.post { runCatching { view.goBack() } }
        return true
    }

    fun reload() {
        mainHandler.post {
            val view = attachedWebView ?: return@post
            pageReadyForSpa = false
            onPageStateChanged(lastLoadedUrl, true, null)
            view.loadUrl(lastLoadedUrl)
        }
    }

    fun navigateToPlatformUrl(url: String) {
        if (!EmbeddedFetchAllowlist.isSamePlatformOrigin(url, normalizedPlatformOrigin, allowLoopbackHttp)) {
            onDiagnosticEvent("Rejected non-platform URL navigation")
            return
        }
        lastLoadedUrl = url
        pageReadyForSpa = false
        mainHandler.post {
            val view = attachedWebView ?: return@post
            onPageStateChanged(url, true, null)
            view.loadUrl(url)
        }
    }

    /**
     * Navigates the embedded WebView to a validated same-origin Platform URL.
     * - Skips redundant transitions when [url] matches [lastLoadedUrl] unless [forceReload] is true.
     * - When the same-origin SPA is already ready, dispatches `CustomEvent('cyclestop:host-navigate')`
     *   for zero-flicker client-side route switching, falling back to `loadUrl` if the loaded page
     *   does not intercept the SPA event.
     */
    fun navigate(url: String, forceReload: Boolean = false) {
        if (!EmbeddedFetchAllowlist.isSamePlatformOrigin(url, normalizedPlatformOrigin, allowLoopbackHttp)) {
            onDiagnosticEvent("Rejected non-platform URL navigation")
            return
        }
        if (!forceReload && url == lastLoadedUrl && attachedWebView != null) {
            return
        }
        val pathAndQuery = extractPathAndQuery(url)
        if (!forceReload && pageReadyForSpa && attachedWebView != null && pathAndQuery != null) {
            lastLoadedUrl = url
            val script = buildHostNavigateScript(pathAndQuery = pathAndQuery, replace = false)
            mainHandler.post {
                val view = attachedWebView ?: return@post
                val currentUrl = view.url
                if (currentUrl != null &&
                    EmbeddedFetchAllowlist.isSamePlatformOrigin(currentUrl, normalizedPlatformOrigin, allowLoopbackHttp)
                ) {
                    view.evaluateJavascript(script) { result ->
                        val handled = result?.trim()?.removeSurrounding("\"") == "handled"
                        if (!handled && attachedWebView === view) {
                            pageReadyForSpa = false
                            onPageStateChanged(url, true, null)
                            view.loadUrl(url)
                        }
                    }
                } else {
                    pageReadyForSpa = false
                    onPageStateChanged(url, true, null)
                    view.loadUrl(url)
                }
            }
            return
        }
        navigateToPlatformUrl(url)
    }

    /**
     * Dispatches redacted Bridge v2 `CustomEvent('cyclestop:shell-context')` into the embedded
     * same-origin document so top-right hardware lamps, today pulse badge, and local pending `.fit`
     * counts stay live in real time. Zero tokens are ever included.
     */
    fun pushShellContext(snapshotJson: String) {
        val redacted = TokenRedactor.redactLogText(snapshotJson)
        latestShellContextJson = redacted
        val script = buildShellContextScript(redacted)
        mainHandler.post {
            val view = attachedWebView ?: return@post
            val currentUrl = view.url
            if (currentUrl != null &&
                EmbeddedFetchAllowlist.isSamePlatformOrigin(currentUrl, normalizedPlatformOrigin, allowLoopbackHttp)
            ) {
                runCatching { view.evaluateJavascript(script, null) }
            }
        }
    }

    /**
     * Synchronizes the WebView surface background to the active skin window color (or `#F6F5F0` / `#0F1218`
     * fallback) and notifies the loaded same-origin Platform document of theme changes without reloading.
     */
    fun syncTheme(darkTheme: Boolean, backgroundColorInt: Int? = null) {
        currentDarkTheme = darkTheme
        if (backgroundColorInt != null) {
            currentBackgroundColorInt = backgroundColorInt
        }
        lastLoadedUrl = withUpdatedThemeQueryParam(lastLoadedUrl, darkTheme)
        val bgColor = backgroundColorInt ?: currentBackgroundColorInt ?: backgroundColorForTheme(darkTheme)
        val script = buildThemeSyncScript(darkTheme)
        mainHandler.post {
            val view = attachedWebView ?: return@post
            view.setBackgroundColor(bgColor)
            val currentUrl = view.url
            if (currentUrl != null &&
                EmbeddedFetchAllowlist.isSamePlatformOrigin(currentUrl, normalizedPlatformOrigin, allowLoopbackHttp)
            ) {
                runCatching { view.evaluateJavascript(script, null) }
            }
        }
    }

    /**
     * Hands an Intervals.icu App Link callback (`https://auth.example.invalid/me/data-sources/intervals/callback?code=...&state=...`)
     * back into this already-authenticated embedded WebView so `apps/main` completes `oauth/exchange`
     * over M-Auth-B without requiring re-login in the external browser.
     */
    fun handoffIntervalsCallback(
        callbackUri: Uri,
        embedMode: String = "ipad",
        theme: String = "dark",
    ): String? {
        val raw = callbackUri.toString()
        if (!EmbeddedFetchAllowlist.isIntervalsCallbackUrl(raw, CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN)) {
            onDiagnosticEvent("Ignored invalid Intervals callback URI")
            return null
        }
        val handoffUrl = EmbeddedFetchAllowlist.buildIntervalsCallbackHandoffUrl(
            callbackUrl = raw,
            platformOrigin = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
            embedMode = embedMode,
            theme = theme,
        )
        // If Debug loopback override is active, rewrite handoff path onto active document origin
        val targetUrl = if (normalizedPlatformOrigin != CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN) {
            val pathAndQuery = extractPathAndQuery(handoffUrl) ?: return null
            "$normalizedPlatformOrigin$pathAndQuery"
        } else {
            handoffUrl
        }
        onDiagnosticEvent("Handing off Intervals.icu App Link callback into authenticated WebView")
        navigateToPlatformUrl(targetUrl)
        return targetUrl
    }

    /**
     * Runs an M0/Bridge v2 connectivity self-test inside the loaded WebView against
     * `window.cyclestopDesktop.pingBridge()`.
     */
    fun probeBridgeConnectivity(onResult: (String) -> Unit) {
        mainHandler.post {
            val view = attachedWebView
            if (view == null) {
                onResult("WebView 未加载，请先打开内嵌工作台")
                return@post
            }
            val currentUrl = view.url
            if (currentUrl == null ||
                !EmbeddedFetchAllowlist.isSamePlatformOrigin(currentUrl, normalizedPlatformOrigin, allowLoopbackHttp)
            ) {
                onResult("当前页面非同源平台文档，已拒绝脚本探测")
                return@post
            }
            val script = """
                (function() {
                  var hasDesktop = typeof window.cyclestopDesktop === 'object' && window.cyclestopDesktop !== null;
                  var hasNativeFetch = typeof window.__cyclekitNativeFetch === 'function';
                  var authMode = hasDesktop ? window.cyclestopDesktop.authMode : 'none';
                  var bridgeVer = hasDesktop ? window.cyclestopDesktop.bridgeVersion : 0;
                  var caps = hasDesktop && window.cyclestopDesktop.capabilities ? window.cyclestopDesktop.capabilities : {};
                  if (hasDesktop && typeof window.cyclestopDesktop.pingBridge === 'function') {
                    window.cyclestopDesktop.pingBridge().then(function(res) {
                      window.__cyclekitLastPingResult = JSON.stringify({
                        ok: true,
                        authMode: res.authMode,
                        bridgeVersion: res.bridgeVersion,
                        hasSession: Boolean(res.hasSession),
                        hasNativeFetch: hasNativeFetch,
                        topSheetHandoff: Boolean(caps.topSheetHandoff),
                        overlayStateSync: Boolean(caps.overlayStateSync),
                        channelNavigation: Boolean(caps.channelNavigation),
                        localRideBridge: Boolean(caps.localRideBridge)
                      });
                    }).catch(function(err) {
                      window.__cyclekitLastPingResult = JSON.stringify({ ok: false, error: String(err && err.message || err) });
                    });
                  }
                  return JSON.stringify({
                    hasDesktopBridge: hasDesktop,
                    hasNativeFetch: hasNativeFetch,
                    authMode: authMode,
                    bridgeVersion: bridgeVer,
                    origin: window.location.origin
                  });
                })();
            """.trimIndent()
            view.evaluateJavascript(script) { syncSummary ->
                mainHandler.postDelayed({
                    val current = attachedWebView
                    if (current == null) {
                        onResult("同步探测: ${TokenRedactor.redactLogText(syncSummary.orEmpty())}")
                        return@postDelayed
                    }
                    current.evaluateJavascript("window.__cyclekitLastPingResult || 'pending'") { pingResult ->
                        val summary = "Bridge 注入=${TokenRedactor.redactLogText(syncSummary.orEmpty())} | Ping=${TokenRedactor.redactLogText(pingResult.orEmpty())}"
                        onResult(summary)
                    }
                }, 250L)
            }
        }
    }

    /**
     * Clears WebView caches, storage, and cookies on logout so no previous account's
     * React Query or DOM state can survive across accounts.
     */
    fun clearAllWebStateOnLogout() {
        pageReadyForSpa = false
        bridge.cancelAll()
        mainHandler.post {
            val view = attachedWebView
            if (view != null) {
                runCatching {
                    view.stopLoading()
                    view.clearCache(true)
                    view.clearHistory()
                    view.clearFormData()
                }
                detachAndDestroy(view)
            }
            runCatching { WebStorage.getInstance().deleteAllData() }
            runCatching {
                val cm = CookieManager.getInstance()
                cm.removeAllCookies(null)
                cm.flush()
            }
        }
    }

    fun destroyCurrentWebView() {
        pageReadyForSpa = false
        bridge.cancelAll()
        if (Looper.myLooper() == Looper.getMainLooper()) {
            attachedWebView?.let { detachAndDestroy(it) }
        } else {
            mainHandler.post {
                attachedWebView?.let { detachAndDestroy(it) }
            }
        }
    }

    /**
     * Instance-scoped synchronous teardown for `AndroidView.onRelease`.
     */
    fun destroyWebViewIfMatches(view: WebView) {
        if (attachedWebView === view) {
            pageReadyForSpa = false
            bridge.cancelAll()
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            detachAndDestroy(view)
        } else {
            mainHandler.post {
                detachAndDestroy(view)
            }
        }
    }

    private fun applyOcclusionLock(view: WebView, occluded: Boolean) {
        if (occluded) {
            view.clearFocus()
            view.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
            view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        } else {
            view.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
            view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        }
    }

    private fun detachAndDestroy(view: WebView) {
        val wasAttached = attachedWebView === view
        if (wasAttached) {
            attachedWebView = null
            pageReadyForSpa = false
            runCatching { documentStartScriptHandler?.remove() }
            documentStartScriptHandler = null
        }
        runCatching {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.removeWebMessageListener(view, CycleKitAuthConstants.WEB_MESSAGE_BRIDGE_NAME)
            }
        }
        runCatching {
            (view.parent as? ViewGroup)?.removeView(view)
            view.destroy()
        }
    }

    companion object {
        const val LIGHT_BACKGROUND_HEX = "#F6F5F0"
        const val DARK_BACKGROUND_HEX = "#0F1218"
        const val PLATFORM_THEME_ATTRIBUTE = "data-cs-theme"
        const val PLATFORM_THEME_STORAGE_KEY = "cyclestop.theme"
        const val SHELL_CONTEXT_EVENT_NAME = "cyclestop:shell-context"
        const val HOST_NAVIGATE_EVENT_NAME = "cyclestop:host-navigate"

        internal fun themeValueFor(darkTheme: Boolean): String =
            if (darkTheme) "dark" else "light"

        internal fun backgroundColorForTheme(darkTheme: Boolean): Int =
            Color.parseColor(if (darkTheme) DARK_BACKGROUND_HEX else LIGHT_BACKGROUND_HEX)

        internal fun buildThemeSyncScript(darkTheme: Boolean): String {
            val mode = themeValueFor(darkTheme)
            return """
                (function() {
                  try {
                    var root = document.documentElement;
                    if (root) {
                      root.setAttribute('data-cs-theme', '$mode');
                      root.style.colorScheme = '$mode';
                    }
                    try {
                      localStorage.setItem('cyclestop.theme', '$mode');
                    } catch (_) {}
                    window.dispatchEvent(new CustomEvent('cyclestop:theme-change', { detail: { theme: '$mode' } }));
                  } catch (_) {}
                })();
            """.trimIndent()
        }

        internal fun buildShellContextScript(snapshotJson: String): String {
            val quotedJson = JSONObject.quote(snapshotJson)
            return """
                (function() {
                  try {
                    var detail = JSON.parse($quotedJson);
                    window.__cyclestopShellContext = detail;
                    window.dispatchEvent(new CustomEvent('$SHELL_CONTEXT_EVENT_NAME', { detail: detail }));
                  } catch (_) {}
                })();
            """.trimIndent()
        }

        internal fun buildHostNavigateScript(pathAndQuery: String, replace: Boolean = false): String {
            val quotedPath = JSONObject.quote(pathAndQuery)
            return """
                (function() {
                  try {
                    var before = window.location.pathname + window.location.search;
                    var ev = new CustomEvent('$HOST_NAVIGATE_EVENT_NAME', {
                      cancelable: true,
                      detail: { path: $quotedPath, replace: ${if (replace) "true" else "false"} }
                    });
                    window.dispatchEvent(ev);
                    var after = window.location.pathname + window.location.search;
                    return (ev.defaultPrevented || after !== before || before === $quotedPath) ? 'handled' : 'unhandled';
                  } catch (_) {
                    return 'unhandled';
                  }
                })();
            """.trimIndent()
        }

        internal fun extractPathAndQuery(url: String): String? {
            val uri = runCatching { URI(url) }.getOrNull() ?: return null
            val rawPath = uri.rawPath?.takeIf { it.startsWith("/") } ?: return null
            val queryPart = uri.rawQuery?.let { "?$it" }.orEmpty()
            return "$rawPath$queryPart"
        }

        internal fun withUpdatedThemeQueryParam(url: String, darkTheme: Boolean): String {
            val mode = themeValueFor(darkTheme)
            val uri = runCatching { URI(url) }.getOrNull() ?: return url
            val scheme = uri.scheme ?: return url
            val authority = uri.rawAuthority ?: return url
            val rawPath = uri.rawPath.orEmpty()
            val rawQuery = uri.rawQuery
            val updatedQuery = if (rawQuery.isNullOrEmpty()) {
                "theme=$mode"
            } else {
                var replaced = false
                val parts = rawQuery.split("&").map { part ->
                    val eqIdx = part.indexOf('=')
                    val key = if (eqIdx >= 0) part.substring(0, eqIdx) else part
                    if (key == "theme") {
                        replaced = true
                        "theme=$mode"
                    } else {
                        part
                    }
                }
                if (replaced) parts.joinToString("&") else "$rawQuery&theme=$mode"
            }
            val fragment = uri.rawFragment?.let { "#$it" }.orEmpty()
            return "$scheme://$authority$rawPath?$updatedQuery$fragment"
        }
    }
}

@Composable
fun EmbeddedPlatformWebViewHost(
    controller: EmbeddedPlatformWebViewController,
    initialUrl: String,
    generation: Int,
    modifier: Modifier = Modifier,
    darkTheme: Boolean = false,
    backgroundColorInt: Int? = null,
) {
    key(generation) {
        AndroidView(
            modifier = modifier.fillMaxSize(),
            factory = { context ->
                controller.createConfiguredWebView(
                    context = context,
                    initialUrl = initialUrl,
                    darkTheme = darkTheme,
                    backgroundColorInt = backgroundColorInt,
                )
            },
            onRelease = { view ->
                controller.destroyWebViewIfMatches(view)
            },
        )
    }
}
