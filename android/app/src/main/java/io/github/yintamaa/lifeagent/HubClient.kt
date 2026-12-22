package io.github.yintamaa.lifeagent

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Minimal HTTP client for the hub API (no third-party libraries). */
class HubClient(private val base: String, private val token: String, pin: String = "", private val paired: Hub? = null) {

    private val trust = pin.takeIf { paired == null && it.isNotEmpty() }?.let { HubTrust(it) }

    class Response(val code: Int, val body: String) {
        val ok: Boolean get() = code in 200..299
    }

    fun open(path: String, method: String = "GET"): HttpURLConnection {
        require(path.startsWith("/") && !path.startsWith("//"))
        val url = URL(base + path)
        val c = if (paired != null && paired.pin.isNotEmpty())
            Connections.forHub(paired).open(path)
        else trust?.open(url) ?: (url.openConnection() as HttpURLConnection)
        c.instanceFollowRedirects = false
        c.requestMethod = method
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.setRequestProperty("User-Agent", userAgent)
        if (token.isNotEmpty()) c.setRequestProperty("Authorization", "Bearer $token")
        return c
    }

    @Throws(IOException::class)
    fun get(path: String): Response {
        val c = open(path)
        try {
            return read(c)
        } finally {
            c.disconnect()
        }
    }

    @Throws(IOException::class)
    fun postJson(path: String, json: String): Response {
        val c = open(path, "POST")
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            val bytes = json.toByteArray(Charsets.UTF_8)
            c.setFixedLengthStreamingMode(bytes.size)
            c.outputStream.use { it.write(bytes) }
            return read(c)
        } finally {
            c.disconnect()
        }
    }

    private fun read(c: HttpURLConnection): Response {
        val code = c.responseCode
        val stream = if (code in 200..299) c.inputStream else c.errorStream
        val body = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
        return Response(code, body)
    }

    companion object {
        val userAgent: String get() = "LifeAgentAndroid/${BuildConfig.VERSION_NAME}"

        fun from(h: Hub) = HubClient(h.url, h.token, h.pin, h)
        fun from(p: Prefs) = from(p.hub)

        /** The hub answers errors as {"error": "..."}; show that, not the raw JSON. */
        fun errorText(r: Response): String {
            val msg = try {
                org.json.JSONObject(r.body).optString("error")
            } catch (e: Exception) {
                ""
            }
            return "HTTP ${r.code}" + if (msg.isNotEmpty()) "：$msg" else ""
        }
    }
}
