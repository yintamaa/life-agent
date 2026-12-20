package io.github.yintamaa.lifeagent.mobile

import java.net.URI

/** QR carries a routable origin only. Authorization stays with the Hub. */
object Mobile {
    private const val PREFIX = "life-agent:connect:"
    fun origin(qr: String): String? {
        if (!qr.startsWith(PREFIX)) return null
        val raw = qr.removePrefix(PREFIX)
        val uri = runCatching { URI(raw) }.getOrNull() ?: return null
        val host = uri.host ?: return null
        if (uri.scheme != "https" || uri.rawAuthority != host + (if (uri.port < 0) "" else ":${uri.port}") ||
            uri.port == 0 || uri.port > 65535 || host == "localhost" || host.startsWith("127.") ||
            uri.rawQuery != null || uri.rawFragment != null || uri.rawPath != "") return null
        return raw
    }

    fun newer(tag: String, current: String): String? {
        fun parts(v: String) = v.split('.').map { it.toIntOrNull() ?: -1 }
        if (!tag.matches(Regex("android-v[0-9]+[.][0-9]+[.][0-9]+"))) return null
        val version = tag.removePrefix("android-v")
        val a = parts(version)
        val b = parts(current)
        if (b.size != 3 || (a+b).any { it < 0 }) return null
        for (i in a.indices) if (a[i] != b[i]) return if (a[i] > b[i]) version else null
        return null
    }
}
