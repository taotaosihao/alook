package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.provider.Settings
import android.text.InputFilter
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.doOnAttach

internal enum class AlookTone { NEUTRAL, ACTIVE, SUCCESS, WARNING, DANGER }

internal data class AlookBotItem(
    val id: String,
    val name: String,
    val subtitle: String,
    val online: Boolean = true,
)

/** Small at first so the page behind stays readable, taller once a conversation is going on, never above the keyboard's free space. */
internal fun floatingSheetHeight(screenHeightPx: Int, availablePx: Int, minHeightPx: Int, conversing: Boolean): Int =
    (screenHeightPx * (if (conversing) 58 else 36) / 100).coerceAtLeast(minHeightPx).coerceAtMost(availablePx.coerceAtLeast(1))

internal data class AlookPalette(
    val dark: Boolean,
    val canvas: Int,
    val card: Int,
    val secondary: Int,
    val muted: Int,
    val border: Int,
    val divider: Int,
    val foreground: Int,
    val mutedForeground: Int,
    val primary: Int,
    val primaryForeground: Int,
    val accent: Int,
    val accentSoft: Int,
    val success: Int,
    val successSoft: Int,
    val warning: Int,
    val warningSoft: Int,
    val danger: Int,
    val dangerSoft: Int,
    val offline: Int,
    val ripple: Int,
) {
    fun toneForeground(tone: AlookTone): Int = when (tone) {
        AlookTone.NEUTRAL -> mutedForeground
        AlookTone.ACTIVE -> accent
        AlookTone.SUCCESS -> success
        AlookTone.WARNING -> warning
        AlookTone.DANGER -> danger
    }

    fun toneBackground(tone: AlookTone): Int = when (tone) {
        AlookTone.NEUTRAL -> secondary
        AlookTone.ACTIVE -> accentSoft
        AlookTone.SUCCESS -> successSoft
        AlookTone.WARNING -> warningSoft
        AlookTone.DANGER -> dangerSoft
    }

    fun toneDot(tone: AlookTone): Int = when (tone) {
        AlookTone.NEUTRAL -> offline
        AlookTone.ACTIVE -> accent
        AlookTone.SUCCESS -> success
        AlookTone.WARNING -> warning
        AlookTone.DANGER -> danger
    }
}

internal fun alookPaletteFor(dark: Boolean): AlookPalette = if (dark) {
    AlookPalette(
        dark = true,
        canvas = 0xFF141210.toInt(),
        card = 0xFF1F1C19.toInt(),
        secondary = 0xFF2A2622.toInt(),
        muted = 0xFF332E29.toInt(),
        border = 0xFF36312C.toInt(),
        divider = 0xFF2C2824.toInt(),
        foreground = 0xFFEDE9E2.toInt(),
        mutedForeground = 0xFF9E968C.toInt(),
        primary = 0xFFE8E2D7.toInt(),
        primaryForeground = 0xFF1A1815.toInt(),
        accent = 0xFF8C97D4.toInt(),
        accentSoft = 0xFF24273A.toInt(),
        success = 0xFF6BB78B.toInt(),
        successSoft = 0xFF1B2E23.toInt(),
        warning = 0xFFD4A359.toInt(),
        warningSoft = 0xFF33291A.toInt(),
        danger = 0xFFE07168.toInt(),
        dangerSoft = 0xFF38211F.toInt(),
        offline = 0xFF7D7770.toInt(),
        ripple = 0x22EDE9E2,
    )
} else {
    AlookPalette(
        dark = false,
        canvas = 0xFFFAF6EE.toInt(),
        card = 0xFFFFFFFF.toInt(),
        secondary = 0xFFF3EFE6.toInt(),
        muted = 0xFFEBE5D9.toInt(),
        border = 0xFFE2DCD0.toInt(),
        divider = 0xFFECE7DC.toInt(),
        foreground = 0xFF1A242D.toInt(),
        mutedForeground = 0xFF636B73.toInt(),
        primary = 0xFF1F2A33.toInt(),
        primaryForeground = 0xFFFAF8F4.toInt(),
        accent = 0xFF5561A8.toInt(),
        accentSoft = 0xFFEEF0FA.toInt(),
        success = 0xFF2B7A50.toInt(),
        successSoft = 0xFFE6F3EC.toInt(),
        warning = 0xFF9A6824.toInt(),
        warningSoft = 0xFFF8EFE0.toInt(),
        danger = 0xFFB83A31.toInt(),
        dangerSoft = 0xFFFAEAE8.toInt(),
        offline = 0xFF7A756E.toInt(),
        ripple = 0x1A1F2A33,
    )
}

