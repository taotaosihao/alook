package ai.alook.android

import android.content.Context
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

internal class PhoneRuleStore(context: Context) : SQLiteOpenHelper(context, "phone-rules.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE rules(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, payload TEXT NOT NULL, last_fired INTEGER NOT NULL DEFAULT 0)")
        db.execSQL("CREATE INDEX rules_enabled ON rules(enabled,id)")
        db.execSQL("CREATE TABLE events(rule_id TEXT NOT NULL,event_key TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(rule_id,event_key))")
        db.execSQL("CREATE INDEX events_age ON events(rule_id,created_at)")
        db.execSQL("CREATE TABLE hits(id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, at INTEGER NOT NULL, outcome TEXT NOT NULL)")
        db.execSQL("CREATE INDEX hits_at ON hits(at,id)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
    fun rules(enabledOnly: Boolean = false): List<JSONObject> = readableDatabase.query("rules", arrayOf("payload", "enabled"), if (enabledOnly) "enabled = ?" else null, if (enabledOnly) arrayOf("1") else null, null, null, "id", "100").use { c ->
        buildList { while (c.moveToNext()) add(JSONObject(c.getString(0)).put("enabled", c.getInt(1) == 1)) }
    }
    fun save(rule: JSONObject) {
        require(rule.getString("id").length <= 128 && rule.getString("instruction").length in 1..8000)
        val id = rule.getString("id")
        val exists = readableDatabase.rawQuery("SELECT id FROM rules WHERE id = ?", arrayOf(id)).use { it.moveToFirst() }
        if (!exists) check(readableDatabase.rawQuery("SELECT count(*) FROM rules", null).use { it.moveToFirst(); it.getInt(0) } < 100) { "最多保留 100 条本机规则，先删除不再使用的规则" }
        writableDatabase.insertWithOnConflict("rules", null, ContentValues().apply {
            put("id", rule.getString("id")); put("enabled", if (rule.optBoolean("enabled", true)) 1 else 0); put("payload", rule.toString())
        }, SQLiteDatabase.CONFLICT_IGNORE)
        writableDatabase.update("rules", ContentValues().apply { put("payload", rule.toString()); put("enabled", if (rule.optBoolean("enabled", true)) 1 else 0) }, "id = ?", arrayOf(rule.getString("id")))
    }
    fun delete(id: String) {
        writableDatabase.delete("rules", "id = ?", arrayOf(id))
        writableDatabase.delete("events", "rule_id = ?", arrayOf(id))
        writableDatabase.delete("hits", "rule_id = ?", arrayOf(id))
    }
    fun claim(rule: JSONObject, key: String, now: Long): Boolean {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val id = rule.getString("id")
            val changed = db.update("rules", ContentValues().apply { put("last_fired", now) }, "id = ? AND enabled = 1 AND last_fired <= ?", arrayOf(id, (now-rule.optLong("cooldownMs", 60000)).toString()))
            if (changed != 1) return false
            val inserted = db.insertWithOnConflict("events", null, ContentValues().apply { put("rule_id", id); put("event_key", key); put("created_at", now) }, SQLiteDatabase.CONFLICT_IGNORE)
            if (inserted == -1L) return false
            db.execSQL("DELETE FROM events WHERE rule_id = ? AND event_key IN (SELECT event_key FROM events WHERE rule_id = ? ORDER BY created_at DESC LIMIT 100 OFFSET 256)", arrayOf(id, id))
            db.setTransactionSuccessful(); return true
        } finally { db.endTransaction() }
    }
    fun log(id: String, outcome: String) {
        writableDatabase.insert("hits", null, ContentValues().apply { put("rule_id", id); put("at", System.currentTimeMillis()); put("outcome", outcome.take(300)) })
        writableDatabase.execSQL("DELETE FROM hits WHERE id IN (SELECT id FROM hits ORDER BY at DESC,id DESC LIMIT 100 OFFSET 1000)")
    }
    fun recent(): List<String> = readableDatabase.query("hits", arrayOf("rule_id", "at", "outcome"), null, null, null, null, "at DESC,id DESC", "30").use { c ->
        buildList { while(c.moveToNext()) add("${java.util.Date(c.getLong(1))} · ${c.getString(2)}") }
    }
}
