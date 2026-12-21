package io.github.yintamaa.lifeagent.mobile

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.Closeable
import java.net.InetAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Fixed-destination byte pipe for the platform's native HTTPS client.
 * Only encrypted TLS records pass through this loopback socket. There is
 * no proxy protocol, token, cookie jar or choice of destination per socket. */
class RelayBridge(address: String, route: String) : Closeable {
    private val pipes = ConcurrentHashMap.newKeySet<Pipe>()
    private val listener: ServerSocket
    val origin: String

    init {
        val root = requireNotNull(Routes.relayRoot(address))
        require(route.matches(Regex("[0-9a-f]{64}")))
        listener = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        origin = "https://127.0.0.1:${listener.localPort}"
        val join = Request.Builder().url(root + "/link/join").header("X-Pair-Route", route).build()
        Thread({
            while (!listener.isClosed) {
                val tcp = runCatching { listener.accept() }.getOrNull() ?: break
                if (pipes.size >= 12) { tcp.close(); continue }
                val pipe = Pipe(tcp)
                pipes.add(pipe)
                if (listener.isClosed) pipe.stop() else pipe.start(join)
            }
        }, "hub-relay").apply { isDaemon = true; start() }
    }

    private inner class Pipe(val tcp: Socket) : WebSocketListener() {
        private val ended = AtomicBoolean()
        @Volatile private var socket: WebSocket? = null
        fun start(join: Request) {
            val ws = sockets.newWebSocket(join, this)
            socket = ws
            if (ended.get()) ws.cancel()
        }
        fun stop() {
            if (!ended.compareAndSet(false, true)) return
            pipes.remove(this)
            runCatching { tcp.close() }
            socket?.cancel()
        }
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (ended.get()) { webSocket.cancel(); return }
            Thread({
                try {
                    val buf = ByteArray(32768)
                    val input = tcp.getInputStream()
                    while (!ended.get()) {
                        val n = input.read(buf)
                        if (n < 0) break
                        while (!ended.get() && webSocket.queueSize() > 512 * 1024) Thread.sleep(10)
                        if (!webSocket.send(buf.toByteString(0, n))) break
                    }
                } catch (_: Exception) { /* transport failure is reported by the pinned client */ }
                finally { stop() }
            }, "hub-tls").apply { isDaemon = true; start() }
        }
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (bytes.size > 65536 || runCatching { bytes.write(tcp.getOutputStream()) }.isFailure) stop()
        }
        override fun onMessage(webSocket: WebSocket, text: String) = stop()
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = stop()
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = stop()
    }

    override fun close() {
        runCatching { listener.close() }
        for (pipe in pipes) pipe.stop()
    }

    companion object {
        private val sockets by lazy {
            OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
                .connectTimeout(5, TimeUnit.SECONDS).readTimeout(8, TimeUnit.SECONDS)
                .pingInterval(25, TimeUnit.SECONDS).build()
        }
    }
}
