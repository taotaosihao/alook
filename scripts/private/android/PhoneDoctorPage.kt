package ai.alook.android

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.provider.Settings
import android.view.ViewGroup
import android.widget.LinearLayout

class PhoneDoctorPage : Activity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        render()
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    private fun render() {
        val palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("手机诊断", "Device Diagnostics"),
            tr("权限、连接与虚拟屏实时状态", "Live status of permissions, connection, and virtual display"),
        ) { finish() }

        val accessOn = LocalControl.connected != null
        val notifyOn = PhoneControlService.canNotify(this)
        val notices = Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
            .orEmpty().contains(packageName)
        val machineOnline = AndroidMachine.online()
        val virtualRefusal = PhoneControlService.state.value.refusal
        val shizukuReason = ShizukuDisplay.unavailableReason()

        column.addView(AlookUi.sectionHeader(this, palette, tr("运行环境检查", "Environment Checks"), topMarginDp = 0))
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("无障碍服务", "Accessibility Service"),
                subtitle = if (accessOn) tr("LocalControl 已连接", "LocalControl connected") else tr("请在系统无障碍中启用 Alook", "Enable Alook in system Accessibility settings"),
                badgeText = if (accessOn) tr("已连接", "Connected") else tr("未启用", "Off"),
                badgeTone = if (accessOn) AlookTone.SUCCESS else AlookTone.WARNING,
                showChevron = false,
            ),
        )
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("应用通知", "App Notifications"),
                subtitle = if (notifyOn) tr("常驻急停与审批通知可用", "Emergency stop and approval alerts ready") else tr("未授权通知，无法启动控制", "Permission required to start phone control"),
                badgeText = if (notifyOn) tr("已允许", "Allowed") else tr("未允许", "Denied"),
                badgeTone = if (notifyOn) AlookTone.SUCCESS else AlookTone.WARNING,
                showChevron = false,
            ),
        )
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("通知访问权限", "Notification Listener"),
                subtitle = if (notices) tr("可读取与回复系统通知", "Can read and reply to system notifications") else tr("未授权（按需开启）", "Not granted (optional)"),
                badgeText = if (notices) tr("已允许", "Allowed") else tr("未允许", "Off"),
                badgeTone = if (notices) AlookTone.SUCCESS else AlookTone.NEUTRAL,
                showChevron = false,
            ),
        )
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = "Android Machine",
                subtitle = tr("状态：${AndroidMachine.status}", "Status: ${AndroidMachine.status}"),
                badgeText = if (machineOnline) tr("在线", "Online") else tr("离线", "Offline"),
                badgeTone = if (machineOnline) AlookTone.SUCCESS else AlookTone.NEUTRAL,
                showChevron = false,
            ),
        )
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("虚拟屏状态", "Virtual Display"),
                subtitle = virtualRefusal ?: tr("可用", "Available"),
                badgeText = if (virtualRefusal == null) tr("可用", "Ready") else tr("受限", "Limited"),
                badgeTone = if (virtualRefusal == null) AlookTone.SUCCESS else AlookTone.WARNING,
                showChevron = false,
            ),
        )
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("Shizuku 服务", "Shizuku Service"),
                subtitle = shizukuReason ?: tr("已连接并授权", "Connected and authorized"),
                badgeText = if (shizukuReason == null) tr("已连接", "Ready") else tr("未就绪", "Not Ready"),
                badgeTone = if (shizukuReason == null) AlookTone.SUCCESS else AlookTone.NEUTRAL,
                showChevron = false,
            ),
        )
        column.addView(group)

        column.addView(
            AlookUi.button(this, palette, tr("前往手机权限设置", "Open Phone Permissions"), style = "primary") {
                PhoneSettings.open(this, PhoneTool.PERMISSIONS)
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
    }
}
