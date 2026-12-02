package io.github.yintamaa.lifeagent

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject

/** Allow / deny buttons on an approval notification. */
class ActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val approvalId = intent.getStringExtra(EXTRA_APPROVAL) ?: return
        val allow = intent.getBooleanExtra(EXTRA_ALLOW, false)
        val notifId = intent.getIntExtra(EXTRA_NOTIF, 0)
        val gen = intent.getIntExtra(EXTRA_GEN, -1)
        val pending = goAsync()
        Thread {
            try {
                val app = context.applicationContext
                val hub = Prefs(app).hub
                if (hub.gen != gen) {
                    // Posted by a hub that has since been replaced: never send its
                    // approval id to the current one.
                    Notifier.replace(app, notifId, "hub 已切换", "这条审批来自之前的 hub，请在那里处理")
                    return@Thread
                }
                val r = try {
                    HubClient.from(hub).postJson("/api/approvals/${Uri.encode(approvalId)}",
                        JSONObject().put("allow", allow).toString())
                } catch (e: Exception) {
                    null
                }
                when {
                    r == null -> Notifier.replace(app, notifId, "审批未送达", "连不上 hub，请打开 App 重试")
                    r.ok -> {
                        // Only report what the hub confirms (a proxy page can answer 200 too).
                        val status = try {
                            JSONObject(r.body).takeIf { it.optString("id") == approvalId }?.optString("status")
                        } catch (e: Exception) {
                            null
                        }
                        when (status) {
                            "allowed" -> Notifier.replace(app, notifId, "已允许", "")
                            "denied" -> Notifier.replace(app, notifId, "已拒绝", "")
                            else -> Notifier.replace(app, notifId, "审批结果无法确认", "请打开 App 查看")
                        }
                    }
                    r.code == 409 -> Notifier.replace(app, notifId, "已在其他设备处理", "")
                    else -> Notifier.replace(app, notifId, "审批失败", HubClient.errorText(r))
                }
            } finally {
                pending.finish()
            }
        }.start()
    }

    companion object {
        private const val EXTRA_APPROVAL = "approval_id"
        private const val EXTRA_ALLOW = "allow"
        private const val EXTRA_NOTIF = "notif_id"
        private const val EXTRA_GEN = "hub_gen"

        fun intent(context: Context, approvalId: String, allow: Boolean, notifId: Int, gen: Int): PendingIntent {
            val i = Intent(context, ActionReceiver::class.java)
                .setData(Uri.parse("lifeagent://approval/$approvalId/$allow"))
                .putExtra(EXTRA_APPROVAL, approvalId)
                .putExtra(EXTRA_ALLOW, allow)
                .putExtra(EXTRA_NOTIF, notifId)
                .putExtra(EXTRA_GEN, gen)
            return PendingIntent.getBroadcast(context, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
