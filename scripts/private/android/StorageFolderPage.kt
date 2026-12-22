package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.widget.*
import java.io.File

class StorageFolderPage : Activity() {
    private lateinit var column: LinearLayout
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; phoneInsets() }
        setContentView(ScrollView(this).apply { addView(column) })
        fun button(text: String, action: () -> Unit) { column.addView(Button(this).apply { this.text = text; setOnClickListener { action() } }) }
        column.addView(TextView(this).apply { text = PhoneFiles.selected(this@StorageFolderPage)?.name ?: "尚未授权文件夹" })
        button("选择授权目录") { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), 1) }
        button("浏览本机存储（可选）") {
            if (!Environment.isExternalStorageManager()) startActivity(Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
            else showFolders(PhoneStorage.roots(this))
        }
        button("撤销文件授权") { PhoneFiles.clear(this); recreate() }
    }
    private fun showFolders(folders: List<File>) {
        AlertDialog.Builder(this).setTitle("选择文件夹").setItems(folders.map { it.path }.toTypedArray()) { _, i ->
            val folder = folders[i]
            AlertDialog.Builder(this).setTitle(folder.name).setPositiveButton("使用此目录") { _, _ ->
                if (PhoneStorage.select(this, folder)) recreate() else Toast.makeText(this, "先停止控制，再授权目录", Toast.LENGTH_LONG).show()
            }.setNeutralButton("打开子目录") { _, _ -> showFolders(PhoneStorage.directories(this, folder)) }.setNegativeButton("取消", null).show()
        }.show()
    }
    @Deprecated("Activity result bridge")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK && data != null && PhoneFiles.onResult(this, data)) recreate()
    }
}
