package io.github.yintamaa.lifeagent

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.provider.Telephony
import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection

/**
 * Foreground service that keeps the phone attached to the hub:
 *  - holds the notification stream (GET /api/device/stream), so approvals and
 *    task results arrive without FCM;
 *  - watches the SMS provider and drains the outbox when the network returns;
 *  - re-scans every 15 minutes as a safety net for missed callbacks.
 */
class HubService : Service() {
    private lateinit var prefs: Prefs
    private lateinit var worker: HandlerThread
    private lateinit var handler: Handler
    @Volatile private var running = false
    private val reconnect = java.util.concurrent.Semaphore(0)
    @Volatile private var conn: HttpURLConnection? = null
    private var stream: Thread? = null
    private var smsObserver: ContentObserver? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null

    private val heartbeats = java.util.concurrent.Executors.newSingleThreadScheduledExecutor()
    private val inFlight = java.util.concurrent.atomic.AtomicBoolean()
    private fun checkPaths() {
        if (!running || !inFlight.compareAndSet(false, true)) return
        try {
            heartbeats.execute {
                try {
                    val hub = prefs.hub
                    if (!running || hub.pin.isEmpty()) return@execute
                    val paths = Connections.forHub(hub)
                    val before = paths.report.active
                    val next = paths.refresh()
                    if (!running || prefs.hub != hub) return@execute
                    if (next.revoked) Status.rejected = hub
                    if (before != next.active) {
                        Connections.restartEvents(hub)
                        reconnectNow()
                    }
                    if (next.active != null && before == null) Uploader.kick(this)
                } catch (_: Exception) {
                    // Network transitions and service shutdown are retried by the next heartbeat.
                } finally { inFlight.set(false) }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) { inFlight.set(false) }
    }

    private val periodic = object : Runnable {
        override fun run() {
            SmsScanner.scan(this@HubService)
            Uploader.kick(this@HubService)
            handler.postDelayed(this, 15 * 60_000L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        Notifier.ensureChannels(this)
        val n = Notifier.status(this, "正在连接工作台…")
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notifier.STATUS_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(Notifier.STATUS_ID, n)
        }
        worker = HandlerThread("hub-worker").apply { start() }
        handler = Handler(worker.looper)
        running = true

        smsObserver = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) {
                // Coalesce bursts (one SMS fires several changes).
                handler.removeCallbacks(scanSms)
                handler.postDelayed(scanSms, 1500)
            }
        }
        ensureSmsObserver()

        val cm = getSystemService(ConnectivityManager::class.java)
        netCallback = object : ConnectivityManager.NetworkCallback() {
            private var current: Network? = null
            override fun onAvailable(network: Network) {
                val switched = current != null && current != network
                current = network
                Uploader.kick(this@HubService)
                // A socket on the old network may hang until the read timeout;
                // drop it so the stream reconnects on the new one right away.
                if (switched) {
                    checkPaths()
                    reconnectNow()
                }
            }
            override fun onLost(network: Network) {
                if (network == current) checkPaths()
            }
        }
        cm.registerDefaultNetworkCallback(netCallback!!)

        heartbeats.scheduleWithFixedDelay(::checkPaths, 0, 20, java.util.concurrent.TimeUnit.SECONDS)
        handler.post(periodic)
        stream = Thread(::streamLoop, "hub-stream").apply { start() }
    }

    private val scanSms = Runnable { SmsScanner.scan(this) }
    private var observing = false

    /** Registering fails until READ_SMS is granted; retried on every scan request. */
    private fun ensureSmsObserver() {
        if (observing) return
        try {
            contentResolver.registerContentObserver(Telephony.Sms.CONTENT_URI, true, smsObserver!!)
            observing = true
        } catch (e: SecurityException) {
            Log.w(TAG, "SMS observer: no permission yet")
        }
    }

