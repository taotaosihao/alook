package ai.alook.android

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneTransferTest {
    @Test fun hashesAndCopiesTheSameBytesIncludingAnEmptyFile() {
        val output = ByteArrayOutputStream()
        val data = "abc".encodeToByteArray()
        val expected = PhoneTransferIntegrity(3, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        assertEquals(expected, copyPhoneTransfer(data.inputStream(), output, {}))
        assertArrayEquals(data, output.toByteArray())
        output.reset()
        val empty = PhoneTransferIntegrity(0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        assertEquals(empty, copyPhoneTransfer(ByteArray(0).inputStream(), output, {}, empty))
        assertEquals(0, output.size())
    }

    @Test fun rejectsCorruptTruncatedAndOverlongDownloads() {
        val expected = PhoneTransferIntegrity(3, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        val output = ByteArrayOutputStream()
        copyPhoneTransfer("abc".byteInputStream(), output, {}, expected)
        assertEquals("abc", output.toString(Charsets.UTF_8.name()))
        for (input in listOf("abb", "ab", "abcd")) {
            val error = assertThrows(RuntimeException::class.java) {
                copyPhoneTransfer(input.byteInputStream(), ByteArrayOutputStream(), {}, expected)
            }
            assertEquals("device_file_mismatch", error.message)
        }
    }

    @Test fun allowsExactlyTheLimitAndRejectsTheNextByte() {
        val limit = MAX_DEVICE_FILE_BYTES.toInt()
        val data = ByteArray(limit + 1)
        OutputStream.nullOutputStream().use { output ->
            assertEquals(limit.toLong(), copyPhoneTransfer(ByteArrayInputStream(data, 0, limit), output, {}).size)
            val error = assertThrows(IllegalArgumentException::class.java) {
                copyPhoneTransfer(data.inputStream(), output, {})
            }
            assertEquals("device_file_too_large", error.message)
        }
    }

    @Test fun reportsEachPercentageOnceAndTreatsAnEmptyFileAsDone() {
        val seen = mutableListOf<Int>()
        val report = percentOf(400) { seen += it }
        listOf(1L, 3L, 4L, 200L, 399L, 400L).forEach(report)
        assertEquals(listOf(0, 1, 50, 99, 100), seen)
        seen.clear()
        percentOf(0) { seen += it }(0)
        assertEquals(listOf(100), seen)
    }

    @Test fun acceptsDisplayNamesWithoutTreatingThemAsPaths() {
        assertTrue(validPhoneTransferName(" 中文 文件.zip "))
        assertTrue(validPhoneTransferName("字".repeat(85)))
        for (name in listOf("字".repeat(86), "  ", " . ", "..", "x/y", "x\\y", "a\u0000b", "a\u0085b")) {
            assertFalse(name, validPhoneTransferName(name))
        }
    }

    @Test fun limitsTheMachineCredentialToDeviceFileRoutes() {
        assertEquals("/api/device-files/targets", deviceFileRequestPath("targets", uploading = false))
        assertEquals("/api/device-files/df_123/download", deviceFileRequestPath("df_123/download", uploading = false))
        assertEquals("/api/device-files/send?target=cm_phone", deviceFileRequestPath("send?target=cm_phone", uploading = true))
        for (route in listOf("../auth/get-session", "https://example.test/targets", "../download", "inbox/../targets")) {
            assertThrows(IllegalArgumentException::class.java) { deviceFileRequestPath(route, uploading = false) }
        }
        assertThrows(IllegalArgumentException::class.java) { deviceFileRequestPath("send?target=cm_phone", uploading = false) }
        assertThrows(IllegalArgumentException::class.java) { deviceFileRequestPath("inbox", uploading = true) }
        assertEquals("/api/device-files/df_123", deviceFileRequestPath("df_123", uploading = false, deleting = true))
        for (route in listOf("inbox", "targets", "df_123/download", "../machines", "")) {
            assertThrows(IllegalArgumentException::class.java) { deviceFileRequestPath(route, uploading = false, deleting = true) }
        }
    }

    @Test fun bindsToAllAuthenticationCookiesAndIgnoresOtherCookieUpdates() {
        val initial = personalSessionCookies("__Secure-better-auth.session_token=first; better-auth.session_token=other; tracking=old")
        assertEquals(initial, personalSessionCookies("__Secure-better-auth.session_token=first; better-auth.session_token=other; tracking=new"))
        assertFalse(initial == personalSessionCookies("__Secure-better-auth.session_token=second; better-auth.session_token=other"))
        assertFalse(initial == personalSessionCookies("__Secure-better-auth.session_token=first; better-auth.session_token=changed"))
        assertTrue(personalSessionCookies("tracking=old; better-auth.session_token=").isEmpty())
    }
}
