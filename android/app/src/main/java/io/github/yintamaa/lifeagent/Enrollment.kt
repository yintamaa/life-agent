package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.Invite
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

    private fun request(op: String): JSONObject {
        val c = trust.open(URL(invite.origin + "/link/phone"))
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 6000
            c.readTimeout = 6000
            c.setRequestProperty("Content-Type", "application/json")
            val body = JSONObject().put("Op", op).put("Code", invite.code)
                .put("ID", id).put("Key", key).put("Name", deviceName.take(30))
            c.doOutput = true
            c.outputStream.use { it.write(body.toString().toByteArray()) }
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
                val h = Hub(invite.origin, secret, 0, trust.pin, name)
                val info = HubClient.from(h).get("/api/device/info")
                if (info.ok && JSONObject(info.body).optString("user") == "android") return h
                throw PairError("授权已失效，请重新配对。")
            }
            else -> throw PairError("电脑已取消或配对已过期，请重新生成配对码。")
        }
    }

    fun cancel() { if (key.isNotEmpty()) runCatching { request("cancel") } }
}

internal class PairError(message: String) : Exception(message)