    private fun reconnectNow() {
        reconnect.release()
        val current = conn
        if (current != null) handler.post { current.disconnect() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_SCAN -> {
                ensureSmsObserver()
                handler.postDelayed(scanSms, 2000)
            }
            ACTION_RECONNECT -> {
                val hub = prefs.hub
                handler.post { Connections.restartEvents(hub) }
                checkPaths()
                reconnectNow()
            }
            ACTION_CHECK -> checkPaths()
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        running = false
        heartbeats.shutdownNow()
        conn?.disconnect()
        stream?.interrupt()
        smsObserver?.let { contentResolver.unregisterContentObserver(it) }
        netCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        handler.removeCallbacksAndMessages(null)
        worker.quitSafely()
        Status.stream = null
        super.onDestroy()
    }

    private fun streamLoop() {
        var backoff = 1_000L
        while (running) {
            val started = System.currentTimeMillis()
            try {
                if (!prefs.configured) {
                    Notifier.updateStatus(this, "请先与电脑配对")
                    Thread.sleep(30_000)
                    continue
                }
                readStream()
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                Log.w(TAG, "Notification stream interrupted: " + e.javaClass.simpleName)
            }
            if (running) Status.stream = null
            if (!running) return
            Notifier.updateStatus(this, when (prefs.hub) {
                Status.rejected -> "授权已失效，请重新配对"
                Status.remindersUnavailable -> "工作台暂未提供提醒"
                else -> "正在重连，请确认电脑和手机能互访"
            })
            if (System.currentTimeMillis() - started > 60_000) backoff = 1_000L
            try {
                if (reconnect.tryAcquire(backoff, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                    reconnect.drainPermits()
                    backoff = 1_000L
                    continue
                }
            } catch (e: InterruptedException) {
                return
            }
            backoff = (backoff * 2).coerceAtMost(60_000L)
        }
    }

    private fun readStream() {
        val hub = prefs.hub
        val c = HubClient.from(hub).open("/api/device/stream")
        c.readTimeout = 70_000 // the hub pings every 25 s
        c.setRequestProperty("Accept", "text/event-stream")
        val last = prefs.streamLastId(hub.gen)
        if (last.isNotEmpty()) c.setRequestProperty("Last-Event-ID", last)
        conn = c
        try {
            if (prefs.hub != hub) return
            val code = c.responseCode
            if (code == 401) Status.rejected = hub
            if (code == 503) Status.remindersUnavailable = hub
            if (code != 200) throw IllegalStateException("HTTP $code")
            // A proxy's login page can answer 200 too: insist on the event stream.
            if (c.contentType?.startsWith("text/event-stream") != true) {
                throw IllegalStateException("地址上的服务不是小刺 Hub（${c.contentType ?: "无内容类型"}）")
            }
            val parser = SseParser { id, event, data ->
                // A connection to a hub that has since been replaced must not show
                // its notifications or move the new hub's resume point.
                if (prefs.hub != hub || !running) throw IllegalStateException("连接已更换")
                if (event == "hello") {
                    val target = runCatching { org.json.JSONObject(data).optString("test_target") }.getOrDefault("")
                    Status.stream = Status.Stream(hub, target)
                    Status.rejected = null
                    Status.remindersUnavailable = null
                    Notifier.updateStatus(this, "已连接工作台")
                    Uploader.kick(this) // the hub is reachable: drain anything queued offline
                }
                if (event == "notify") {
                    try {
                        Notifier.show(this, data, hub.gen)
                    } catch (e: Exception) {
                        Log.w(TAG, "Cannot show notification: " + e.javaClass.simpleName)
                    }
                }
                if (id.isNotEmpty()) prefs.setStreamLastId(hub.gen, id)
            }
            BufferedReader(InputStreamReader(c.inputStream, Charsets.UTF_8)).use { r ->
                while (running) {
                    val line = r.readLine() ?: break
                    parser.line(line)
                }
            }
        } finally {
            conn = null
            c.disconnect()
        }
    }

    companion object {
        private const val TAG = "HubService"
        const val ACTION_CHECK = "io.github.yintamaa.lifeagent.CHECK"
        const val ACTION_SCAN = "io.github.yintamaa.lifeagent.SCAN"
        const val ACTION_RECONNECT = "io.github.yintamaa.lifeagent.RECONNECT"

        /** Starts (or pokes) the service. Safe to call from anywhere. */
        fun start(context: Context, action: String? = null) {
            if (!Prefs(context).configured) return
            val i = Intent(context, HubService::class.java).setAction(action)
            try {
                context.startForegroundService(i)
            } catch (e: Exception) {
                // Android 12+ refuses foreground starts from the background
                // unless the app is exempt (e.g. battery optimization off).
                Log.w(TAG, "cannot start service now", e)
            }
        }
    }
}
