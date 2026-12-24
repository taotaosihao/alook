package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputFilter
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView

class ArtifactPins : Activity() {
    private lateinit var pins: PinnedPages
    private lateinit var shown: PinnedPages.Snapshot
    private var busy = false
    private var notice: String? = null

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        pins = PinnedPages(this)
        shown = pins.cached()
        render()
    }

    override fun onResume() {
        super.onResume()
        run { pins.sync() }
    }

    private fun run(done: () -> Unit = {}, action: () -> PinnedPages.Snapshot) {
        if (busy) return
        busy = true
        notice = null
        render()
        Thread {
            val result = runCatching(action)
            runOnUiThread {
                busy = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                result.onSuccess {
                    shown = it
                    if (it.full) notice = tr("收藏已满 100 个，剩余页面仍只在本机", "100 pages are pinned, so the rest stay on this phone only")
                    done()
                }.onFailure { error ->
                    shown = pins.cached()
                    notice = when {
                        (error as? PersonalApiException)?.status == 409 -> tr("最多收藏 100 个页面，请先移除不用的", "Up to 100 pages can be pinned. Remove one first")
                        (error as? PersonalApiException)?.status == 400 -> tr("链接无效，请使用 https:// 地址", "This link is not valid. Use an https:// address")
                        error.message == "signed_out" || (error as? PersonalApiException)?.status == 401 -> tr("请先登录 Alook", "Sign in to Alook first")
                        else -> tr("无法连接服务器，当前显示上次同步的内容", "Could not reach the server. Showing the last synced pages")
                    }
                }
                render()
            }
        }.start()
    }

    private fun add() {
        val palette = alookPalette()
        val fields = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(4))
        }
        val title = AlookUi.inputField(this, palette, tr("名称", "Name")).apply {
            isSingleLine = true
            filters = arrayOf(InputFilter.LengthFilter(PINNED_PAGE_TITLE_MAX))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(10)
            }
        }
        val url = AlookUi.inputField(this, palette, "https://").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        fields.addView(title)
        fields.addView(url)
        val dialog = AlertDialog.Builder(this)
            .setTitle(tr("收藏页面", "Pin a page"))
            .setView(fields)
            .setNegativeButton(tr("取消", "Cancel"), null)
            .setPositiveButton(tr("收藏", "Pin"), null)
            .show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val link = url.text.toString().trim()
            val name = title.text.toString().trim()
            when {
                name.isEmpty() -> title.error = tr("请填写名称", "Enter a name")
                !webAddress(link) -> url.error = tr("请填写 https:// 开头的链接", "Enter a link that starts with https://")
                busy -> url.error = tr("正在同步，请稍后再试", "Still syncing. Try again in a moment")
                else -> {
                    dialog.dismiss()
                    run { pins.add(name, link) }
                }
            }
        }
    }

    private fun remove(page: PinnedPage) {
        AlertDialog.Builder(this)
            .setTitle(tr("移除「${page.title}」？", "Remove “${page.title}”?"))
            .setMessage(if (page.id == null) tr("此页面只保存在本机。", "This page is only on this phone.") else tr("网页端和其他设备也会移除。", "It is also removed on the web and your other devices."))
            .setNegativeButton(tr("取消", "Cancel"), null)
            .setPositiveButton(tr("移除", "Remove")) { _, _ -> run { pins.remove(page) } }
            .show()
    }

    private fun render() {
        val palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("收藏页面", "Pinned pages"),
            tr("与网页端同步", "Synced with the web app"),
        ) { finish() }

        column.addView(
            AlookUi.button(this, palette, tr("收藏新页面", "Pin a page"), style = "primary") { add() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            },
        )
        val message = notice ?: if (busy) tr("正在同步…", "Syncing…") else null
        if (message != null) {
            val card = AlookUi.card(this, palette, paddingDp = 14)
            card.addView(AlookUi.bodyText(this, palette, message, muted = false))
            if (!busy) card.addView(AlookUi.button(this, palette, tr("重试", "Retry"), style = "secondary") { run { pins.sync() } })
            column.addView(card)
        }

        val rows = shown.pages + shown.localOnly
        if (rows.isEmpty()) {
            if (busy) return
            val emptyCard = AlookUi.card(this, palette, paddingDp = 16)
            emptyCard.addView(AlookUi.bodyText(this, palette, tr("还没有收藏页面。", "No pinned pages yet.")))
            column.addView(emptyCard)
            return
        }

        val group = AlookUi.groupCard(this, palette)
        for (page in rows) {
            val item = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(56)
                setPadding(dp(16), dp(12), dp(12), dp(12))
                background = AlookUi.ripple(android.graphics.Color.TRANSPARENT, 0f, palette.ripple)
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    startActivity(Intent(this@ArtifactPins, PhoneBrowserActivity::class.java).setData(Uri.parse(page.url)))
                }
            }
            val textCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(10)
                }
            }
            textCol.addView(TextView(this).apply {
                text = page.title
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.foreground)
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
            })
            textCol.addView(TextView(this).apply {
                text = (if (page.id == null) tr("仅本机 · ", "This phone only · ") else "") + page.url.removePrefix("https://")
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
                setPadding(dp(12), dp(12), dp(12), dp(12))
                setOnClickListener { remove(page) }
            }
            item.addView(textCol)
            item.addView(removeBtn)
            AlookUi.addGroupRow(group, palette, item)
        }
        column.addView(group)
    }
}
