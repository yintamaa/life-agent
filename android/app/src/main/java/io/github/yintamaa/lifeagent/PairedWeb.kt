package io.github.yintamaa.lifeagent

import android.net.Uri
import android.util.Base64
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.net.HttpURLConnection
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * A paired Hub has a private TLS key, not a public CA. Keep all transport in
 * the pinned client. WebView sees an isolated origin per Hub and no device
 * token. Never override WebView SSL errors or inject credentials into HTML.
 */
internal class PairedWeb(
    private val web: WebView,
    private val hub: Hub,
    private val onAppearance: (Boolean) -> Unit,
    private val onConnectivity: (Boolean) -> Unit,
    private val onFailure: (Int) -> Unit,
) {
    val origin = "https://hub-${hub.pin.take(48)}.invalid"
    private val client = HubClient.from(hub)
    private val workers = Executors.newFixedThreadPool(4)
    private val active = ConcurrentHashMap.newKeySet<HttpURLConnection>()
    @Volatile private var closed = false

    fun install(): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false
        WebViewCompat.addWebMessageListener(web, "LifeAgentPair", setOf(origin)) { _, message, source, main, reply ->
            if (!main || !sameOrigin(source) || closed) return@addWebMessageListener
            val raw = message.data ?: return@addWebMessageListener
            if (raw == """{"workspace":"offline"}""" || raw == """{"workspace":"online"}""") {
                onConnectivity(raw == """{"workspace":"offline"}""")
                return@addWebMessageListener
            }
            if (raw == """{"appearance":"dark"}""" || raw == """{"appearance":"light"}""") {
                onAppearance(raw == """{"appearance":"dark"}""")
                return@addWebMessageListener
            }
            workers.execute {
                val result = JSONObject()
                try {
                    val request = JSONObject(raw)
                    result.put("id", request.getLong("id"))
                    write(request, result)
                } catch (_: Exception) {
                    result.put("error", "连接中断，请查看工作台确认操作结果。")
                }
                web.post { if (!closed) reply.postMessage(result.toString()) }
            }
        }
        return true
    }

    fun close() {
        closed = true
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(web, "LifeAgentPair")
        }
        workers.shutdownNow()
        val pending = active.toList()
        Thread { pending.forEach { release(it) } }.start()
    }

    // Intercepted errors may arrive before onPageStarted or never trigger
    // WebViewClient callbacks. Recover in native UI without rendering an
    // internal WebView error page or losing an in-progress draft on a blip.
    private fun report(code: Int) {
        web.post { if (!closed) onFailure(code) }
    }

    private fun sameOrigin(uri: Uri) = uri.scheme == "https" && uri.encodedAuthority == origin.removePrefix("https://")

    private fun connect(path: String, method: String): HttpURLConnection {
        val c = client.open(path, method)
        active.add(c)
        if (path == "/api/events") Connections.eventStreams[c] = hub
        if (closed) {
            release(c)
            error("Hub changed")
        }
        return c
    }

    private fun release(c: HttpURLConnection) {
        Connections.eventStreams.remove(c)
        if (active.remove(c)) c.disconnect()
    }

    // WebResourceRequest exposes no POST body. Only the main frame on this
    // exact origin can send a workbench mutation through the message channel.
    private fun write(request: JSONObject, result: JSONObject) {
        val path = request.getString("path")
        val method = request.getString("method")
        require(method == "POST" || method == "PUT" || method == "DELETE")
        require(path.startsWith("/api/") && !path.contains('\\') && !path.contains('#'))
        val c = connect(path, method)
        try {
            val headers = request.getJSONObject("headers")
            for (key in headers.keys()) {
                if (key.lowercase() in permitted) c.setRequestProperty(key, headers.getString(key))
            }
            if (!request.isNull("body")) {
                val body = request.getString("body")
                val bytes = if (request.optBoolean("binary")) Base64.decode(body, Base64.NO_WRAP) else body.toByteArray()
                c.doOutput = true
                c.setFixedLengthStreamingMode(bytes.size)
                c.outputStream.use { it.write(bytes) }
            }
            val code = c.responseCode
            if (code == 401) report(code)
            result.put("status", code)
            result.put("body", (if (code in 200..299) c.inputStream else c.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty())
        } finally {
            release(c)
        }
    }

    fun read(request: WebResourceRequest): WebResourceResponse {
        fun unavailable(code: Int): WebResourceResponse {
            if (request.isForMainFrame || code == 401) report(code)
            return failure(code)
        }
        val uri = request.url
        if (!sameOrigin(uri) || request.method != "GET") return failure(403)
        val path = (uri.encodedPath ?: "/") + (uri.encodedQuery?.let { "?$it" } ?: "")
        val c = try { connect(path, "GET") }
            catch (_: PhonePaths.Revoked) { return unavailable(401) }
            catch (_: Exception) { return unavailable(503) }
        try {
            if (path == "/api/events") c.readTimeout = 75_000
            for ((key,value) in request.requestHeaders) {
                if (key.lowercase() in permitted) c.setRequestProperty(key, value)
            }
            val code = c.responseCode
            if (code == 401 || (request.isForMainFrame && code >= 400)) {
                release(c)
                return unavailable(code)
            }
            if (code in 300..399) { release(c); return unavailable(502) }
            val data = (if (code in 200..299) c.inputStream else c.errorStream) ?: ByteArrayInputStream(ByteArray(0))
            val body = object : FilterInputStream(data) {
                override fun close() {
                    try { super.close() } finally { release(c) }
                }
            }
            val mime = c.contentType?.substringBefore(';') ?: "application/octet-stream"
            val headers = mutableMapOf("Cache-Control" to "no-store")
            for (key in listOf("Content-Type","Content-Range","Accept-Ranges","Content-Disposition","Content-Security-Policy")) {
                c.getHeaderField(key)?.let { headers[key] = it }
            }
            return WebResourceResponse(mime, "utf-8", code, "Hub", headers, body)
        } catch (_: Exception) {
            release(c)
            return unavailable(503)
        }
    }

    private fun failure(code: Int) = WebResourceResponse("text/plain", "utf-8", code,
        "Hub unavailable", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    companion object {
        private val permitted = setOf("content-type", "idempotency-key", "x-lifeagent-admin",
            "x-lifeagent-fingerprint", "x-outside-lease", "last-event-id", "accept", "range")
    }
}
