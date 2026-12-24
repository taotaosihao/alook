package ai.alook.android

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns as Columns
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import org.json.JSONObject

internal const val MAX_DEVICE_FILE_BYTES = 16L * 1024 * 1024

internal class DeviceFileHttpException(val status: Int) : IOException()

internal data class PhoneTransferIntegrity(val size: Long, val sha256: String)
internal data class PhoneTransferTarget(val id: String, val name: String)
internal data class PhoneTransferSource(val uri: Uri, val name: String, val directory: PhoneEntry?)
internal data class PhoneTransferFile(
    val id: String,
    val name: String,
    val integrity: PhoneTransferIntegrity,
    val targetMachineId: String,
    val expiresAtMs: Long,
)

private val deviceFileId = Regex("[A-Za-z0-9_-]+")
private val sha256Hex = Regex("[0-9a-f]{64}")

internal fun deviceFileRequestPath(route: String, uploading: Boolean, deleting: Boolean = false): String {
    if (deleting) {
        require(!uploading && route.matches(deviceFileId) && route !in setOf("targets", "inbox", "send"))
        return "/api/device-files/$route"
    }
    require(if (uploading) route.startsWith("send?") && '#' !in route
        else route == "targets" || route == "inbox" ||
            (route.endsWith("/download") && route.removeSuffix("/download").matches(deviceFileId)))
    return "/api/device-files/$route"
}

internal fun validPhoneTransferName(name: String): Boolean =
    validPhoneName(name.trim()) && name.none { it.code < 32 || it.code in 127..159 } &&
        name.toByteArray(Charsets.UTF_8).size <= 255

internal fun copyPhoneTransfer(
    input: InputStream, output: OutputStream, checkActive: () -> Unit, expected: PhoneTransferIntegrity? = null,
): PhoneTransferIntegrity {
    val digest = MessageDigest.getInstance("SHA-256")
    val limit = expected?.size ?: MAX_DEVICE_FILE_BYTES
    require(limit in 0..MAX_DEVICE_FILE_BYTES) { "device_file_too_large" }
    val error = if (expected == null) "device_file_too_large" else "device_file_mismatch"
    val size = copyPhoneBytes(DigestInputStream(input, digest), output, limit, error, checkActive)
    return PhoneTransferIntegrity(size, digest.digest().toHexString()).also {
        check(expected == null || expected == it) { "device_file_mismatch" }
    }
}

private object DiscardPhoneTransferBytes : OutputStream() {
    override fun write(value: Int) = Unit
    override fun write(buffer: ByteArray, offset: Int, length: Int) = Unit
}

internal class PhoneTransfer(private val context: Context, val session: AndroidMachine.DeviceFileSession) {
    private val resolver = context.contentResolver

    private fun json(route: String, checkActive: () -> Unit, upload: File? = null): JSONObject =
        session.request(route, upload, checkActive) {
            JSONObject(it.bufferedReader().use { reader -> reader.readText() })
        }

    private fun parseFile(value: JSONObject): PhoneTransferFile {
        val id = value.getString("id")
        val name = value.getString("name")
        val integrity = PhoneTransferIntegrity(value.getLong("size"), value.getString("sha256"))
        check(id.matches(deviceFileId) && validPhoneTransferName(name) &&
            integrity.size in 0..MAX_DEVICE_FILE_BYTES && integrity.sha256.matches(sha256Hex))
        return PhoneTransferFile(id, name, integrity, value.getString("targetMachineId"), value.getLong("expiresAtMs"))
    }

    fun targets(checkActive: () -> Unit): List<PhoneTransferTarget> {
        val rows = json("targets", checkActive).getJSONArray("targets")
        return List(rows.length()) { index ->
            rows.getJSONObject(index).let { PhoneTransferTarget(it.getString("id"), it.getString("name")) }
        }
    }

    fun inbox(checkActive: () -> Unit): List<PhoneTransferFile> {
        val rows = json("inbox", checkActive).getJSONArray("files")
        return List(rows.length()) { parseFile(rows.getJSONObject(it)) }.also { files ->
            check(files.all { it.targetMachineId == session.machineId })
        }
    }

    fun source(uri: Uri, directory: Boolean): PhoneTransferSource {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
        val folder = if (directory) {
            require(DocumentsContract.isTreeUri(uri))
            PhoneFolder(resolver, uri).resolve("").also { check(it.directory) }
        } else null
        val name = if (folder != null) "${folder.name}.zip" else {
            val displayName = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
            checkNotNull(displayName)
        }
        require(validPhoneTransferName(name)) { "device_file_invalid_name" }
        return PhoneTransferSource(uri, name, folder)
    }

    fun send(source: PhoneTransferSource, target: PhoneTransferTarget, checkActive: () -> Unit) {
        session.requireCurrent()
        val staged = File.createTempFile("device-file-", ".tmp", context.cacheDir)
        try {
            val directory = source.directory
            val integrity = if (directory != null) {
                val folder = PhoneFolder(resolver, source.uri)
                zipPhoneFiles(folder, listOf(directory.name to directory), staged, checkActive)
                staged.inputStream().use { copyPhoneTransfer(it, DiscardPhoneTransferBytes, checkActive) }
            } else {
                checkNotNull(resolver.openInputStream(source.uri)).use { input ->
                    staged.outputStream().use { output -> copyPhoneTransfer(input, output, checkActive) }
                }
            }
            val route = "send?target=${Uri.encode(target.id)}&name=${Uri.encode(source.name)}&sha256=${integrity.sha256}"
            val file = parseFile(json(route, checkActive, staged).getJSONObject("file"))
            check(file.name == source.name && file.targetMachineId == target.id && file.integrity == integrity)
        } finally { staged.delete() }
    }

    fun delete(file: PhoneTransferFile, checkActive: () -> Unit) {
        require(file.targetMachineId == session.machineId)
        try {
            session.request(file.id, checkActive = checkActive, delete = true) { }
        } catch (error: DeviceFileHttpException) {
            if (error.status != 404) throw error // Already expired or deleted.
        }
    }

    fun download(file: PhoneTransferFile, checkActive: () -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw UnsupportedOperationException()
        session.requireCurrent()
        require(file.targetMachineId == session.machineId)
        checkActive()
        val downloads = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uri = checkNotNull(resolver.insert(downloads, ContentValues().apply {
            put(Columns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Alook/")
            put(Columns.DISPLAY_NAME, file.name)
            put(Columns.MIME_TYPE, phoneMimeType(file.name))
            put(Columns.IS_PENDING, 1)
        }))
        try {
            checkNotNull(resolver.openOutputStream(uri, "w")).use { output ->
                session.request("${Uri.encode(file.id)}/download", checkActive = checkActive) { input ->
                    copyPhoneTransfer(input, output, checkActive, file.integrity)
                }
            }
            checkActive()
            session.requireCurrent()
            val published = ContentValues().apply { put(Columns.IS_PENDING, 0) }
            check(resolver.update(uri, published, null, null) == 1)
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }.exceptionOrNull()?.let(error::addSuppressed)
            throw error
        }
    }
}
