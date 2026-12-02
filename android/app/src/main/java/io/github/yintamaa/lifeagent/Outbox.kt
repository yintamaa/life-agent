package io.github.yintamaa.lifeagent

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * Durable queue of items waiting for the hub. Items are deleted only after
 * the hub answered 2xx, so nothing is lost while the phone is offline or the
 * app is killed; the hub dedupes re-sent items by content.
 */
class Outbox private constructor(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "outbox.db", null, 2) {

    // Every item records the hub it was collected for, so switching hubs can
    // never send one hub's backlog to another, whatever the timing.
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL, created INTEGER NOT NULL, hub TEXT NOT NULL DEFAULT '')")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) db.execSQL("ALTER TABLE items ADD COLUMN hub TEXT NOT NULL DEFAULT ''")
    }

    fun add(json: String, hub: String) = addAll(listOf(json), hub)

    fun addAll(items: List<String>, hub: String) {
        if (items.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            val now = System.currentTimeMillis()
            for (j in items) {
                // insertOrThrow: a failed write (disk full) must abort the
                // transaction so the SMS cursor is not advanced past it.
                db.insertOrThrow("items", null, ContentValues().apply {
                    put("json", j)
                    put("created", now)
                    put("hub", hub)
                })
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** Oldest [limit] items for [hub] as (id, json). */
    fun peek(limit: Int, hub: String): List<Pair<Long, String>> {
        val out = ArrayList<Pair<Long, String>>()
        readableDatabase.rawQuery("SELECT id, json FROM items WHERE hub = ? ORDER BY id LIMIT ?", arrayOf(hub, limit.toString())).use { c ->
            while (c.moveToNext()) out.add(c.getLong(0) to c.getString(1))
        }
        return out
    }

    fun delete(ids: List<Long>) {
        if (ids.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (id in ids) db.delete("items", "id = ?", arrayOf(id.toString()))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** Items collected for a hub that is no longer configured. */
    fun deleteOtherHubs(hub: String) {
        writableDatabase.delete("items", "hub != ?", arrayOf(hub))
    }

    fun clear() {
        writableDatabase.delete("items", null, null)
    }

    fun count(): Long = readableDatabase.compileStatement("SELECT COUNT(*) FROM items").simpleQueryForLong()

    companion object {
        @Volatile private var inst: Outbox? = null
        fun get(context: Context): Outbox =
            inst ?: synchronized(this) { inst ?: Outbox(context).also { inst = it } }
    }
}
