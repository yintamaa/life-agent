package io.github.yintamaa.lifeagent.mobile

import org.json.JSONObject
import java.net.URI
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

enum class Link(val title: String) {
    LAN("局域网"), TAILSCALE("Tailscale"), RELAY("公网中继")
}

/** All three entries refer to a single pinned Hub. Relay is a WebSocket
 * rendezvous address and must never receive an HTTP credential. */
data class Routes(val lan: String = "", val tailscale: String = "", val relay: String = "") {
    operator fun get(path: Link) = when (path) {
        Link.LAN -> lan
        Link.TAILSCALE -> tailscale
        Link.RELAY -> relay
    }

    fun json(): JSONObject = JSONObject().put("LAN", lan).put("Tailscale", tailscale).put("Relay", relay)
    fun valid() = (lan.isEmpty() || direct(lan) == Link.LAN) &&
        (tailscale.isEmpty() || direct(tailscale) == Link.TAILSCALE) &&
        (relay.isEmpty() || relayRoot(relay) != null)

    companion object {
        fun direct(url: String): Link? {
            val v = runCatching { URI(url) }.getOrNull() ?: return null
            if (v.port !in 32160..32191 || url != "https://${v.host}:${v.port}") return null
            val ip = v.host?.split('.')?.map { it.toIntOrNull() ?: return null } ?: return null
            if (ip.size != 4 || ip.any { it !in 0..255 } || ip.joinToString(".") != v.host) return null
            return when {
                ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 172 && ip[1] in 16..31) -> Link.LAN
                ip[0] == 100 && ip[1] in 64..127 -> Link.TAILSCALE
                else -> null
            }
        }

        fun relayRoot(raw: String): String? {
            if (raw.length !in 1..512 || raw.removeSuffix("/").endsWith(":")) return null
            val v = runCatching { URI(raw) }.getOrNull() ?: return null
            if (v.scheme != "https" || v.host.isNullOrEmpty() || v.rawUserInfo != null ||
                v.rawQuery != null || v.rawFragment != null || v.rawPath !in listOf("", "/") ||
                (v.port != -1 && v.port !in 1..65535)) return null
            return raw.removeSuffix("/")
        }

        fun fromJson(o: JSONObject): Routes? {
            if (!o.has("LAN") || !o.has("Tailscale") || !o.has("Relay")) return null
            val r = Routes(o.optString("LAN"), o.optString("Tailscale"), o.optString("Relay"))
            return r.takeIf { it.valid() && it != Routes() }
        }

        fun single(origin: String) = when (direct(origin)) {
            Link.LAN -> Routes(lan = origin)
            Link.TAILSCALE -> Routes(tailscale = origin)
            else -> Routes()
        }
    }
}

enum class Reach(val label: String) {
    MISSING("未配置"), CHECKING("检测中"), ONLINE("可用"), OFFLINE("不可达"),
    IDENTITY("身份不符"), REVOKED("授权失效")
}

data class PathCheck(val path: Link, val state: Reach, val ms: Long = 0, val learned: Routes? = null)
data class LinkReport(val checks: List<PathCheck>, val at: Long = 0) {
    val revoked get() = checks.any { it.state == Reach.REVOKED }
    val active get() = if (revoked) null else Link.entries.firstOrNull { path ->
        checks.any { it.path == path && it.state == Reach.ONLINE }
    }

    // Revocation applies to the paired identity, including any other route
    // whose probe happened to finish before the 401.
    fun authorizationLost() = copy(checks = checks.map {
        if (it.state == Reach.MISSING) it else PathCheck(it.path, Reach.REVOKED)
    })

    fun describe(): String = checks.joinToString("\n") {
        it.path.title + "   " + (if (it.path == active) "使用中" else it.state.label) +
            (if (it.ms > 0) " · ${it.ms} ms" else "")
    }

    companion object {
        fun waiting(r: Routes) = LinkReport(Link.entries.map { PathCheck(it,
            if (r[it].isEmpty()) Reach.MISSING else Reach.CHECKING) })

        // All network work is independent and bounded. Only the selected
        // route is used for a command, an approval or an enrollment POST.
        fun probe(r: Routes, check: (Link, String) -> PathCheck): LinkReport {
            val pool = Executors.newFixedThreadPool(3) { job -> Thread(job, "hub-probe").apply { isDaemon = true } }
            try {
                val paths = Link.entries
                val checks = pool.invokeAll(paths.map { path ->
                    Callable {
                        if (r[path].isEmpty()) PathCheck(path, Reach.MISSING)
                        else check(path, r[path])
                    }
                }, 7, TimeUnit.SECONDS)
                val result = LinkReport(checks.mapIndexed { i, f ->
                    runCatching { f.get() }.getOrDefault(PathCheck(paths[i], Reach.OFFLINE))
                }, System.currentTimeMillis())
                return if (result.revoked) result.authorizationLost() else result
            } finally { pool.shutdownNow() }
        }
    }
}
