package ai.alook.android

import android.app.Activity
import android.os.Bundle
import android.provider.Settings
import android.widget.TextView

class PhoneDoctorPage : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val notices = Settings.Secure.getString(contentResolver, "enabled_notification_listeners").orEmpty().contains(packageName)
        setContentView(TextView(this).apply {
            phoneInsets(); textSize = 17f
            text = "手机诊断\n\n无障碍：${if (LocalControl.connected != null) "已连接" else "未启用"}\n通知：${if (PhoneControlService.canNotify(this@PhoneDoctorPage)) "已允许" else "未允许"}\n通知访问：${if (notices) "已允许" else "未允许"}\n设备：${AndroidMachine.status}\n虚拟屏：${PhoneControlService.state.value.refusal ?: "可用"}\nShizuku：${ShizukuDisplay.unavailableReason() ?: "已连接"}"
        })
    }
}
