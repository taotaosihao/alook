package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.text.Editable
import android.text.TextWatcher
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import android.widget.ListView

/** Lets the owner choose one of the apps on this phone. */
internal fun chooseApp(activity: Activity, palette: AlookPalette, onChosen: (String) -> Unit) {
    val loading = AlertDialog.Builder(activity).setMessage(activity.tr("正在读取应用…", "Loading apps…")).show()
    Thread {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val packages = activity.packageManager
        val apps = runCatching {
            packages.queryIntentActivities(launcher, 0).map { it.activityInfo.packageName to it.loadLabel(packages).toString() }
                .distinctBy { it.first }.filter { it.first != activity.packageName }.sortedBy { it.second.lowercase() }
        }.getOrDefault(emptyList())
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed || !loading.isShowing) return@runOnUiThread
            loading.dismiss()
            pickApp(activity, palette, apps, onChosen)
        }
    }.start()
}

private fun pickApp(activity: Activity, palette: AlookPalette, apps: List<Pair<String, String>>, onChosen: (String) -> Unit) {
    var shown = apps
    val adapter = ArrayAdapter<String>(activity, android.R.layout.simple_list_item_1)
    fun filter(text: String) {
        val query = text.trim()
        shown = apps.filter { query.isEmpty() || it.second.contains(query, true) || it.first.contains(query, true) }
        // Apps without a launcher icon can still post notifications, so a full package name works too.
        if (shown.isEmpty() && query.matches(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+"))) shown = listOf(query to query)
        adapter.clear()
        adapter.addAll(shown.map { if (it.first == it.second) it.first else "${it.second}\n${it.first}" })
    }
    val search = AlookUi.inputField(activity, palette, activity.tr("搜索应用名称或包名", "Search by name or package")).apply {
        isSingleLine = true
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = filter(s?.toString().orEmpty())
        })
    }
    filter("")
    val list = ListView(activity).apply { this.adapter = adapter }
    val view = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(activity.dp(20), activity.dp(12), activity.dp(20), 0)
        addView(search)
        addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dp(360)))
    }
    val dialog = AlertDialog.Builder(activity).setTitle(activity.tr("选择应用", "Choose an app")).setView(view)
        .setNegativeButton(activity.tr("取消", "Cancel"), null).show()
    list.setOnItemClickListener { _, _, index, _ ->
        dialog.dismiss()
        onChosen(shown[index].first)
    }
}
