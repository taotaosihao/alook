package ai.alook.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.text.format.DateFormat
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import android.widget.Toast
import androidx.core.location.LocationManagerCompat
import org.json.JSONObject
import java.time.LocalTime
import java.util.UUID

/** Creates or edits one rule. The chosen trigger decides which fields are shown. */
class PhoneRuleEditor : Activity() {
    companion object {
        private const val RULE = "rule"
        private const val LOCATION_REQUEST = 1
        private const val BACKGROUND_REQUEST = 2
        fun intent(context: Context, ruleId: String? = null): Intent =
            Intent(context, PhoneRuleEditor::class.java).putExtra(RULE, ruleId)
    }

    private lateinit var store: PhoneRuleStore
    private lateinit var palette: AlookPalette
    private lateinit var fields: LinearLayout
    private lateinit var botRow: TextView
    private lateinit var problemText: TextView
    private lateinit var locationText: TextView
    private var saved: JSONObject? = null
    private var form = RuleForm()
    private var bots: List<JSONObject>? = null
    private var botsLoading = false
    private var phoneControl = false
    private var includeSummary = false
    private var locating: CancellationSignal? = null

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = PhoneRuleStore(this)
        val id = intent.getStringExtra(RULE)
        if (id != null) {
            saved = store.rules().firstOrNull { it.getString("id") == id } ?: return finish()
            load(checkNotNull(saved))
        } else form = form.copy(botId = ScreenBotPreference.id(this))
        palette = alookPalette()
        build()
        loadBots()
    }

    private fun load(rule: JSONObject) {
        val selector = rule.getJSONObject("selector")
        val time = runCatching { LocalTime.parse(selector.optString("time")) }.getOrNull()
        val trigger = RuleTrigger.of(selector.getString("type")) ?: RuleTrigger.NOTIFICATION
        form = RuleForm(
            trigger = trigger,
            app = selector.optString("packageName").ifBlank { null },
            option = when (trigger) {
                RuleTrigger.CHARGING -> if (selector.optBoolean("charging")) 0 else 1
                RuleTrigger.BATTERY -> if (selector.optString("direction") == "below") 0 else 1
                RuleTrigger.WIFI, RuleTrigger.BLUETOOTH -> if (selector.optBoolean("connected")) 0 else 1
                RuleTrigger.HEADSET -> if (selector.optBoolean("plugged")) 0 else 1
                RuleTrigger.DISPLAY -> RuleForm.displayStates.indexOf(selector.optString("state")).coerceAtLeast(0)
                RuleTrigger.GEOFENCE -> if (selector.optBoolean("entering")) 0 else 1
                else -> 0
            },
            name = selector.optString("alias").ifBlank { selector.optString("ssid") }.ifBlank { selector.optString("deviceName") },
            percent = if (selector.has("percent")) selector.getInt("percent").toString() else "20",
            radius = if (selector.has("radiusMeters")) selector.getDouble("radiusMeters").toInt().toString() else "200",
            place = if (selector.has("latitude")) RulePlace(selector.getDouble("latitude"), selector.getDouble("longitude")) else null,
            hour = time?.hour ?: 8,
            minute = time?.minute ?: 0,
            instruction = rule.getString("instruction"),
            botId = rule.getString("botId"),
            cooldown = (rule.optLong("cooldownMs", 60_000L) / 1000).toString(),
        )
        phoneControl = rule.optBoolean("phoneControl")
        includeSummary = rule.optBoolean("includeSummary")
    }

    private fun label(text: String, parent: LinearLayout) {
        parent.addView(AlookUi.bodyText(this, palette, text).apply { setPadding(0, 0, 0, dp(6)) })
    }

    private fun input(parent: LinearLayout, title: String, value: String, number: Boolean = false, lines: Int = 1, changed: (String) -> Unit): EditText {
        label(title, parent)
        return AlookUi.inputField(this, palette, "", minLines = lines).apply {
            if (number) inputType = InputType.TYPE_CLASS_NUMBER
            else if (lines == 1) isSingleLine = true
            setText(value)
            contentDescription = title
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    changed(s?.toString().orEmpty())
                    problemText.visibility = android.view.View.GONE
                }
            })
            parent.addView(this, gap())
        }
    }

    private fun gap() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        bottomMargin = dp(12)
    }

    private fun options(vararg labels: String) {
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        labels.forEachIndexed { index, text ->
            row.addView(AlookUi.chip(this, palette, text, active = form.option == index) {
                form = form.copy(option = index)
                showFields()
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                if (index < labels.lastIndex) marginEnd = dp(8)
            })
        }
        fields.addView(row, gap())
    }

    private fun build() {
        val column = AlookUi.page(
            this,
            if (saved == null) tr("新增规则", "New rule") else tr("编辑规则", "Edit rule"),
            tr("事件只在这台手机上匹配", "Events are matched on this phone only"),
        ) { finish() }
        problemText = AlookUi.bodyText(this, palette, "").apply {
            setTextColor(palette.danger)
            visibility = android.view.View.GONE
            accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        column.addView(AlookUi.sectionHeader(this, palette, tr("当", "When"), topMarginDp = 0))
        fields = AlookUi.card(this, palette, paddingDp = 14)
        column.addView(fields)
        showFields()

        column.addView(AlookUi.sectionHeader(this, palette, tr("让助手做什么", "Then ask a bot")))
        val action = AlookUi.card(this, palette, paddingDp = 14)
        input(action, tr("指令", "Instruction"), form.instruction, lines = 3) { form = form.copy(instruction = it) }
        label(tr("助手", "Bot"), action)
        botRow = AlookUi.button(this, palette, "", style = "secondary") { chooseBot() }
        action.addView(botRow, gap())
        input(action, tr("两次触发至少间隔（秒）", "Minimum time between runs (seconds)"), form.cooldown, number = true) {
            form = form.copy(cooldown = it)
        }
        column.addView(action)
        val switches = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(switches, palette, AlookUi.toggleRow(this, palette, tr("允许使用手机工具", "Allow phone tools"),
            tr("触发时手机控制需已开启", "Phone control must be on when the rule runs"), phoneControl) { checked, _ -> phoneControl = checked })
        AlookUi.addGroupRow(switches, palette, AlookUi.toggleRow(this, palette, tr("附带通知内容", "Include the notification text"),
            tr("仅用于应用通知，默认不附带", "App notifications only. Off by default"), includeSummary) { checked, _ -> includeSummary = checked })
        column.addView(switches)

        column.addView(problemText)
        column.addView(AlookUi.button(this, palette, tr("保存", "Save"), style = "primary") { save() }, gap())
        showBot()
    }

    private fun showFields() {
        fields.removeAllViews()
        locating?.cancel()
        locating = null
        problemText.visibility = android.view.View.GONE
        fields.addView(AlookUi.button(this, palette, tr("${form.trigger.zh} ▾", "${form.trigger.en} ▾"), style = "secondary") { chooseTrigger() }, gap())
        when (form.trigger) {
            RuleTrigger.NOTIFICATION, RuleTrigger.APP -> {
                label(tr("应用", "App"), fields)
                val app = form.app
                fields.addView(AlookUi.button(this, palette, app?.let { ruleAppName(it) } ?: tr("选择应用", "Choose an app"), style = "secondary") { chooseApp() }, gap())
                if (form.trigger == RuleTrigger.NOTIFICATION) hint(tr("需要在手机权限中开启通知访问。", "Needs notification access in Phone permissions."))
                else hint(tr("需要在手机权限中开启无障碍。", "Needs accessibility in Phone permissions."))
            }
            RuleTrigger.TIMER -> {
                label(tr("每天", "Every day at"), fields)
                fields.addView(AlookUi.button(this, palette, ruleTime(form.hour, form.minute), style = "secondary") {
                    TimePickerDialog(this, { _, hour, minute ->
                        form = form.copy(hour = hour, minute = minute)
                        showFields()
                    }, form.hour, form.minute, DateFormat.is24HourFormat(this)).show()
                }, gap())
                hint(tr("手机休眠时可能晚几分钟。", "It can run a few minutes late while the phone sleeps."))
            }
            RuleTrigger.CHARGING -> options(tr("开始充电", "Starts charging"), tr("停止充电", "Stops charging"))
            RuleTrigger.BATTERY -> {
                options(tr("降到", "Drops to"), tr("升到", "Rises to"))
                input(fields, tr("电量百分比", "Battery percent"), form.percent, number = true) { form = form.copy(percent = it) }
            }
            RuleTrigger.WIFI -> {
                options(tr("已连接", "Connected"), tr("已断开", "Disconnected"))
                input(fields, tr("Wi-Fi 名称（留空表示任意）", "Wi-Fi name (empty for any)"), form.name) { form = form.copy(name = it) }
                hint(tr("指定名称时需要位置权限。", "A name needs the location permission."))
            }
            RuleTrigger.BLUETOOTH -> {
                options(tr("已连接", "Connected"), tr("已断开", "Disconnected"))
                input(fields, tr("设备名称（留空表示任意）", "Device name (empty for any)"), form.name) { form = form.copy(name = it) }
                hint(tr("需要蓝牙权限。", "Needs the Bluetooth permission."))
            }
            RuleTrigger.HEADSET -> options(tr("插入", "Plugged in"), tr("拔出", "Unplugged"))
            RuleTrigger.DISPLAY -> options(tr("亮屏", "Turns on"), tr("息屏", "Turns off"), tr("解锁", "Unlocked"))
            RuleTrigger.GEOFENCE -> geofence()
        }
    }

    private fun hint(text: String) {
        fields.addView(AlookUi.bodyText(this, palette, text))
    }

    private fun geofence() {
        options(tr("到达", "Arrive"), tr("离开", "Leave"))
        input(fields, tr("地点名称（会发给助手，坐标不会）", "Place name (sent to the bot; coordinates are not)"), form.name) { form = form.copy(name = it) }
        label(tr("位置：请到达该地点后获取", "Location: get it while you are at the place"), fields)
        locationText = AlookUi.bodyText(this, palette, placeText(), muted = false).apply { setPadding(0, 0, 0, dp(8)) }
        fields.addView(locationText)
        fields.addView(AlookUi.button(this, palette, if (form.place == null) tr("使用当前位置", "Use current location") else tr("改为当前位置", "Change to current location"), style = "secondary") { locate() }, gap())
        input(fields, tr("半径（米，50 到 10000）", "Radius (meters, 50 to 10000)"), form.radius, number = true) { form = form.copy(radius = it) }
        if (!hasPreciseBackgroundLocation()) {
            hint(tr("还需要「始终允许」位置权限，否则规则不会触发。", "This rule also needs location set to “Allow all the time”, or it will not run."))
            fields.addView(AlookUi.button(this, palette, tr("允许始终访问位置", "Allow location all the time"), style = "secondary") { allowBackground() }, gap())
        }
    }

    private fun placeText() = form.place?.let { "%.5f, %.5f".format(it.latitude, it.longitude) } ?: tr("尚未获取", "Not set")

    private fun hasLocation() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun allowBackground() {
        if (!hasLocation()) requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), BACKGROUND_REQUEST)
        else if (Build.VERSION.SDK_INT >= 29) requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), BACKGROUND_REQUEST)
    }

    @SuppressLint("MissingPermission")
    private fun locate() {
        if (!hasLocation()) {
            requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), LOCATION_REQUEST)
            return
        }
        val manager = getSystemService(LocationManager::class.java)
        val provider = listOf("fused", LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
            .firstOrNull { name -> runCatching { manager.isProviderEnabled(name) }.getOrDefault(false) }
        if (provider == null) {
            locationText.text = tr("定位服务已关闭，请在系统设置中开启", "Location is off. Turn it on in system settings")
            return
        }
        locating?.cancel()
        val signal = CancellationSignal()
        locating = signal
        locationText.text = tr("正在获取位置…", "Getting location…")
        LocationManagerCompat.getCurrentLocation(manager, provider, signal, mainExecutorCompat()) { location ->
            if (locating !== signal || isFinishing || isDestroyed) return@getCurrentLocation
            locating = null
            if (location == null) {
                locationText.text = tr("未能获取位置，请到开阔处重试", "Could not get a location. Try again with a clearer view of the sky")
                return@getCurrentLocation
            }
            form = form.copy(place = RulePlace(location.latitude, location.longitude))
            problemText.visibility = android.view.View.GONE
            locationText.text = placeText() + if (location.hasAccuracy()) tr(" · 误差约 ${location.accuracy.toInt()} 米", " · within about ${location.accuracy.toInt()} m") else ""
        }
    }

    private fun mainExecutorCompat() = java.util.concurrent.Executor { window.decorView.post(it) }

    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        val granted = results.firstOrNull() == PackageManager.PERMISSION_GRANTED
        PhoneRuleService.engine?.refresh()
        if (!granted) {
            Toast.makeText(this, tr("未获得权限，可在系统设置的应用权限中开启", "Permission not granted. You can allow it in the system app settings"), Toast.LENGTH_LONG).show()
            return
        }
        if (code == LOCATION_REQUEST) locate()
        else if (code == BACKGROUND_REQUEST && Manifest.permission.ACCESS_FINE_LOCATION in names) allowBackground()
        else if (form.trigger == RuleTrigger.GEOFENCE) showFields()
    }

    private fun chooseTrigger() {
        AlertDialog.Builder(this)
            .setTitle(tr("触发条件", "Trigger"))
            .setItems(RuleTrigger.entries.map { tr(it.zh, it.en) }.toTypedArray()) { _, index ->
                val next = RuleTrigger.entries[index]
                if (next != form.trigger) form = form.copy(trigger = next, option = 0, name = "")
                showFields()
            }
            .show()
    }

    private fun chooseApp() {
        val loading = AlertDialog.Builder(this).setMessage(tr("正在读取应用…", "Loading apps…")).show()
        Thread {
            val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            val apps = runCatching {
                packageManager.queryIntentActivities(launcher, 0).map { it.activityInfo.packageName to it.loadLabel(packageManager).toString() }
                    .distinctBy { it.first }.filter { it.first != packageName }.sortedBy { it.second.lowercase() }
            }.getOrDefault(emptyList())
            runOnUiThread {
                if (isFinishing || isDestroyed || !loading.isShowing) return@runOnUiThread
                loading.dismiss()
                pickApp(apps)
            }
        }.start()
    }

    private fun pickApp(apps: List<Pair<String, String>>) {
        var shown = apps
        val adapter = ArrayAdapter<String>(this, android.R.layout.simple_list_item_1)
        fun filter(text: String) {
            val query = text.trim()
            shown = apps.filter { query.isEmpty() || it.second.contains(query, true) || it.first.contains(query, true) }
            // Apps without a launcher icon can still post notifications, so a full package name works too.
            if (shown.isEmpty() && query.matches(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+"))) shown = listOf(query to query)
            adapter.clear()
            adapter.addAll(shown.map { if (it.first == it.second) it.first else "${it.second}\n${it.first}" })
        }
        val search = AlookUi.inputField(this, palette, tr("搜索应用名称或包名", "Search by name or package")).apply {
            isSingleLine = true
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) = filter(s?.toString().orEmpty())
            })
        }
        filter("")
        val list = ListView(this).apply { this.adapter = adapter }
        val view = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), 0)
            addView(search)
            addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(360)))
        }
        val dialog = AlertDialog.Builder(this).setTitle(tr("选择应用", "Choose an app")).setView(view)
            .setNegativeButton(tr("取消", "Cancel"), null).show()
        list.setOnItemClickListener { _, _, index, _ ->
            form = form.copy(app = shown[index].first)
            dialog.dismiss()
            showFields()
        }
    }

    private fun loadBots() {
        if (botsLoading) return
        botsLoading = true
        showBot()
        Thread {
            val loaded = runCatching { ScreenChats.ownBots(PersonalApi()) }.getOrNull()
            runOnUiThread {
                botsLoading = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                bots = loaded
                showBot()
            }
        }.start()
    }

    private fun showBot() {
        val list = bots
        val bot = list?.firstOrNull { it.getString("id") == form.botId }
        botRow.text = when {
            botsLoading -> tr("正在读取助手…", "Loading bots…")
            list == null -> tr("无法读取助手，点此重试", "Could not load bots. Tap to retry")
            bot != null -> "${bot.getString("name")} ▾"
            form.botId != null && saved != null -> tr("原助手已不可用，请重新选择 ▾", "The previous bot is gone. Choose another ▾")
            else -> tr("选择助手 ▾", "Choose a bot ▾")
        }
    }

    private fun chooseBot() {
        val list = bots ?: return loadBots()
        AlookUi.showBotPicker(
            activity = this,
            title = tr("选择助手", "Choose a bot"),
            bots = list.map {
                AlookBotItem(it.getString("id"), it.getString("name"), it.optString("description").ifBlank { tr("本人私聊助手", "Personal DM bot") }, online = true)
            },
            selectedId = form.botId,
            defaultId = ScreenBotPreference.id(this),
            showDefaultToggle = false,
            initialRememberDefault = false,
        ) { picked, _ ->
            form = form.copy(botId = picked.id)
            problemText.visibility = android.view.View.GONE
            showBot()
        }
    }

    private fun fail(message: String) {
        problemText.text = message
        problemText.visibility = android.view.View.VISIBLE
    }

    private fun save() {
        val known = bots
        if (known == null) {
            // Without the list the bot cannot be checked. An unchanged bot is safe to keep.
            if (saved == null || form.botId != saved?.getString("botId")) {
                fail(tr("还没有读取到助手，请检查网络后重试", "Bots are not loaded yet. Check the network and try again"))
                return
            }
        } else if (known.none { it.getString("id") == form.botId }) form = form.copy(botId = null)
        form.problem()?.let { return fail(tr(it.zh, it.en)) }
        val previous = saved
        val id = previous?.getString("id") ?: UUID.randomUUID().toString()
        if (previous == null && store.rules().size >= 100) return fail(tr("最多 100 条规则，请先删除不用的", "Up to 100 rules. Delete one first"))
        // A new revision makes the engine forget where it last saw this place.
        val revision = (previous?.optJSONObject("selector")?.optInt("revision", 0) ?: 0) + 1
        runCatching {
            store.save(
                JSONObject().put("id", id).put("enabled", previous?.optBoolean("enabled") ?: true)
                    .put("selector", JSONObject(form.selector(id, revision)))
                    .put("botId", form.botId).put("instruction", form.instruction.trim())
                    .put("includeSummary", includeSummary && form.trigger == RuleTrigger.NOTIFICATION)
                    .put("phoneControl", phoneControl).put("cooldownMs", form.cooldown.trim().toLong() * 1000),
            )
        }.onFailure { return fail(tr("保存失败，请重试", "Could not save. Try again")) }
        PhoneRuleService.engine?.refresh()
        Toast.makeText(this, if (PhoneRuleService.engine == null) tr("已保存。规则尚未运行，请点「运行规则」", "Saved. Rules are not running yet; tap “Start rules”") else tr("已保存", "Saved"), Toast.LENGTH_LONG).show()
        finish()
    }

    override fun onDestroy() {
        locating?.cancel()
        store.close()
        super.onDestroy()
    }
}

