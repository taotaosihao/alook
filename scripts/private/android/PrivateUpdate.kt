package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.lang.ref.WeakReference
import java.net.URL
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal enum class UpdateStage { LOADING, CHECKING, READY, BROKEN, REFUSED }

/** One download. It goes on when its window is closed, and another window can show it. */
internal class UpdateDownload(val code: Int, val hash: String) {
    @Volatile var stage = UpdateStage.LOADING
    @Volatile var got = 0L
    /** Zero until the server has answered. */
    @Volatile var total = 0L
    @Volatile var stopped = false
    val ended get() = stage != UpdateStage.LOADING && stage != UpdateStage.CHECKING
    val percent get() = if (total <= 0) 0 else (got * 100 / total).toInt().coerceIn(0, 100)
    val size get() = String.format(Locale.ROOT, "%.1f / %.1f MB", got / 1e6, total / 1e6)

    /** Returns false when it was stopped. */
    fun copy(input: InputStream, output: OutputStream): Boolean {
        val piece = ByteArray(64 * 1024)
        while (!stopped) {
            val count = input.read(piece)
            if (count < 0) return true
            output.write(piece, 0, count)
            got += count
        }
        return false
    }
}

internal object PrivateUpdate {
    private const val origin = "https://agents.gewulogic.com"
    private const val MAX_BYTES = 128L * 1024 * 1024
    private const val DRAW_EVERY_MS = 200L
    private val busy = AtomicBoolean(false)
    private val main = Handler(Looper.getMainLooper())
    private var checked = false
    // Only used on the main thread.
    private var page = WeakReference<Activity>(null)
    private var download: UpdateDownload? = null
    private var window: AlertDialog? = null

