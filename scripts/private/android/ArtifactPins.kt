package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

class ArtifactPins : Activity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        render()
    }

    private fun render() {
        val palette = alookPalette()
        val prefs = getSharedPreferences("page_pins", 0)
        val rows = JSONArray(prefs.getString("pins", "[]"))
        val column = AlookUi.page(
            this,
            tr("常用 Page 工具", "Pinned Pages"),
            tr("本机收藏的 HTTPS 页面入口", "Bookmarked HTTPS tool pages on this device"),
        ) { finish() }

        column.addView(
            AlookUi.button(this, palette, tr("收藏 Page 链接", "Pin Page URL"), style = "primary") {
                val fields = LinearLayout(this@ArtifactPins).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(20), dp(12), dp(20), dp(4))
                }
                val title = AlookUi.inputField(this@ArtifactPins, palette, tr("名称", "Name"), minLines = 1).apply {
                    isSingleLine = true
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = dp(10)
                    }
                }
                val url = AlookUi.inputField(this@ArtifactPins, palette, tr("Page 的 HTTPS 链接", "HTTPS URL"), minLines = 1).apply {
                    isSingleLine = true
                }
                fields.addView(title)
                fields.addView(url)
                val dialog = AlertDialog.Builder(this@ArtifactPins)
                    .setTitle(tr("收藏 Page 工具", "Pin Page Tool"))
                    .setView(fields)
                    .setNegativeButton(tr("取消", "Cancel"), null)
                    .setPositiveButton(tr("收藏", "Pin"), null)
                    .show()
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                    val link = url.text.toString().trim()
                    if (!webAddress(link) || title.text.isBlank()) {
                        url.error = tr("填写名称和有效 HTTPS 链接", "Enter a name and valid HTTPS URL")
                        return@setOnClickListener
                    }
                    val next = JSONArray()
                    for (i in 0 until rows.length()) {
                        if (rows.getJSONObject(i).getString("url") != link) next.put(rows.getJSONObject(i))
                    }
                    next.put(JSONObject().put("title", title.text.toString().take(100)).put("url", link))
                    prefs.edit().putString("pins", next.toString()).apply()
                    dialog.dismiss()
                    render()
                }
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            },
        )

        column.addView(AlookUi.sectionHeader(this, palette, tr("已收藏页面", "Pinned List"), topMarginDp = 4))
        if (rows.length() == 0) {
            val emptyCard = AlookUi.card(this, palette, paddingDp = 16)
            emptyCard.addView(
                AlookUi.bodyText(
                    this,
                    palette,
                    tr("还没有收藏任何 Page 链接。添加后可在此一键打开内置浏览器访问。", "No pinned pages yet. Add an HTTPS link to open it quickly in the built-in browser."),
                ),
            )
            column.addView(emptyCard)
            return
        }

        val group = AlookUi.groupCard(this, palette)
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val urlStr = row.getString("url")
            val item = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(56)
                setPadding(dp(16), dp(12), dp(12), dp(12))
                background = AlookUi.ripple(android.graphics.Color.TRANSPARENT, 0f, palette.ripple)
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    startActivity(Intent(this@ArtifactPins, PhoneBrowserActivity::class.java).setData(Uri.parse(urlStr)))
                }
                setOnLongClickListener {
                    removePin(prefs, rows, i)
                    true
                }
            }
            val textCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(10)
                }
            }
            textCol.addView(TextView(this).apply {
                text = row.getString("title")
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.foreground)
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
            })
            textCol.addView(TextView(this).apply {
                text = urlStr.removePrefix("https://")
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = AlookUi.monoTypeface
                setTextColor(palette.mutedForeground)
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = dp(2)
                }
            })
            val removeBtn = TextView(this).apply {
                text = tr("移除", "Remove")
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.danger)
                setPadding(dp(10), dp(6), dp(6), dp(6))
                setOnClickListener { removePin(prefs, rows, i) }
            }
            item.addView(textCol)
            item.addView(removeBtn)
            AlookUi.addGroupRow(group, palette, item)
        }
        column.addView(group)
    }

    private fun removePin(prefs: android.content.SharedPreferences, rows: JSONArray, index: Int) {
        val next = JSONArray()
        for (j in 0 until rows.length()) {
            if (j != index) next.put(rows.getJSONObject(j))
        }
        prefs.edit().putString("pins", next.toString()).apply()
        render()
    }
}
