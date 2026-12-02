package io.github.yintamaa.lifeagent

import android.content.Context
import android.content.SharedPreferences
import android.os.Build

/** App settings, kept in one SharedPreferences file. */
class Prefs(context: Context) {
    private val sp: SharedPreferences =
        context.applicationContext.getSharedPreferences("lifeagent", Context.MODE_PRIVATE)

    /** Hub base URL, e.g. https://mac.tailnet.ts.net (no trailing slash). */
    var hubUrl: String
        get() = sp.getString("hub_url", "") ?: ""
        set(v) = sp.edit().putString("hub_url", normalizeHubUrl(v)).apply()

    /** Optional bearer token (auth.tokens on the hub). Empty: rely on Tailscale. */
    var token: String
        get() = sp.getString("token", "") ?: ""
        set(v) = sp.edit().putString("token", v.trim()).apply()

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
    var allowedPackages: Set<String>?
        get() = sp.getStringSet("allowed_packages", null)?.toSet()
        set(v) = sp.edit().putStringSet("allowed_packages", v).apply()

    /** Resume point of the notification stream ("<epoch>-<seq>"). */
    var streamLastId: String
        get() = sp.getString("stream_last_id", "") ?: ""
        set(v) = sp.edit().putString("stream_last_id", v).apply()

    /** Bumped whenever the hub changes; work started for an older hub stops. */
    var hubGeneration: Int
        get() = sp.getInt("hub_generation", 0)
        set(v) = sp.edit().putInt("hub_generation", v).commit().let { }

    val configured: Boolean get() = hubUrl.isNotEmpty()

    companion object {
        /**
         * Hosts where plain http is acceptable: Tailscale (WireGuard encrypts the
         * traffic), this phone, and the emulator's host. Anything else warns.
         */
        fun isTrustedPlainHost(host: String): Boolean {
            val h = host.lowercase()
            if (h.endsWith(".ts.net") || h == "localhost" || h == "127.0.0.1" || h == "10.0.2.2") return true
            val parts = h.split(".")
            if (parts.size != 4) return false
            val n = parts.map { p -> p.toIntOrNull()?.takeIf { it in 0..255 && p == it.toString() } ?: return false }
            return n[0] == 100 && n[1] in 64..127 // 100.64.0.0/10, Tailscale's CGNAT range
        }

        fun normalizeHubUrl(raw: String): String {
            var u = raw.trim().trimEnd('/')
            if (u.isEmpty()) return ""
            if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://$u"
            return u
        }
    }
}
