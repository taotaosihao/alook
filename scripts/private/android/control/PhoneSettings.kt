package ai.alook.android

import android.app.Activity
import android.content.Intent
import android.widget.*

internal object PhoneSettings {
    fun add(activity: Activity, column: LinearLayout) {
        fun button(text: String, action: () -> Unit) { column.addView(Button(activity).apply { this.text = text; setOnClickListener { action() } }) }
        button(if (PhoneControlHost.screenBallEnabled(activity)) "关闭侧边快聊条" else "开启侧边快聊条") {
            PhoneControlHost.setScreenBall(activity, !PhoneControlHost.screenBallEnabled(activity)); activity.recreate()
        }
        button("快聊与默认助手") { activity.startActivity(Intent(activity, ScreenChatActivity::class.java)) }
        button("授权文件夹") { activity.startActivity(Intent(activity, StorageFolderPage::class.java)) }
        button("通知访问权限") { activity.startActivity(Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        button("手机规则") { activity.startActivity(Intent(activity, PhoneRulesActivity::class.java)) }
        button("Linux 与终端") { activity.startActivity(Intent(activity, LinuxManager::class.java)) }
        button("常用 Page 工具") { activity.startActivity(Intent(activity, ArtifactPins::class.java)) }
        button("手机诊断") { activity.startActivity(Intent(activity, PhoneDoctorPage::class.java)) }
        button("申请 Shizuku 权限") { runCatching { ShizukuDisplay.requestPermission(2) }.onFailure { Toast.makeText(activity, "先启动 Shizuku，再申请权限", Toast.LENGTH_LONG).show() } }
        val prefs = activity.getSharedPreferences("phone_display", 0)
        button(if (prefs.getBoolean("virtual", false)) "关闭虚拟屏（下次控制生效）" else "启用 Shizuku 虚拟屏（下次控制生效）") {
            LocalControl.connected?.stopListening()
            prefs.edit().putBoolean("virtual", !prefs.getBoolean("virtual", false)).apply(); activity.recreate()
        }
    }
}
