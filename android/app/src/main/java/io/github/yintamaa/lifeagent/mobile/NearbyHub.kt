package io.github.yintamaa.lifeagent.mobile

/** Public, untrusted locator. Only an explicit choice starts enrollment. */
@ConsistentCopyVisibility
data class NearbyHub private constructor(val invite: Invite, val path: Link) {
    val label get() = invite.code.substring(5, 11).uppercase()
    companion object {
        const val SERVICE = "_moki-hub._tcp."
        const val PORT = 32159
        private val name = Regex("moki-[0-9a-f]{24}")

        fun from(id: String, host: String, port: Int, path: Link): NearbyHub? {
            if (!name.matches(id) || path == Link.RELAY) return null
            val origin = "https://$host:$port"
            if (Routes.direct(origin) != path) return null
            return NearbyHub(Invite(id, origin, ""), path)
        }

        fun tail(data: String, source: String): NearbyHub? {
            if (data.length != 41 || !data.startsWith("MOKI1 ") || data[35] != ' ') return null
            val port = data.substring(36).toIntOrNull() ?: return null
            return from(data.substring(6, 35), source, port, Link.TAILSCALE)
        }
    }
}
