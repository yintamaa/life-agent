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
            if (raw.length !in 1..512 || raw.removeSuffix("/").endsWith(":") ||
                raw.any { it.code !in 33..126 || it == '%' || it == '\\' }) return null
            val v = runCatching { URI(raw) }.getOrNull() ?: return null
            if (v.scheme != "https" || v.host.isNullOrEmpty() || v.rawUserInfo != null ||
                v.rawQuery != null || v.rawFragment != null || v.rawPath !in listOf("", "/") ||
                (v.port != -1 && v.port !in 1..65535)) return null
            val host = v.host.removeSuffix(".")
            if (host.length > 253 || (':' !in host && host.split('.').any {
                it.length !in 1..63 || it.startsWith("-") || it.endsWith("-") ||
                    it.any { c -> !c.isLetterOrDigit() && c != '-' }
            })) return null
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
data class LinkReport(val checks: List<PathCheck>, val at: Long = 0, val preferTailscale: Boolean = false) {
    val revoked get() = checks.any { it.state == Reach.REVOKED }
    val hasTailscale get() = checks.any { it.path == Link.TAILSCALE && it.state != Reach.MISSING }
    private fun online(path: Link) = checks.any { it.path == path && it.state == Reach.ONLINE }
    val active get() = when {
        revoked -> null
        preferTailscale && online(Link.TAILSCALE) -> Link.TAILSCALE
        else -> Link.entries.firstOrNull(::online)
    }

    // Keep certificate errors distinct from a transient outage even when
    // the error came from one of the parallel connection probes.
    fun requireActive(): Link = active ?: if (checks.any { it.state == Reach.IDENTITY }) {
        throw javax.net.ssl.SSLPeerUnverifiedException("无法核实工作台身份")
    } else throw java.io.IOException("所有路径均不可达")

    // Revocation applies to the paired identity, including any other route
    // whose probe happened to finish before the 401.
    fun authorizationLost() = copy(checks = checks.map {
        if (it.state == Reach.MISSING) it else PathCheck(it.path, Reach.REVOKED)
    })

    fun guidance(): String = when {
        revoked -> "授权已失效，请重新配对。"
        checks.any { it.state == Reach.IDENTITY } -> "有线路的电脑身份不符，已停止使用该线路。请在原电脑核对后再配对。"
        checks.any { it.state == Reach.CHECKING } -> "正在检测手机到电脑的连接。"
        active == null && hasTailscale ->
            "请确认电脑工作台已开启，两端已连接同一 Tailscale 网络，再点「立即检测」。也可以回到同一 Wi-Fi 重试。"
        active == null && checks.none { it.path == Link.LAN && it.state != Reach.MISSING } ->
            "请在电脑「设备配对」检查已启用的线路。恢复后点「立即检测」，或用新邀请重新配对。"
        active == null -> "还没有 Tailscale 地址。请在电脑「设备配对」启用两种直连，回到同一 Wi-Fi 后点「立即检测」，或用新邀请重新配对。"
        preferTailscale && active == Link.TAILSCALE ->
            "已通过 Tailscale 连到工作台。关闭优先选项可恢复局域网优先。"
        preferTailscale && hasTailscale ->
            "Tailscale 暂时连不上，已改用${active?.title}。请检查两端的 Tailscale 后点「立即检测」。"
        active == Link.RELAY && checks.none { it.path != Link.RELAY && it.state != Reach.MISSING } ->
            "正在使用公网中继。要在家里优先直连，请在电脑「设备配对」启用直连，再点「立即检测」。"
        active == Link.RELAY -> "正在使用公网中继。直连恢复后会优先尝试直连。"
        checks.any { it.path == Link.RELAY && it.state == Reach.ONLINE } -> "公网中继可用。直连中断时会自动尝试中继。"
        active == Link.TAILSCALE -> "跨网使用时请保持两端的 Tailscale 在线。"
        checks.any { it.path == Link.TAILSCALE && it.state == Reach.ONLINE } ->
            "局域网优先，Tailscale 已就绪。可切到手机流量后点「立即检测」。"
        checks.any { it.path == Link.TAILSCALE && it.state == Reach.OFFLINE } ->
            "Tailscale 暂时连不上。确认两端已连接同一 Tailscale 网络，电脑允许接入后点「立即检测」。"
        else -> "若要用 Tailscale，请在电脑「设备配对」启用两种直连。先在当前 Wi-Fi 点「立即检测」，再切到手机流量复查。"
    }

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
                        else try { check(path, r[path]) } catch (error: Exception) {
                            PathCheck(path, if (ConnectionIssue.identityFailure(error)) Reach.IDENTITY else Reach.OFFLINE)
                        }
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
