package ai.alook.android

import java.io.File
import org.junit.Test
import org.junit.Assert.*

class PhoneLinuxTest {
    @Test fun buildsArgumentBoundariesWithoutInterpolatingCommands() {
        val args = linuxArgs(File("/data/root with space"),File("/data/work"),listOf("sh","-ec","printf '%s' '\$HOME;rm -rf /'"))
        assertEquals(listOf("sh","-ec","printf '%s' '\$HOME;rm -rf /'"),args.takeLast(3))
        assertTrue(args.contains("/data/work:/work")); assertTrue(args.contains("/data/root with space"))
        assertTrue(args.contains("HOME=/root")); assertTrue(args.contains("-i"))
    }
    @Test fun daemonUsesExistingProfileAndTheSameNodeAsTheTerminal() {
        val terminal = linuxArgs(File("/rootfs"), File("/work"), listOf("sh"))
        val daemon = linuxArgs(File("/rootfs"), File("/work"), listOf("alook"), File("/rt/codex"))
        assertTrue(daemon.contains("/rt/codex:/opt/alook/profile"))
        assertFalse(terminal.contains("/rt/codex:/opt/alook/profile"))
        val path = daemon.single { it.startsWith("PATH=") }
        assertEquals("PATH=/opt/alook/node/bin", path.substringBefore(':'))
        assertTrue(terminal.contains(path))
    }
    @Test fun upgradingSamplesDoesNotOverwriteUserFiles() {
        val dir = java.nio.file.Files.createTempDirectory("linux-sample-").toFile()
        try {
            val target = File(dir, "field-log-timeline/timeline.py")
            seedLinuxFile("first".byteInputStream(), target)
            assertEquals("first", target.readText())
            target.writeText("user edits")
            seedLinuxFile("upgrade".byteInputStream(), target)
            assertEquals("user edits", target.readText())
        } finally { dir.deleteRecursively() }
    }
    @Test fun acceptsOnlyAptNamesAndInjectsOnlyAddressLiterals() {
        assertEquals(listOf("python3","git"),packageNames("python3 git"))
        for(bad in listOf("git;id","-oProxy=x","git $(id)","")) assertThrows(IllegalArgumentException::class.java) { packageNames(bad) }
        assertEquals("nameserver 192.168.1.1\nnameserver 2001:db8::1\n",linuxDns(listOf("192.168.1.1","malicious\nnameserver 1.1.1.1","2001:db8::1","192.168.1.1")))
    }
    @Test fun rejectedImageLeavesExistingEnvironmentUntouchedAndRemovesDownload() {
        val base = java.nio.file.Files.createTempDirectory("linux-verify-").toFile()
        try {
            val original = File(base, "ubuntu/user-data").apply { parentFile.mkdirs(); writeText("keep") }
            val archive = File(base, "ubuntu.download")
            assertThrows(IllegalStateException::class.java) { verifyLinuxArchive("changed".byteInputStream(), archive, UBUNTU_SHA256) }
            assertFalse(archive.exists()); assertEquals("keep", original.readText())
            verifyLinuxArchive("abc".byteInputStream(), archive, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
            assertEquals("abc", archive.readText()); assertEquals("keep", original.readText())
        } finally { base.deleteRecursively() }
    }

}
