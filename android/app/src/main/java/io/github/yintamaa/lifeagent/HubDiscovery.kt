package io.github.yintamaa.lifeagent

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import io.github.yintamaa.lifeagent.mobile.*
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetSocketAddress

/** One foreground welcome screen. NSD owns multicast. Only listen for
 * unicast hints on a VPN address, never on the public or Wi-Fi interface. */
internal class HubDiscovery(context: Context, val changed: (List<NearbyHub>, String) -> Unit) :
    NsdManager.DiscoveryListener, AutoCloseable {
    private val ui = Handler(Looper.getMainLooper())
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val networks = context.getSystemService(ConnectivityManager::class.java)
    private val services = mutableMapOf<String, NsdServiceInfo>()
    private val waiting = ArrayDeque<NsdServiceInfo>()
    private val found = mutableMapOf<NearbyHub, Long>()
    private var resolving = false
    @Volatile private var closed = false
    @Volatile private var socket: DatagramSocket? = null
    private var hint = "正在查找可加入的 Hub…"

    fun start() {
        runCatching { nsd.discoverServices(NearbyHub.SERVICE, NsdManager.PROTOCOL_DNS_SD, this) }
            .onFailure { onStartDiscoveryFailed("", 0) }
        Thread { runCatching { tail() } }.start()
        ui.postDelayed({
            if (!closed && hint.startsWith("正在")) {
                hint = "暂未发现可加入的 Hub"
                render()
            }
        }, 5000)
        render()
    }

    private fun render() {
        if (!closed) changed(found.keys.sortedWith(compareBy({ it.label }, { it.path })), hint)
    }

    @Suppress("DEPRECATION")
    private fun tail() {
        val addr = networks.allNetworks.firstNotNullOfOrNull { net ->
            if (networks.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) != true) null
            else networks.getLinkProperties(net)?.linkAddresses?.map { it.address }?.firstOrNull {
                it is Inet4Address && Routes.direct("https://${it.hostAddress}:32160") == Link.TAILSCALE
            }
        } ?: return
        DatagramSocket(InetSocketAddress(addr, NearbyHub.PORT)).use { udp ->
            socket = udp
            val data = ByteArray(301)
            while (!closed) {
                val packet = DatagramPacket(data, data.size)
                udp.receive(packet)
                if (packet.length > 300) continue
                val row = NearbyHub.tail(String(data, 0, packet.length, Charsets.UTF_8),
                    packet.address.hostAddress ?: continue) ?: continue
                ui.post {
                    if (closed) return@post
                    val previous = found.keys.find { it.id == row.id && it.origin == row.origin }
                    if (previous == null && found.size >= 32) return@post
                    val now = SystemClock.elapsedRealtime()
                    if (previous != null && previous != row) {
                        // MOKI1 cannot erase a current pin or renew its expiry.
                        if (previous.pin.isNotEmpty() && row.pin.isEmpty() && now - found.getValue(previous) < 10_000) return@post
                        found.remove(previous)
                    }
                    val first = found.put(row, now) == null
                    if (first) { render(); expire(row) }
                }
            }
        }
    }

    private fun expire(row: NearbyHub) {
        val at = found[row] ?: return
        val left = at + 10_000 - SystemClock.elapsedRealtime()
        if (left <= 0) { found.remove(row); render() }
        else ui.postDelayed({ if (!closed) expire(row) }, left)
    }

    override fun onDiscoveryStarted(type: String) = Unit
    override fun onDiscoveryStopped(type: String) = Unit
    override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
    override fun onStartDiscoveryFailed(type: String, code: Int) {
        ui.post { hint = "无法查找局域网设备，请检查本地网络权限后刷新，或直接输码。"; render() }
    }

    override fun onServiceFound(info: NsdServiceInfo) {
        ui.post {
            if (closed || services.size >= 32 || !info.serviceName.matches(Regex("moki-[0-9a-f]{24}")) ||
                services.containsKey(info.serviceName)) return@post
            services[info.serviceName] = info
            waiting.addLast(info)
            next()
        }
    }

    override fun onServiceLost(info: NsdServiceInfo) {
        ui.post {
            if (closed) return@post
            services.remove(info.serviceName)?.let { waiting.remove(it) }
            if (found.keys.removeAll { it.path == Link.LAN && it.id == info.serviceName }) render()
        }
    }

    // Older Android versions permit only one pending resolution per manager.
    @Suppress("DEPRECATION")
    private fun next() {
        if (closed || resolving) return
        val item = waiting.removeFirstOrNull() ?: return
        resolving = true
        val callback = object : NsdManager.ResolveListener {
            override fun onResolveFailed(info: NsdServiceInfo, error: Int) = finish(null)
            override fun onServiceResolved(info: NsdServiceInfo) = finish(info)
            private fun finish(info: NsdServiceInfo?) {
                ui.post {
                    if (closed) return@post
                    resolving = false
                    if (services[item.serviceName] === item && info != null && found.size < 32) {
                        val host = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses.firstOrNull { it is Inet4Address }
                            else info.host
                        host?.hostAddress?.let { address ->
                            val name = info.attributes["name"]?.toString(Charsets.UTF_8).orEmpty()
                            NearbyHub.from(item.serviceName, address, info.port, Link.LAN, name)?.let {
                                found[it] = SystemClock.elapsedRealtime()
                                render()
                            }
                        }
                    }
                    next()
                }
            }
        }
        runCatching { nsd.resolveService(item, callback) }.onFailure { callback.onResolveFailed(item, 0) }
    }

    override fun close() {
        closed = true
        socket?.close()
        ui.removeCallbacksAndMessages(null)
        runCatching { nsd.stopServiceDiscovery(this) }
    }
}
