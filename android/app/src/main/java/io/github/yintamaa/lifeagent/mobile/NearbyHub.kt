package io.github.yintamaa.lifeagent.mobile

/** Public, untrusted locator. Choosing one never supplies an invitation. */
@ConsistentCopyVisibility
data class NearbyHub private constructor(val id: String, val origin: String, val path: Link) {
    val label get() = id.substring(5, 11).uppercase()
    fun accepts(invite: Invite) = invite.code.length == 12 && invite.origin == origin

    companion object {
        const val SERVICE = "_moki-hub._tcp."
        const val PORT = 32159
        private val name = Regex("moki-[0-9a-f]{24}")

        fun restore(id: String, origin: String): NearbyHub? {
            val path = Routes.direct(origin) ?: return null
            return if (name.matches(id)) NearbyHub(id, origin, path) else null
        }

        fun from(id: String, host: String, port: Int, path: Link): NearbyHub? {
            return restore(id, "https://$host:$port")?.takeIf { it.path == path }
        }

        fun tail(data: String, source: String): NearbyHub? {
            if (data.length != 41 || !data.startsWith("MOKI1 ") || data[35] != ' ') return null
            val port = data.substring(36).toIntOrNull() ?: return null
            return from(data.substring(6, 35), source, port, Link.TAILSCALE)
        }
    }
}
