package com.github.kr328.clash.music

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.view.Gravity
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import com.github.kr328.clash.BuildConfig
import com.github.kr328.clash.common.ui.TouchFeedback
import com.github.kr328.clash.design.dialog.RoyToolsDialogBuilder
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.ArrayDeque

/** A native navigation shell around the original music application's persistent audio engine. */
class MusicPanel(activity: Activity) {
    companion object {
        internal fun ensurePlaybackEngine(context: Context) {
            MusicEngine.get(context.applicationContext)
        }
        internal fun cancelDownloads(context: Context) {
            MusicEngine.get(context.applicationContext).settingsCommand("cancelDownload", null)
        }
        internal fun musicDownloadCommand(context: Context, action: String, value: Any? = null) {
            MusicEngine.get(context.applicationContext).settingsCommand(action, value)
        }
        fun clearDiagnosticLogs(context: Context) {
            context.applicationContext.getSharedPreferences("roytools_music_native", Context.MODE_PRIVATE)
                .edit().putLong("logs_cleared_at", System.currentTimeMillis()).apply()
            MusicEngine.clearLogs()
        }
    }
    val view = FrameLayout(activity)
    private val engine = MusicEngine.get(activity)
    internal var hostActivity: Activity? = activity
        private set
    internal var started = false
        private set
    private var nativeSettings: NativeMusicSettingsPanel? = null
    private var nativeLibrary: NativeMusicLibraryPanel? = null
    private var nativePlayer: NativeMusicPlayerPanel? = null
    private var miniIdentity: String? = null
    private val miniPlayer = NativeMiniPlayer(activity) { action -> engine.dispatch(action, null) }

    var onNavigationChanged: ((String?, Int) -> Unit)? = null
        set(value) {
            field = value
            value?.invoke(engine.navigationTitle, engine.navigationDepth)
        }
    var onNavigationMotion: ((String?) -> Unit)? = null
    val isSecondary: Boolean get() = engine.navigationDepth > 0
    val navigationPageKey: String? get() = engine.navigationPageKey
    val canLocatePlaylistTrack: Boolean get() = engine.canLocatePlaylistTrack
    val inPlayerFlow: Boolean get() = engine.inPlayerFlow

    init {
        engine.bind(this, activity)
        view.addView(miniPlayer, FrameLayout.LayoutParams(-1, dp(64), Gravity.BOTTOM).apply {
            leftMargin = dp(16)
            rightMargin = dp(16)
            bottomMargin = dp(12)
        })
    }

    private fun dp(value: Int) = (view.resources.displayMetrics.density * value).toInt()

    fun onStart() {
        val activity = hostActivity ?: return
        started = true
        engine.bind(this, activity)
        engine.refresh()
        updateKeepScreenOn()
        updateMiniPlayer()
    }

    /** Do not call WebView.onPause or pauseTimers: HTMLAudio remains the playback engine. */
    fun onStop() {
        started = false
        engine.cancelNavigationMotion(this)
        view.keepScreenOn = false
        updateMiniPlayer()
        nativeSettings?.closeDialogs()
        nativeLibrary?.closeDialogs()
        nativePlayer?.closeDialogs()
        engine.closeDialogs()
        engine.refreshPulse()
    }

    fun onDestroy() {
        started = false
        view.keepScreenOn = false
        nativeSettings?.let { it.dispose(); view.removeView(it.view) }
        nativeSettings = null
        nativeLibrary?.let { it.dispose(); view.removeView(it.view) }
        nativeLibrary = null
        nativePlayer?.let { it.dispose(); view.removeView(it.view) }
        nativePlayer = null
        engine.release(this)
        onNavigationChanged = null
        onNavigationMotion = null
        hostActivity = null
    }

    fun goHome() = engine.goHome()
    fun openPlayer() = engine.dispatch("openPlayer", null)
    fun headerAction(action: String, anchor: View) {
        if (!engine.overlayOpen && engine.showsNativePlayer && action == "player-options") {
            nativePlayer?.showMore(anchor)
        } else if (engine.showsNativeLibrary && action == "playlist-top") {
            nativeLibrary?.scrollToTop()
        } else if (engine.showsNativeLibrary && action == "playlist-current") {
            engine.libraryAction("locate", null)
        } else {
            engine.headerAction(action)
        }
    }

    fun handleBack(callback: (Boolean) -> Unit) {
        if (!engine.overlayOpen &&
            ((engine.showsNativeLibrary && nativeLibrary?.handleBack() == true) ||
                (engine.showsNativePlayer && nativePlayer?.handleBack() == true))) {
            callback(true)
        } else {
            engine.handleBack(this, callback)
        }
    }

    internal fun navigationChanged(title: String?, depth: Int) {
        updateKeepScreenOn()
        updateNativeSettings()
        updateNativeLibrary()
        updateNativePlayer()
        updateMiniPlayer()
        onNavigationChanged?.invoke(title, depth)
    }

