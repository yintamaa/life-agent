package io.github.yintamaa.lifeagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import java.io.File

/** Restart the uplink after a reboot or an app update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        // Updating our own APK can kill the process before the result callback.
        File(context.cacheDir, UPDATE_FOLDER).listFiles()?.forEach { it.delete() }
        HubService.start(context)
    }
}

/**
 * A new SMS arrived. The provider row may not exist yet (the default SMS app
 * writes it), so ask the service to scan shortly; this also restarts the
 * service if the system had killed it.
 */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        HubService.start(context, HubService.ACTION_SCAN)
    }
}