internal fun Context.isDarkTheme(): Boolean =
    resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

internal fun Context.alookPalette(): AlookPalette = alookPaletteFor(isDarkTheme())

internal fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

internal fun Context.dpF(value: Float): Float = value * resources.displayMetrics.density

internal fun Context.animationsEnabled(): Boolean = runCatching {
    Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
}.getOrDefault(true)

internal fun View.phoneInsets() {
    val margin = context.dp(16)
    setPadding(margin, margin, margin, margin)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        setOnApplyWindowInsetsListener { view, insets ->
            val edges = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            view.setPadding(margin + edges.left, margin + edges.top, margin + edges.right, margin + edges.bottom)
            insets
        }
        requestApplyInsets()
    }
}

internal object AlookUi {
    val mediumTypeface: Typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    val regularTypeface: Typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    val monoTypeface: Typeface = Typeface.MONOSPACE

    fun applyWindowChrome(activity: Activity, palette: AlookPalette) {
        val window = activity.window
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = palette.canvas
            window.navigationBarColor = palette.canvas
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val appearance = if (palette.dark) 0 else {
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            }
            window.decorView.doOnAttach { view ->
                view.windowInsetsController?.setSystemBarsAppearance(
                    appearance,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                )
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            @Suppress("DEPRECATION")
            val flags = if (palette.dark) 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = flags
        }
    }

