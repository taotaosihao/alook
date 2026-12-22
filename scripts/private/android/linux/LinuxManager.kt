package ai.alook.android

import android.app.Activity
import android.os.Bundle
import android.widget.*
import kotlinx.coroutines.*

class LinuxManager : Activity() {
    private lateinit var linux: PhoneLinux
    private val scope = MainScope()
    private var command: Job? = null
    override fun onCreate(state: Bundle?) {
        super.onCreate(state); linux = PhoneLinux(this)
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; phoneInsets() }
        val status = TextView(this).apply { text = if(linux.available) "ARM64 Linux · ${if(linux.installed) "已安装" else "尚未安装"}" else "当前包缺少 Linux 启动器" }; layout.addView(status)
        val input = EditText(this).apply { hint = "Linux 命令"; setText("uname -m; pwd; python3 -V; git --version") }; layout.addView(input)
        val output = TextView(this).apply { setTextIsSelectable(true) }
        fun run(action: suspend () -> String) {
            if(command?.isActive == true) return
            command = scope.launch { status.text = "运行中"; try { output.text = action(); status.text = "已完成" } catch(e: CancellationException) { status.text = "已取消"; throw e } catch(e: Exception) { status.text = "未完成"; output.text = e.message } }
        }
        fun button(label: String, action: () -> Unit) { layout.addView(Button(this).apply { text = label; setOnClickListener { action() } }) }
        button("安装 Ubuntu、Python3 与 Git") { run { linux.install(); "安装完成，工作目录 /work" } }
        button("运行命令") { val text = input.text.toString(); run { linux.run(text) } }
        val packages = EditText(this).apply { hint = "额外 apt 包名（空格分隔）" }; layout.addView(packages)
        button("安装软件包") { val names = packages.text.toString(); run { linux.packages(names) } }
        button("取消并回收进程") { linux.cancel(); command?.cancel() }
        layout.addView(output); setContentView(ScrollView(this).apply { addView(layout) })
    }
    override fun onDestroy() { linux.close(); scope.cancel(); super.onDestroy() }
}
