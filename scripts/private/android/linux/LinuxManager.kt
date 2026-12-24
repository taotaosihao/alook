package ai.alook.android

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class LinuxManager : Activity() {
    companion object {
        internal const val DESKTOP = "alook-linux-desktop"
    }

    private lateinit var linux: PhoneLinux
    private val scope = MainScope()
    private var command: Job? = null
    private var window: Job? = null

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        linux = PhoneLinux(this)
        val palette = alookPalette()
        val desktop = intent.getBooleanExtra(DESKTOP, false)
        val column = AlookUi.page(
            this,
            if (desktop) tr("Linux 窗口", "Linux Window") else tr("Linux 终端", "Linux Terminal"),
            tr("ARM64 Ubuntu 私有运行环境", "Private ARM64 Ubuntu runtime"),
        ) { finish() }

        val hero = AlookUi.card(this, palette)
        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(10)
            }
        }
        headerRow.addView(TextView(this).apply {
            text = if (linux.available) "ARM64 Linux" else tr("缺少 Linux 启动器", "Linux Launcher Missing")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        val statusPill = AlookUi.pill(
            this,
            palette,
            if (!linux.available) tr("不可用", "Unavailable") else if (linux.installed) tr("已安装", "Installed") else tr("未安装", "Not installed"),
            if (!linux.available) AlookTone.DANGER else if (linux.installed) AlookTone.SUCCESS else AlookTone.WARNING,
        )
        headerRow.addView(statusPill)
        hero.addView(headerRow)

        val output = TextView(this).apply {
            text = tr("等待命令输出…", "Waiting for command output…")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = AlookUi.monoTypeface
            setTextColor(palette.foreground)
            setLineSpacing(0f, 1.35f)
            setTextIsSelectable(true)
        }

        val windowAction = AlookUi.button(this, palette, tr("打开 Linux 窗口", "Open Linux Window"), style = if (desktop) "primary" else "secondary") {}
        fun refreshWindowAction() {
            windowAction.text = if (linux.desktopInstalled) tr("打开 Linux 窗口", "Open Linux Window") else tr("安装图形窗口软件包", "Install Desktop Packages")
            AlookUi.styleButton(
                windowAction,
                palette,
                if (desktop) "primary" else "secondary",
                enabled = linux.available && linux.installed,
            )
        }

        fun run(action: suspend () -> String): Job? {
            if (command?.isCompleted == false) return null
            AlookUi.styleButton(windowAction, palette, if (desktop) "primary" else "secondary", enabled = false)
            return scope.launch {
                AlookUi.updatePill(statusPill, palette, tr("运行中", "Running"), AlookTone.ACTIVE)
                try {
                    output.text = action()
                    AlookUi.updatePill(statusPill, palette, tr("已完成", "Done"), AlookTone.SUCCESS)
                } catch (cancelled: CancellationException) {
                    AlookUi.updatePill(statusPill, palette, tr("已取消", "Cancelled"), AlookTone.NEUTRAL)
                    throw cancelled
                } catch (failure: Exception) {
                    AlookUi.updatePill(statusPill, palette, tr("未完成", "Failed"), AlookTone.DANGER)
                    output.text = failure.message ?: tr("执行失败", "Execution failed")
                } finally {
                    refreshWindowAction()
                }
            }.also { command = it }
        }

        if (!linux.installed) {
            hero.addView(
                AlookUi.button(this, palette, tr("安装 Ubuntu、Python3 与 Git", "Install Ubuntu, Python 3 & Git"), style = "primary") {
                    run { linux.install(); tr("安装完成，工作目录 /work", "Installed. Working directory: /work") }
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(8)
                },
            )
        }

        windowAction.setOnClickListener {
            if (linux.desktopInstalled) {
                window = run {
                    linux.openWindow { client ->
                        withContext(Dispatchers.Main) { VncViewer(this@LinuxManager, client).show() }
                    }
                    tr("Linux 窗口已关闭", "Linux window closed")
                }
            } else {
                run { linux.installDesktop(); tr("图形窗口软件包已安装", "Desktop packages installed") }
            }
        }
        hero.addView(
            windowAction,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            },
        )
        refreshWindowAction()

        hero.addView(
            AlookUi.button(this, palette, tr("取消并回收进程", "Cancel & Reclaim Process"), style = "danger") {
                if (command !== window) linux.cancel()
                command?.cancel()
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        column.addView(hero)

        if (!desktop) {
            column.addView(AlookUi.sectionHeader(this, palette, tr("命令行执行", "Command Execution")))
            val cmdCard = AlookUi.card(this, palette, paddingDp = 14)
            val input = AlookUi.inputField(this, palette, tr("Linux 命令", "Linux command"), minLines = 2).apply {
                typeface = AlookUi.monoTypeface
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
                setText("uname -m; pwd; python3 -V; git --version")
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(10)
                }
            }
            cmdCard.addView(input)
            cmdCard.addView(
                AlookUi.button(this, palette, tr("运行命令", "Run Command"), style = "primary") {
                    val text = input.text.toString()
                    run { linux.run(text) }
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
            column.addView(cmdCard)

            column.addView(AlookUi.sectionHeader(this, palette, tr("软件包管理", "Packages")))
            val pkgCard = AlookUi.card(this, palette, paddingDp = 14)
            val packages = AlookUi.inputField(this, palette, tr("额外 apt 包名（空格分隔）", "Extra apt packages (space-separated)"), minLines = 1).apply {
                isSingleLine = true
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(10)
                }
            }
            pkgCard.addView(packages)
            pkgCard.addView(
                AlookUi.button(this, palette, tr("安装软件包", "Install Packages"), style = "secondary") {
                    val names = packages.text.toString()
                    run { linux.packages(names) }
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
            column.addView(pkgCard)
        }

        column.addView(AlookUi.sectionHeader(this, palette, tr("终端输出", "Output")))
        val outCard = AlookUi.card(this, palette, paddingDp = 14).apply {
            background = AlookUi.rounded(palette.secondary, dpF(14f), palette.border, dp(1).coerceAtLeast(1))
        }
        outCard.addView(output)
        column.addView(outCard)
    }

    override fun onStop() {
        window?.cancel()
        super.onStop()
    }

    override fun onDestroy() {
        scope.cancel()
        linux.close()
        super.onDestroy()
    }
}