    fun rounded(
        fill: Int,
        radiusPx: Float,
        stroke: Int = Color.TRANSPARENT,
        strokePx: Int = 0,
    ): GradientDrawable = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = radiusPx
        if (strokePx > 0 && stroke != Color.TRANSPARENT) setStroke(strokePx, stroke)
    }

    fun ripple(
        fill: Int,
        radiusPx: Float,
        rippleColor: Int,
        stroke: Int = Color.TRANSPARENT,
        strokePx: Int = 0,
    ): Drawable {
        val content = rounded(fill, radiusPx, stroke, strokePx)
        val mask = rounded(Color.WHITE, radiusPx)
        return RippleDrawable(ColorStateList.valueOf(rippleColor), content, mask)
    }

    fun dot(context: Context, sizeDp: Int, color: Int): View = View(context).apply {
        val size = context.dp(sizeDp)
        layoutParams = LinearLayout.LayoutParams(size, size)
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color)
        }
    }

    fun updateDot(view: View, color: Int) {
        (view.background as? GradientDrawable)?.setColor(color)
    }

    fun pill(
        context: Context,
        palette: AlookPalette,
        text: String,
        tone: AlookTone = AlookTone.NEUTRAL,
        showDot: Boolean = true,
    ): LinearLayout {
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = rounded(palette.toneBackground(tone), context.dpF(999f))
            setPadding(context.dp(10), context.dp(4), context.dp(10), context.dp(4))
        }
        if (showDot) {
            val dotView = dot(context, 6, palette.toneDot(tone)).apply {
                (layoutParams as LinearLayout.LayoutParams).marginEnd = context.dp(6)
            }
            row.addView(dotView)
        }
        val label = TextView(context).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = mediumTypeface
            setTextColor(palette.toneForeground(tone))
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
        }
        row.addView(label)
        return row
    }

    fun updatePill(pill: LinearLayout, palette: AlookPalette, text: String, tone: AlookTone) {
        (pill.background as? GradientDrawable)?.setColor(palette.toneBackground(tone))
        val hasDot = pill.childCount >= 2
        if (hasDot) updateDot(pill.getChildAt(0), palette.toneDot(tone))
        val label = pill.getChildAt(if (hasDot) 1 else 0) as? TextView ?: return
        label.text = text
        label.setTextColor(palette.toneForeground(tone))
    }

    fun page(
        activity: Activity,
        title: String,
        subtitle: String? = null,
        onBack: (() -> Unit)? = { activity.finish() },
    ): LinearLayout {
        val palette = activity.alookPalette()
        applyWindowChrome(activity, palette)

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(palette.canvas)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val topBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(palette.canvas)
            setPadding(activity.dp(12), activity.dp(8), activity.dp(16), activity.dp(8))
        }
        if (onBack != null) {
            val backButton = TextView(activity).apply {
                text = "←"
                contentDescription = activity.tr("返回", "Back")
                gravity = Gravity.CENTER
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
                setTextColor(palette.foreground)
                background = ripple(Color.TRANSPARENT, activity.dpF(10f), palette.ripple)
                layoutParams = LinearLayout.LayoutParams(activity.dp(44), activity.dp(44)).apply {
                    marginEnd = activity.dp(4)
                }
                setOnClickListener { onBack() }
            }
            topBar.addView(backButton)
        }
        val titleColumn = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleColumn.addView(TextView(activity).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            typeface = mediumTypeface
            letterSpacing = -0.015f
            setTextColor(palette.foreground)
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
        })
        if (!subtitle.isNullOrBlank()) {
            titleColumn.addView(TextView(activity).apply {
                text = subtitle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                typeface = regularTypeface
                setTextColor(palette.mutedForeground)
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
            })
        }
        topBar.addView(titleColumn)
        root.addView(topBar)
        root.addView(divider(activity, palette))

        val content = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(activity.dp(16), activity.dp(16), activity.dp(16), activity.dp(24))
        }
        val scroll = ScrollView(activity).apply {
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            addView(content, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener { _, insets ->
                val edges = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                topBar.setPadding(
                    activity.dp(12) + edges.left,
                    activity.dp(8) + edges.top,
                    activity.dp(16) + edges.right,
                    activity.dp(8),
                )
                content.setPadding(
                    activity.dp(16) + edges.left,
                    activity.dp(16),
                    activity.dp(16) + edges.right,
                    activity.dp(24) + edges.bottom,
                )
                insets
            }
            root.requestApplyInsets()
        }

        activity.setContentView(root)
        return content
    }

    fun divider(context: Context, palette: AlookPalette, insetStartDp: Int = 0): View = View(context).apply {
        setBackgroundColor(palette.divider)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, context.dp(1).coerceAtLeast(1)).apply {
            if (insetStartDp > 0) marginStart = context.dp(insetStartDp)
        }
    }

    fun sectionHeader(context: Context, palette: AlookPalette, title: String, topMarginDp: Int = 16): TextView =
        TextView(context).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = mediumTypeface
            letterSpacing = 0.02f
            setTextColor(palette.mutedForeground)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = context.dp(topMarginDp)
                bottomMargin = context.dp(8)
                marginStart = context.dp(4)
            }
        }

    fun card(context: Context, palette: AlookPalette, paddingDp: Int = 16): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(palette.card, context.dpF(14f), palette.border, context.dp(1).coerceAtLeast(1))
            val pad = context.dp(paddingDp)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = context.dp(12)
            }
        }

    fun groupCard(context: Context, palette: AlookPalette): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(palette.card, context.dpF(14f), palette.border, context.dp(1).coerceAtLeast(1))
            clipToOutline = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = context.dp(12)
            }
        }

    fun addGroupRow(group: LinearLayout, palette: AlookPalette, row: View) {
        if (group.childCount > 0) {
            group.addView(divider(group.context, palette, insetStartDp = 16))
        }
        group.addView(row)
    }

    fun actionRow(
        context: Context,
        palette: AlookPalette,
        title: String,
        subtitle: String? = null,
        badgeText: String? = null,
        badgeTone: AlookTone = AlookTone.NEUTRAL,
        showChevron: Boolean = true,
        onClick: (() -> Unit)? = null,
    ): LinearLayout {
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = context.dp(54)
            setPadding(context.dp(16), context.dp(12), context.dp(14), context.dp(12))
            if (onClick != null) {
                background = ripple(Color.TRANSPARENT, 0f, palette.ripple)
                isClickable = true
                isFocusable = true
                setOnClickListener { onClick() }
            }
        }
        val textCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = context.dp(12)
            }
        }
        textCol.addView(TextView(context).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = mediumTypeface
            setTextColor(palette.foreground)
        })
        if (!subtitle.isNullOrBlank()) {
            textCol.addView(TextView(context).apply {
                text = subtitle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                typeface = regularTypeface
                setTextColor(palette.mutedForeground)
                setLineSpacing(0f, 1.25f)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply { topMargin = context.dp(2) }
            })
        }
        row.addView(textCol)
        if (!badgeText.isNullOrBlank()) {
            row.addView(pill(context, palette, badgeText, badgeTone, showDot = true).apply {
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply {
                    if (showChevron) marginEnd = context.dp(8)
                }
            })
        }
        if (showChevron) {
            row.addView(TextView(context).apply {
                text = "›"
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
                setTextColor(palette.mutedForeground)
            })
        }
        return row
    }

    fun button(
        context: Context,
        palette: AlookPalette,
        label: String,
        style: String = "secondary",
        onClick: () -> Unit,
    ): TextView {
        val view = TextView(context).apply {
            text = label
            gravity = Gravity.CENTER
            minimumHeight = context.dp(48)
            setPadding(context.dp(16), context.dp(12), context.dp(16), context.dp(12))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = mediumTypeface
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }
        styleButton(view, palette, style, enabled = true)
        return view
    }

    fun styleButton(view: TextView, palette: AlookPalette, style: String, enabled: Boolean) {
        view.isEnabled = enabled
        val radius = view.context.dpF(10f)
        val strokePx = view.context.dp(1).coerceAtLeast(1)
        if (!enabled) {
            view.setTextColor(palette.mutedForeground)
            view.background = rounded(palette.muted, radius, palette.border, strokePx)
            return
        }
        when (style) {
            "primary" -> {
                view.setTextColor(palette.primaryForeground)
                view.background = ripple(palette.primary, radius, palette.ripple)
            }
            "danger" -> {
                view.setTextColor(palette.danger)
                view.background = ripple(palette.dangerSoft, radius, palette.ripple, palette.danger, strokePx)
            }
            "danger-solid" -> {
                view.setTextColor(Color.WHITE)
                view.background = ripple(palette.danger, radius, palette.ripple)
            }
            "ghost" -> {
                view.setTextColor(palette.foreground)
                view.background = ripple(Color.TRANSPARENT, radius, palette.ripple)
            }
            else -> {
                view.setTextColor(palette.foreground)
                view.background = ripple(palette.secondary, radius, palette.ripple, palette.border, strokePx)
            }
        }
    }

    fun chip(
        context: Context,
        palette: AlookPalette,
        label: String,
        active: Boolean = false,
        onClick: () -> Unit,
    ): TextView = TextView(context).apply {
        text = label
        gravity = Gravity.CENTER
        minimumHeight = context.dp(38)
        setPadding(context.dp(12), context.dp(6), context.dp(12), context.dp(6))
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        typeface = mediumTypeface
        setSingleLine()
        isClickable = true
        isFocusable = true
        styleChip(this, palette, active)
        setOnClickListener { onClick() }
    }

    fun styleChip(view: TextView, palette: AlookPalette, active: Boolean) {
        val radius = view.context.dpF(999f)
        val strokePx = view.context.dp(1).coerceAtLeast(1)
        if (active) {
            view.setTextColor(palette.primaryForeground)
            view.background = ripple(palette.primary, radius, palette.ripple)
        } else {
            view.setTextColor(palette.foreground)
            view.background = ripple(palette.secondary, radius, palette.ripple, palette.border, strokePx)
        }
    }

    fun bodyText(context: Context, palette: AlookPalette, text: String, muted: Boolean = true): TextView =
        TextView(context).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = regularTypeface
            setLineSpacing(0f, 1.4f)
            setTextColor(if (muted) palette.mutedForeground else palette.foreground)
        }

    fun inputField(context: Context, palette: AlookPalette, hint: String, minLines: Int = 1): EditText =
        EditText(context).apply {
            this.hint = hint
            setHintTextColor(palette.mutedForeground)
            setTextColor(palette.foreground)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = regularTypeface
            setLineSpacing(0f, 1.35f)
            this.minLines = minLines
            gravity = if (minLines > 1) Gravity.TOP or Gravity.START else Gravity.CENTER_VERTICAL or Gravity.START
            background = rounded(
                palette.secondary,
                context.dpF(10f),
                palette.border,
                context.dp(1).coerceAtLeast(1),
            )
            setPadding(context.dp(12), context.dp(12), context.dp(12), context.dp(12))
        }

    fun promptInput(
        activity: Activity,
        title: String,
        hint: String,
        maxLength: Int = 300,
        positiveLabel: String? = null,
        submit: (String) -> Unit,
    ) {
        val palette = activity.alookPalette()
        val container = FrameLayout(activity).apply {
            setPadding(activity.dp(20), activity.dp(12), activity.dp(20), activity.dp(4))
        }
        val input = inputField(activity, palette, hint, minLines = 1).apply {
            filters = arrayOf(InputFilter.LengthFilter(maxLength))
            isSingleLine = true
        }
        container.addView(input, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        AlertDialog.Builder(activity)
            .setTitle(title)
            .setView(container)
            .setNegativeButton(activity.tr("取消", "Cancel"), null)
            .setPositiveButton(positiveLabel ?: activity.tr("确认", "Confirm")) { _, _ ->
                val task = input.text.toString().trim()
                if (task.isNotBlank()) submit(task)
            }
            .show()
    }

    fun toggleSwitch(context: Context, palette: AlookPalette, checked: Boolean): FrameLayout {
        val track = FrameLayout(context).apply {
            layoutParams = LinearLayout.LayoutParams(context.dp(40), context.dp(24))
        }
        val thumb = View(context)
        track.addView(thumb, FrameLayout.LayoutParams(context.dp(18), context.dp(18)))
        updateToggleSwitch(track, palette, checked)
        return track
    }

    fun updateToggleSwitch(toggle: FrameLayout, palette: AlookPalette, checked: Boolean) {
        val context = toggle.context
        val strokePx = context.dp(1).coerceAtLeast(1)
        toggle.background = rounded(
            fill = if (checked) palette.primary else palette.muted,
            radiusPx = context.dpF(999f),
            stroke = if (checked) Color.TRANSPARENT else palette.border,
            strokePx = if (checked) 0 else strokePx,
        )
        val thumb = toggle.getChildAt(0) ?: return
        thumb.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (checked) palette.primaryForeground else palette.card)
        }
        val lp = (thumb.layoutParams as FrameLayout.LayoutParams).apply {
            gravity = Gravity.CENTER_VERTICAL or if (checked) Gravity.END else Gravity.START
            marginStart = context.dp(3)
            marginEnd = context.dp(3)
        }
        thumb.layoutParams = lp
    }

    fun toggleRow(
        context: Context,
        palette: AlookPalette,
        title: String,
        subtitle: String? = null,
        checked: Boolean,
        onToggle: (Boolean, FrameLayout) -> Unit,
    ): LinearLayout {
        var current = checked
        val switchView = toggleSwitch(context, palette, current)
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = context.dp(54)
            setPadding(context.dp(16), context.dp(12), context.dp(16), context.dp(12))
            background = ripple(Color.TRANSPARENT, 0f, palette.ripple)
            isClickable = true
            isFocusable = true
            setOnClickListener {
                current = !current
                updateToggleSwitch(switchView, palette, current)
                onToggle(current, switchView)
            }
        }
        val textCol = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = context.dp(12)
            }
        }
        textCol.addView(TextView(context).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = mediumTypeface
            setTextColor(palette.foreground)
        })
        if (!subtitle.isNullOrBlank()) {
            textCol.addView(TextView(context).apply {
                text = subtitle
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                typeface = regularTypeface
                setTextColor(palette.mutedForeground)
                setLineSpacing(0f, 1.25f)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply { topMargin = context.dp(2) }
            })
        }
        row.addView(textCol)
        row.addView(switchView)
        return row
    }

    fun segmentedTabs(
        context: Context,
        palette: AlookPalette,
        leftLabel: String,
        rightLabel: String,
        selectedRight: Boolean,
        onSelect: (Boolean) -> Unit,
    ): LinearLayout {
        val bar = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            background = rounded(palette.secondary, context.dpF(12f), palette.border, context.dp(1).coerceAtLeast(1))
            val pad = context.dp(3)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = context.dp(14)
            }
        }
        fun tab(label: String, active: Boolean, isRight: Boolean): TextView = TextView(context).apply {
            text = label
            gravity = Gravity.CENTER
            minimumHeight = context.dp(38)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = if (active) mediumTypeface else regularTypeface
            setTextColor(if (active) palette.foreground else palette.mutedForeground)
            background = if (active) {
                rounded(palette.card, context.dpF(9f), palette.border, context.dp(1).coerceAtLeast(1))
            } else {
                ripple(Color.TRANSPARENT, context.dpF(9f), palette.ripple)
            }
            if (active) elevation = context.dpF(1f)
            isClickable = !active
            isFocusable = !active
            if (!active) setOnClickListener { onSelect(isRight) }
        }
        bar.addView(tab(leftLabel, !selectedRight, false), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(View(context), LinearLayout.LayoutParams(context.dp(4), 1))
        bar.addView(tab(rightLabel, selectedRight, true), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        return bar
    }

    fun showBotPicker(
        activity: Activity,
        title: String,
        bots: List<AlookBotItem>,
        selectedId: String?,
        defaultId: String?,
        showDefaultToggle: Boolean,
        initialRememberDefault: Boolean,
        onCancel: (() -> Unit)? = null,
        onSelect: (AlookBotItem, Boolean) -> Unit,
    ) {
        if (activity.isFinishing || activity.isDestroyed) return
        val palette = activity.alookPalette()
        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setCanceledOnTouchOutside(true)

        var rememberDefault = initialRememberDefault
        var picked = false
        dialog.setOnDismissListener { if (!picked) onCancel?.invoke() }

        val outer = FrameLayout(activity).apply {
            setBackgroundColor(Color.TRANSPARENT)
            setPadding(activity.dp(10), activity.dp(10), activity.dp(10), activity.dp(10))
            setOnClickListener { dialog.dismiss() }
        }
        val panel = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(palette.canvas, activity.dpF(20f), palette.border, activity.dp(1).coerceAtLeast(1))
            elevation = activity.dpF(12f)
            isClickable = true
            isFocusable = true
        }

        val handleWrap = FrameLayout(activity).apply {
            setPadding(0, activity.dp(8), 0, activity.dp(4))
            addView(
                View(activity).apply { background = rounded(palette.border, activity.dpF(99f)) },
                FrameLayout.LayoutParams(activity.dp(34), activity.dp(4), Gravity.CENTER),
            )
        }
        panel.addView(handleWrap)

        val header = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(activity.dp(16), activity.dp(2), activity.dp(10), activity.dp(10))
        }
        header.addView(TextView(activity).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = activity.dp(8)
            }
        })
        header.addView(pill(activity, palette, activity.tr("${bots.size} 个助手", "${bots.size} bots"), AlookTone.NEUTRAL, showDot = false))
        header.addView(View(activity), LinearLayout.LayoutParams(0, 1, 1f))
        header.addView(TextView(activity).apply {
            text = "✕"
            contentDescription = activity.tr("关闭", "Close")
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTextColor(palette.mutedForeground)
            background = ripple(Color.TRANSPARENT, activity.dpF(10f), palette.ripple)
            layoutParams = LinearLayout.LayoutParams(activity.dp(36), activity.dp(36))
            setOnClickListener { dialog.dismiss() }
        })
        panel.addView(header)
        panel.addView(divider(activity, palette))

        val body = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(activity.dp(14), activity.dp(12), activity.dp(14), activity.dp(14))
        }

        if (bots.isEmpty()) {
            body.addView(bodyText(activity, palette, activity.tr("当前账号暂无可用助手，请先在 Alook 中创建助手或检查登录状态。", "No assistants available for this account. Create one in Alook or check your sign-in status.")).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = activity.dp(12)
                }
            })
            body.addView(
                button(activity, palette, activity.tr("知道了", "Got it"), style = "secondary") { dialog.dismiss() },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
        } else {
            val listGroup = groupCard(activity, palette).apply {
                (layoutParams as LinearLayout.LayoutParams).bottomMargin = if (showDefaultToggle) activity.dp(10) else 0
            }
            for (bot in bots) {
                val isSelected = bot.id == selectedId
                val isDefault = bot.id == defaultId
                val row = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = activity.dp(58)
                    setPadding(activity.dp(12), activity.dp(10), activity.dp(14), activity.dp(10))
                    background = ripple(
                        if (isSelected) palette.accentSoft else Color.TRANSPARENT,
                        0f,
                        palette.ripple,
                    )
                    isClickable = true
                    isFocusable = true
                    setOnClickListener {
                        picked = true
                        dialog.dismiss()
                        onSelect(bot, rememberDefault)
                    }
                }

                val avatarBox = FrameLayout(activity).apply {
                    layoutParams = LinearLayout.LayoutParams(activity.dp(38), activity.dp(38)).apply {
                        marginEnd = activity.dp(12)
                    }
                }
                val initial = bot.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "A"
                val circle = TextView(activity).apply {
                    text = initial
                    gravity = Gravity.CENTER
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                    typeface = mediumTypeface
                    setTextColor(if (isSelected) palette.accent else palette.foreground)
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(if (isSelected) palette.card else palette.secondary)
                        setStroke(activity.dp(1).coerceAtLeast(1), if (isSelected) palette.accent else palette.border)
                    }
                }
                avatarBox.addView(circle, FrameLayout.LayoutParams(activity.dp(36), activity.dp(36), Gravity.CENTER))
                val statusDot = View(activity).apply {
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(if (bot.online) palette.success else palette.offline)
                        setStroke(activity.dp(2), palette.card)
                    }
                }
                avatarBox.addView(statusDot, FrameLayout.LayoutParams(activity.dp(10), activity.dp(10), Gravity.BOTTOM or Gravity.END))
                row.addView(avatarBox)

                val infoCol = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                        marginEnd = activity.dp(8)
                    }
                }
                val nameLine = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                }
                nameLine.addView(TextView(activity).apply {
                    text = bot.name
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                    typeface = mediumTypeface
                    setTextColor(palette.foreground)
                    setSingleLine()
                    ellipsize = TextUtils.TruncateAt.END
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        if (isDefault) marginEnd = activity.dp(6)
                    }
                })
                if (isDefault) {
                    nameLine.addView(TextView(activity).apply {
                        text = activity.tr("默认", "Default")
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                        typeface = mediumTypeface
                        setTextColor(palette.accent)
                        background = rounded(palette.accentSoft, activity.dpF(999f))
                        setPadding(activity.dp(7), activity.dp(2), activity.dp(7), activity.dp(2))
                    })
                }
                infoCol.addView(nameLine)
                infoCol.addView(TextView(activity).apply {
                    text = bot.subtitle
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    typeface = regularTypeface
                    setTextColor(palette.mutedForeground)
                    setSingleLine()
                    ellipsize = TextUtils.TruncateAt.END
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        topMargin = activity.dp(2)
                    }
                })
                row.addView(infoCol)

                if (isSelected) {
                    row.addView(TextView(activity).apply {
                        text = "✓"
                        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
                        typeface = mediumTypeface
                        setTextColor(palette.accent)
                    })
                }
                addGroupRow(listGroup, palette, row)
            }

            val maxListHeight = (activity.resources.displayMetrics.heightPixels * 0.42f).toInt().coerceAtLeast(activity.dp(200))
            val scroll = ScrollView(activity).apply {
                isVerticalScrollBarEnabled = false
                addView(listGroup, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
            val listLp = if (bots.size > 4) {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, maxListHeight)
            } else {
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
            body.addView(scroll, listLp)

            if (showDefaultToggle) {
                val toggleCard = groupCard(activity, palette).apply {
                    (layoutParams as LinearLayout.LayoutParams).apply {
                        topMargin = activity.dp(10)
                        bottomMargin = 0
                    }
                }
                toggleCard.addView(
                    toggleRow(
                        activity,
                        palette,
                        title = activity.tr("设为默认助手", "Set as default"),
                        subtitle = activity.tr("记住本次选择，用于侧边快聊与系统分享", "Remember for quick chat and system share"),
                        checked = rememberDefault,
                    ) { checked, _ ->
                        rememberDefault = checked
                    },
                )
                body.addView(toggleCard)
            }
        }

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
