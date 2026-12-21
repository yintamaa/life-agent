package io.github.yintamaa.lifeagent

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import io.github.yintamaa.lifeagent.mobile.ChatNotifications
import io.github.yintamaa.lifeagent.mobile.Routes

/**
 * The hub connection as one immutable snapshot. Address, token and
 * generation are always written together and read together, so no code path
 * can pair one hub's address with another's token. The generation changes
 * when the pinned identity changes; queued items, the stream resume point and
 * notification buttons are bound to it.
 */
data class Hub(val url: String, val token: String, val gen: Int, val pin: String = "", val name: String = "",
               val routes: Routes = Routes.single(url)) {
    val configured: Boolean get() = url.isNotEmpty()

    internal fun sameAuthorization(other: Hub) =
        pin == other.pin && token == other.token && (pin.isNotEmpty() || url == other.url)

    internal fun generationFor(address: String, key: String): Int {
        val changed = if (key.isNotEmpty()) pin != key else url != address || pin.isNotEmpty()
        return if (configured && changed) gen + 1 else gen
    }
}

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
                val o = org.json.JSONObject(raw)
                Hub(o.optString("url"), o.optString("token"), o.optInt("gen"), o.optString("pin"), o.optString("name"),
                    Routes.fromJson(o) ?: Routes.single(o.optString("url")))
            } catch (e: Exception) {
                Hub("", "", 0)
            }
        }

    // Separate from notification routing: a new token also invalidates unsent text.
    val draftGeneration: Int get() = sp.getInt("draft_generation", 0)

    /** Replaces the connection in one commit; a new identity gets a new generation. */
    @android.annotation.SuppressLint("ApplySharedPref") // must be on disk before the switch proceeds
    @Synchronized
    fun setHub(url: String, token: String, pin: String = "", name: String = "", routes: Routes = Routes.single(url)): Hub {
        val old = hub
        val u = normalizeHubUrl(url)
        val gen = old.generationFor(u, pin)
        val h = Hub(u, token.trim(), gen, pin, name, routes)
        val o = routes.json().put("url", h.url).put("token", h.token).put("gen", h.gen).put("pin", pin).put("name", name)
        val edit = sp.edit().putString("hub", o.toString()).remove("paths")
        if (!old.sameAuthorization(h)) {
            edit.putInt("draft_generation", draftGeneration + 1)
        }
        if (pin.isNotEmpty() && pin != old.pin) {
            edit.putBoolean("sms_enabled", false).putBoolean("notify_enabled", false)
        }
        check(edit.commit())
        Connections.reset()
        return h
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
    var smsCursor: Long
        get() = sp.getLong("sms_cursor", -1)
        set(v) = sp.edit().putLong("sms_cursor", v).apply()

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