    internal fun settingsChanged() {
        updateNativeSettings()
        updateMiniPlayer()
    }

    internal fun playbackChanged() = updateMiniPlayer()

    internal fun libraryChanged() {
        updateNativeLibrary()
        updateMiniPlayer()
    }

    internal fun playerChanged() = updateNativePlayer()

    internal fun locateLibraryTrack(trackId: String) {
        val panel = nativeLibrary ?: return
        if (trackId.isEmpty()) panel.scrollToTop() else panel.locateCurrent(trackId)
    }

    private fun updateMiniPlayer() {
        val state = MusicPlayback.state
        val visible = started && engine.miniPlayerVisible
        val identity = "$visible\n${state.playing}\n${state.title}\n${state.artist}\n${state.album}\n${state.artwork}\n${state.canPrevious}\n${state.canNext}"
        if (miniIdentity != identity) {
            miniIdentity = identity
            miniPlayer.render(state, visible)
        }
        if (visible && view.indexOfChild(miniPlayer) != view.childCount - 1) miniPlayer.bringToFront()
    }

    private fun updateKeepScreenOn() {
        val enabled = hostActivity?.getSharedPreferences("roytools_music_native", Context.MODE_PRIVATE)
            ?.getBoolean("keep_screen_on_full", true) ?: true
        view.keepScreenOn = started && enabled && engine.navigationPageKey == "player"
    }

    private fun updateNativeSettings() {
        val state = engine.settingsState
        val cachePage = engine.navigationPageKey == "cacheSettings"
        val show = engine.showsNativeSettings
        if (!show) {
            nativeSettings?.setVisible(false)
            return
        }
        val activity = hostActivity ?: return
        val panel = nativeSettings ?: NativeMusicSettingsPanel(activity, engine::settingsCommand, ::updateKeepScreenOn).also {
            nativeSettings = it
            view.addView(it.view, FrameLayout.LayoutParams(-1, -1))
        }
        panel.showCachePage(cachePage)
        panel.render(state)
        // Reserve scroll space for the floating player within the settings surface.
        val reserve = if (state?.hasCurrent == true) dp(90) else 0
        if (panel.view.paddingBottom != reserve) {
            panel.view.setPadding(panel.view.paddingLeft, panel.view.paddingTop, panel.view.paddingRight, reserve)
        }
        panel.view.clipToPadding = false
        panel.setVisible(true)
        panel.view.importantForAccessibility = if (engine.overlayOpen)
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        engine.placeNativeSurface(panel.view)
    }

    private fun updateNativeLibrary() {
        val state = engine.libraryState?.takeIf { engine.showsNativeLibrary }
        if (state == null) {
            nativeLibrary?.setVisible(false)
            return
        }
        val activity = hostActivity ?: return
        val panel = nativeLibrary ?: NativeMusicLibraryPanel(activity) { action, value, _ ->
            engine.libraryAction(action, value)
        }.also {
            nativeLibrary = it
            view.addView(it.view, FrameLayout.LayoutParams(-1, -1))
        }
        panel.setVisible(true)
        panel.render(state)
        val list = panel.view
        val bottom = if (engine.miniPlayerVisible) dp(90) else 0
        if (list.paddingBottom != bottom) list.setPadding(list.paddingLeft, list.paddingTop, list.paddingRight, bottom)
        list.importantForAccessibility = if (engine.overlayOpen)
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        engine.placeNativeSurface(list)
    }

    private fun updateNativePlayer() {
        val state = engine.playerState?.takeIf { engine.showsNativePlayer }
        if (state == null) {
            nativePlayer?.setVisible(false)
            return
        }
        val activity = hostActivity ?: return
        val panel = nativePlayer ?: NativeMusicPlayerPanel(activity, engine::playerAction).also {
            nativePlayer = it
            view.addView(it.view, FrameLayout.LayoutParams(-1, -1))
        }
        panel.render(state)
        panel.setVisible(true)
        panel.view.importantForAccessibility = if (engine.overlayOpen)
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        engine.placeNativeSurface(panel.view)
    }
}