    private fun read(path: String, max: Long, consume: (InputStream, Long) -> Unit) {
        val connection = URL(origin + path).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 12000
            connection.readTimeout = 30000
            connection.setRequestProperty("Accept-Encoding", "identity")
            check(connection.responseCode == 200 && connection.contentLengthLong in 1..max)
            connection.inputStream.use { consume(it, connection.contentLengthLong) }
        } finally {
            connection.disconnect()
        }
    }

    fun checkNow(activity: Activity, automatic: Boolean = false) {
        page = WeakReference(activity)
        download?.let {
            // By itself it only comes up when its end has not been seen yet.
            if (!automatic || it.ended && window?.ownerActivity !== activity) show(activity, it)
            return
        }
        if (automatic && checked) return
        if (!busy.compareAndSet(false, true)) return
        checked = true
        Thread {
            try {
                var manifest = JSONObject()
                read("/private-android/latest.json", 4096) { input, _ -> manifest = JSONObject(input.bufferedReader().readText()) }
                val code = manifest.getInt("code")
                val hash = manifest.getString("sha256")
                check(hash.matches(Regex("[a-f0-9]{64}")))
                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    if (code <= BuildConfig.VERSION_CODE) {
                        if (!automatic) Toast.makeText(activity, activity.tr("已是最新版本", "Alook is up to date"), Toast.LENGTH_SHORT).show()
                    } else {
                        AlertDialog.Builder(activity).setTitle(activity.tr("更新 Alook", "Update Alook"))
                            .setMessage(activity.tr("当前版本 ${BuildConfig.VERSION_NAME}，可更新至 0.1.$code。安装前将校验文件和应用签名。", "You have ${BuildConfig.VERSION_NAME}. 0.1.$code is available. The file and app signature are checked before installing."))
                            .setNegativeButton(activity.tr("稍后", "Later"), null)
                            .setPositiveButton(activity.tr("下载更新", "Download")) { _, _ -> start(activity, code, hash) }.show()
                    }
                }
            } catch (_: Exception) {
                if (!automatic) activity.runOnUiThread { Toast.makeText(activity, activity.tr("暂时无法检查更新", "Could not check for updates"), Toast.LENGTH_LONG).show() }
            } finally { busy.set(false) }
        }.start()
    }

    private fun start(activity: Activity, code: Int, hash: String) {
        if (download != null) return
        val task = UpdateDownload(code, hash)
        download = task
        show(activity, task)
        val app = activity.applicationContext
        Thread {
            val file = fileOf(app, code)
            var part: File? = null
            try {
                file.parentFile!!.mkdirs()
                file.parentFile!!.listFiles()?.filter { it != file }?.forEach { it.delete() }
                // It may be there from before, when the owner did not install it at once.
                if (!file.isFile || !isGenuine(app, file, task)) {
                    val fresh = File.createTempFile("Alook-", ".part.apk", file.parentFile).also { part = it }
                    read("/private-android/$code/Alook.apk", MAX_BYTES) { input, total ->
                        task.total = total
                        fresh.outputStream().use { task.copy(input, it) }
                    }
                    if (task.stopped) return@Thread
                    task.stage = UpdateStage.CHECKING
                    check(isGenuine(app, fresh, task) && fresh.renameTo(file))
                }
                task.stage = UpdateStage.READY
            } catch (_: Throwable) {
                // Errors too: otherwise it would say "checking" for ever.
                task.stage = if (task.stage == UpdateStage.CHECKING) UpdateStage.REFUSED else UpdateStage.BROKEN
            } finally {
                part?.delete()
                main.post { finished(task) }
            }
        }.start()
    }

    private fun fileOf(context: Context, code: Int) = File(File(context.cacheDir, "updates"), "Alook-$code.apk")

    @Suppress("DEPRECATION")
    private fun isGenuine(context: Context, file: File, task: UpdateDownload): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        DigestInputStream(file.inputStream(), digest).use { input ->
            val piece = ByteArray(64 * 1024)
            while (input.read(piece) >= 0) Unit
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != task.hash) return false
        val pm = context.packageManager
        val installed = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
        val apk = pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES) ?: return false
        return apk.packageName == context.packageName && apk.versionCode == task.code && task.code > installed.versionCode &&
            !installed.signatures.isNullOrEmpty() && installed.signatures.contentEquals(apk.signatures)
    }

    private fun finished(task: UpdateDownload) {
        val activity = page.get()?.takeUnless { it.isFinishing || it.isDestroyed } ?: return
        if (download !== task) return
        if (window?.ownerActivity !== activity) show(activity, task)
        if (task.stage == UpdateStage.READY) install(activity, task)
    }

    private fun install(activity: Activity, task: UpdateDownload) {
        runCatching {
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", fileOf(activity, task.code))
            activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.onFailure { Toast.makeText(activity, activity.tr("无法打开系统安装器", "Could not open the system installer"), Toast.LENGTH_LONG).show() }
    }

    private fun close() {
        // Its page may be gone already.
        runCatching { window?.dismiss() }
        window = null
    }

    internal fun show(activity: Activity, task: UpdateDownload) {
        close()
        val palette = activity.alookPalette()
        val text = AlookUi.bodyText(activity, palette, "", muted = false)
        val bar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            progressTintList = ColorStateList.valueOf(palette.accent)
            indeterminateTintList = ColorStateList.valueOf(palette.accent)
            progressBackgroundTintList = ColorStateList.valueOf(palette.accent)
        }
        val column = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(activity.dp(24), activity.dp(12), activity.dp(24), activity.dp(4))
            addView(text)
            addView(bar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = activity.dp(8) })
        }
        val dialog = AlertDialog.Builder(activity).setTitle("Alook 0.1.${task.code}").setView(column)
            .setNegativeButton(" ", null).setPositiveButton(" ", null)
            // "Back" only closes the window, the download goes on.
            .setOnCancelListener {
                window = null
                if (task.ended) download = null
            }.create()
        dialog.setOwnerActivity(activity)
        dialog.setCanceledOnTouchOutside(false)
        dialog.show()
        window = dialog
        val no = dialog.getButton(AlertDialog.BUTTON_NEGATIVE)
        val yes = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        no.setTextColor(palette.accent)
        yes.setTextColor(palette.accent)
        no.setOnClickListener {
            task.stopped = true
            download = null
            close()
        }
        yes.setOnClickListener {
            when (task.stage) {
                UpdateStage.LOADING, UpdateStage.CHECKING -> close()
                UpdateStage.READY -> install(activity, task)
                UpdateStage.BROKEN, UpdateStage.REFUSED -> {
                    download = null
                    start(activity, task.code, task.hash)
                }
            }
        }
        fun draw() {
            val stage = task.stage
            val going = !task.ended
            text.text = when (stage) {
                UpdateStage.LOADING -> if (task.total == 0L) activity.tr("正在连接…", "Connecting…") else activity.tr("正在下载 ${task.percent}%　${task.size}", "Downloading ${task.percent}%  ${task.size}")
                UpdateStage.CHECKING -> activity.tr("下载完成，正在校验文件和签名…", "Downloaded. Checking the file and its signature…")
                UpdateStage.READY -> activity.tr("已下载并通过校验，可以安装了。", "Downloaded and checked. Ready to install.")
                UpdateStage.BROKEN -> activity.tr("下载中断了，当前版本不受影响。", "The download broke off. The current version stays.")
                UpdateStage.REFUSED -> activity.tr("文件或签名校验没通过，没有安装，当前版本不受影响。", "The file or its signature did not pass the check. The current version stays.")
            }
            bar.visibility = if (going) View.VISIBLE else View.GONE
            bar.isIndeterminate = stage == UpdateStage.CHECKING || task.total == 0L
            bar.progress = task.percent
            no.text = if (going) activity.tr("取消下载", "Cancel") else activity.tr("稍后", "Later")
            yes.text = when {
                going -> activity.tr("后台下载", "Hide")
                stage == UpdateStage.READY -> activity.tr("安装", "Install")
                else -> activity.tr("重试", "Try again")
            }
        }
        column.post(object : Runnable {
            override fun run() {
                if (window !== dialog) return
                draw()
                column.postDelayed(this, DRAW_EVERY_MS)
            }
        })
        draw()
    }
}
