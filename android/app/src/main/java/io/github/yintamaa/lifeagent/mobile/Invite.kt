package io.github.yintamaa.lifeagent.mobile

import java.security.MessageDigest
import java.util.Locale
import java.util.Base64
import org.json.JSONObject

/** Wire-compatible with pkg/pairing.Invite. A locator is never an access token. */
data class Invite(val code: String, val origin: String, val pin: String, val routes: Routes = Routes.single(origin),
                  val personal: Boolean = false) {
    init {
        if (personal) require(Routes.direct(origin) == Link.TAILSCALE && routes == Routes(tailscale = origin) &&
            code.matches(Regex("moki-[0-9a-f]{24}")) && pin.matches(Regex("[a-f0-9]{64}")))
    }
    // Presentation only. A check and an authenticated read still have to succeed.
    enum class Confirmation { DIGITS, COMPUTER, VERIFYING }
    fun confirmation(automatic: Boolean?) = when {
        !personal -> Confirmation.DIGITS
        automatic == true -> Confirmation.VERIFYING
        else -> Confirmation.COMPUTER
    }
    val relayKey: String get() = if (pin.isEmpty() && code.length == 9) digest(("life-agent:phone:" + code).toByteArray()) else pin
    companion object {
        private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
        private const val PREFIX = "life-agent:pair:1:"
        private val networks = listOf(
            0x0a000000L to (1L shl 24), 0xc0a80000L to (1L shl 16),
            0xac100000L to (1L shl 20), 0x64400000L to (1L shl 22)
        )
        const val RELAY_PREFIX = "life-agent:pair:3:"
        fun matchCode(raw: String) = raw.trim().replace(" ", "").replace("-", "")
            .takeIf { it.matches(Regex("[0-9]{9}")) }

        fun parse(raw: String, qr: Boolean = false, relay: String = ""): Invite? {
            if (raw.length > 2048) return null
            var entry = raw.trim()
            if (entry.any { it.code > 127 }) return null
            if (entry.startsWith(RELAY_PREFIX)) {
                return runCatching {
                    val encoded = entry.removePrefix(RELAY_PREFIX)
                    if (!encoded.matches(Regex("[A-Za-z0-9_-]+"))) return null
                    val bytes = Base64.getUrlDecoder().decode(encoded)
                    val data = JSONObject(String(bytes, Charsets.UTF_8))
                    val code = data.get("Code") as String
                    val expected = data.get("Pin") as String
                    val node = data.get("Node") as String
                    val root = Routes.relayRoot(data.get("Relay") as String) ?: return null
                    if (matchCode(code) != code || !expected.matches(Regex("[a-f0-9]{64}")) ||
                        !node.matches(Regex("[a-f0-9]{64}"))) return null
                    Invite(code, root, expected, Routes(relay = root))
                }.getOrNull()
            }
            if (qr && entry.startsWith("life-agent:pair:2:")) {
                return runCatching {
                    val bytes = Base64.getUrlDecoder().decode(entry.removePrefix("life-agent:pair:2:"))
                    val data = JSONObject(String(bytes, Charsets.UTF_8))
                    val rawCode = data.getString("Code")
                    if (rawCode.length > 24) return null
                    val typed = parse(rawCode) ?: return null
                    val expected = data.getString("Pin")
                    val routes = Routes.fromJson(data) ?: return null
                    if (!expected.matches(Regex("[a-f0-9]{64}")) ||
                        typed.origin !in listOf(routes.lan, routes.tailscale)) return null
                    typed.copy(pin = expected, routes = routes)
                }.getOrNull()
            }
            if (!qr) matchCode(entry)?.let { code ->
                val root = Routes.relayRoot(relay.trim()) ?: return null
                return Invite(code, root, "", Routes(relay = root))
            }
            var pin = ""
            if (qr) {
                if (!entry.startsWith(PREFIX)) return null
                entry = entry.removePrefix(PREFIX)
                pin = entry.substringAfter(':', "")
                if (!pin.matches(Regex("[a-f0-9]{64}"))) return null
                entry = entry.substringBefore(':')
            }
            val code = entry.replace(" ", "").replace("-", "").uppercase(Locale.ROOT)
                .replace('O','0').replace('I','1').replace('L','1')
            if (code.length != 12) return null
            var value = 0L
            for (c in code) {
                val digit = ALPHABET.indexOf(c)
                if (digit < 0) return null
                value = (value shl 5) or digit.toLong()
            }
            if (value and 0x3fffffffL >= 1_000_000_000L) return null
            val port = 32160 + ((value ushr 30) and 31)
            var offset = value ushr 35
            for ((start, size) in networks) {
                if (offset < size) {
                    val address = start + offset
                    val host = listOf(24,16,8,0).joinToString(".") { ((address ushr it) and 255).toString() }
                    return Invite(code, "https://$host:$port", pin)
                }
                offset -= size
            }
            return null
        }

        fun digest(value: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(value)
            .joinToString("") { "%02x".format(Locale.ROOT, it) }

        fun digits(pin: String, device: String, challenge: String): String {
            val source = "life-agent-phone-v1\n$pin\n$device\n$challenge"
            return (digest(source.toByteArray()).take(8).toLong(16) % 100000000).toString().padStart(8, '0')
        }
    }
}