/** Owned by the process rather than an Activity; its Context is rebound on every recreation. */
@SuppressLint("SetJavaScriptEnabled", "StaticFieldLeak")
private class MusicEngine(context: Context) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private var messageToast: Toast? = null
    private val webContext = MutableContextWrapper(context)
    private val assets = MusicAssets(app)
    private var owner = WeakReference<MusicPanel>(null)
    private val commands = ArrayDeque<Pair<String, Double?>>()
    private val settingsCommands = ArrayDeque<Pair<String, Any?>>()
    private val dialogs = mutableSetOf<AlertDialog>()
    private val popups = mutableSetOf<WebView>()
    private var ready = false
    private var visualReady = false
    private var visualRequest = 0L
    private var navigationFrame = 0L
    private var lastMotionId = 0
    private var pendingNativeMotion: String? = null
    private var appliedTheme: String? = null
    @Volatile private var generation = 0
    private var probing = false
    private var pulseScheduled = false
    @Volatile private var trustedPage = false
    @Volatile private var theme = effectiveTheme(context)
    private var latestState: String? = null
    var navigationTitle: String? = null
        private set
    var navigationDepth = 0
        private set
    var navigationPageKey: String? = null
        private set
    val showsNativeSettings: Boolean get() = navigationPageKey == "settings" || navigationPageKey == "cacheSettings"
    var libraryState: MusicLibraryState? = null
        private set
    val showsNativeLibrary: Boolean
        get() = libraryState?.pageKey?.let { it == navigationPageKey } == true
    var playerState: MusicPlayerPageState? = null
        private set
    val showsNativePlayer: Boolean get() = navigationPageKey == "player" && playerState != null
    var canLocatePlaylistTrack = false
        private set
    var miniPlayerVisible = false
        private set
    var overlayOpen = false
        private set
    var inPlayerFlow = false
        private set
    private var surfaceColor: Int? = null
    var settingsState: MusicSettingsState? = null
        private set
    private lateinit var web: WebView

    init {
        // Service-worker fetches bypass WebViewClient, including a worker's install-time shell fetches.
        ServiceWorkerController.getInstance().apply {
            serviceWorkerWebSettings.apply {
                allowFileAccess = false
                allowContentAccess = false
                blockNetworkLoads = false
            }
            setServiceWorkerClient(object : ServiceWorkerClient() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
                    assets.intercept(request)
            })
        }
        web = createWebView()
        MusicPlayback.attach(app, ::dispatch)
        web.loadUrl(MusicAssets.HOME)
    }

    fun bind(panel: MusicPanel, activity: Activity) {
        if (owner.get() !== panel) {
            closeDialogs()
            (web.parent as? ViewGroup)?.removeView(web)
            owner = WeakReference(panel)
        }
        webContext.baseContext = activity
        theme = effectiveTheme(activity)
        panel.view.setBackgroundColor(backgroundColor())
        updateSurfaceBackground()
        if (web.parent !== panel.view) {
            (web.parent as? ViewGroup)?.removeView(web)
            panel.view.addView(web, 0, FrameLayout.LayoutParams(-1, -1))
        }
        if (ready) applyTheme()
        revealFirstFrame()
        panel.navigationChanged(navigationTitle, navigationDepth)
        refreshPulse()
    }

    fun release(panel: MusicPanel) {
        if (owner.get() !== panel) return
        closeDialogs()
        popups.toList().forEach(::disposePopup)
        (web.parent as? ViewGroup)?.removeView(web)
        owner.clear()
        // The application context keeps playback alive without retaining the destroyed Activity/window.
        webContext.baseContext = app
        refreshPulse()
    }

    fun refresh() {
        if (ready) {
            applyTheme()
            dispatch("sync", null)
            evaluate("window.RoyToolsMusicApp.pulse()")
        }
        refreshPulse()
    }

    fun dispatch(action: String, position: Double?) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { dispatch(action, position) }
            return
        }
        if (action !in setOf("play", "pause", "toggle", "next", "previous", "seek", "openPlayer", "openQueue", "sync")) return
        enqueue(action, position?.takeIf { it.isFinite() }?.coerceAtLeast(0.0))
    }

    fun goHome() = enqueue("home", null)

    fun placeNativeSurface(surface: View) {
        val host = web.parent as? FrameLayout ?: return
        if (surface.parent !== host) return
        val nativeAbove = host.indexOfChild(surface) > host.indexOfChild(web)
        if (overlayOpen && nativeAbove) web.bringToFront()
        else if (!overlayOpen && !nativeAbove) surface.bringToFront()
    }

    fun libraryAction(action: String, value: String?) {
        val page = navigationPageKey?.takeIf { showsNativeLibrary } ?: return
        val encodedValue = value?.let(JSONObject::quote) ?: "null"
        evaluate("window.RoyToolsMusicApp.libraryAction(${JSONObject.quote(page)},${JSONObject.quote(action)},$encodedValue)")
    }

    fun playerAction(action: String, value: String?) {
        val state = playerState?.takeIf { showsNativePlayer && !overlayOpen } ?: return
        val encodedValue = value?.let(JSONObject::quote) ?: "null"
        evaluate("window.RoyToolsMusicApp.playerAction(${JSONObject.quote(state.trackId)},${JSONObject.quote(action)},$encodedValue)")
    }

    fun headerAction(action: String) {
        if (action in setOf("player-options", "playlist-top", "playlist-current")) {
            evaluate("window.RoyToolsMusicApp.headerAction(${JSONObject.quote(action)})")
        }
    }

    fun settingsCommand(action: String, value: Any?) {
        when (action) {
            "preload", "saveWhileListening" -> if (value !is Boolean) return
            "budget" -> if (value !is Long || value !in MusicSettingsState.budgets) return
            "sync", "clearAudio", "clearLyrics", "clearCovers", "downloadAll", "cancelDownload", "openDownloads",
            "openActiveDownloads", "openCacheSettings", "clearAll", "downloadLyrics", "downloadCovers", "checkCatalog" -> Unit
            else -> return
        }
        if (!ready) {
            if (settingsCommands.size >= 16) settingsCommands.removeFirst()
            settingsCommands.addLast(action to value)
            return
        }
        if (action == "clearCovers" || action == "clearAll") MusicArtwork.clearCache(app)
        val encodedValue = if (value is Boolean || value is Long) value.toString() else "null"
        evaluate("window.RoyToolsMusicApp.settings(${JSONObject.quote(action)},$encodedValue)")
    }

    private fun enqueue(action: String, position: Double?) {
        if (!ready) {
            if (commands.size >= 64) commands.removeFirst()
            commands.addLast(action to position)
            return
        }
        if (action == "home") evaluate("window.RoyToolsMusicApp.goHome()")
        else if (action == "clearLogs") evaluate("window.RoyToolsMusicApp.clearLogs()")
        else evaluate("window.RoyToolsMusicApp.command(${JSONObject.quote(action)},${position ?: "null"})")
        refreshPulse()
    }

    fun handleBack(panel: MusicPanel, callback: (Boolean) -> Unit) {
        if (!ready || owner.get() !== panel) {
            callback(false)
            return
        }
        val page = generation
        val pageKey = navigationPageKey
        web.evaluateJavascript("(function(){try{return !!window.RoyToolsMusicApp.handleBack()}catch(e){return false}})()") { result ->
            val handled = result == "true"
            if (page == generation && trustedPage && owner.get() === panel &&
                panel.started && panel.hostActivity != null &&
                (handled || navigationPageKey == pageKey)) callback(handled)
        }
    }

    fun cancelNavigationMotion(panel: MusicPanel) {
        if (owner.get() !== panel) return
        navigationFrame++
        panel.onNavigationMotion?.invoke(null)
    }

    private fun animateNavigationWhenReady(panel: MusicPanel, page: Int, direction: String) {
        val target = web
        val frame = navigationFrame
        if (!target.isShown) return
        target.postVisualStateCallback(frame, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (target === web && page == generation && frame == navigationFrame &&
                    trustedPage && owner.get() === panel && panel.started && target.isShown
                ) panel.onNavigationMotion?.invoke(direction)
            }
        })
    }

    private fun applyTheme() {
        if (!ready || !trustedPage || appliedTheme == theme) return
        appliedTheme = theme
        evaluate("window.RoyToolsMusicApp.setTheme(${JSONObject.quote(theme)})")
    }

    private fun revealFirstFrame() {
        if (visualReady || !ready || !trustedPage || !web.isAttachedToWindow) return
        val target = web
        val page = generation
        val request = ++visualRequest
        target.postVisualStateCallback(request, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (target === web && page == generation && trustedPage && requestId == visualRequest) {
                    visualReady = true
                    target.alpha = 1f
                }
            }
        })
    }

    private fun evaluate(expression: String) {
        if (ready && trustedPage) web.evaluateJavascript("(function(){try{$expression}catch(e){}})()", null)
    }

    private fun probeReady(attempt: Int = 0) {
        if (ready || !trustedPage || probing) return
        probing = true
        val page = generation
        web.evaluateJavascript("typeof window.RoyToolsMusicApp==='object'") { value ->
            probing = false
            if (page != generation || !trustedPage) return@evaluateJavascript
            if (value == "true") {
                ready = true
                applyTheme()
                evaluate("window.RoyToolsMusicApp.enableNativeLibrary?.()")
                evaluate("window.RoyToolsMusicApp.enableNativePlayer?.()")
                while (commands.isNotEmpty()) {
                    val (action, position) = commands.removeFirst()
                    enqueue(action, position)
                }
                while (settingsCommands.isNotEmpty()) {
                    val (action, value) = settingsCommands.removeFirst()
                    settingsCommand(action, value)
                }
                refresh()
                revealFirstFrame()
            } else if (attempt < 40) {
                main.postDelayed({ if (page == generation) probeReady(attempt + 1) }, 250)
            }
        }
    }

    private val pulse = object : Runnable {
        override fun run() {
            pulseScheduled = false
            if (!shouldPulse()) return
            evaluate("window.RoyToolsMusicApp.pulse()")
            refreshPulse()
        }
    }

    // The service owns background sync; only the visible panel needs a one-second UI pulse.
    private fun shouldPulse(): Boolean = owner.get()?.started == true

    fun refreshPulse() {
        if (shouldPulse()) {
            if (!pulseScheduled) {
                pulseScheduled = true
                main.postDelayed(pulse, 1000)
            }
        } else {
            main.removeCallbacks(pulse)
            pulseScheduled = false
        }
    }

    private fun currentActivity(): Activity? = owner.get()?.hostActivity?.takeUnless { it.isFinishing || it.isDestroyed }

    private fun backgroundColor() = if (theme == "dark") Color.rgb(18, 18, 20) else Color.rgb(242, 242, 247)

    private fun updateSurfaceBackground() {
        val nativeUnderlay = showsNativeSettings || showsNativeLibrary || showsNativePlayer
        val importance = if (nativeUnderlay && !overlayOpen)
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        if (web.importantForAccessibility != importance) web.importantForAccessibility = importance
        val color = if (nativeUnderlay) Color.TRANSPARENT else backgroundColor()
        if (surfaceColor == color) return
        web.setBackgroundColor(color)
        surfaceColor = color
    }

    private fun createWebView(): WebView = WebView(webContext).apply {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(true)
            builtInZoomControls = false
            displayZoomControls = false
            @Suppress("DEPRECATION")
            forceDark = WebSettings.FORCE_DARK_OFF
            if (Build.VERSION.SDK_INT >= 33) isAlgorithmicDarkeningAllowed = false
        }
        setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        // Keep the song browser opaque so Chromium can replace the whole backing surface.
        setBackgroundColor(backgroundColor())
        surfaceColor = null
        alpha = 0f
        isHorizontalScrollBarEnabled = false
        isVerticalScrollBarEnabled = false
        addJavascriptInterface(Bridge(), "RoyToolsMusicBridge")
        webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (request.isForMainFrame && !MusicAssets.isPage(request.url)) return MusicAssets.error(403, "Forbidden")
                return assets.intercept(request)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (MusicAssets.isPage(request.url)) return false
                if (request.isForMainFrame) openExternal(request.url)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                closeDialogs()
                generation++
                libraryState = null
                playerState = null
                pendingNativeMotion = null
                owner.get()?.libraryChanged()
                owner.get()?.playerChanged()
                lastMotionId = 0
                owner.get()?.let(::cancelNavigationMotion)
                ready = false
                visualReady = false
                appliedTheme = null
                view.alpha = 0f
                miniPlayerVisible = false
                owner.get()?.playbackChanged()
                probing = false
                trustedPage = url != null && MusicAssets.isPage(Uri.parse(url))
                if (!trustedPage) {
                    view.stopLoading()
                    view.removeJavascriptInterface("RoyToolsMusicBridge")
                    view.addJavascriptInterface(Bridge(), "RoyToolsMusicBridge")
                    view.loadUrl(MusicAssets.HOME)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (url != null && MusicAssets.isPage(Uri.parse(url))) probeReady()
            }

            override fun onPageCommitVisible(view: WebView, url: String?) {
                if (url != null && MusicAssets.isPage(Uri.parse(url))) revealFirstFrame()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                libraryState = null
                playerState = null
                pendingNativeMotion = null
                owner.get()?.libraryChanged()
                owner.get()?.playerChanged()
                ready = false
                visualReady = false
                appliedTheme = null
                miniPlayerVisible = false
                owner.get()?.playbackChanged()
                trustedPage = false
                generation++
                MusicDownloadCoordinator.fail(app, "音乐引擎已重启，下载已停止，请重新开始")
                closeDialogs()
                popups.toList().forEach(::disposePopup)
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                latestState?.let { payload ->
                    runCatching { JSONObject(payload).put("playing", false).put("paused", true).toString() }
                        .getOrNull()?.let { MusicPlayback.update(app, it) }
                }
                web = createWebView()
                owner.get()?.let { panel -> panel.view.addView(web, 0, FrameLayout.LayoutParams(-1, -1)) }
                web.loadUrl(MusicAssets.HOME)
                currentActivity()?.let { Toast.makeText(it, "音乐页面已恢复，请继续播放", Toast.LENGTH_SHORT).show() }
                return true
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
                scriptDialog(url, message, result, false)

            override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
                scriptDialog(url, message, result, true)

            override fun onPermissionRequest(request: PermissionRequest) = request.deny()

            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                if (!isUserGesture || currentActivity() == null) return false
                val popup = WebView(app).apply {
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                }
                popups.add(popup)
                var handled = false
                fun route(uri: Uri) {
                    if (handled || uri.toString() == "about:blank") return
                    handled = true
                    openExternal(uri)
                    main.post { disposePopup(popup) }
                }
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        route(request.url)
                        return true
                    }
                    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                        if (url != null) route(Uri.parse(url))
                    }
                }
                (resultMsg.obj as WebView.WebViewTransport).webView = popup
                resultMsg.sendToTarget()
                main.postDelayed({ disposePopup(popup) }, 10000)
                return true
            }
        }
        setDownloadListener { url, _, _, _, _ -> openExternal(Uri.parse(url)) }
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
    }

    private fun disposePopup(popup: WebView) {
        if (popups.remove(popup)) {
            popup.stopLoading()
            popup.destroy()
        }
    }

    private fun scriptDialog(url: String?, message: String?, result: JsResult, confirm: Boolean): Boolean {
        val activity = currentActivity()
        if (!trustedPage || url == null || !MusicAssets.isPage(Uri.parse(url)) || activity == null) {
            result.cancel()
            return true
        }
        var settled = false
        val text = message.orEmpty()
        val actionTitle = text.substringBefore('\n').takeIf {
            confirm && '\n' in text && it in setOf("确认下载", "清空所有下载", "删除下载")
        }
        val positiveLabel = when (actionTitle) {
            "清空所有下载" -> "清空"
            "删除下载" -> "删除"
            else -> actionTitle ?: "确定"
        }
        val builder = RoyToolsDialogBuilder(activity)
            .setTitle(actionTitle ?: "音乐")
            .setMessage(if (actionTitle != null) text.substringAfter('\n') else text)
            .setPositiveButton(positiveLabel) { _, _ ->
                settled = true
                result.confirm()
            }
        if (confirm) builder.setNegativeButton("取消") { _, _ -> settled = true; result.cancel() }
        val dialog = builder.create()
        dialogs.add(dialog)
        dialog.setOnDismissListener {
            if (!settled) result.cancel()
            dialogs.remove(dialog)
        }
        dialog.show()
        return true
    }

    fun closeDialogs() = dialogs.toList().forEach { it.dismiss() }

    private fun openExternal(uri: Uri) {
        if (MusicAssets.isOrigin(uri) || uri.scheme?.lowercase() !in setOf("https", "http", "mailto", "tel", "sms", "geo", "market")) return
        val activity = currentActivity() ?: return
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: android.content.ActivityNotFoundException) {
            Toast.makeText(activity, "没有可打开此链接的应用", Toast.LENGTH_SHORT).show()
        } catch (_: SecurityException) {
            Toast.makeText(activity, "无法打开此链接", Toast.LENGTH_SHORT).show()
        }
    }

    private inner class Bridge {
        @JavascriptInterface fun getTheme(): String = theme
        @JavascriptInterface fun showMusicDownload() {
            if (!trustedPage) return
            val page = generation
            main.post {
                if (!trustedPage || page != generation) return@post
                val panel = owner.get() ?: return@post
                val activity = currentActivity() ?: return@post
                if (panel.started && panel.view.isShown) MusicDownloadCoordinator.show(activity)
            }
        }
        @JavascriptInterface fun showToast(message: String) {
            if (!trustedPage || message.length > 4096 || message.isBlank()) return
            val page = generation
            main.post {
                if (!trustedPage || page != generation) return@post
                val panel = owner.get() ?: return@post
                if (!panel.started || !panel.view.isShown || !panel.view.isAttachedToWindow) return@post
                messageToast?.cancel()
                messageToast = Toast.makeText(app, message.trim(), Toast.LENGTH_SHORT).also { it.show() }
            }
        }
        @JavascriptInterface fun getLogsClearedAt(): Long =
            app.getSharedPreferences("roytools_music_native", Context.MODE_PRIVATE).getLong("logs_cleared_at", 0L)

        @JavascriptInterface fun chooseOption(payload: String) {
            if (!trustedPage || payload.length > 131072) return
            val page = generation
            val request = runCatching { JSONObject(payload) }.getOrNull() ?: return
            val id = request.optString("id")
            val title = when (id) {
                "artist" -> "歌手"
                "sort-primary" -> "第一顺序"
                "sort-secondary" -> "第二顺序"
                "sort-direction" -> "方向"
                else -> return
            }
            val rows = request.optJSONArray("options") ?: return
            if (rows.length() !in 1..512) return
            val options = runCatching {
                List(rows.length()) { index ->
                    val row = rows.getJSONObject(index)
                    val value = row.getString("value")
                    val label = row.getString("label")
                    require(value.length <= 512 && label.isNotBlank() && label.length <= 512)
                    value to label
                }.also { require(it.map { option -> option.first }.distinct().size == it.size) }
            }.getOrNull() ?: return
            val selected = request.optString("selected")
            if (selected.length > 512) return
            main.post {
                val panel = owner.get() ?: return@post
                val activity = currentActivity() ?: return@post
                val pickerPage = navigationPageKey
                fun isCurrentHost() = trustedPage && ready && page == generation &&
                    navigationPageKey == pickerPage &&
                    owner.get() === panel && panel.hostActivity === activity && panel.started &&
                    panel.view.isShown && panel.view.isAttachedToWindow && web.parent === panel.view
                if (!isCurrentHost()) return@post
                closeDialogs()
                val dialog = RoyToolsDialogBuilder(activity).setTitle(title)
                    .setSingleChoiceItems(options.map { it.second }.toTypedArray(),
                        options.indexOfFirst { it.first == selected }) { choice, index ->
                        if (isCurrentHost() && index in options.indices) {
                            evaluate("window.RoyToolsMusicApp.chooseOption(${JSONObject.quote(id)},${JSONObject.quote(options[index].first)})")
                        }
                        choice.dismiss()
                    }.setNegativeButton("取消", null).create()
                dialogs.add(dialog)
                dialog.setOnDismissListener { dialogs.remove(dialog) }
                dialog.show()
            }
        }

        @JavascriptInterface fun onMusicLog(payload: String) {
            if (!trustedPage || payload.length > 16384) return
            com.github.kr328.clash.log.UnifiedLogs.appendMusic(app, payload)
        }

        @JavascriptInterface fun onPlaybackState(payload: String) {
            if (!trustedPage || payload.length > 131072) return
            val page = generation
            main.post {
                if (!trustedPage || page != generation) return@post
                latestState = payload
                MusicPlayback.update(app, payload)
                owner.get()?.playbackChanged()
                refreshPulse()
            }
        }

        @JavascriptInterface fun onNavigationState(payload: String) {
            if (!trustedPage || payload.length > MAX_NAVIGATION_STATE_LENGTH) return
            val page = generation
            val state = runCatching { JSONObject(payload) }.getOrNull() ?: return
            val depth = if (state.optBoolean("secondary")) state.optInt("depth", 1).coerceIn(1, 32) else 0
            val title = if (depth > 0) state.optString("title").take(120).takeIf { it.isNotBlank() } else null
            val rawPageKey = state.optString("pageKey")
            if (rawPageKey.length > MAX_PAGE_KEY_LENGTH) return
            val pageKey = rawPageKey.takeIf { it.isNotBlank() }
            main.post {
                if (!trustedPage || page != generation) return@post
                val pageChanged = pageKey != navigationPageKey || depth != navigationDepth
                if (pageKey != navigationPageKey) closeDialogs()
                // Keep the player attached until the destination commits, including during Back.
                if (navigationPageKey == "player" && pageKey != "player") playerState = null
                navigationDepth = depth
                navigationTitle = title
                navigationPageKey = pageKey
                canLocatePlaylistTrack = state.optBoolean("canLocatePlaylistTrack", false)
                miniPlayerVisible = state.optBoolean("miniPlayerVisible", false)
                overlayOpen = state.optBoolean("overlayOpen")
                inPlayerFlow = state.optBoolean("inPlayerFlow")
                updateSurfaceBackground()
                val panel = owner.get()
                panel?.navigationChanged(title, depth)
                val motionId = state.optInt("motion")
                val newMotion = motionId > lastMotionId
                if (newMotion) lastMotionId = motionId
                if (!pageChanged || panel?.started != true) return@post
                cancelNavigationMotion(panel)
                pendingNativeMotion = null
                val direction = state.optString("motionDirection")
                if (!newMotion || direction.isEmpty()) return@post
                when {
                    showsNativeSettings || showsNativeLibrary || showsNativePlayer -> panel.onNavigationMotion?.invoke(direction)
                    MusicLibraryState.supports(pageKey) || pageKey == "player" -> pendingNativeMotion = direction
                    else -> animateNavigationWhenReady(panel, page, direction)
                }
            }
        }

        @JavascriptInterface fun onLibraryState(payload: String) {
            if (!trustedPage || payload.length > 8_000_000) return
            val page = generation
            val state = MusicLibraryState.parse(payload) ?: return
            if (state.pageKey.length > MAX_PAGE_KEY_LENGTH) return
            main.post {
                if (!trustedPage || page != generation) return@post
                libraryState = state
                if (!showsNativeLibrary) return@post
                updateSurfaceBackground()
                val panel = owner.get() ?: return@post
                panel.libraryChanged()
                val motion = pendingNativeMotion
                pendingNativeMotion = null
                if (motion != null && panel.started) panel.onNavigationMotion?.invoke(motion)
            }
        }

        @JavascriptInterface fun onPlayerState(payload: String) {
            if (!trustedPage || payload.length > 2_000_000) return
            val page = generation
            val state = MusicPlayerPageState.parse(payload) ?: return
            main.post {
                if (!trustedPage || page != generation) return@post
                playerState = state
                if (navigationPageKey != "player") return@post
                updateSurfaceBackground()
                val panel = owner.get() ?: return@post
                panel.playerChanged()
                val motion = pendingNativeMotion
                if (motion != null) {
                    pendingNativeMotion = null
                    if (panel.started) panel.onNavigationMotion?.invoke(motion)
                }
            }
        }

        @JavascriptInterface fun onPlayerProgress(trackId: String, position: Double, activeLine: Int) {
            if (!trustedPage || trackId.length > MAX_CATALOG_ID_LENGTH || !position.isFinite() || position < 0) return
            val page = generation
            main.post {
                val current = playerState ?: return@post
                if (!trustedPage || page != generation || !showsNativePlayer || current.trackId != trackId) return@post
                playerState = current.copy(position = position, lyrics = current.lyrics.copy(activeIndex = activeLine))
                owner.get()?.playerChanged()
            }
        }

        @JavascriptInterface fun locateLibraryTrack(pageKey: String, trackId: String) {
            if (!trustedPage || pageKey.length !in 1..MAX_PAGE_KEY_LENGTH || trackId.length > MAX_CATALOG_ID_LENGTH) return
            val page = generation
            main.post {
                if (trustedPage && page == generation && showsNativeLibrary && navigationPageKey == pageKey) {
                    owner.get()?.locateLibraryTrack(trackId)
                }
            }
        }

        @JavascriptInterface fun openExternal(url: String) {
            if (!trustedPage || url.length > 4096) return
            val uri = Uri.parse(url)
            if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.userInfo != null) return
            val page = generation
            main.post {
                if (trustedPage && page == generation) this@MusicEngine.openExternal(uri)
            }
        }

        @JavascriptInterface fun onSettingsState(payload: String) {
            if (!trustedPage || payload.length > 16384) return
            val page = generation
            val state = MusicSettingsState.parse(payload) ?: return
            main.post {
                if (!trustedPage || page != generation) return@post
                settingsState = state
                MusicDownloadCoordinator.update(app, state.downloadBatch)
                owner.get()?.settingsChanged()
            }
        }

        // Keep the three-argument bridge compatible with cached music pages.
        @Suppress("UNUSED_PARAMETER")
        @JavascriptInterface fun share(url: String, title: String, description: String) {
            if (!trustedPage || url.length > 8192) return
            val page = generation
            val input = Uri.parse(url)
            val legacy = input.encodedAuthority == "roylyl.github.io"
            if (input.scheme != "https" || (!legacy && input.encodedAuthority != "roylyl.top")) return
            val path = input.encodedPath ?: return
            val pageLink = path.startsWith("/music/share/")
            val id = when {
                pageLink -> {
                    val part = path.removePrefix("/music/share/")
                    Uri.decode(if (legacy) part.removeSuffix(".html") else part)
                }
                path == "/music/" -> input.getQueryParameter("track") ?: return
                else -> return
            }
            if (id.isEmpty()) return
            val encoded = Uri.encode(id).replace("!", "%21").replace("'", "%27")
                .replace("(", "%28").replace(")", "%29").replace("*", "%2A")
            val dest = if (pageLink && id != "." && id != "..") "share/$encoded" else "?track=$encoded&full=1"
            val uri = Uri.parse("https://roylyl.top/music/$dest")
            main.post {
                if (!trustedPage || page != generation) return@post
                val activity = currentActivity() ?: return@post
                val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, uri.toString())
                    .apply { clipData = ClipData.newRawUri(null, uri) }
                try { activity.startActivity(Intent.createChooser(send, "分享歌曲")) }
                catch (_: android.content.ActivityNotFoundException) {
                    Toast.makeText(activity, "没有可分享的应用", Toast.LENGTH_SHORT).show()
                }
            }
        }

        @JavascriptInterface fun copy(text: String) {
            if (!trustedPage || text.length > 262144) return
            val page = generation
            main.post {
                if (!trustedPage || page != generation) return@post
                val activity = currentActivity() ?: return@post
                activity.getSystemService(ClipboardManager::class.java)
                    ?.setPrimaryClip(ClipData.newPlainText("音乐", text))
            }
        }

        @JavascriptInterface fun haptic(kind: String) {
            if (!trustedPage || kind !in setOf("click", "step")) return
            val page = generation
            main.post {
                if (!trustedPage || page != generation) return@post
                val activity = currentActivity() ?: return@post
                val target = View(activity)
                if (kind == "step") TouchFeedback.step(target) else TouchFeedback.click(target)
            }
        }
    }

    companion object {
        // Match the catalog validator, reserving room for the playlist prefix and JSON escapes.
        private const val MAX_CATALOG_ID_LENGTH = 2048
        private const val MAX_PAGE_KEY_LENGTH = MAX_CATALOG_ID_LENGTH + 9 // "playlist:"
        private const val MAX_NAVIGATION_STATE_LENGTH = 32_768

        private var instance: MusicEngine? = null
        fun clearLogs() { instance?.enqueue("clearLogs", null) }
        fun get(context: Context): MusicEngine = instance ?: MusicEngine(context).also { instance = it }

        private fun effectiveTheme(context: Context): String {
            val fallback = if (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
                Color.WHITE else Color.BLACK
            val attributes = context.obtainStyledAttributes(intArrayOf(android.R.attr.textColorPrimary))
            val text = try { attributes.getColor(0, fallback) } finally { attributes.recycle() }
            return if (Color.luminance(text) > 0.5) "dark" else "light"
        }
    }
}
