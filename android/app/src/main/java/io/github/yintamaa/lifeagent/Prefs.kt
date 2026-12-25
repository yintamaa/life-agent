package io.github.yintamaa.lifeagent

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import io.github.yintamaa.lifeagent.mobile.ChatNotifications
import io.github.yintamaa.lifeagent.mobile.Routes
import io.github.yintamaa.lifeagent.mobile.HubBook
import org.json.JSONObject

typealias Hub = io.github.yintamaa.lifeagent.mobile.Hub

/** App settings, kept in one SharedPreferences file. */
class Prefs(context: Context) {
    private val sp: SharedPreferences =
        context.applicationContext.getSharedPreferences("lifeagent", Context.MODE_PRIVATE)

    init { Connections.preferences = sp }

    /** Current hub connection (one read = one consistent snapshot). */
    val hub: Hub
        get() {
            val raw = sp.getString("hub", null)
                // settings from 0.1.0 pre-releases kept address and token apart
                ?: return Hub(sp.getString("hub_url", "") ?: "", sp.getString("token", "") ?: "", sp.getInt("hub_generation", 0))
            return try {
                Hub.decode(JSONObject(raw), draftGeneration)
            } catch (e: Exception) {
                Hub("", "", 0)
            }
        }

    // Separate from notification routing: a new token also invalidates unsent text.
    private val draftGeneration: Int get() = sp.getInt("draft_generation", 0)

    fun savedHubs(): List<Hub> = book().others

    private fun book(): HubBook {
        var active = hub
        val cached = runCatching { JSONObject(sp.getString("paths", "").orEmpty()) }.getOrNull()
        if (cached != null && cached.optString("pin") == active.pin) {
            Routes.fromJson(cached)?.let { active = active.copy(routes = it) }
        }
        return HubBook.load(active, sp.getString("other_hubs", "[]") ?: "[]", sp.getInt("last_draft", draftGeneration))
    }

    // SharedPreferences changes its in-memory values before commit reports
    // a disk error. Put back only the keys touched by this operation.
    @android.annotation.SuppressLint("ApplySharedPref")
    private fun commitSelection(edit: SharedPreferences.Editor, vararg keys: String) {
        val before = sp.all
        if (edit.commit()) return
        val restore = sp.edit()
        for (key in keys) when (val old = before[key]) {
            null -> restore.remove(key)
            is String -> restore.putString(key, old)
            is Int -> restore.putInt(key, old)
            is Long -> restore.putLong(key, old)
            is Boolean -> restore.putBoolean(key, old)
        }
        restore.commit()
        error("无法保存工作台")
    }

    // Serialize changes across all Prefs instances, including a probe that
    // completed after a different selection. Never merge a stale snapshot.
    fun selectHub(expected: Hub, next: Hub, saved: Boolean): Hub = synchronized(Connections) {
        check(hub == expected)
        val selected = book().select(next, saved)
        val active = selected.current
        val edit = sp.edit().putString("hub", active.json().toString())
            .putString("other_hubs", selected.encodeOthers()).remove("paths")
            .putInt("draft_generation", active.draft).putInt("last_draft", selected.revision)
        if (expected.pin != active.pin) {
            edit.putBoolean("sms_enabled", false).putBoolean("notify_enabled", false)
            // Old installations used a single SMS cursor.
            if (sp.contains("sms_cursor")) edit.putLong("sms_cursor_${expected.queue}", smsCursor).remove("sms_cursor")
        }
        commitSelection(edit, "hub", "other_hubs", "paths", "draft_generation", "last_draft",
            "sms_enabled", "notify_enabled", "sms_cursor", "sms_cursor_${expected.queue}")
        Connections.reset()
        active
    }

    fun forgetSaved(target: Hub) = synchronized(Connections) {
        val existing = book()
        check(target in existing.others)
        val updated = HubBook(existing.current, existing.others - target, existing.revision)
        val cursor = "sms_cursor_${target.queue}"
        commitSelection(sp.edit().putString("other_hubs", updated.encodeOthers()).remove(cursor), "other_hubs", cursor)
    }

    val hubUrl: String get() = hub.url

    var deviceName: String
        get() = sp.getString("device_name", null) ?: (Build.MODEL ?: "android")
        set(v) = sp.edit().putString("device_name", v.trim()).apply()

    var smsEnabled: Boolean
        get() = sp.getBoolean("sms_enabled", true)
        set(v) = sp.edit().putBoolean("sms_enabled", v).apply()

    /** How far back the first SMS scan goes. */
    var smsBackfillDays: Int
        get() = sp.getInt("sms_backfill_days", 30)
        set(v) = sp.edit().putInt("sms_backfill_days", v.coerceIn(0, 3650)).apply()

    /** Highest SMS provider _id already queued; -1 before the first scan. */
    val smsCursor: Long get() = sp.getLong("sms_cursor_${hub.queue}", sp.getLong("sms_cursor", -1))
    fun advanceCursor(target: Hub, value: Long) {
        sp.edit().putLong("sms_cursor_${target.queue}", value).apply()
    }

    var notifyEnabled: Boolean
        get() = sp.getBoolean("notify_enabled", true)
        set(v) = sp.edit().putBoolean("notify_enabled", v).apply()

    /** Packages whose notifications are collected; null until the user (or defaults) chose. */
    private val allowedPackages: Set<String>?
        get() = sp.getStringSet("allowed_packages", null)?.toSet()

    fun notificationSelection(target: Hub): Set<String> = ChatNotifications.selection(
        allowedPackages ?: NotifyFilter.DEFAULT_PACKAGES,
        sp.getStringSet("chat_previews_${target.gen}", null) ?: emptySet(),
        ChatNotifications.canTest(target.url, BuildConfig.DEBUG),
    )

    fun saveNotificationSelection(target: Hub, selected: Set<String>) {
        val edit = sp.edit().putStringSet("allowed_packages", selected - ChatNotifications.packages)
        if (ChatNotifications.canTest(target.url, BuildConfig.DEBUG)) {
            edit.putStringSet("chat_previews_${target.gen}", selected.intersect(ChatNotifications.packages))
        }
        edit.apply()
    }

    /** Resume point of the notification stream ("<epoch>-<seq>") for hub generation [gen]. */
    fun streamLastId(gen: Int): String {
        val v = sp.getString("stream_last_id", "") ?: ""
        val (g, id) = v.split("|", limit = 2).let { if (it.size == 2) it[0] to it[1] else "" to "" }
        return if (g == gen.toString()) id else ""
    }

    fun setStreamLastId(gen: Int, id: String) {
        sp.edit().putString("stream_last_id", "$gen|$id").apply()
    }

    val configured: Boolean get() = hub.configured

    companion object {
        /**
         * Hosts where plain http is acceptable: Tailscale (WireGuard encrypts the
         * traffic), this phone, and the emulator's host. Anything else warns.
         */
        fun isTrustedPlainHost(host: String, debug: Boolean = BuildConfig.DEBUG): Boolean {
            val h = host.lowercase()
            // MagicDNS names only exist inside the tailnet, so traffic to them is
            // WireGuard-encrypted. Bare 100.64.0.0/10 addresses are not proof:
            // carriers use that range for CGNAT too.
            if (h.endsWith(".ts.net") || h == "localhost" || h == "127.0.0.1") return true
            return debug && h == "10.0.2.2" // the emulator's host, for development only
        }

        fun normalizeHubUrl(raw: String): String {
            var u = raw.trim().trimEnd('/')
            if (u.isEmpty()) return ""
            if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://$u"
            return u
        }
    }
}
