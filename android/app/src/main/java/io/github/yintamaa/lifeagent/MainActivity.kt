package io.github.yintamaa.lifeagent

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.Menu
import android.view.MenuItem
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
import io.github.yintamaa.lifeagent.mobile.ConnectionIssue

/**
 * The app's UI is the hub's own web app in a WebView: every screen is built
 * once, on the web, and shows up here without an app update.
 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var web: WebView
    private lateinit var errorView: ScrollView
    private lateinit var errorContent: LinearLayout
    private var issue: ConnectionIssue? = null
    private var loadedHub: Hub? = null
    private var foreground = false
    private var failedAt = 0L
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
        web.settings.userAgentString = web.settings.userAgentString + " " + HubClient.userAgent + " LifeAgentSettings/1"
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
                if (u.toString() == "life-agent://phone/settings") {
                    // A trusted page may open the settings UI after a tap. It
                    // never receives permission to change collection settings.
                    if (request.isForMainFrame && request.hasGesture() &&
                        sameOrigin(Uri.parse(view.url.orEmpty())) && loadedHub == prefs.hub) openSettings()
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

            override fun onPageFinished(view: WebView, url: String?) {
                if (resetHistory && sameOrigin(Uri.parse(url.orEmpty()))) {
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
        setContentView(FrameLayout(this).apply {
            addView(web)
            addView(errorView)
        })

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
        if (loadedHub != prefs.hub) load("")
        HubService.start(this)
        if (issue == ConnectionIssue.UNREACHABLE) web.post(recover)
    }

    override fun onPause() {
        foreground = false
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
        if (loadedHub != hub) {
            web.stopLoading()
            fileRequest?.onReceiveValue(null)
            fileRequest = null
            paired?.close()
            paired = null
            resetHistory = true
            web.clearHistory()
            if (hub.pin.isNotEmpty()) {
                val bridge = PairedWeb(web, hub) { code ->
                    if (prefs.hub == hub && loadedHub == hub) {
                        showError(ConnectionIssue.fromResponse(code, issue))
                    }
                }
                if (!bridge.install()) {
                    showError(ConnectionIssue.WEBVIEW)
                    return
                }
                paired = bridge
            } else applyTokenCookie(prefs)
            loadedHub = hub
        }
        issue = null
        errorView.visibility = View.GONE
        web.visibility = View.VISIBLE
        val hash = route.trimStart('/').takeIf { it.startsWith("#/") }.orEmpty()
        web.loadUrl(origin() + "/?ui=2" + hash)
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

    private fun showError(problem: ConnectionIssue) {
        if (issue == problem || isFinishing || isDestroyed) return
        issue = problem
        web.removeCallbacks(recover)
        if (problem == ConnectionIssue.UNREACHABLE && prefs.hub.pin.isNotEmpty()) {
            failedAt = System.currentTimeMillis()
            if (foreground) web.postDelayed(recover, 2000)
        }
        val night = isNight()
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
            fun action(label: String, primary: Boolean, run: () -> Unit) {
                addView(Button(context).apply {
                    text = label
                    setTextColor(if (primary) paper else ink)
                    backgroundTintList = android.content.res.ColorStateList.valueOf(if (primary) ink else
                        Color.parseColor(if (night) "#40343B" else "#F5E5D3"))
                    minHeight = pad * 3
                    setOnClickListener { run() }
                }, LinearLayout.LayoutParams(-1, -2))
            }
            if (problem.retry) action("重试", true) {
                HubService.start(this@MainActivity, HubService.ACTION_CHECK)
                load(currentRoute())
            }
            if (prefs.hub.pin.isNotEmpty()) action("查看连接状态", false) { openSettings() }
            if (problem.pair) action("重新配对", !problem.retry) {
                startActivity(Intent(context, WelcomeActivity::class.java)
                    .putExtra(WelcomeActivity.EXTRA_REVOKED, problem == ConnectionIssue.REVOKED))
            }
        }
        web.visibility = View.INVISIBLE
        errorView.visibility = View.VISIBLE
        errorView.scrollTo(0, 0)
    }

    private fun isNight() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun openSettings() = startActivity(Intent(this, SettingsActivity::class.java))

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 3, 0, "待我审批").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        menu.add(0, 1, 0, "刷新")
        menu.add(0, 2, 1, "手机设置")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean = when (item.itemId) {
        1 -> {
            android.app.AlertDialog.Builder(this)
                .setTitle("重新加载工作台？")
                .setMessage("尚未发送的草稿可能丢失。")
                .setNegativeButton("取消", null)
                .setPositiveButton("刷新") { _, _ -> load(currentRoute()) }
                .show()
            true
        }
        2 -> { openSettings(); true }
        3 -> { startActivity(Intent(this, NativeApprovalsActivity::class.java)); true }
        else -> super.onOptionsItemSelected(item)
    }

    @Deprecated("Activity back handling; fine for this single-WebView app")
    override fun onBackPressed() {
        if (issue == null && !resetHistory && web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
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
