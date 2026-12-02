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

    /** The hub answers {"stored": n, "skipped": m} accounting for every item sent. */
    internal fun isReceipt(body: String, sent: Int): Boolean = try {
        val o = JSONObject(body)
        val stored = o.get("stored")
        val skipped = o.get("skipped")
        stored is Int && skipped is Int && stored >= 0 && skipped >= 0 && stored + skipped == sent
    } catch (e: Exception) {
        false
    }

    /** A 4xx the hub itself produced ({"error": …}), as opposed to a proxy's page. */
    internal fun isHubError(body: String): Boolean = try {
        JSONObject(body).has("error")
    } catch (e: Exception) {
        false
    }

    private fun flush(context: Context) {
        val prefs = Prefs(context)
        if (!prefs.configured) return
        val box = Outbox.get(context)
        val gen = prefs.hubGeneration
        val client = HubClient.from(prefs)
        var batch = BATCH
        while (true) {
            if (prefs.hubGeneration != gen) return // hub changed: the new settings start their own flush
            val items = box.peek(batch)
            if (items.isEmpty()) {
                Status.lastUploadError = ""
                return
            }
            val arr = JSONArray()
            for ((_, j) in items) arr.put(JSONObject(j))
            val body = JSONObject().put("device", prefs.deviceName).put("items", arr).toString()
            val r = client.postJson("/api/device/ingest", body)
            if (prefs.hubGeneration != gen) return // never delete what the new hub's queue now holds
            when {
                r.ok && isReceipt(r.body, items.size) -> {
                    box.delete(items.map { it.first })
                    Status.lastUploadAt = System.currentTimeMillis()
                    Status.uploadedTotal += items.size
                    Status.lastUploadError = ""
                    batch = BATCH
                }
                r.ok -> {
                    // 200 but not the hub's answer (wrong address, a login page
                    // in front of the hub): keep everything.
                    Status.lastUploadError = "地址上的服务不是 life-agent hub（返回内容无法识别）"
                    return
                }
                (r.code == 413 || r.code == 400) && batch > 1 -> batch /= 2
                r.code == 413 || (r.code == 400 && isHubError(r.body)) -> {
                    // This single item is too large or malformed and would block
                    // the queue forever: set it aside and keep going.
                    Log.w(TAG, "dropping rejected item (${r.code}): ${r.body}")
                    Status.lastUploadError = "有 1 条记录被 hub 拒绝，已跳过（${HubClient.errorText(r)}）"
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