internal fun Context.ruleAppName(app: String): String = runCatching {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString()
}.getOrDefault(app)

/** One line that says when the rule runs. */
internal fun Context.ruleSummary(selector: JSONObject): String {
    fun choose(first: Boolean, a: String, b: String) = if (first) a else b
    val named = selector.optString("ssid").ifBlank { selector.optString("deviceName") }
    return when (RuleTrigger.of(selector.optString("type"))) {
        RuleTrigger.NOTIFICATION -> tr("收到「${ruleAppName(selector.optString("packageName"))}」的通知", "Notification from ${ruleAppName(selector.optString("packageName"))}")
        RuleTrigger.APP -> tr("打开「${ruleAppName(selector.optString("packageName"))}」", "${ruleAppName(selector.optString("packageName"))} opens")
        RuleTrigger.TIMER -> tr("每天 ${selector.optString("time")}", "Every day at ${selector.optString("time")}")
        RuleTrigger.CHARGING -> choose(selector.optBoolean("charging"), tr("开始充电", "Starts charging"), tr("停止充电", "Stops charging"))
        RuleTrigger.BATTERY -> choose(selector.optString("direction") == "below", tr("电量降到 ${selector.optInt("percent")}%", "Battery drops to ${selector.optInt("percent")}%"), tr("电量升到 ${selector.optInt("percent")}%", "Battery rises to ${selector.optInt("percent")}%"))
        RuleTrigger.WIFI -> "Wi-Fi " + named + " " + choose(selector.optBoolean("connected"), tr("已连接", "connected"), tr("已断开", "disconnected"))
        RuleTrigger.BLUETOOTH -> tr("蓝牙", "Bluetooth") + " " + named + " " + choose(selector.optBoolean("connected"), tr("已连接", "connected"), tr("已断开", "disconnected"))
        RuleTrigger.HEADSET -> choose(selector.optBoolean("plugged"), tr("插入耳机", "Headset plugged in"), tr("拔出耳机", "Headset unplugged"))
        RuleTrigger.DISPLAY -> when (selector.optString("state")) {
            "on" -> tr("亮屏", "Screen turns on")
            "off" -> tr("息屏", "Screen turns off")
            else -> tr("解锁", "Phone unlocked")
        }
        RuleTrigger.GEOFENCE -> choose(selector.optBoolean("entering"), tr("到达「${selector.optString("alias")}」", "Arrive at ${selector.optString("alias")}"), tr("离开「${selector.optString("alias")}」", "Leave ${selector.optString("alias")}"))
        null -> selector.optString("type")
    }.replace("  ", " ")
}
