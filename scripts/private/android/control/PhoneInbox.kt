package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.text.TextUtils
import android.text.format.DateFormat
import android.text.format.Formatter
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val PICK_DEVICE_FILE = 1
private const val PICK_DEVICE_DIRECTORY = 2

class PhoneInbox : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val actions = mutableListOf<Pair<TextView, String>>()
    private val downloads = mutableListOf<TextView>()
    private lateinit var palette: AlookPalette
    private var transfer: PhoneTransfer? = null
    private var pickerSession: AndroidMachine.DeviceFileSession? = null
    private lateinit var status: TextView
    private lateinit var statusCard: LinearLayout
    private lateinit var inbox: LinearLayout
    private var targetDialog: AlertDialog? = null
    private var operation: Job? = null
    private var loaded = false
    private var resumed = false

    private fun connectDeviceMessage(): String =
        tr("在「这台手机」中连接设备，再刷新收件箱", "Connect this phone under This phone, then refresh the inbox")

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("文件传输", "File transfer"),
            tr("手机与桌面收件箱互传 · 单个文件最多 100 MB", "Transfer between phone and desktop · Up to 100 MB per file"),
        ) { finish() }

        val actionCard = AlookUi.card(this, palette, paddingDp = 14)
        val sendRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        val sendFileBtn = AlookUi.button(this, palette, tr("发送文件", "Send File"), style = "primary") { pick(directory = false) }
        val sendDirBtn = AlookUi.button(this, palette, tr("发送文件夹（ZIP）", "Send Folder (ZIP)"), style = "secondary") { pick(directory = true) }
        val refreshBtn = AlookUi.button(this, palette, tr("刷新收件箱", "Refresh Inbox"), style = "secondary") { refresh() }
        actions += sendFileBtn to "primary"
        actions += sendDirBtn to "secondary"
        actions += refreshBtn to "secondary"

        sendRow.addView(sendFileBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        sendRow.addView(sendDirBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        actionCard.addView(sendRow)
        actionCard.addView(refreshBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(actionCard)

        statusCard = AlookUi.card(this, palette, paddingDp = 12).apply {
            visibility = View.GONE
        }
        status = AlookUi.bodyText(this, palette, "", muted = false).apply {
            minLines = 1
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        statusCard.addView(status)
        column.addView(statusCard)

        column.addView(AlookUi.sectionHeader(this, palette, tr("收件箱文件", "Inbox Files"), topMarginDp = 4))
        inbox = AlookUi.groupCard(this, palette)
        column.addView(inbox)

        scope.launch {
            AndroidMachine.deviceFiles.collect {
                val ready = updateSession()
                if (resumed && ready != null && !loaded && operation == null) refresh()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        AndroidMachine.resume(applicationContext)
        updateSession()
        if (operation == null && pickerSession == null) refresh()
    }

    override fun onPause() {
        resumed = false
        super.onPause()
    }

    override fun onDestroy() {
        targetDialog?.dismiss()
        scope.cancel()
        super.onDestroy()
    }

    private fun setStatusText(message: String) {
        status.text = message
        statusCard.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
    }

    private fun setButtonsEnabled(enabled: Boolean) {
        actions.forEach { (btn, style) -> AlookUi.styleButton(btn, palette, style, enabled) }
        downloads.forEach { btn -> AlookUi.styleButton(btn, palette, "secondary", enabled) }
    }

    private fun updateSession(): PhoneTransfer? {
        val session = AndroidMachine.deviceFiles.value?.takeIf { it.current() }
        if (session === transfer?.session) {
            if (session == null) setStatusText(connectDeviceMessage())
            return transfer
        }
        targetDialog?.dismiss()
        operation?.cancel()
        operation = null
        pickerSession = null
        transfer = session?.let { PhoneTransfer(applicationContext, it) }
        loaded = false
        showFiles(emptyList())
        setButtonsEnabled(true)
        setStatusText(if (session == null) connectDeviceMessage() else "")
        return transfer
    }

    @Suppress("DEPRECATION")
    private fun pick(directory: Boolean) {
        pickerSession = updateSession()?.session ?: return
        val picker = if (directory) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        else Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        try {
            startActivityForResult(
                picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
                if (directory) PICK_DEVICE_DIRECTORY else PICK_DEVICE_FILE,
            )
        } catch (_: ActivityNotFoundException) {
            pickerSession = null
            setStatusText(tr("系统文件选择器不可用", "System file picker unavailable"))
        }
    }

    @Deprecated("Activity result bridge")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_DEVICE_FILE && requestCode != PICK_DEVICE_DIRECTORY) return
        val expected = pickerSession
        pickerSession = null
        if (resultCode != RESULT_OK) return
        val picked = data?.clipData?.let { clip -> List(clip.itemCount) { clip.getItemAt(it).uri } } ?: listOfNotNull(data?.data)
        if (picked.isEmpty()) return
        if (picked.size > MAX_DEVICE_FILES_PER_SEND) {
            setStatusText(tr("一次最多选 $MAX_DEVICE_FILES_PER_SEND 个文件", "Choose up to $MAX_DEVICE_FILES_PER_SEND files at a time"))
            return
        }
        val client = updateSession() ?: return
        if (client.session !== expected) {
            setStatusText(tr("设备连接已变化，请重新选择文件", "Device connection changed; please pick the file again"))
            return
        }
        perform(
            tr("正在读取接收设备…", "Loading recipient devices…"),
            tr("无法读取文件或设备，请检查文件访问权限和网络", "Could not read file or devices. Check permissions and network."),
            { c, check -> picked.map { c.source(it, requestCode == PICK_DEVICE_DIRECTORY) } to c.targets(check) },
        ) { (sources, targets) -> chooseTarget(sources, targets) }
    }

    private fun chooseTarget(sources: List<PhoneTransferSource>, targets: List<PhoneTransferTarget>) {
        val sender = transfer ?: return
        if (targets.isEmpty()) {
            setStatusText(tr("此账号暂无可接收文件的设备", "No devices available to receive files on this account"))
            return
        }
        setStatusText("")
        val repeated = targets.groupingBy { it.name }.eachCount()
        val labels = targets.map { if (repeated[it.name] == 1) it.name else "${it.name} · ${it.id.takeLast(6)}" }
        targetDialog = AlertDialog.Builder(this)
            .setTitle(sources.singleOrNull()?.let { tr("将 ${it.name} 发送到", "Send ${it.name} to") }
                ?: tr("将 ${sources.size} 个文件发送到", "Send ${sources.size} files to"))
            .setItems(labels.toTypedArray()) { _, index ->
                if (updateSession() !== sender) return@setItems
                val target = targets[index]
                var sent = 0
                perform(
                    tr("正在准备发送…", "Getting ready to send…"),
                    tr("发送未确认，请查看接收设备后再重试", "Send unconfirmed. Check the receiving device and retry."),
                    { client, check ->
                        sources.forEachIndexed { position, source ->
                            val count = if (sources.size > 1) " (${position + 1}/${sources.size})" else ""
                            client.send(source, target, check) { percent ->
                                showProgress(client, tr("正在发送 ${source.name}$count… $percent%", "Sending ${source.name}$count… $percent%"))
                            }
                            sent = position + 1
                        }
                    },
                    { if (sent > 0) tr("已发送 $sent/${sources.size} 个。", "Sent $sent of ${sources.size}. ") else "" },
                ) {
                    val receipt = if (sources.size == 1) tr("已发送到 ${target.name}", "Sent to ${target.name}")
                    else tr("已将 ${sources.size} 个文件发送到 ${target.name}", "Sent ${sources.size} files to ${target.name}")
                    if (target.id == sender.session.machineId) refresh(receipt) else setStatusText(receipt)
                }
            }
            .setNegativeButton(tr("取消", "Cancel"), null)
            .setOnDismissListener { targetDialog = null }
            .show()
    }

    private fun refresh(receipt: String? = null) {
        if (updateSession() == null) return
        loaded = true
        val failure = if (receipt == null) {
            tr("无法读取收件箱，请检查网络后刷新", "Could not load inbox. Check network and retry.")
        } else {
            tr("$receipt。收件箱暂时无法刷新", "$receipt. Could not refresh inbox.")
        }
        perform(tr("正在读取收件箱…", "Loading inbox…"), failure, PhoneTransfer::inbox) { files ->
            clearDeviceFileNotice(this)
            showFiles(files)
            setStatusText(receipt ?: if (files.isEmpty()) tr("还没有发到手机的文件", "No files sent to this phone yet") else "")
        }
    }

    private fun showFiles(files: List<PhoneTransferFile>) {
        inbox.removeAllViews()
        downloads.clear()
        if (files.isEmpty()) {
            inbox.addView(
                LinearLayout(this).apply {
                    setPadding(dp(16), dp(14), dp(16), dp(14))
                    addView(AlookUi.bodyText(this@PhoneInbox, palette, tr("收件箱暂无待下载文件。", "No files waiting in your inbox.")))
                },
            )
            return
        }
        val date = DateFormat.getDateFormat(this)
        val time = DateFormat.getTimeFormat(this)
        for (file in files) {
            val expiry = Date(file.expiresAtMs)
            val size = Formatter.formatShortFileSize(this, file.integrity.size)
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), dp(12), dp(14), dp(12))
            }
            val textCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginEnd = dp(12)
                }
            }
            textCol.addView(TextView(this).apply {
                text = file.name
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                typeface = AlookUi.mediumTypeface
                setTextColor(palette.foreground)
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.MIDDLE
            })
            textCol.addView(TextView(this).apply {
                text = tr(
                    "$size · ${date.format(expiry)} ${time.format(expiry)} 到期",
                    "$size · Expires ${date.format(expiry)} ${time.format(expiry)}",
                )
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                typeface = AlookUi.regularTypeface
                setTextColor(palette.mutedForeground)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = dp(2)
                }
            })
            val downloadBtn = AlookUi.button(this, palette, tr("下载", "Download"), style = "secondary") { download(file) }.apply {
                contentDescription = tr("下载 ${file.name}", "Download ${file.name}")
                minimumHeight = dp(38)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setPadding(dp(14), dp(6), dp(14), dp(6))
            }
            val deleteBtn = AlookUi.button(this, palette, tr("删除", "Delete"), style = "secondary") { delete(file) }.apply {
                contentDescription = tr("删除 ${file.name}", "Delete ${file.name}")
                minimumHeight = dp(38)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setPadding(dp(12), dp(6), dp(12), dp(6))
            }
            downloads += downloadBtn
            downloads += deleteBtn
            row.addView(textCol)
            row.addView(downloadBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8) })
            row.addView(deleteBtn)
            AlookUi.addGroupRow(inbox, palette, row)
        }
    }

    private fun delete(file: PhoneTransferFile) {
        AlertDialog.Builder(this)
            .setTitle(tr("删除 ${file.name}？", "Delete ${file.name}?"))
            .setMessage(tr("将从收件箱移除，已下载的文件不受影响。", "It is removed from the inbox. Downloaded copies stay."))
            .setNegativeButton(tr("取消", "Cancel"), null)
            .setPositiveButton(tr("删除", "Delete")) { _, _ ->
                perform(
                    tr("正在删除 ${file.name}…", "Deleting ${file.name}…"),
                    tr("删除失败，请检查网络后重试", "Could not delete. Check the network and try again"),
                    { client, check -> client.delete(file, check) },
                ) { refresh(tr("已删除 ${file.name}", "Deleted ${file.name}")) }
            }
            .show()
    }

    private fun download(file: PhoneTransferFile) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            setStatusText(tr("下载需要 Android 10 或以上", "Downloading requires Android 10 or higher"))
            return
        }
        perform(
            tr("正在下载 ${file.name}…", "Downloading ${file.name}…"),
            tr("下载失败，请检查网络和存储空间后重试", "Download failed. Check network and storage."),
            { client, check ->
                client.download(file, check) { percent ->
                    showProgress(client, tr("正在下载 ${file.name}… $percent%", "Downloading ${file.name}… $percent%"))
                }
            },
        ) { setStatusText(tr("已保存到系统下载目录中的 Alook 文件夹", "Saved to Downloads/Alook")) }
    }

    private fun showProgress(client: PhoneTransfer, message: String) {
        runOnUiThread { if (operation != null && transfer === client) setStatusText(message) }
    }

    private fun <T> perform(
        progress: String,
        failure: String,
        action: (PhoneTransfer, () -> Unit) -> T,
        partial: () -> String = { "" },
        complete: (T) -> Unit,
    ) {
        val client = updateSession() ?: return
        if (operation != null) return
        setButtonsEnabled(false)
        setStatusText(progress)
        operation = scope.launch {
            val outcome = try {
                Result.success(withContext(Dispatchers.IO) { action(client) { ensureActive() } })
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Result.failure(error)
            }
            if (transfer !== client) return@launch
            operation = null
            setButtonsEnabled(true)
            if (isFinishing || updateSession() !== client) return@launch
            outcome.onSuccess(complete).onFailure { error ->
                val httpStatus = (error as? DeviceFileHttpException)?.status
                setStatusText(
                    partial() + when {
                        httpStatus == 401 || error.message == "device_file_pairing_required" -> {
                            showFiles(emptyList())
                            connectDeviceMessage()
                        }
                        httpStatus == 403 -> tr("当前账号没有操作权限，刷新后重试", "No permission on this account. Refresh and retry.")
                        httpStatus == 404 || httpStatus == 410 -> tr("设备或文件已不可用，刷新后重试", "Device or file unavailable. Refresh and retry.")
                        httpStatus == 413 || error.message == "device_file_too_large" -> tr("文件超过 100 MB", "File exceeds 100 MB limit")
                        error.message == "archive_too_large" -> tr("文件夹超出 100 MB 或 1024 项", "Folder exceeds 100 MB or 1024 items")
                        error.message == "device_file_invalid_name" -> tr("文件名不受支持，改名后重试", "Unsupported file name. Rename and retry.")
                        error.message == "device_file_mismatch" -> tr("文件校验失败", "File checksum mismatch")
                        else -> failure
                    },
                )
            }
        }
    }
}
