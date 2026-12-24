package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.io.File

class StorageFolderPage : Activity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        render()
    }

    private fun render() {
        val palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("授权文件夹", "Authorized Folder"),
            tr("通过系统 SAF 管理允许读写的目录", "Manage read/write directories via system SAF"),
        ) { finish() }
        val selected = PhoneFiles.selected(this)

        val hero = AlookUi.card(this, palette)
        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        headerRow.addView(TextView(this).apply {
            text = selected?.name ?: tr("尚未授权文件夹", "No Folder Authorized")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        headerRow.addView(
            AlookUi.pill(
                this,
                palette,
                if (selected != null) tr("已授权", "Authorized") else tr("未授权", "None"),
                if (selected != null) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            ),
        )
        hero.addView(headerRow)
        hero.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr("仅授权目录内的文件可供助手读取或写入，写操作仍需逐次人工确认。", "Bots can only access files inside the authorized folder. Write actions still require per-action approval."),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(14)
                }
            },
        )
        hero.addView(
            AlookUi.button(this, palette, tr("选择授权目录", "Choose Folder"), style = "primary") {
                startActivityForResult(
                    Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or
                            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                    ),
                    1,
                )
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        column.addView(hero)

        column.addView(AlookUi.sectionHeader(this, palette, tr("高级与管理", "Advanced")))
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(
            group,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                tr("浏览本机存储（可选）", "Browse Local Storage (Optional)"),
                tr("使用所有文件访问权限选择特定本地目录", "Use All Files Access to pick a local directory"),
            ) {
                if (!Environment.isExternalStorageManager()) {
                    startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
                } else {
                    showFolders(PhoneStorage.roots(this))
                }
            },
        )
        column.addView(group)

        val revokeBtn = AlookUi.button(this, palette, tr("撤销文件授权", "Revoke Folder Access"), style = "danger") {
            PhoneFiles.clear(this)
            render()
        }
        AlookUi.styleButton(revokeBtn, palette, "danger", enabled = selected != null)
        column.addView(revokeBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    private fun showFolders(folders: List<File>) {
        AlertDialog.Builder(this)
            .setTitle(tr("选择文件夹", "Select Folder"))
            .setItems(folders.map { it.path }.toTypedArray()) { _, i ->
                val folder = folders[i]
                AlertDialog.Builder(this)
                    .setTitle(folder.name)
                    .setPositiveButton(tr("使用此目录", "Use This Folder")) { _, _ ->
                        if (PhoneStorage.select(this, folder)) render()
                        else Toast.makeText(this, tr("先停止控制，再授权目录", "Stop phone control before authorizing a folder"), Toast.LENGTH_LONG).show()
                    }
                    .setNeutralButton(tr("打开子目录", "Open Subfolders")) { _, _ -> showFolders(PhoneStorage.directories(this, folder)) }
                    .setNegativeButton(tr("取消", "Cancel"), null)
                    .show()
            }
            .show()
    }

    @Deprecated("Activity result bridge")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK && data != null && PhoneFiles.onResult(this, data)) render()
    }
}
