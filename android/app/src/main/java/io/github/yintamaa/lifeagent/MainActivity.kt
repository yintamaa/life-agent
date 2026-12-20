package io.github.yintamaa.lifeagent

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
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
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The app's UI is the hub's own web app in a WebView: every screen is built
 * once, on the web, and shows up here without an app update.
 */
class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var web: WebView
    private lateinit var errorView: LinearLayout
    private lateinit var errorText: TextView
    private var loadedKey = ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        Notifier.ensureChannels(this)

        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.userAgentString = web.settings.userAgentString + " " + HubClient.userAgent
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (sameOrigin(u)) return false
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, u))
                } catch (e: Exception) {
                    // no handler: ignore
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                errorView.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showError("打不开 hub：${error.description}")
            }
        }

        errorText = TextView(this).apply {
            textSize = 15f
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 24)
        }
        errorView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            visibility = View.GONE
            setBackgroundColor(if (isNight()) 0xFF111827.toInt() else 0xFFFFFFFF.toInt())
            addView(errorText)
            addView(Button(context).apply { text = "重试"; setOnClickListener { load(currentRoute()) } })
            addView(Button(context).apply { text = "设置"; setOnClickListener { openSettings() } })
        }
        setContentView(FrameLayout(this).apply {
            addView(web)
            addView(errorView)
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        handleIntent(intent, savedInstanceState == null)
    }

    override fun onResume() {
        super.onResume()
        if (!prefs.configured) {
            startActivity(Intent(this, WelcomeActivity::class.java))
            return
        }
        // Reload when the address or the token changed (e.g. a fixed token
        // after a 401 page), not only the address.
        if (loadedKey != prefs.hub.let { it.url + "\n" + it.token }) load("")
        HubService.start(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent, true)
    }

    private fun handleIntent(intent: Intent?, load: Boolean) {
        val route = intent?.getStringExtra(EXTRA_ROUTE)
        if (prefs.configured && (load || route != null)) load(route ?: "")
    }

    private fun load(route: String) {
        if (!prefs.configured) return
        applyTokenCookie(prefs)
        loadedKey = prefs.hub.let { it.url + "\n" + it.token }
        val r = route.trimStart('/')
        web.loadUrl(prefs.hubUrl + "/" + r)
    }

    private fun currentRoute(): String {
        val u = web.url ?: return ""
        return if (u.startsWith(prefs.hubUrl)) u.removePrefix(prefs.hubUrl).trimStart('/') else ""
    }

    private fun sameOrigin(u: Uri): Boolean {
        val base = Uri.parse(prefs.hubUrl)
        return u.scheme == base.scheme && u.host == base.host && u.port == base.port
    }

    private fun showError(msg: String) {
        errorText.text = msg + "\n\n请确认手机已连上 Tailscale（或与 hub 在同一网络），并检查设置里的 hub 地址。"
        errorView.visibility = View.VISIBLE
    }

    private fun isNight() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun openSettings() = startActivity(Intent(this, SettingsActivity::class.java))

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 3, 0, "待我审批").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        menu.add(0, 1, 0, "刷新")
        menu.add(0, 2, 1, "设置")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean = when (item.itemId) {
        1 -> { web.reload(); true }
        2 -> { openSettings(); true }
        3 -> { startActivity(Intent(this, NativeApprovalsActivity::class.java)); true }
        else -> super.onOptionsItemSelected(item)
    }

    @Deprecated("Activity back handling; fine for this single-WebView app")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    companion object {
        const val EXTRA_ROUTE = "route"

        /**
         * The page's own fetch/EventSource calls cannot carry an Authorization
         * header, so a configured token goes in as a cookie the hub accepts.
         */
        fun applyTokenCookie(prefs: Prefs) {
            val cm = CookieManager.getInstance()
            val h = prefs.hub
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
