package ai.alook.android

import android.app.Activity
import android.content.res.Configuration
import android.graphics.Color
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.Navigation
import androidx.webkit.NavigationListener
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.math.roundToInt

internal class MainTools(
    private val activity: Activity,
    private val webView: WebView,
    private val resizeWebView: () -> Unit,
) {
    private var rail: LinearLayout? = null
    private var speech: CallSpeech? = null
    private var meetings: MeetingRecorder? = null
    private var legacyVisible = false
    private var opening = false
    private var closed = false
    private var script: ScriptHandler? = null
    private var listening = false
    private var navigating = false
    private var dark = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private var background = Color.parseColor(if (dark) MainActivity.COLOR_DARK else MainActivity.COLOR_LIGHT)
    private val rowHeight = (48 * activity.resources.displayMetrics.density).roundToInt()
    var reservedHeight = 0
        private set

    private val navigationListener = object : NavigationListener {
        override fun onNavigationCompleted(navigation: Navigation) {
            if (!closed && !isPhoneToolsPage(webView.url)) {
                setLegacyVisible(false)
                speech?.resetMediaVolume()
            }
        }
    }

    init {
        val origins = setOf(PHONE_TOOLS_ORIGIN)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "alookPhoneTools", origins) { view, message, origin, mainFrame, _ ->
                if (closed || activity.isDestroyed || activity.isFinishing || view !== webView ||
                    message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val action = message.data
                if (action == "hide-legacy-navigation" && mainFrame && origin.toString() == PHONE_TOOLS_ORIGIN) {
                    setLegacyVisible(false)
                    return@addWebMessageListener
                }
                if (!admitsPhoneToolsMessage(mainFrame, origin.toString(), view.url)) return@addWebMessageListener
                if (action == "show-legacy-navigation") setLegacyVisible(PersonalApi().bindSession() != null)
                else PhoneTool.fromAction(action)?.let { tool -> open { PhoneSettings.open(activity, tool) } }
            }
            listening = true
            speech = CallSpeech.attach(activity, webView)
            meetings = MeetingRecorder.attach(activity, webView)
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                script = WebViewCompat.addDocumentStartJavaScript(webView, LEGACY_NAVIGATION_SCRIPT, origins)
            }
        }
        if (script != null && WebViewFeature.isFeatureSupported(WebViewFeature.NAVIGATION_LISTENER)) {
            WebViewCompat.addNavigationListener(webView, navigationListener)
            navigating = true
        }
    }

    fun updateLayout(parent: ViewGroup, insets: WindowInsetsCompat?, height: Int): Int {
        val chrome = insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val total = rowHeight + (chrome?.bottom ?: 0)
        val show = legacyVisible && insets != null && chrome != null && parent is FrameLayout && isPhoneToolsPage(webView.url) &&
            !insets.isVisible(WindowInsetsCompat.Type.ime()) && total < height
        if (!show) {
            rail?.visibility = View.GONE
            reservedHeight = 0
            return 0
        }
        val bar = rail ?: createRail().also { rail = it }
        if (bar.parent !== parent) {
            (bar.parent as? ViewGroup)?.removeView(bar)
            parent.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, total, Gravity.BOTTOM))
        } else if (bar.layoutParams.height != total) {
            bar.layoutParams = (bar.layoutParams as FrameLayout.LayoutParams).apply { this.height = total }
        }
        bar.setPadding(checkNotNull(chrome).left, 0, chrome.right, chrome.bottom)
        bar.visibility = View.VISIBLE
        reservedHeight = total
        return reservedHeight
    }

    fun onResume() {
        opening = false
    }

    fun applyTheme(dark: Boolean, background: Int) {
        this.dark = dark
        this.background = background
        rail?.let(::paintRail)
    }

    fun close() {
        closed = true
        speech?.close()
        speech = null
        meetings?.close()
        meetings = null
        script?.remove()
        if (listening) WebViewCompat.removeWebMessageListener(webView, "alookPhoneTools")
        if (navigating) WebViewCompat.removeNavigationListener(webView, navigationListener)
        rail?.let { (it.parent as? ViewGroup)?.removeView(it) }
        rail = null
    }

    private fun open(action: () -> Unit) {
        if (opening || !activity.hasWindowFocus() || !isPhoneToolsPage(webView.url) || PersonalApi().bindSession() == null) return
        opening = true
        action()
    }

    private fun setLegacyVisible(visible: Boolean) {
        if (legacyVisible == visible) return
        legacyVisible = visible
        resizeWebView()
    }

    private fun createRail(): LinearLayout = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        ViewCompat.setAccessibilityPaneTitle(this, activity.tr("手机工具", "Phone Tools"))
        listOf(PersonalSettings.Page.DEVICES, PersonalSettings.Page.WORKBENCH, PersonalSettings.Page.SETTINGS).forEach { page ->
            addView(Button(activity, null, android.R.attr.borderlessButtonStyle).apply {
                text = activity.tr(page.titleZh, page.titleEn)
                isAllCaps = false
                setOnClickListener { open { PersonalSettings.open(activity, page) } }
            }, LinearLayout.LayoutParams(0, rowHeight, 1f))
        }
        paintRail(this)
    }

    private fun paintRail(bar: LinearLayout) {
        bar.setBackgroundColor(background)
        val foreground = if (dark) Color.WHITE else Color.rgb(32, 36, 42)
        for (index in 0 until bar.childCount) (bar.getChildAt(index) as Button).setTextColor(foreground)
    }

    companion object {
        private val LEGACY_NAVIGATION_SCRIPT = """
            (() => {
                if (window !== window.top || !window.alookPhoneTools) return;
                const bridge = window.alookPhoneTools;
                let shown;
                let scheduled = false;
                const report = (show) => {
                    if (show === shown) return;
                    shown = show;
                    bridge.postMessage(show ? "show-legacy-navigation" : "hide-legacy-navigation");
                };
                const refresh = () => {
                    scheduled = false;
                    const provided = document.documentElement?.hasAttribute("data-alook-phone-tools");
                    report(!provided && /^\/c(?:\/|${'$'})/.test(location.pathname) &&
                        Boolean(document.querySelector('[data-slot="community-main-motion"], [data-testid="community-user-bar-name"]')));
                    if (provided) observer.disconnect();
                };
                const schedule = () => {
                    if (scheduled) return;
                    scheduled = true;
                    requestAnimationFrame(refresh);
                };
                const observer = new MutationObserver(schedule);
                observer.observe(document, {childList: true, subtree: true, attributes: true, attributeFilter: ["data-alook-phone-tools"]});
                window.addEventListener("pageshow", schedule);
                window.addEventListener("pagehide", () => report(false));
                window.addEventListener("popstate", schedule);
                window.navigation?.addEventListener("currententrychange", schedule);
                schedule();
            })();
        """.trimIndent()
    }
}
