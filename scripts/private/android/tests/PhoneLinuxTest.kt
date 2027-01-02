package ai.alook.android

import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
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

    @Test fun formatsParsesAndUpdatesDshEnvWithoutLosingOtherVariables() {
        val merged = mergeDshEnv("# keep\nFOO=bar\nDEEPSEEK_API_KEY=old\n", "sk-test-123", "https://PROXY.example.com:8443/anthropic/")
        assertTrue(merged.contains("# keep\nFOO=bar\n"))
        assertFalse(merged.contains("DEEPSEEK_API_KEY=old"))
        assertEquals("sk-test-123" to "https://proxy.example.com:8443/anthropic", parseDshEnv(merged))

        val officialOnly = mergeDshEnv(merged, "sk-next-456", "")
        assertEquals("sk-next-456" to null, parseDshEnv(officialOnly))
        assertTrue(officialOnly.contains("FOO=bar"))

        val cleared = removeDshEnvKeys(officialOnly)
        assertEquals(null to null, parseDshEnv(cleared))
        assertTrue(cleared.contains("FOO=bar"))

        for (badKey in listOf("", "sk a", "sk\nEXTRA=1", "sk#comment", "sk\"quote")) {
            assertThrows(IllegalArgumentException::class.java) { mergeDshEnv("", badKey, "") }
        }
        for (badUrl in listOf("http://example.com", "https://u@example.com", "https://example.com?a=1", "https://example.com#x")) {
            assertThrows(IllegalArgumentException::class.java) { normalizeDshBaseUrl(badUrl) }
        }
        assertEquals("http://127.0.0.1:11434/v1", normalizeDshBaseUrl("http://127.0.0.1:11434/v1/"))
        assertEquals("http://192.168.1.50:3000/v1", normalizeDshBaseUrl("http://192.168.1.50:3000/v1"))
    }

    @Test fun managesThirdPartyDshProviderPatchWithoutClobberingUserEntries() {
        val provider = DshCustomProvider("openai-completions", "https://openrouter.ai/api/v1", listOf("deepseek/deepseek-chat", "openai/gpt-5.4"))
        val fromEmptyArray = upsertDshCustomProviderPatch("[]\n", provider)
        assertFalse(fromEmptyArray.contains("[]"))
        assertEquals(provider, parseDshCustomProvider(fromEmptyArray))

        val userEntry = "- id: custom-user-plugin\n  disabled: true\n"
        val merged = upsertDshCustomProviderPatch(userEntry, provider)
        assertTrue(merged.startsWith(userEntry))
        assertEquals(provider, parseDshCustomProvider(merged))

        val updatedProvider = DshCustomProvider("anthropic-messages", "https://proxy.example.com", listOf("claude-sonnet-4-6"))
        val updated = upsertDshCustomProviderPatch(merged, updatedProvider)
        assertTrue(updated.startsWith(userEntry))
        assertEquals(updatedProvider, parseDshCustomProvider(updated))
        assertFalse(updated.contains("openrouter.ai"))

        val removedWithUser = removeDshCustomProviderPatch(updated)
        assertEquals(userEntry, removedWithUser)
        assertNull(parseDshCustomProvider(removedWithUser))

        assertEquals("[]\n", removeDshCustomProviderPatch(fromEmptyArray))

        assertEquals(listOf("a/b", "c:d", "e-f"), parseDshModelIds("a/b, c:d，e-f\na/b"))
        for (badModels in listOf("", "   ", "bad model\"quote")) {
            assertThrows(IllegalArgumentException::class.java) { parseDshModelIds(badModels) }
        }

        val multiEnv = upsertEnvValues("DEEPSEEK_API_KEY=sk-off\nOTHER=1\n", mapOf(DSH_CUSTOM_KEY_ENV to "sk-3p"))
        val parsed = parseEnvMap(multiEnv)
        assertEquals("sk-off", parsed["DEEPSEEK_API_KEY"])
        assertEquals("sk-3p", parsed[DSH_CUSTOM_KEY_ENV])
        assertEquals("1", parsed["OTHER"])
    }

    @Test fun migratesLegacyNodePackagesAndActivatesNode24() {
        val base = java.nio.file.Files.createTempDirectory("alook-node-migrate-").toFile()
        try {
            val optAlook = File(base, "opt/alook").apply { mkdirs() }
            File(optAlook, "node/lib/node_modules/npm").apply { mkdirs(); File(this, "old-npm").writeText("old") }
            File(optAlook, "node/lib/node_modules/@openai/codex").apply { mkdirs(); File(this, "cli.js").writeText("codex") }
            File(optAlook, "node/bin").mkdirs()
            File(optAlook, "node/bin/node").writeText("old-node")
            java.nio.file.Files.createSymbolicLink(
                File(optAlook, "node/bin/codex").toPath(),
                java.nio.file.Paths.get("../lib/node_modules/@openai/codex/cli.js"),
            )
            File(optAlook, "node-$NODE_VERSION/lib/node_modules/npm").apply { mkdirs(); File(this, "new-npm").writeText("new") }
            File(optAlook, "node-$NODE_VERSION/bin").mkdirs()
            File(optAlook, "node-$NODE_VERSION/bin/node").writeText("new-node")
            File(optAlook, "daemon-0.1.143/dist/cli").apply { mkdirs(); File(this, "index.js").writeText("daemon") }

            val script = nodeActivationScript(NODE_VERSION, "0.1.143").replace("/opt/alook", optAlook.path)
            val run1 = ProcessBuilder("/bin/sh", "-ec", script).redirectErrorStream(true).start()
            assertEquals(0, run1.waitFor())
            assertEquals(File(optAlook, "node-$NODE_VERSION").canonicalFile, File(optAlook, "node").canonicalFile)
            assertEquals("codex", File(optAlook, "node/bin/codex").readText())
            assertEquals("new", File(optAlook, "node/lib/node_modules/npm/new-npm").readText())
            assertFalse(File(optAlook, "node/lib/node_modules/npm/old-npm").exists())
            assertEquals(File(optAlook, "daemon-0.1.143/dist/cli/index.js").canonicalFile, File(optAlook, "node/bin/alook").canonicalFile)

            val run2 = ProcessBuilder("/bin/sh", "-ec", script).redirectErrorStream(true).start()
            assertEquals(0, run2.waitFor())
            assertEquals("codex", File(optAlook, "node/bin/codex").readText())
        } finally {
            base.deleteRecursively()
        }
    }

    /** Each run ends as the next of these says: after how long, whether the connection is gone then, and with which error. */
    private class Agents(vararg ends: Triple<Long, Boolean, Exception?>, private val connections: Int = Int.MAX_VALUE) {
        private val left = ends.toMutableList()
        private var time = 0L
        private var connection = 0
        private var lost = true
        val ran = mutableListOf<Int>()
        val delays = mutableListOf<Long>()
        suspend fun keep() = keepAgentsRunning<Int>(
            connect = {
                if (lost) connection++
                lost = false
                connection.takeIf { it <= connections }
            },
            isCurrent = { it == connection && !lost },
            run = {
                ran += it
                val (lasted, isLost, error) = left.removeFirstOrNull() ?: throw CancellationException("stopped")
                time += lasted
                lost = isLost
                if (error != null) throw error
            },
            pause = { _, delayMs -> delays += delayMs },
            now = { time },
        )
    }

    @Test fun agentsStartAgainForEachNewConnection() = runBlocking {
        val agents = Agents(Triple(60_000L, true, null), Triple(1_000L, true, IllegalStateException("手机连接已断开")), Triple(1_000L, true, null), Triple(1_000L, true, null), connections = 5)
        assertThrowsIn<CancellationException> { agents.keep() }
        assertEquals(listOf(1, 2, 3, 4, 5), agents.ran)
        assertEquals(emptyList<Long>(), agents.delays)
    }

    @Test fun agentsDoNotWaitWhenThePhoneDoesNotConnect() = runBlocking {
        val agents = Agents(Triple(60_000L, true, null), connections = 1)
        assertFalse(agents.keep())
        assertEquals(listOf(1), agents.ran)
    }

    @Test fun agentsThatKeepStoppingBackOffToCeilingWithoutDying() = runBlocking {
        val broken = Agents(*Array(5) { Triple(1_000L, false, IllegalStateException("exit $it")) })
        assertThrowsIn<CancellationException> { broken.keep() }
        assertEquals(listOf(5_000L, 30_000L, 120_000L, 300_000L, 300_000L), broken.delays)
        val recovered = Agents(Triple(1_000L, false, null), Triple(1_000L, false, null), Triple(600_000L, false, null), Triple(1_000L, false, null))
        assertThrowsIn<CancellationException> { recovered.keep() }
        assertEquals(listOf(5_000L, 30_000L, 5_000L, 30_000L), recovered.delays)
    }

    private suspend inline fun <reified E : Exception> assertThrowsIn(block: suspend () -> Unit): E {
        try { block() } catch (error: Exception) { if (error is E) return error else throw error }
        throw AssertionError("nothing was thrown")
    }

    @Test fun autoStartPolicyHonorsEnableStopPairingAndCooldown() {
        assertTrue(shouldAutoStartRuntime(true, false, false, true, true, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(false, false, false, true, true, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(true, true, false, true, true, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(true, false, true, true, true, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(true, false, false, false, true, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(true, false, false, true, false, nowMs = 10_000L, lastAttemptMs = 0L))
        assertFalse(shouldAutoStartRuntime(true, false, false, true, true, nowMs = 59_999L, lastAttemptMs = 1_000L))
        assertTrue(shouldAutoStartRuntime(true, false, false, true, true, nowMs = 59_999L, lastAttemptMs = 1_000L, bypassCooldown = true))
        assertTrue(shouldAutoStartRuntime(true, false, false, true, true, nowMs = 61_000L, lastAttemptMs = 1_000L))
    }

    @Test fun formatLinuxExitStatusSurfacesJsonErrorEvenOnZeroExit() {
        assertEquals(
            "Linux 服务已退出 · 0 · credential revoked or unrecognized",
            formatLinuxExitStatus(0, """{"error":"credential revoked or unrecognized"}"""),
        )
        assertEquals(
            "Linux 服务已退出 · 0 · fetch failed",
            formatLinuxExitStatus(0, "fetch failed"),
        )
        assertEquals(
            "Linux 服务已退出 · 0",
            formatLinuxExitStatus(0, "   "),
        )
        assertEquals(
            "Linux 服务已退出 · 137 · OOM",
            formatLinuxExitStatus(137, "\u001B[31mOOM\u001B[0m"),
        )
    }

}
