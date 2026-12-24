package ai.alook.android

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.InputFilter
import android.text.InputType
import android.view.GestureDetector
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

internal class VncViewer(private val activity: Activity, private val connection: VncConnection) {
    private data class Frame(val width: Int, val height: Int, val pixels: IntArray)

    suspend fun show() = coroutineScope {
        val done = CompletableDeferred<Unit>()
        val frames = Channel<Frame>(Channel.CONFLATED)
        val dialog = Dialog(activity).apply {
            requestWindowFeature(Window.FEATURE_NO_TITLE)
            setOnDismissListener { done.complete(Unit) }
        }
        val layout = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            phoneInsets()
        }
        val toolbar = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
        layout.addView(toolbar)
        toolbar.addView(TextView(activity).apply { text = "Linux 窗口" }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))

        val screen = VncScreen(activity, connection)
        val connecting = TextView(activity).apply { text = "正在连接 Linux 窗口…" }
        val viewport = FrameLayout(activity).apply {
            addView(screen, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(connecting, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        }
        val keys = LinearLayout(activity)
        listOf("Esc" to 0xff1b, "Tab" to 0xff09, "⌫" to 0xff08, "回车" to 0xff0d,
            "←" to 0xff51, "↑" to 0xff52, "↓" to 0xff54, "→" to 0xff53).forEach { (name, code) ->
            keys.addView(button(name) { connection.key(code) })
        }
        keys.addView(button("Ctrl+C") { connection.key('c'.code, listOf(0xffe3)) }, 2)
        val keyBar = HorizontalScrollView(activity).apply {
            visibility = View.GONE
            isHorizontalScrollBarEnabled = false
            addView(keys)
        }

        val input = EditText(activity).apply {
            hint = "输入文字"
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_SEND
            filters = arrayOf(InputFilter.LengthFilter(4096))
        }
        fun sendText() {
            connection.type(input.text.toString())
            input.text.clear()
        }
        input.setOnEditorActionListener { _, action, _ ->
            if (action != EditorInfo.IME_ACTION_SEND) return@setOnEditorActionListener false
            sendText()
            true
        }
        val inputRow = LinearLayout(activity).apply {
            visibility = View.GONE
            addView(input, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(button("发送文字", ::sendText))
        }
        val keyboard = button("键盘") {
            val ime = activity.getSystemService(InputMethodManager::class.java)
            if (inputRow.visibility == View.VISIBLE) {
                ime.hideSoftInputFromWindow(input.windowToken, 0)
                inputRow.visibility = View.GONE
                screen.requestFocus()
            } else {
                inputRow.visibility = View.VISIBLE
                input.requestFocus()
                input.post { ime.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT) }
            }
        }.apply { isEnabled = false }
        toolbar.addView(keyboard)
        toolbar.addView(button("关闭窗口") { dialog.dismiss() })
        layout.addView(viewport, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        layout.addView(keyBar)
        layout.addView(inputRow)
        dialog.setContentView(layout)

        launch {
            for (frame in frames) {
                screen.present(frame.width, frame.height, frame.pixels)
                if (connecting.visibility == View.VISIBLE) {
                    connecting.visibility = View.GONE
                    keyBar.visibility = View.VISIBLE
                    keyboard.isEnabled = true
                    screen.requestFocus()
                }
            }
        }
        launch {
            try {
                connection.run { width, height, pixels -> frames.trySend(Frame(width, height, pixels)) }
            } catch (_: IOException) {
                done.completeExceptionally(IOException("Linux 窗口已断开，可重新打开窗口"))
            }
        }
        try {
            dialog.show()
            dialog.window?.apply {
                setLayout(MATCH_PARENT, MATCH_PARENT)
                setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            }
            done.await()
        } finally {
            done.complete(Unit)
            frames.cancel()
            try {
                connection.close()
            } finally {
                dialog.dismiss()
            }
        }
    }

    private fun button(label: String, action: () -> Unit) = Button(activity).apply {
        text = label
        setAllCaps(false)
        setOnClickListener { action() }
    }
}

private class VncScreen(activity: Activity, private val connection: VncConnection) : View(activity) {
    private var image: Bitmap? = null
    private val bounds = RectF()
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private var zoom = 1f
    private var panX = 0f
    private var panY = 0f
    private var held = false
    private var lastX = 0
    private var lastY = 0
    private var scaling = false

    init {
        isFocusableInTouchMode = true
        contentDescription = "Linux 窗口图像"
    }

    private val pinch = ScaleGestureDetector(activity, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        private var focusX = 0f
        private var focusY = 0f

        override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
            focusX = detector.focusX - width / 2f
            focusY = detector.focusY - height / 2f
            return true
        }

        override fun onScale(detector: ScaleGestureDetector): Boolean {
            val next = (zoom * detector.scaleFactor).coerceIn(1f, 4f)
            val change = next / zoom
            val nextX = detector.focusX - width / 2f
            val nextY = detector.focusY - height / 2f
            panX = nextX - (focusX - panX) * change
            panY = nextY - (focusY - panY) * change
            focusX = nextX
            focusY = nextY
            zoom = next
            fit()
            invalidate()
            return true
        }
    }).apply { isQuickScaleEnabled = false }

    private val gestures = GestureDetector(activity, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent): Boolean = true
        override fun onSingleTapUp(event: MotionEvent): Boolean {
            if (bounds.contains(event.x, event.y)) {
                performClick()
                click(event, 1)
            }
            return true
        }
        override fun onLongPress(event: MotionEvent) {
            if (bounds.contains(event.x, event.y)) click(event, 4)
        }
        override fun onScroll(start: MotionEvent?, current: MotionEvent, dx: Float, dy: Float): Boolean {
            if (start != null && !held && bounds.contains(start.x, start.y)) {
                pointer(start, 1)
                held = true
            }
            if (held) pointer(current, 1)
            return held
        }
    })

    fun present(width: Int, height: Int, pixels: IntArray) {
        var bitmap = image
        if (bitmap == null || bitmap.width != width || bitmap.height != height) {
            bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            image = bitmap
            zoom = 1f
            panX = 0f
            panY = 0f
            fit()
        }
        bitmap.setPixels(pixels, 0, width, 0, 0, width, height)
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) = fit()

    private fun fit() {
        val bitmap = image ?: return
        val scale = minOf(width.toFloat() / bitmap.width, height.toFloat() / bitmap.height) * zoom
        val halfWidth = bitmap.width * scale / 2f
        val halfHeight = bitmap.height * scale / 2f
        val limitX = (halfWidth - width / 2f).coerceAtLeast(0f)
        val limitY = (halfHeight - height / 2f).coerceAtLeast(0f)
        panX = panX.coerceIn(-limitX, limitX)
        panY = panY.coerceIn(-limitY, limitY)
        val centerX = width / 2f + panX
        val centerY = height / 2f + panY
        bounds.set(centerX - halfWidth, centerY - halfHeight, centerX + halfWidth, centerY + halfHeight)
    }

    override fun onDraw(canvas: Canvas) {
        image?.let { canvas.drawBitmap(it, null, bounds, paint) }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (image == null) return false
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            scaling = false
            requestFocus()
        }
        if (event.actionMasked == MotionEvent.ACTION_POINTER_DOWN && !scaling) {
            val cancelled = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
            gestures.onTouchEvent(cancelled)
            cancelled.recycle()
            release()
            scaling = true
        }
        pinch.onTouchEvent(event)
        if (!scaling) gestures.onTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) release()
        return true
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun click(event: MotionEvent, buttons: Int) {
        pointer(event, buttons)
        pointer(event, 0)
    }

    private fun pointer(event: MotionEvent, buttons: Int) {
        val bitmap = image ?: return
        lastX = ((event.x - bounds.left) * bitmap.width / bounds.width()).toInt().coerceIn(0, bitmap.width - 1)
        lastY = ((event.y - bounds.top) * bitmap.height / bounds.height()).toInt().coerceIn(0, bitmap.height - 1)
        connection.pointer(lastX, lastY, buttons)
    }

    private fun release() {
        if (held) connection.pointer(lastX, lastY, 0)
        held = false
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (image == null) return super.onKeyDown(keyCode, event)
        val code = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> 0xff51
            KeyEvent.KEYCODE_DPAD_UP -> 0xff52
            KeyEvent.KEYCODE_DPAD_RIGHT -> 0xff53
            KeyEvent.KEYCODE_DPAD_DOWN -> 0xff54
            KeyEvent.KEYCODE_DEL -> 0xff08
            KeyEvent.KEYCODE_FORWARD_DEL -> 0xffff
            KeyEvent.KEYCODE_ENTER -> 0xff0d
            KeyEvent.KEYCODE_TAB -> 0xff09
            KeyEvent.KEYCODE_ESCAPE -> 0xff1b
            else -> {
                val unicode = event.getUnicodeChar(event.metaState and (KeyEvent.META_CTRL_MASK or KeyEvent.META_ALT_MASK).inv())
                if (unicode == 0) return super.onKeyDown(keyCode, event)
                RfbProtocol.textKey(unicode)
            }
        }
        connection.key(code, listOfNotNull(0xffe3.takeIf { event.isCtrlPressed }, 0xffe9.takeIf { event.isAltPressed },
            0xffe1.takeIf { event.isShiftPressed }))
        return true
    }
}
