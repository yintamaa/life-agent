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
        try { leaf.verify(leaf.publicKey) }
        catch (e: java.security.GeneralSecurityException) { throw CertificateException("无法核实工作台证书", e) }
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

/** Only the digest leaves the phone until the Hub confirms the binding.
 * The App retains its own revocable credential. */
internal class Enrollment(private val invite: Invite, private val deviceName: String) {
    private val trust = HubTrust(invite.pin)
    private val secret = ByteArray(32).apply { SecureRandom().nextBytes(this) }
        .joinToString("") { "%02x".format(java.util.Locale.ROOT, it) }
    private val id = Invite.digest(secret.toByteArray())
    @Volatile private var key = ""
    var name = ""
        private set

    var remaining = 120
        private set
    var confirmation = invite.confirmation(null)
        private set
    var selected: Link? = null
        private set
    private var approved = false
    private var tunnel: RelayBridge? = null
    private var base = ""
    private fun choose(): String {
        val routes = invite.routes
        if (routes.relay.isNotEmpty()) {
            // Acceptance consumes the temporary code immediately. Poll on
            // the pinned identity, which survives approval and code changes.
            tunnel = RelayBridge(routes.relay, if (key.isEmpty()) invite.relayKey else trust.pin)
        }
        fun address(path: Link): String = if (path == Link.RELAY) tunnel!!.origin else routes[path]
        val only = Link.entries.singleOrNull { routes[it].isNotEmpty() }
        if (only != null) {
            selected = only
            return address(only)
        }
        // QR v2 pins the expected key before probing. Send exactly one request to pair.
        val report = LinkReport.probe(routes) { path, _ ->
            val c = trust.open(URL(address(path) + "/link/health"))
            try {
                c.connectTimeout = 3500
                c.readTimeout = 4500
                PathCheck(path, if (c.responseCode == 204) Reach.ONLINE else Reach.OFFLINE)
            } finally { c.disconnect() }
        }
        val active = report.requireActive()
        selected = active
        return address(active)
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
                403 -> throw PairError(if (invite.personal) "电脑未能核实同账号设备。请检查 Tailscale，重新选择或改用配对码。"
                    else "配对码错误或已过期，请在电脑重新生成。")
                429 -> throw PairError("尝试过于频繁，请稍后重试。")
                200 -> return JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                else -> throw PairError("请确认电脑使用支持配对的新版工作台。")
            }
        } finally {
            c.disconnect()
        }
    }

    fun begin(): String {
        val r = request(if (invite.personal) "personal" else "pair")
        key = r.getString("Key")
        name = r.getString("Name").take(80)
        check(trust.pin.isNotEmpty() && key.isNotEmpty() && r.getString("State") == "pending")
        confirmation = invite.confirmation(r.opt("Automatic") as? Boolean)
        remaining = r.optInt("Remaining", 120).coerceIn(1, 120)
        if (invite.code.length == 9 && invite.pin.isEmpty()) resetRoute()
        return if (invite.personal) "" else Invite.digits(trust.pin, id, key)
    }

    private fun resetRoute() {
        tunnel?.close()
        tunnel = null
        base = ""
    }

    /** Only check/verify can be retried. Never issue a second pair request. */
    fun poll(): Hub? {
        if (!approved) {
            val reply = try { request("check") } catch (e: java.io.IOException) {
                resetRoute()
                throw e
            }
            when (reply.getString("State")) {
                "pending" -> return null
                "approved" -> { approved = true; resetRoute() }
                else -> throw PairError(if (invite.personal) "电脑已取消或配对已过期，请重新申请。"
                    else "电脑已取消或配对已过期，请重新生成配对码。")
            }
        }
        val h = Hub(invite.origin, secret, 0, trust.pin, name, invite.routes)
        return verifyWorkspace(h)
    }

    fun cancel() {
        if (!approved && key.isNotEmpty()) runCatching { request("cancel") }
        tunnel?.close()
    }
}

internal class PairError(message: String) : Exception(message)

// Use a separate client until the target has answered as a paired phone.
// Never disconnect the working Hub just to check another one.
internal fun verifyWorkspace(h: Hub): Hub {
    PhonePaths(h).use { paths ->
        val c = paths.open("/api/device/info")
        try {
            c.connectTimeout = 6000
            c.readTimeout = 6000
            c.setRequestProperty("Authorization", "Bearer ${h.token}")
            c.setRequestProperty("User-Agent", HubClient.userAgent)
            if (c.responseCode == 200 && JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                .optString("user") == "android") return h.copy(routes = paths.routes)
            if (c.responseCode != 401 && c.responseCode != 403) throw java.io.IOException("等待电脑恢复")
            throw PairError("授权已失效，请重新配对。")
        } finally { c.disconnect() }
    }
}
