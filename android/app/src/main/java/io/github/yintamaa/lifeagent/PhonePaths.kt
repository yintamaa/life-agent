package io.github.yintamaa.lifeagent

import android.content.SharedPreferences
import io.github.yintamaa.lifeagent.mobile.*
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/** A single route table per paired identity. No speculative workbench
 * requests: only the small authenticated discovery GET runs in parallel. */
internal class PhonePaths(
    private val hub: Hub, initial: Routes = hub.routes, private val save: (Routes) -> Unit = {}
) : Closeable {
    private val trust = HubTrust(hub.pin)
    private val probeGate = Any()
    @Volatile private var closed = false
    private var gateway: RelayBridge? = null
    private var gatewayAddress = ""
    @Volatile var routes = initial
        private set
    @Volatile private var latest = LinkReport.waiting(routes)
    // Temporary, per paired client. Changing the order must never wait on a
    // probe or allow an in-flight probe to undo the user's choice.
    @Volatile var preferTailscale = false
    val report get() = latest.copy(preferTailscale = preferTailscale)

    @Synchronized private fun origin(path: Link, address: String): String {
        if (closed || address.isEmpty()) throw IOException("连接已更换")
        if (path != Link.RELAY) return address
        if (gateway == null || gatewayAddress != address) {
            gateway?.close()
            gateway = RelayBridge(address, hub.pin)
            gatewayAddress = address
        }
        return gateway!!.origin
    }

    private fun probe(path: Link, address: String): PathCheck {
        val start = System.nanoTime()
        fun ok(found: Routes? = null) = PathCheck(path, Reach.ONLINE,
            ((System.nanoTime() - start) / 1_000_000L).coerceAtLeast(1), found)
        try {
            val base = origin(path, address)
            for (endpoint in listOf("/link/routes", "/api/device/info")) {
                val c = trust.open(URL(base + endpoint))
                try {
                    c.connectTimeout = 3500
                    c.readTimeout = 4500
                    c.useCaches = false
                    c.setRequestProperty("Authorization", "Bearer ${hub.token}")
                    c.setRequestProperty("User-Agent", HubClient.userAgent)
                    when (c.responseCode) {
                        401 -> return PathCheck(path, Reach.REVOKED)
                        200 -> {
                            if (c.contentType?.startsWith("application/json") != true) continue
                            val data = c.inputStream.bufferedReader().use { it.readText() }
                            val value = JSONObject(data)
                            if (endpoint == "/link/routes") {
                                val next = Routes.fromJson(value)
                                if (next != null) return ok(next)
                            } else if (value.optString("user") == "android") return ok()
                        }
                        404 -> continue // an older Hub does not expose the route table
                        else -> break
                    }
                } finally { c.disconnect() }
            }
        } catch (error: Exception) {
            if (ConnectionIssue.identityFailure(error)) return PathCheck(path, Reach.IDENTITY)
            // Retain the previous set for offline recovery.
        }
        return PathCheck(path, Reach.OFFLINE)
    }

    fun refresh(force: Boolean = true): LinkReport = synchronized(probeGate) {
        if (closed || report.revoked) return@synchronized report
        val age = System.currentTimeMillis() - report.at
        if (!force && age in 0..(if (report.active == null) 1500L else 25_000L)) return@synchronized report
        var next = LinkReport.probe(routes, ::probe)
        val selected = next.copy(preferTailscale = preferTailscale).active
        val learned = next.checks.firstOrNull { it.path == selected }?.learned
        if (!closed && !next.revoked && learned != null && learned != routes) {
            if (learned.relay != routes.relay) synchronized(this) {
                gateway?.close()
                gateway = null
            }
            routes = learned
            save(learned)
            next = LinkReport.probe(learned, ::probe)
        }
        if (!closed) latest = next
        report
    }

    fun open(path: String): HttpsURLConnection {
        if (Status.rejected == hub) throw Revoked()
        val previous = report
        val current = if (previous.active == null || System.currentTimeMillis() - previous.at > 25_000)
            refresh(force = false) else previous
        if (current.revoked) throw Revoked()
        val route = current.requireActive()
        return trust.open(URL(origin(route, routes[route]) + path))
    }

    @Synchronized override fun close() {
        closed = true
        gateway?.close()
        gateway = null
    }
    class Revoked : IOException("授权已失效")
}

/** Routing updates never modify the original Hub snapshot or its queue
 * generation. Re-pairing is the only operation that replaces a credential. */
internal object Connections {
    @Volatile var preferences: SharedPreferences? = null
    @Volatile private var current: Pair<Hub, PhonePaths>? = null
    val eventStreams = java.util.concurrent.ConcurrentHashMap<java.net.HttpURLConnection, Hub>()
    fun restartEvents(hub: Hub) {
        eventStreams.forEach { (connection, owner) ->
            if (hub == owner) runCatching { connection.disconnect() }
        }
    }

    @Synchronized fun forHub(hub: Hub): PhonePaths {
        current?.let { if (it.first == hub) return it.second }
        val sp = preferences
        fun matches() = sp == null || runCatching {
            val saved = JSONObject(sp.getString("hub", "").orEmpty())
            saved.optString("token") == hub.token && saved.optString("pin") == hub.pin
        }.getOrDefault(false)
        if (!matches()) throw IOException("工作台已更换")
        val cached = runCatching {
            val cache = JSONObject(sp?.getString("paths", "").orEmpty())
            if (cache.optString("pin") == hub.pin) Routes.fromJson(cache) else null
        }.getOrNull()
        val paths = PhonePaths(hub, cached ?: hub.routes) { updated ->
            if (matches()) sp?.edit()?.putString("paths", updated.json().put("pin", hub.pin).toString())?.apply()
        }
        current?.second?.close()
        current = Pair(hub, paths)
        return paths
    }

    fun report(hub: Hub): LinkReport {
        val report = current?.takeIf { it.first == hub }?.second?.report ?: LinkReport.waiting(hub.routes)
        return if (Status.rejected == hub) report.authorizationLost() else report
    }

    // A switch in a stale Settings screen must never recreate an old client.
    fun preferTailscale(hub: Hub, enabled: Boolean): Boolean {
        val paths = current?.takeIf { it.first == hub }?.second ?: return false
        if (Status.rejected == hub || paths.report.revoked || paths.preferTailscale == enabled) return false
        paths.preferTailscale = enabled
        return true
    }

    @Synchronized fun reset() {
        current?.second?.close()
        current = null
    }
}
