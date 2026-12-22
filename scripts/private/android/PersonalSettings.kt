package ai.alook.android

import android.Manifest
import android.app.*
import android.app.job.*
import android.content.*
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.*
import android.view.*
import android.widget.*
import java.util.concurrent.atomic.AtomicBoolean

class PersonalSettings : Activity() {
    private lateinit var column: LinearLayout
    private lateinit var alerts: Button
    private fun button(label: String, action: () -> Unit): Button {
        val view = Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { action() }
        }
        column.addView(view)
        return view
    }
    private fun label(value: String, size: Float) {
        column.addView(TextView(this).apply {
            text = value
            textSize = size
            setTextColor(Color.rgb(32, 36, 42))
            setPadding(0, 22, 0, 22)
        })
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dp = resources.displayMetrics.density.toInt()
        column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24*dp, 42*dp, 24*dp, 34*dp)
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(Color.rgb(250,246,238))
            addView(column)
        })
        label("Alook · 手机设置", 24f)
        label("agents.gewulogic.com  ·  ${BuildConfig.VERSION_NAME}", 14f)
        button("打开 Alook") { startActivity(Intent(this, MainActivity::class.java)); finish() }
        button("检查更新") { PrivateUpdate.checkNow(this) }
        AndroidMachine.resume(this)
        val state = button("连接 Android Machine") { AndroidMachine.resume(this,true) }
        val status = TextView(this).apply { setTextColor(Color.DKGRAY) }
        column.addView(status)
        fun refresh() {
            if (isFinishing || isDestroyed) return
            val listening = LocalControl.connected?.listeningTo.orEmpty()
            status.text = "Android · ${Build.MODEL}  ${AndroidMachine.status}  ${AndroidMachine.machineId.takeLast(6)}\n" +
                if (listening.isEmpty()) "私聊控制关闭" else "正在监听本人和 $listening 的私聊"
            state.isEnabled = !AndroidMachine.online()
            status.postDelayed({ refresh() },1000)
        }
        refresh()
        label("未读提醒", 18f)
        label("启用后由系统定期检查私服，通常每 15 分钟或更久一次。提醒不显示消息正文。", 14f)
        alerts = button("启用提醒") {
            if (enabled()) setAlerts(false)
            else if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 11)
            else setAlerts(true)
        }
        alerts.text = if (enabled()) "关闭提醒" else "启用提醒"
        PhoneSettings.add(this, column)
        label("手机操作", 18f)
        label("Android 14 及以上。启用无障碍与通知后，可在所选助手私聊发送手机任务。普通读屏、点击、输入和跨应用连续执行；写文件、回复通知和更改设置需要逐次确认。常驻通知可随时停止，锁屏即停。",14f)
        button("系统无障碍设置") { startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        button("本机操作") {
            val actions = arrayOf("截图预览","点击","滑动","返回","回到桌面")
            AlertDialog.Builder(this).setTitle("选择本机操作").setItems(actions) { _, index ->
                when(index) {
                    1 -> ask("点击位置","横坐标 纵坐标") { runAction("tap $it") }
                    2 -> ask("滑动路径","起点X 起点Y 终点X 终点Y") { runAction("swipe $it") }
                    else -> runAction(mapOf(0 to "screenshot",3 to "back",4 to "home").getValue(index))
                }
            }.show()
        }
        fun choose(listen: Boolean) {
            val api = PersonalApi()
            Thread {
                try {
                    val bots = api.request("bots").getJSONArray("bots")
                    val names = Array(bots.length()) { bots.getJSONObject(it).getString("name") }
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        AlertDialog.Builder(this).setTitle("选择私聊助手").setItems(names) { _, index ->
                            val bot = bots.getJSONObject(index)
                            if (listen) {
                                val service = LocalControl.connected
                                if (Build.VERSION.SDK_INT < 34 || service == null || !AndroidMachine.authorized() || bot.getString("ownerUserId")!=AndroidMachine.owner)
                                    Toast.makeText(this,"请连接本机、启用无障碍并选择自己的助手",Toast.LENGTH_LONG).show()
                                else service.listen(api,bot.getString("id"),names[index])
                            } else ask("发送至 ${names[index]} 的私聊","描述手机任务，截图需另行确认") {
                                runAction(it, api, bot.getString("id"), names[index])
                            }
                        }.show()
                    }
                } catch (_: Exception) {
                    runOnUiThread { Toast.makeText(this,"请检查登录和网络", Toast.LENGTH_LONG).show() }
                }
            }.start()
        }
        button("启用普通私聊控制") { choose(true) }
        button("请助手操作本机") { choose(false) }
        button("停止手机操作") {
            LocalControl.connected?.stopListening()
            Toast.makeText(this, "已停止手机操作", Toast.LENGTH_SHORT).show()
        }
        button("发送本机测试通知") { InboxJob.notify(this, true) }
    }

    private fun ask(title: String, hint: String, submit: (String) -> Unit) {
        val input = EditText(this).apply {
            this.hint = hint
            filters = arrayOf(android.text.InputFilter.LengthFilter(300))
            isSingleLine = true
        }
        val prompt = AlertDialog.Builder(this).setTitle(title).setView(input)
            .setNegativeButton("取消",null).setPositiveButton("确认") { _, _ ->
                val task = input.text.toString().trim()
                if (task.isNotBlank()) submit(task)
            }.show()
    }

    private fun runAction(command: String, api: PersonalApi? = null, bot: String = "", name: String = "") {
        val service = LocalControl.connected
        if (service == null || Build.VERSION.SDK_INT < 34) {
            Toast.makeText(this, "需 Android 14 以上，请先启用 Alook 无障碍", Toast.LENGTH_LONG).show()
            return
        }
        service.begin(command,api,bot,name)
    }

    private fun enabled() = getSystemService(JobScheduler::class.java).getPendingJob(112) != null
    private fun setAlerts(on: Boolean) {
        val jobs = getSystemService(JobScheduler::class.java)
        if (on) jobs.schedule(JobInfo.Builder(112, ComponentName(this, InboxJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(900000L).setPersisted(true).build())
        else {
            jobs.cancel(112)
            getSystemService(NotificationManager::class.java).cancel(112)
        }
        alerts.text = if (enabled()) "关闭提醒" else "启用提醒"
    }
    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        if (code == 11 && results.firstOrNull() == PackageManager.PERMISSION_GRANTED) setAlerts(true)
    }
}

