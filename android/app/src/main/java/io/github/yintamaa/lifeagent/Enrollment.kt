package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.*
import org.json.JSONObject
import java.net.Proxy
import java.net.URL
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** Only the first code exchange may inspect an unpaired key. Never send a
 * credential to a new key. The system hostname verifier still checks the IP. */
internal class HubTrust(private val expected: String) : X509TrustManager {
    var pin = expected
        private set
    override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
        throw CertificateException()
    }
    @Synchronized
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.singleOrNull() ?: throw CertificateException()
        leaf.checkValidity()
        leaf.verify(leaf.publicKey)
        val actual = Invite.digest(leaf.publicKey.encoded)
        if (pin.isNotEmpty() && pin != actual) throw CertificateException("工作台身份已改变")
        pin = actual
    }
    private val factory by lazy {
        SSLContext.getInstance("TLS").apply { init(null, arrayOf(this@HubTrust), null) }.socketFactory
    }
    fun open(url: URL): HttpsURLConnection =
        (url.openConnection(Proxy.NO_PROXY) as HttpsURLConnection).apply {
            sslSocketFactory = factory
            instanceFollowRedirects = false
        }
}

/** Only the digest leaves the phone until the owner types the confirmation
 * digits on the computer. The App retains its own revocable credential. */
internal class Enrollment(private val invite: Invite, private val deviceName: String) {
    private val trust = HubTrust(invite.pin)
    private val secret = ByteArray(32).apply { SecureRandom().nextBytes(this) }
        .joinToString("") { "%02x".format(java.util.Locale.ROOT, it) }
    private val id = Invite.digest(secret.toByteArray())
    @Volatile private var key = ""
    var name = ""
        private set

    private var tunnel: RelayBridge? = null
    private var base = ""
    private fun choose(): String {
        val routes = invite.routes
        if (routes.relay.isNotEmpty()) tunnel = RelayBridge(routes.relay, invite.relayKey)
        fun address(path: Link): String = if (path == Link.RELAY) tunnel!!.origin else routes[path]
        val only = Link.entries.singleOrNull { routes[it].isNotEmpty() }
        if (only != null) return address(only)
        // QR v2 pins the expected key before probing. Send exactly one request to pair.
        val report = LinkReport.probe(routes) { path, _ ->
            val c = trust.open(URL(address(path) + "/link/health"))
            try {
                c.connectTimeout = 3500
                c.readTimeout = 4500
                PathCheck(path, if (c.responseCode == 204) Reach.ONLINE else Reach.OFFLINE)
            } finally { c.disconnect() }
        }
        return address(report.active ?: throw PairError("三条连接路径都不可达，请检查电脑配对页的连接状态。"))
    }
    private fun request(op: String): JSONObject {
        if (base.isEmpty()) base = choose()
        val c = trust.open(URL(base + "/link/phone"))
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 6000
            c.readTimeout = 6000
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("User-Agent", HubClient.userAgent)
            val body = JSONObject().put("Op", op).put("Code", invite.code)
                .put("ID", id).put("Key", key).put("Name", deviceName.take(30))
            c.doOutput = true
            val bytes = body.toString().toByteArray()
            c.setFixedLengthStreamingMode(bytes.size)
            c.outputStream.use { it.write(bytes) }
            when (c.responseCode) {
                403 -> throw PairError("配对码错误或已过期，请在电脑重新生成。")
                429 -> throw PairError("尝试过于频繁，请稍后重试。")
                200 -> return JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                else -> throw PairError("请确认电脑使用支持配对的新版工作台。")
            }
        } finally {
            c.disconnect()
        }
    }

    fun begin(): String {
        val r = request("pair")
        key = r.getString("Key")
        name = r.getString("Name").take(80)
        check(trust.pin.isNotEmpty() && key.isNotEmpty())
        return Invite.digits(trust.pin, id, key)
    }

    fun poll(): Hub? {
        when (request("check").getString("State")) {
            "pending" -> return null
            "approved" -> {
                val h = Hub(invite.origin, secret, 0, trust.pin, name, invite.routes)
                tunnel?.close()
                PhonePaths(h).use { paths ->
                    val c = paths.open("/api/device/info")
                    try {
                        c.connectTimeout = 6000
                        c.readTimeout = 6000
                        c.setRequestProperty("Authorization", "Bearer $secret")
                        c.setRequestProperty("User-Agent", HubClient.userAgent)
                        if (c.responseCode == 200 && JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                            .optString("user") == "android") return h.copy(routes = paths.routes)
                        throw PairError("授权已失效，请重新配对。")
                    } finally { c.disconnect() }
                }
            }
            else -> throw PairError("电脑已取消或配对已过期，请重新生成配对码。")
        }
    }

    fun cancel() {
        if (key.isNotEmpty()) runCatching { request("cancel") }
        tunnel?.close()
    }
}

internal class PairError(message: String) : Exception(message)
