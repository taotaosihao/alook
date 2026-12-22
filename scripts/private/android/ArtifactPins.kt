package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.*
import org.json.JSONArray
import org.json.JSONObject

class ArtifactPins : Activity() {
    override fun onCreate(state: Bundle?) { super.onCreate(state); render() }
    private fun render() {
        val prefs = getSharedPreferences("page_pins", 0)
        val rows = JSONArray(prefs.getString("pins", "[]"))
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; phoneInsets() }
        column.addView(TextView(this).apply { text = "常用 Page 工具"; textSize = 22f })
        column.addView(Button(this).apply { text = "收藏 Page 链接"; setOnClickListener {
            val fields = LinearLayout(this@ArtifactPins).apply { orientation = LinearLayout.VERTICAL }
            val title = EditText(this@ArtifactPins).apply { hint = "名称" }; fields.addView(title)
            val url = EditText(this@ArtifactPins).apply { hint = "Page 的 HTTPS 链接" }; fields.addView(url)
            val dialog = AlertDialog.Builder(this@ArtifactPins).setTitle("收藏 Page 工具").setView(fields).setNegativeButton("取消", null).setPositiveButton("收藏", null).show()
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val link = url.text.toString().trim()
                if (!webAddress(link) || title.text.isBlank()) { url.error = "填写名称和有效 HTTPS 链接"; return@setOnClickListener }
                val next = JSONArray(); for(i in 0 until rows.length()) if(rows.getJSONObject(i).getString("url") != link) next.put(rows.getJSONObject(i))
                next.put(JSONObject().put("title", title.text.toString().take(100)).put("url", link))
                prefs.edit().putString("pins", next.toString()).apply(); dialog.dismiss(); render()
            }
        } })
        for(i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            column.addView(Button(this).apply {
                text = row.getString("title"); setOnClickListener { startActivity(Intent(this@ArtifactPins, PhoneBrowserActivity::class.java).setData(Uri.parse(row.getString("url")))) }
                setOnLongClickListener { val next = JSONArray(); for(j in 0 until rows.length()) if(j != i) next.put(rows.getJSONObject(j)); prefs.edit().putString("pins", next.toString()).apply(); render(); true }
            })
        }
        setContentView(ScrollView(this).apply { addView(column) })
    }
}
