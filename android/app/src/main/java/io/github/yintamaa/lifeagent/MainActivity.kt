package io.github.yintamaa.lifeagent

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceResponse
import android.webkit.WebChromeClient
import android.webkit.ValueCallback
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import io.github.yintamaa.lifeagent.mobile.ConnectionIssue
import io.github.yintamaa.lifeagent.mobile.NearbyHub
import org.json.JSONObject

/**
 * The app's UI is the hub's own web app in a WebView: every screen is built
 * once, on the web, and shows up here without an app update.
 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var web: WebView
    private lateinit var content: LinearLayout
    private lateinit var legacyActions: LinearLayout
    private lateinit var connectionActions: LinearLayout
    private lateinit var connectionButtons: LinearLayout
    private lateinit var connectionLabel: TextView
    private var opening = false
    private var workspaceOffline = false
    private var menuReady = false
    private var dark = false
    private lateinit var defaultAgent: String
    private lateinit var errorView: ScrollView
    private lateinit var errorContent: LinearLayout
    private var retryButton: Button? = null
    private var issue: ConnectionIssue? = null
    private var loadedHub: Hub? = null
    private var foreground = false
    private var failedAt = 0L
    // Consult the last completed probe only. Never block the main thread
    // behind a network attempt, and never reload a live editor on a blip.
    private val checkConnection = object : Runnable {
        override fun run() {
            if (!foreground) return
            updateConnectionActions()
            content.postDelayed(this, 1000)
        }
    }
    // Only a failed top-level page may be loaded again. A network change
    // must not replace an already loaded workbench or re-submit an action.
    private val recover = object : Runnable {
        override fun run() {
            val hub = loadedHub ?: return
            if (!foreground || issue != ConnectionIssue.UNREACHABLE || hub.pin.isEmpty() || hub != prefs.hub) return
            val report = Connections.report(hub)
            when {
                report.revoked -> showError(ConnectionIssue.REVOKED)
                report.active != null && report.at > failedAt -> load(currentRoute())
                else -> web.postDelayed(this, 2000)
            }
        }
    }
    @Volatile private var paired: PairedWeb? = null
    private var resetHistory = false
    private var fileRequest: ValueCallback<Array<Uri>>? = null
    private fun origin() = paired?.origin ?: prefs.hubUrl

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        Notifier.ensureChannels(this)

        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.allowFileAccess = false
        web.settings.allowContentAccess = false
        web.settings.domStorageEnabled = true
        defaultAgent = web.settings.userAgentString + " " + HubClient.userAgent + " LifeAgentSettings/1"
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (!sameOrigin(Uri.parse(view.url.orEmpty()))) return false
                fileRequest?.onReceiveValue(null)
                fileRequest = callback
                val open = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                return try { startActivityForResult(open, 420); true }
                catch (_: Exception) { fileRequest = null; false }
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                paired?.read(request)

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (paired != null && sameOrigin(request.url) && (request.isForMainFrame || response.statusCode == 401)) {
                    showError(ConnectionIssue.fromResponse(response.statusCode, issue))
                }
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "life-agent") {
                    // Only a tap in the connected main frame may open local UI.
                    if (request.isForMainFrame && request.hasGesture() &&
                        sameOrigin(Uri.parse(view.url.orEmpty())) && loadedHub == prefs.hub && issue == null) {
                        when (u.toString()) {
                            "life-agent://phone/workspaces" -> switchHub()
                            "life-agent://phone/settings" -> openSettings()
                            "life-agent://phone/approvals" -> openApprovals()
                            "life-agent://phone/reload" -> confirmRefresh()
                        }
                    }
                    return true
                }
                if (sameOrigin(u)) return false
                if (u.scheme != "http" && u.scheme != "https") return true
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, u))
                } catch (e: Exception) {
                    // no handler: ignore
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                menuReady = false
                opening = true
                legacyActions.visibility = View.GONE
                updateConnectionActions()
            }

            // A load request does not erase Chromium's previous frame. Keep
            // the local actions in place until the old document is gone.
            override fun onPageCommitVisible(view: WebView, url: String?) {
                if (issue != null || loadedHub != prefs.hub || !sameOrigin(Uri.parse(url.orEmpty()))) return
                view.visibility = View.VISIBLE
                errorView.visibility = View.GONE
                retryButton = null
                updateConnectionActions()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!sameOrigin(Uri.parse(url.orEmpty()))) return
                opening = false
                showWorkspaceNote()
                updateConnectionActions()
                if (resetHistory) {
                    view.clearHistory()
                    resetHistory = false
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && sameOrigin(request.url)) showError(ConnectionIssue.fromResponse(0, issue))
            }
        }

        errorContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        errorView = ScrollView(this).apply {
            isFillViewport = true
            visibility = View.GONE
            addView(errorContent)
        }
        connectionActions = LinearLayout(this).apply {
            visibility = View.GONE
            gravity = Gravity.CENTER_VERTICAL
            val unit = resources.displayMetrics.density
            val stacked = resources.configuration.fontScale > 1.35f || resources.configuration.screenWidthDp < 320
            orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            connectionLabel = TextView(context).apply {
                textSize = 14f
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                if (stacked) gravity = Gravity.CENTER
                setPadding(if (stacked) 0 else (12 * unit).toInt(), if (stacked) (6 * unit).toInt() else 0, 0, 0)
            }
            addView(connectionLabel, if (stacked) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 1f))
            connectionButtons = LinearLayout(context)
            addView(connectionButtons, LinearLayout.LayoutParams(if (stacked) -1 else -2, -2))
            fun action(label: String, run: () -> Unit) {
                connectionButtons.addView(Button(context, null, android.R.attr.borderlessButtonStyle).apply {
                    text = label
                    isAllCaps = false
                    minHeight = (48 * unit).toInt()
                    setOnClickListener { run() }
                }, if (stacked) LinearLayout.LayoutParams(0, -2, 1f) else LinearLayout.LayoutParams(-2, -2))
            }
            action("手机设置", ::openSettings)
            action("切换工作台", ::switchHub)
        }
        legacyActions = LinearLayout(this).apply {
            visibility = View.GONE
            fun action(label: String, run: () -> Unit) {
                addView(Button(context, null, android.R.attr.borderlessButtonStyle).apply {
                    text = label
                    setOnClickListener { run() }
                }, LinearLayout.LayoutParams(0, -2, 1f))
            }
            action("待我审批", ::openApprovals)
            action("手机设置", ::openSettings)
            action("刷新", ::confirmRefresh)
        }
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(connectionActions)
            addView(legacyActions)
            addView(FrameLayout(context).apply {
                addView(web)
                addView(errorView)
            }, LinearLayout.LayoutParams(-1, 0, 1f))
        }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(content)
        applyAppearance(isNight())

        if (savedInstanceState != null && prefs.hub.pin.isEmpty()) web.restoreState(savedInstanceState)
        handleIntent(intent, savedInstanceState == null)
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        if (!prefs.configured) {
            startActivity(Intent(this, WelcomeActivity::class.java))
            return
        }
        // Reload when the address or the token changed (e.g. a fixed token
        // after a 401 page), not only the address.
        if (loadedHub != prefs.hub) load("") else showWorkspaceNote()
        HubService.start(this)
        content.post(checkConnection)
        if (issue == ConnectionIssue.UNREACHABLE) web.post(recover)
    }

    override fun onPause() {
        foreground = false
        content.removeCallbacks(checkConnection)
        web.removeCallbacks(recover)
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent, true)
    }

    private fun handleIntent(intent: Intent?, load: Boolean) {
        val route = intent?.getStringExtra(EXTRA_ROUTE)?.trimStart('/')
        if (route != null && intent.getIntExtra(EXTRA_GENERATION, -1) != prefs.hub.gen) return
        if (prefs.configured && (load || route != null)) load(route?.takeIf { it.startsWith("#/") }.orEmpty())
    }

    private fun load(route: String) {
        if (!prefs.configured) return
        val hub = prefs.hub
        val retry = loadedHub == hub && errorView.visibility == View.VISIBLE && retryButton != null
        if (loadedHub != hub) {
            if (loadedHub != null) web.visibility = View.INVISIBLE
            web.stopLoading()
            fileRequest?.onReceiveValue(null)
            fileRequest = null
            paired?.close()
            paired = null
            resetHistory = true
            web.clearHistory()
            if (hub.pin.isNotEmpty()) {
                val bridge = PairedWeb(web, hub, { dark ->
                    if (loadedHub == hub && prefs.hub == hub && issue == null) {
                        menuReady = true
                        legacyActions.visibility = View.GONE
                        updateConnectionActions()
                        applyAppearance(dark)
                    }
                }, { offline ->
                    if (loadedHub == hub && prefs.hub == hub && issue == null) {
                        if (offline && !workspaceOffline) HubService.start(this, HubService.ACTION_CHECK)
                        workspaceOffline = offline
                        updateConnectionActions()
                    }
                }) { code ->
                    if (prefs.hub == hub && loadedHub == hub) {
                        if (code == 401) Status.rejected = hub
                        showError(ConnectionIssue.fromResponse(code, issue))
                    }
                }
                if (!bridge.install()) {
                    showError(ConnectionIssue.WEBVIEW)
                    return
                }
                paired = bridge
            } else applyTokenCookie(prefs)
            web.settings.userAgentString = if (paired == null) defaultAgent else
                "$defaultAgent LifeAgentMenu/1 LifeAgentSwitch/1 LifeAgentRecovery/1 LifeAgentDraft/${hub.draft}"
            loadedHub = hub
        }
        issue = null
        opening = true
        workspaceOffline = false
        menuReady = false
        legacyActions.visibility = View.GONE
        if (retry) {
            retryButton?.apply {
                isEnabled = false
                text = "正在重试…"
            }
        } else {
            retryButton = null
            errorView.visibility = View.GONE
        }
        updateConnectionActions()
        val hash = route.trimStart('/').takeIf { it.startsWith("#/") }.orEmpty()
        web.loadUrl(origin() + "/" + hash)
    }

    @Deprecated("Activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != 420) { super.onActivityResult(requestCode, resultCode, data); return }
        val uris = mutableListOf<Uri>()
        if (resultCode == RESULT_OK) {
            data?.data?.let { uris.add(it) }
            data?.clipData?.let { clip -> for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri) }
        }
        fileRequest?.onReceiveValue(uris.filter { it.scheme == "content" }.takeIf { it.isNotEmpty() }?.toTypedArray())
        fileRequest = null
    }

    override fun onDestroy() {
        paired?.close()
        fileRequest?.onReceiveValue(null)
        web.destroy()
        super.onDestroy()
    }

    private fun currentRoute(): String {
        val u = Uri.parse(web.url ?: return "")
        return if (sameOrigin(u)) u.encodedFragment?.let { "#$it" }.orEmpty() else ""
    }

    private fun sameOrigin(u: Uri): Boolean {
        val base = Uri.parse(origin())
        return u.scheme == base.scheme && u.host == base.host && u.port == base.port
    }

    /** Only the visible, paired document receives its own display text.
     * Recheck the origin in the document in case navigation raced the callback. */
    private fun showWorkspaceNote() {
        val hub = loadedHub ?: return
        val target = paired?.origin ?: return
        if (hub.pin.isEmpty() || hub != prefs.hub || !sameOrigin(Uri.parse(web.url ?: return))) return
        val notes = getSharedPreferences("local-hub-notes", MODE_PRIVATE)
        val note = NearbyHub.clean(notes.getString(hub.pin, "").orEmpty())
        web.evaluateJavascript("""
            if (location.origin === ${JSONObject.quote(target)} && window.LifeAgentPair) {
                window.LifeAgentWorkspaceNote = ${JSONObject.quote(note)};
                window.dispatchEvent(new Event("lifeagent:workspace-note"));
            }
        """.trimIndent(), null)
    }

    private fun updateConnectionActions() {
        val hub = loadedHub
        val report = if (hub != null && hub.pin.isNotEmpty() && hub == prefs.hub) Connections.report(hub) else null
        if (report?.revoked == true && issue != ConnectionIssue.REVOKED) {
            showError(ConnectionIssue.REVOKED)
            return
        }
        val waiting = opening && !menuReady
        val disconnected = workspaceOffline || (report != null && report.at > 0 && report.active == null)
        val covered = issue != null || errorView.visibility == View.VISIBLE
        val show = !covered && (waiting || disconnected)
        if (show) {
            val label = if (disconnected) "正在重连…" else "正在连接…"
            if (connectionLabel.text != label) connectionLabel.text = label
        }
        connectionActions.visibility = if (show) View.VISIBLE else View.GONE
        legacyActions.visibility = if (!covered && !show && !menuReady && !opening) View.VISIBLE else View.GONE
    }

    private fun switchHub() {
        startActivity(Intent(this, WelcomeActivity::class.java)
            .putExtra(WelcomeActivity.EXTRA_REVOKED, issue == ConnectionIssue.REVOKED))
    }

    private fun showError(problem: ConnectionIssue) {
        if (issue == problem || isFinishing || isDestroyed) return
        issue = problem
        web.removeCallbacks(recover)
        if (problem == ConnectionIssue.UNREACHABLE && prefs.hub.pin.isNotEmpty()) {
            failedAt = System.currentTimeMillis()
            if (foreground) web.postDelayed(recover, 2000)
        }
        if (problem.retry && errorView.visibility == View.VISIBLE && retryButton != null) {
            // Repeated failures must not reset scroll position or focus.
            retryButton?.apply {
                isEnabled = true
                text = "重试"
            }
            return
        }
        retryButton = null
        val night = dark
        connectionActions.visibility = View.GONE
        legacyActions.visibility = View.GONE
        applyAppearance(night)
        val paper = Color.parseColor(if (night) "#211C23" else "#FFF8EE")
        val ink = Color.parseColor(if (night) "#FFF4DC" else "#42291F")
        val pad = (20 * resources.displayMetrics.density).toInt()
        errorView.setBackgroundColor(paper)
        errorContent.apply {
            removeAllViews()
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply {
                text = problem.title
                setTypeface(typeface, Typeface.BOLD)
                textSize = 22f
                setTextColor(ink)
                gravity = Gravity.CENTER
            })
            addView(TextView(context).apply {
                text = problem.detail
                textSize = 16f
                setTextColor(ink)
                setLineSpacing(0f, 1.18f)
                gravity = Gravity.CENTER
                setPadding(pad / 2, pad, pad / 2, pad)
            })
            fun action(label: String, primary: Boolean, run: () -> Unit): Button {
                val button = Button(context).apply {
                    text = label
                    isAllCaps = false
                    setTextColor(if (primary) paper else ink)
                    backgroundTintList = android.content.res.ColorStateList.valueOf(if (primary) ink else
                        Color.parseColor(if (night) "#40343B" else "#F5E5D3"))
                    minHeight = pad * 3
                    setOnClickListener { run() }
                }
                addView(button, LinearLayout.LayoutParams(-1, -2))
                return button
            }
            if (problem.retry) retryButton = action("重试", true) {
                HubService.start(this@MainActivity, HubService.ACTION_CHECK)
                load(currentRoute())
            }
            if (prefs.hub.pin.isNotEmpty()) action("查看连接状态", false) { openSettings() }
            if (problem.pair) action("切换工作台", !problem.retry, ::switchHub)
            if (problem == ConnectionIssue.REVOKED) action("重新配对", false) {
                startActivity(Intent(this@MainActivity, WelcomeActivity::class.java).putExtra(WelcomeActivity.EXTRA_PAIR, true)
                    .putExtra(WelcomeActivity.EXTRA_REVOKED, true))
            }
            if (prefs.hub.pin.isEmpty()) action("手机设置", false) { openSettings() }
            action(updateLabel, false) { checkUpdates(night) }
        }
        web.visibility = View.INVISIBLE
        errorView.visibility = View.VISIBLE
        errorView.scrollTo(0, 0)
    }

    private fun isNight() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun openSettings() = startActivity(Intent(this, SettingsActivity::class.java).putExtra(EXTRA_DARK, dark))

    private fun applyAppearance(dark: Boolean) {
        this.dark = dark
        val color = Color.parseColor(if (dark) "#1C1916" else "#FCFAF7")
        content.setBackgroundColor(color)
        web.setBackgroundColor(color)
        val ink = Color.parseColor(if (dark) "#EEE8E1" else "#5F554C")
        connectionLabel.setTextColor(ink)
        for (buttons in listOf(connectionButtons, legacyActions)) {
            for (i in 0 until buttons.childCount) (buttons.getChildAt(i) as Button).setTextColor(ink)
        }
        WindowCompat.getInsetsController(window, content).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun openApprovals() = startActivity(Intent(this, NativeApprovalsActivity::class.java).putExtra(EXTRA_DARK, dark))

    private fun confirmRefresh() {
        android.app.AlertDialog.Builder(this, if (dark) android.R.style.Theme_Material_Dialog_Alert
            else android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("重新加载工作台？")
            .setMessage(if (menuReady) "附件和未保存的设置可能丢失。" else "未发送的内容可能丢失。")
            .setNegativeButton("取消", null)
            .setPositiveButton("刷新") { _, _ -> if (loadedHub == prefs.hub) web.reload() }
            .show()
    }

    @Deprecated("Activity back handling; fine for this single-WebView app")
    override fun onBackPressed() {
        if (errorView.visibility != View.VISIBLE && !resetHistory && web.canGoBack()) web.goBack()
        else @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (prefs.hub.pin.isEmpty()) web.saveState(outState)
    }

    companion object {
        const val EXTRA_ROUTE = "route"
        const val EXTRA_GENERATION = "hub_generation"

        /**
         * The page's own fetch/EventSource calls cannot carry an Authorization
         * header, so a configured token goes in as a cookie the hub accepts.
         */
        fun applyTokenCookie(prefs: Prefs) {
            val cm = CookieManager.getInstance()
            val h = prefs.hub
            if (h.pin.isNotEmpty()) return
            val secure = if (h.url.startsWith("https://")) "; Secure" else ""
            if (h.token.isNotEmpty()) {
                cm.setCookie(h.url, "lifeagent_token=${h.token}; Path=/; HttpOnly; SameSite=Strict$secure")
            } else {
                cm.setCookie(h.url, "lifeagent_token=; Path=/; Max-Age=0")
            }
            cm.flush()
        }
    }
}
