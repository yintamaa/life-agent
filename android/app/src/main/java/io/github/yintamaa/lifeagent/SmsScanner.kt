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
 *
 * The cursor is the highest provider _id already queued. The backfill window
 * only applies to the very first scan; after that every row above the cursor
 * is read, however old, so a long outage loses nothing.
 */
object SmsScanner {
    private const val TAG = "SmsScanner"
    private const val PAGE = 500
    private const val DAY = 86_400_000L

    @Synchronized
    fun scan(context: Context): Int {
        val prefs = Prefs(context)
        if (!prefs.configured || !prefs.smsEnabled) return 0
        if (context.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return 0
        val now = System.currentTimeMillis()
        val first = prefs.smsCursor < 0
        val since = if (first) now - prefs.smsBackfillDays * DAY else 0L
        val contacts = context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
        val names = HashMap<String, String>()
        var read = prefs.smsCursor.coerceAtLeast(0) // paging position
        var pendingMin = Long.MAX_VALUE // lowest outgoing row still being sent
        var total = 0
        while (true) {
            val batch = ArrayList<String>()
            var rows = 0
            val cols = arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE)
            val sel = "${Telephony.Sms._ID} > ? AND ${Telephony.Sms.DATE} >= ?"
            try {
                // No LIMIT in the sort order: some providers reject it. The
                // cursor window loads lazily, so stopping after PAGE rows is cheap.
                context.contentResolver.query(Telephony.Sms.CONTENT_URI, cols, sel,
                    arrayOf(read.toString(), since.toString()), "${Telephony.Sms._ID} ASC")?.use { c ->
                    while (rows < PAGE && c.moveToNext()) {
                        rows++
                        val id = c.getLong(0)
                        if (id > read) read = id
                        val date = c.getLong(3)
                        when (c.getInt(4)) {
                            Telephony.Sms.MESSAGE_TYPE_INBOX, Telephony.Sms.MESSAGE_TYPE_SENT -> {}
                            Telephony.Sms.MESSAGE_TYPE_OUTBOX, Telephony.Sms.MESSAGE_TYPE_QUEUED -> {
                                // Becomes SENT later under the same _id: keep the
                                // cursor below it (unless it has been stuck a day).
                                if (now - date < DAY && id < pendingMin) pendingMin = id
                                continue
                            }
                            else -> continue // drafts, failed
                        }
                        val address = c.getString(1) ?: ""
                        val o = JSONObject()
                            .put("kind", "sms")
                            .put("at", date)
                            .put("address", address)
                            .put("body", c.getString(2) ?: "")
                        if (c.getInt(4) == Telephony.Sms.MESSAGE_TYPE_SENT) o.put("sent", true)
                        if (contacts && address.isNotEmpty()) {
                            val n = names.getOrPut(address) { lookupName(context, address) }
                            if (n.isNotEmpty()) o.put("contact", n)
                        }
                        batch.add(o.toString())
                    }
                }
            } catch (e: SecurityException) {
                Log.w(TAG, "no SMS access", e)
                return total
            }
            // Queue first, then advance the cursor. If queuing throws, the
            // cursor stays and the next scan retries; rows read twice (around
            // a pending one) are deduped by the hub.
            Outbox.get(context).addAll(batch)
            total += batch.size
            prefs.smsCursor = if (pendingMin == Long.MAX_VALUE) read else minOf(read, pendingMin - 1)
            if (rows < PAGE) break
        }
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
