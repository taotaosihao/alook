package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal object PrivateUpdate {
    private const val origin = "https://agents.gewulogic.com"
    private val busy = AtomicBoolean(false)
    private var checked = false

    private fun read(path: String, max: Long, consume: (java.io.InputStream) -> Unit) {
        val connection = URL(origin + path).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 12000
            connection.readTimeout = 30000
            connection.setRequestProperty("Accept-Encoding", "identity")
            check(connection.responseCode == 200 && connection.contentLengthLong in 1..max)
            connection.inputStream.use(consume)
        } finally {
            connection.disconnect()
        }
    }

    fun checkNow(activity: Activity, automatic: Boolean = false) {
        if (automatic && checked) return
        if (!busy.compareAndSet(false, true)) return
        checked = true
        Thread {
            try {
                var manifest = JSONObject()
                read("/private-android/latest.json", 4096) { manifest = JSONObject(it.bufferedReader().readText()) }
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
                            .setPositiveButton(activity.tr("下载更新", "Download")) { _, _ -> install(activity, code, hash) }.show()
                    }
                }
            } catch (_: Exception) {
                if (!automatic) activity.runOnUiThread { Toast.makeText(activity, activity.tr("暂时无法检查更新", "Could not check for updates"), Toast.LENGTH_LONG).show() }
            } finally { busy.set(false) }
        }.start()
    }

    @Suppress("DEPRECATION")
    private fun install(activity: Activity, code: Int, hash: String) {
        if (!busy.compareAndSet(false, true)) return
        Toast.makeText(activity, activity.tr("正在下载 Alook…", "Downloading Alook…"), Toast.LENGTH_SHORT).show()
        Thread {
            val dir = File(activity.cacheDir, "updates")
            val file = File(dir, "Alook-$code.apk")
            try {
                dir.mkdirs()
                val digest = MessageDigest.getInstance("SHA-256")
                read("/private-android/$code/Alook.apk", 128L * 1024 * 1024) { input ->
                    file.outputStream().use { out ->
                        java.security.DigestInputStream(input, digest).use { it.copyTo(out) }
                    }
                }
                check(digest.digest().joinToString("") { "%02x".format(it) } == hash)
                val pm = activity.packageManager
                val installed = pm.getPackageInfo(activity.packageName, PackageManager.GET_SIGNATURES)
                val apk = checkNotNull(pm.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES))
                check(apk.packageName == activity.packageName && apk.versionCode == code && code > installed.versionCode)
                check(!installed.signatures.isNullOrEmpty() && installed.signatures.contentEquals(apk.signatures))
                val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
                val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                activity.runOnUiThread {
                    if (!activity.isFinishing && !activity.isDestroyed) {
                        runCatching { activity.startActivity(intent) }.onFailure {
                            Toast.makeText(activity, activity.tr("无法打开系统安装器", "Could not open the system installer"), Toast.LENGTH_LONG).show()
                        }
                    }
                }
            } catch (_: Exception) {
                file.delete()
                activity.runOnUiThread { Toast.makeText(activity, activity.tr("下载或签名校验失败，保留当前版本", "Download or signature check failed. The current version stays"), Toast.LENGTH_LONG).show() }
            } finally { busy.set(false) }
        }.start()
    }
}