class InboxJob : JobService() {
    private var pending = AtomicBoolean()
    override fun onStartJob(params: JobParameters): Boolean {
        val active = AtomicBoolean(true)
        pending = active
        Thread {
            val unread = runCatching {
                val items = PersonalApi().request("users/me/attention?limit=1").getJSONArray("scopes")
                (0 until items.length()).any {
                    val s = items.getJSONObject(it)
                    s.optBoolean("ordinaryUnread") || s.optInt("attentionCount") > 0
                }
            }.getOrNull()
            Handler(mainLooper).post {
                if (active.getAndSet(false)) {
                    if (unread == true) notify(this, false)
                    else if (unread == false) getSystemService(NotificationManager::class.java).cancel(112)
                    jobFinished(params, false)
                }
            }
        }.start()
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean { pending.set(false); return false }
    companion object {
        fun notify(ctx: Context, test: Boolean) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (!nm.areNotificationsEnabled()) {
                if (test) Toast.makeText(ctx, "请先允许通知", Toast.LENGTH_SHORT).show()
                return
            }
            if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel("personal", "私服提醒", NotificationManager.IMPORTANCE_DEFAULT))
            val tap = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val notice = androidx.core.app.NotificationCompat.Builder(ctx, "personal")
                .setSmallIcon(android.R.drawable.ic_dialog_email).setContentTitle("Alook")
                .setContentText(if (test) "测试通知" else "有未读消息，点击查看")
                .setContentIntent(tap).setOnlyAlertOnce(true).setAutoCancel(true).build()
            nm.notify(if (test) 113 else 112, notice)
        }
    }
}
