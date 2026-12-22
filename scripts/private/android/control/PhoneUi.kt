package ai.alook.android

import android.view.View
import android.view.WindowInsets

internal fun View.phoneInsets() {
    val density = resources.displayMetrics.density
    val margin = (16*density).toInt()
    setPadding(margin, margin, margin, margin)
    setOnApplyWindowInsetsListener { view, insets ->
        val edges = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        view.setPadding(margin + edges.left, margin + edges.top, margin + edges.right, margin + edges.bottom)
        insets
    }
    requestApplyInsets()
}
