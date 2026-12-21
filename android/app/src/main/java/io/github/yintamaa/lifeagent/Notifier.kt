package io.github.yintamaa.lifeagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import io.github.yintamaa.lifeagent.mobile.ReminderCheck
import org.json.JSONObject

/** Shows hub notifications (approvals, task results) and the service's own status. */
object Notifier {
    const val CH_APPROVAL = "approval"
    const val CH_TASK = "task"
    const val CH_STATUS = "status"
    const val STATUS_ID = 1
    private const val TEST_ID = "io.github.yintamaa.lifeagent.test_id"

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_APPROVAL, "需要审批", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Agent 等你允许或拒绝"
        })
        nm.createNotificationChannel(NotificationChannel(CH_TASK, "任务进展", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "任务完成、失败、计划待确认"
        })
        nm.createNotificationChannel(NotificationChannel(CH_STATUS, "连接状态", NotificationManager.IMPORTANCE_MIN).apply {
            description = "保持与 hub 连接的常驻通知，可在系统设置里隐藏"
            setShowBadge(false)
        })
    }

    /** Intent that opens the app at a hub route such as "#/todo?t=…". */
    fun openIntent(context: Context, route: String, req: Int, gen: Int = Prefs(context).hub.gen): PendingIntent {
        val i = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .putExtra(MainActivity.EXTRA_ROUTE, route)
            .putExtra(MainActivity.EXTRA_GENERATION, gen)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(context, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun status(context: Context, text: String): Notification =
        Notification.Builder(context, CH_STATUS)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(text)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(openIntent(context, "", 0))
            .build()

    fun updateStatus(context: Context, text: String) {
        context.getSystemService(NotificationManager::class.java).notify(STATUS_ID, status(context, text))
    }

    /** Hub push.Notification JSON → system notification. */
    fun show(context: Context, json: String, gen: Int) {
        val o = JSONObject(json)
        val kind = o.optString("kind")
        val tag = o.optString("tag").ifEmpty { o.optString("title") + o.optString("body") }
        val id = idFor(tag)
        val route = o.optString("url")
        val data = o.optJSONObject("data")
        val approvalId = data?.optString("approval_id").orEmpty()
        val channel = if (kind == "approval") CH_APPROVAL else CH_TASK

        val b = Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(o.optString("title"))
            .setContentText(o.optString("body"))
            .setStyle(Notification.BigTextStyle().bigText(o.optString("body")))
            .setAutoCancel(true)
            .setContentIntent(openIntent(context, route, id, gen))
        if (kind == "approval") b.setCategory(Notification.CATEGORY_REMINDER)
        if (kind == "test") {
            b.addExtras(Bundle().apply { putString(TEST_ID, data?.optString("test_id")) })
        }
        // Lock screen shows only the title; the body (commands, paths) needs unlock.
        b.setVisibility(Notification.VISIBILITY_PRIVATE)
        // Allow / deny straight from the notification only where the system can
        // require unlock first (API 31+); older phones approve inside the app.
        if (kind == "approval" && approvalId.isNotEmpty() && android.os.Build.VERSION.SDK_INT >= 31) {
            b.addAction(approvalAction(context, "允许", approvalId, true, id, gen))
            b.addAction(approvalAction(context, "拒绝", approvalId, false, id, gen))
        }
        context.getSystemService(NotificationManager::class.java).notify(id, b.build())
    }

    fun testVisible(context: Context, expected: String): Boolean =
        context.getSystemService(NotificationManager::class.java).activeNotifications.any {
            it.id == idFor("test") && ReminderCheck.received(expected, it.notification.extras.getString(TEST_ID))
        }

    /** Approving must not work from a locked phone. */
    @android.annotation.TargetApi(31)
    private fun approvalAction(context: Context, label: String, approvalId: String, allow: Boolean, id: Int, gen: Int): Notification.Action {
        return Notification.Action.Builder(null, label, ActionReceiver.intent(context, approvalId, allow, id, gen))
            .setAuthenticationRequired(true)
            .build()
    }

    /** Stable id per tag, so a newer notice for the same task replaces the older one. */
    fun idFor(tag: String): Int = (tag.hashCode() and 0x7fffffff).let { if (it == STATUS_ID) it + 1 else it }

    fun replace(context: Context, id: Int, title: String, text: String) {
        val n = Notification.Builder(context, CH_TASK)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setTimeoutAfter(10_000)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(id, n)
    }
}
