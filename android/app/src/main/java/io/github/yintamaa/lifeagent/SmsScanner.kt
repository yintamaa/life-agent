package io.github.yintamaa.lifeagent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract
import android.provider.Telephony
import android.util.Log
import org.json.JSONObject

/**
 * Reads new rows from the system SMS provider and queues them. It is driven
 * by a ContentObserver, the SMS_RECEIVED broadcast and a periodic timer;
 * reading the provider (instead of the broadcast's PDUs) covers all three
 * paths with one cursor and also picks up messages you send.
 */
object SmsScanner {
    private const val TAG = "SmsScanner"
    private const val PAGE = 500

    @Synchronized
    fun scan(context: Context): Int {
        val prefs = Prefs(context)
        if (!prefs.configured || !prefs.smsEnabled) return 0
        if (context.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return 0
        val since = System.currentTimeMillis() - prefs.smsBackfillDays * 86_400_000L
        val contacts = context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
        val names = HashMap<String, String>()
        var cursor = prefs.smsCursor.coerceAtLeast(0)
        var total = 0
        while (true) {
            val batch = ArrayList<String>()
            var maxId = cursor
            val cols = arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE)
            val sel = "${Telephony.Sms._ID} > ? AND ${Telephony.Sms.DATE} >= ? AND ${Telephony.Sms.TYPE} IN (?, ?)"
            val args = arrayOf(cursor.toString(), since.toString(),
                Telephony.Sms.MESSAGE_TYPE_INBOX.toString(), Telephony.Sms.MESSAGE_TYPE_SENT.toString())
            try {
                // No LIMIT in the sort order: some providers reject it. The
                // cursor window loads lazily, so stopping after PAGE rows is cheap.
                context.contentResolver.query(Telephony.Sms.CONTENT_URI, cols, sel, args,
                    "${Telephony.Sms._ID} ASC")?.use { c ->
                    while (batch.size < PAGE && c.moveToNext()) {
                        val id = c.getLong(0)
                        val address = c.getString(1) ?: ""
                        val body = c.getString(2) ?: ""
                        val o = JSONObject()
                            .put("kind", "sms")
                            .put("at", c.getLong(3))
                            .put("address", address)
                            .put("body", body)
                        if (c.getInt(4) == Telephony.Sms.MESSAGE_TYPE_SENT) o.put("sent", true)
                        if (contacts && address.isNotEmpty()) {
                            val n = names.getOrPut(address) { lookupName(context, address) }
                            if (n.isNotEmpty()) o.put("contact", n)
                        }
                        batch.add(o.toString())
                        if (id > maxId) maxId = id
                    }
                }
            } catch (e: SecurityException) {
                Log.w(TAG, "no SMS access", e)
                return total
            }
            if (batch.isEmpty()) break
            // Queue first, then advance the cursor: a crash in between only
            // re-queues items the hub will dedupe.
            Outbox.get(context).addAll(batch)
            cursor = maxId
            prefs.smsCursor = cursor
            total += batch.size
            if (batch.size < PAGE) break
        }
        if (prefs.smsCursor < 0) prefs.smsCursor = 0
        if (total > 0) Uploader.kick(context)
        return total
    }

    private fun lookupName(context: Context, number: String): String = try {
        val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
        context.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) ?: "" else ""
        } ?: ""
    } catch (e: Exception) {
        ""
    }
}
