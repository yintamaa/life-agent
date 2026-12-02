package io.github.yintamaa.lifeagent

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Drains the outbox to POST /api/device/ingest on one background thread.
 * kick() is cheap and coalesces: call it whenever something was queued or
 * the network came back.
 */
object Uploader {
    private const val TAG = "Uploader"
    private const val BATCH = 200
    private val exec = Executors.newSingleThreadExecutor { r -> Thread(r, "uploader") }
    private val pending = AtomicBoolean(false)

    fun kick(context: Context) {
        val app = context.applicationContext
        if (!pending.compareAndSet(false, true)) return
        exec.execute {
            pending.set(false)
            try {
                flush(app)
            } catch (e: Exception) {
                Status.lastUploadError = e.message ?: e.javaClass.simpleName
                Log.w(TAG, "flush", e)
            }
        }
    }

    private fun flush(context: Context) {
        val prefs = Prefs(context)
        if (!prefs.configured) return
        val box = Outbox.get(context)
        val client = HubClient.from(prefs)
        var batch = BATCH
        while (true) {
            val items = box.peek(batch)
            if (items.isEmpty()) {
                Status.lastUploadError = ""
                return
            }
            val arr = JSONArray()
            for ((_, j) in items) arr.put(JSONObject(j))
            val body = JSONObject().put("device", prefs.deviceName).put("items", arr).toString()
            val r = client.postJson("/api/device/ingest", body)
            when {
                r.ok -> {
                    box.delete(items.map { it.first })
                    Status.lastUploadAt = System.currentTimeMillis()
                    Status.uploadedTotal += items.size
                    Status.lastUploadError = ""
                }
                r.code == 413 && batch > 1 -> batch /= 2
                r.code == 400 -> {
                    // A malformed item would block the queue forever; drop this batch.
                    Log.w(TAG, "hub rejected batch: ${r.body}")
                    box.delete(items.map { it.first })
                }
                else -> {
                    // 401/403 (auth), 503 (device intake off), 5xx: keep and retry later.
                    Status.lastUploadError = HubClient.errorText(r)
                    return
                }
            }
        }
    }
}
