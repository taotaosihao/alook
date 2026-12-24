package ai.alook.android

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Locale

internal enum class AlookLanguageMode(val code: String) {
    SYSTEM("system"),
    ZH("zh"),
    EN("en"),
}

internal object AlookLocale {
    private const val PREFS = "alook_locale"
    private const val KEY = "mode"

    fun mode(context: Context): AlookLanguageMode {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        return AlookLanguageMode.entries.firstOrNull { it.code == raw } ?: AlookLanguageMode.SYSTEM
    }

    fun setMode(context: Context, mode: AlookLanguageMode) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, mode.code).apply()
    }

    fun isChineseFor(mode: AlookLanguageMode, systemLanguage: String): Boolean = when (mode) {
        AlookLanguageMode.ZH -> true
        AlookLanguageMode.EN -> false
        AlookLanguageMode.SYSTEM -> systemLanguage.lowercase(Locale.ROOT).startsWith("zh")
    }

    fun isChinese(context: Context): Boolean {
        val systemLang = runCatching {
            Resources.getSystem().configuration.locales.get(0)?.language
        }.getOrNull() ?: Locale.getDefault().language
        return isChineseFor(mode(context), systemLang)
    }

    fun wrap(base: Context): Context {
        val target = when (mode(base)) {
            AlookLanguageMode.SYSTEM -> return base
            AlookLanguageMode.ZH -> Locale.SIMPLIFIED_CHINESE
            AlookLanguageMode.EN -> Locale.US
        }
        val config = Configuration(base.resources.configuration)
        config.setLocale(target)
        return base.createConfigurationContext(config)
    }

    fun modeLabel(context: Context, mode: AlookLanguageMode): String = when (mode) {
        AlookLanguageMode.SYSTEM -> context.tr("跟随系统", "System")
        AlookLanguageMode.ZH -> "简体中文"
        AlookLanguageMode.EN -> "English"
    }

    fun showLanguagePicker(activity: Activity, onSelected: (AlookLanguageMode) -> Unit) {
        if (activity.isFinishing || activity.isDestroyed) return
        val palette = activity.alookPalette()
        val current = mode(activity)
        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setCanceledOnTouchOutside(true)

        val outer = FrameLayout(activity).apply {
            setBackgroundColor(Color.TRANSPARENT)
            setPadding(activity.dp(10), activity.dp(10), activity.dp(10), activity.dp(10))
            setOnClickListener { dialog.dismiss() }
        }
        val panel = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            background = AlookUi.rounded(palette.canvas, activity.dpF(20f), palette.border, activity.dp(1).coerceAtLeast(1))
            elevation = activity.dpF(12f)
            isClickable = true
            isFocusable = true
        }
        panel.addView(
            FrameLayout(activity).apply {
                setPadding(0, activity.dp(8), 0, activity.dp(4))
                addView(
                    View(activity).apply { background = AlookUi.rounded(palette.border, activity.dpF(99f)) },
                    FrameLayout.LayoutParams(activity.dp(34), activity.dp(4), Gravity.CENTER),
                )
            },
        )
        val header = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(activity.dp(16), activity.dp(2), activity.dp(10), activity.dp(10))
        }
        header.addView(TextView(activity).apply {
            text = activity.tr("界面语言", "Language")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        header.addView(TextView(activity).apply {
            text = "✕"
            contentDescription = activity.tr("关闭", "Close")
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTextColor(palette.mutedForeground)
            background = AlookUi.ripple(Color.TRANSPARENT, activity.dpF(10f), palette.ripple)
            layoutParams = LinearLayout.LayoutParams(activity.dp(36), activity.dp(36))
            setOnClickListener { dialog.dismiss() }
        })
        panel.addView(header)
        panel.addView(AlookUi.divider(activity, palette))

        val body = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(activity.dp(14), activity.dp(12), activity.dp(14), activity.dp(14))
        }
        val group = AlookUi.groupCard(activity, palette).apply {
            (layoutParams as LinearLayout.LayoutParams).bottomMargin = 0
        }
        val options = listOf(
            Triple(AlookLanguageMode.SYSTEM, activity.tr("跟随系统", "System"), activity.tr("自动匹配设备语言", "Match device language")),
            Triple(AlookLanguageMode.ZH, "简体中文", activity.tr("中文界面", "Simplified Chinese")),
            Triple(AlookLanguageMode.EN, "English", activity.tr("英文界面", "English interface")),
        )
        for ((optMode, title, subtitle) in options) {
            val selected = optMode == current
            val row = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = activity.dp(56)
                setPadding(activity.dp(16), activity.dp(10), activity.dp(16), activity.dp(10))
                background = AlookUi.ripple(
                    if (selected) palette.accentSoft else Color.TRANSPARENT,
                    0f,
                    palette.ripple,
                )
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    setMode(activity, optMode)
                    dialog.dismiss()
                    onSelected(optMode)
                }
            }
            val textCol = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            textCol.addView(TextView(activity).apply {
                text = title
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.foreground)
            })
            textCol.addView(TextView(activity).apply {
                text = subtitle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = AlookUi.regularTypeface
                setTextColor(palette.mutedForeground)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = activity.dp(2)
                }
            })
            row.addView(textCol)
            if (selected) {
                row.addView(TextView(activity).apply {
                    text = "✓"
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                    typeface = AlookUi.mediumTypeface
                    setTextColor(palette.accent)
                })
            }
            AlookUi.addGroupRow(group, palette, row)
        }
        body.addView(group)
        panel.addView(body)
        outer.addView(panel, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        dialog.setContentView(outer)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.BOTTOM)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.28f)
        }
        dialog.show()
    }
}

internal fun Context.tr(zh: String, en: String): String = if (AlookLocale.isChinese(this)) zh else en
