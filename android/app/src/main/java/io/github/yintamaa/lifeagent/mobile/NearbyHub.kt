package io.github.yintamaa.lifeagent.mobile

/** Public locator. Only a directed hint can select pinned Tailscale enrollment.
 * The Hub still checks the socket owner and requires a local confirmation. */
@ConsistentCopyVisibility
data class NearbyHub private constructor(
    val id: String, val origin: String, val path: Link, val display: String = "", val pin: String = ""
) {
    val label get() = id.substring(5, 11).uppercase()
    val noteKey get() = pin.ifEmpty { id }
    val title get() = display.ifEmpty { "电脑 " + origin.removePrefix("https://") }
    fun accepts(invite: Invite) = invite.code.length == 12 && invite.origin == origin
    fun personalInvite(): Invite? = if (path == Link.TAILSCALE && pin.isNotEmpty())
        Invite(id, origin, pin, personal = true) else null

    companion object {
        const val SERVICE = "_moki-hub._tcp."
        const val PORT = 32159
        private val name = Regex("moki-[0-9a-f]{24}")
        private val key = Regex("[a-f0-9]{64}")
        private val invalidText = Regex("[\\p{C}\\p{Zl}\\p{Zp}\\uFFFD]")

        fun clean(value: String) = value.trim().takeIf {
            it.codePointCount(0, it.length) <= 48 && !invalidText.containsMatchIn(it)
        }.orEmpty()

        fun restore(id: String, origin: String, display: String = "", pin: String = ""): NearbyHub? {
            val path = Routes.direct(origin) ?: return null
            if (!name.matches(id) || (pin.isNotEmpty() && (path != Link.TAILSCALE || !key.matches(pin)))) return null
            return NearbyHub(id, origin, path, clean(display), pin)
        }

        fun from(id: String, host: String, port: Int, path: Link, display: String = ""): NearbyHub? {
            return restore(id, "https://$host:$port", display)?.takeIf { it.path == path }
        }

        fun tail(data: String, source: String): NearbyHub? {
            if (data.toByteArray().size > 300) return null
            val fields = data.split(" ", limit = 5)
            val personal = fields.size == 5 && fields[0] == "MOKI2"
            if (!personal && (fields.size != 3 || fields[0] != "MOKI1")) return null
            if (fields[2].length != 5) return null
            val port = fields[2].toIntOrNull() ?: return null
            val row = from(fields[1], source, port, Link.TAILSCALE) ?: return null
            if (!personal) return row
            if (!key.matches(fields[3]) || fields[4].isEmpty() || clean(fields[4]) != fields[4]) return null
            return row.copy(pin = fields[3], display = fields[4])
        }
    }
}
