package io.github.yintamaa.lifeagent

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import io.github.yintamaa.lifeagent.mobile.AppUpdates
import java.io.File

internal const val UPDATE_FOLDER = "app-updates"

/** One foreground update at a time. The APK never leaves private storage except through PackageInstaller. */
internal class UpdateInstaller(private val host: Activity, private val result: (Int, Intent?) -> Unit) {
    private val manager = host.packageManager
    private val installer = manager.packageInstaller
    private val action = host.packageName + ".INSTALL_RESULT"
    private var sessionId = -1
    private var callback: PendingIntent? = null
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (sessionId < 0 || intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != sessionId) return
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) clear()
            result(status, IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java))
        }
    }

    init {
        ContextCompat.registerReceiver(host, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    @Suppress("DEPRECATION")
    private val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

    @Suppress("DEPRECATION")
    private fun identity(info: PackageInfo): AppUpdates.Package {
        val signer = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        return AppUpdates.Package(info.packageName, requireNotNull(info.versionName), code,
            AppUpdates.fingerprint(requireNotNull(signer?.singleOrNull()).toByteArray()))
    }

    fun installed() = identity(manager.getPackageInfo(host.packageName, flags))

    fun verify(update: AppUpdates.Update, apk: File) {
        val archive = requireNotNull(manager.getPackageArchiveInfo(apk.path, flags))
        require(update.matches(identity(archive)))
    }

    // Called off the UI thread. Re-hash the exact bytes submitted, even after a trip to Settings.
    fun prepare(update: AppUpdates.Update, apk: File): Int {
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(host.packageName)
            setSize(update.release.size)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(SessionParams.USER_ACTION_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, update.release.size).use { target ->
                    apk.inputStream().use { update.copyVerified(it, target) }
                    session.fsync(target)
                }
            }
            return id
        } catch (e: Exception) {
            abandon(id)
            throw e
        }
    }

    fun commit(id: Int) {
        sessionId = id
        // Android fills in the status and confirmation Intent. Only our own package may deliver them.
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val sender = PendingIntent.getBroadcast(host, id, Intent(action).setPackage(host.packageName),
            PendingIntent.FLAG_CANCEL_CURRENT or mutable)
        callback = sender
        installer.openSession(id).use { it.commit(sender.intentSender) }
    }

    fun abandon(id: Int) {
        runCatching { installer.abandonSession(id) }
    }

    private fun clear() {
        callback?.cancel()
        callback = null
        sessionId = -1
    }

    fun cancel() {
        if (sessionId >= 0) abandon(sessionId)
        clear()
    }

    fun close() {
        host.unregisterReceiver(receiver)
        cancel()
    }
}
