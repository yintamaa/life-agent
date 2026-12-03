package io.github.yintamaa.lifeagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/** Restart the uplink after a reboot or an app update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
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
