package io.github.yintamaa.lifeagent

import android.app.Notification
import android.content.pm.PackageManager
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import org.json.JSONObject

/**
 * Receives every notification posted on the phone (after the user grants
 * notification access) and queues the ones from allowed apps.
 */
class NotifyListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        try {
            handle(sbn)
        } catch (e: Exception) {
            Log.w("NotifyListener", "drop notification", e)
        }
    }

    private fun handle(sbn: StatusBarNotification) {
        val prefs = Prefs(this)
        val target = prefs.hub
        if (!target.configured || !prefs.notifyEnabled) return
        val allowed = prefs.notificationSelection(target)
        if (sbn.packageName !in allowed) return
        val n = sbn.notification ?: return
        val extras = n.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""
        val flags = n.flags
        val ongoing = flags and (Notification.FLAG_ONGOING_EVENT or Notification.FLAG_FOREGROUND_SERVICE) != 0
        val summary = flags and Notification.FLAG_GROUP_SUMMARY != 0
        if (!NotifyFilter.accept(sbn.packageName, packageName, allowed, ongoing, summary, title, text, redactedText, chatTest = BuildConfig.DEBUG)) return

        val o = JSONObject()
            .put("kind", "notification")
            .put("at", sbn.postTime)
            .put("package", sbn.packageName)
            .put("app", appLabel(sbn.packageName))
            .put("title", title)
            .put("text", text)
        Outbox.get(this).add(o.toString(), target.queue)
        Uploader.kick(this)
    }

    /** Placeholder the system shows instead of hidden content, in the current language. */
    private val redactedText: String by lazy {
        val res = android.content.res.Resources.getSystem()
        val id = res.getIdentifier("redacted_notification_message", "string", "android")
        if (id == 0) "" else try { res.getString(id) } catch (e: Exception) { "" }
    }

    private fun appLabel(pkg: String): String = try {
        val pm = packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    } catch (e: PackageManager.NameNotFoundException) {
        pkg
    }

    override fun onListenerConnected() {
        // Make sure the uplink is running whenever the system binds us.
        HubService.start(this)
    }
}
