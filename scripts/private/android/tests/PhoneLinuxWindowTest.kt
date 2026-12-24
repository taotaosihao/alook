package ai.alook.android

import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhoneLinuxWindowTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun closingViewerReapsBothChildrenAndRemovesSessionFiles() = runBlocking {
        window().use { fixture ->
            fixture.show {
                withTimeout(5000) { while (File(temp.root, "client").length() == 0L) delay(20) }
                assertTrue(fixture.alive("server"))
                assertTrue(fixture.alive("client"))
                assertEquals("unix/:72", File(temp.root, "display").readText().trim())
                assertEquals(setOf("password", "xauthority", "display"), fixture.session.list().orEmpty().toSet())
                val arguments = File(temp.root, "arguments").readLines()
                assertEquals(":72", arguments.first())
                assertEquals("5901", arguments[arguments.indexOf("-rfbport") + 1])
                assertEquals("yes", arguments[arguments.indexOf("-localhost") + 1])
                assertEquals("VncAuth", arguments[arguments.indexOf("-SecurityTypes") + 1])
                assertFalse(arguments.any { "t6K3T+-q" in it })
            }
            assertFalse(fixture.alive("server"))
            assertFalse(fixture.alive("client"))
            assertFalse(fixture.session.exists())
        }
    }

    @Test fun failedXtermStartupReapsServerAndClearsSession() = runBlocking {
        window(failedXterm = true).use { fixture ->
            val failure = runCatching { fixture.show { fail("Opened a viewer without xterm") } }.exceptionOrNull()
            assertTrue(failure?.message.orEmpty().contains("xterm"))
            assertFalse(fixture.alive("server"))
            assertFalse(fixture.session.exists())
        }
    }

    @Test fun cancellingBeforeReadinessStopsStartupAndClearsSession() = runBlocking {
        window(announceServer = false).use { fixture ->
            val launch = launch(Dispatchers.IO) { fixture.show { fail("Opened a viewer after cancellation") } }
            withTimeout(5000) { while (!fixture.alive("server")) delay(20) }
            launch.cancelAndJoin()
            assertFalse(fixture.alive("server"))
            assertFalse(fixture.session.exists())
        }
    }

    private fun window(announceServer: Boolean = true, failedXterm: Boolean = false): Fixture {
        val version = ProcessBuilder("bash", "-c", "printf '%s' \"\${BASH_VERSINFO[0]}\"").start()
        val major = version.inputStream.bufferedReader().use { it.readText().toIntOrNull() }
        assumeTrue("Ubuntu's window supervisor uses Bash 4 or newer", major != null && major >= 4)
        val bin = temp.newFolder("bin")
        fun script(name: String, body: String) {
            File(bin, name).apply {
                writeText("#!/bin/sh\nset -e\n" + body.trimIndent() + "\n")
                check(setExecutable(true))
            }
        }
        script("tigervncpasswd", """
            [ "${'$'}1" = '-f' ]
            IFS= read -r secret
            [ "${'$'}secret" = 't6K3T+-q' ]
            printf 'filtered'
        """)
        script("xauth", """
            IFS=' ' read -r action display protocol value
            [ "${'$'}action" = 'add' ] && [ "${'$'}display" = ':72' ] && [ "${'$'}protocol" = 'MIT-MAGIC-COOKIE-1' ]
            [ "${'$'}{#value}" -eq 32 ]
            printf 'authority' > "${'$'}XAUTHORITY"
        """)
        script("Xtigervnc", """
            trap 'exit 0' TERM
            printf '%s\n' "${'$'}@" > "${'$'}TRACE/arguments"
            printf '%s\n' "${'$'}${'$'}" > "${'$'}TRACE/server"
            ${if (announceServer) "printf '72\\n' >&3" else ":"}
            while :; do sleep 0.05; done
        """)
        script("xterm", """
            ${if (failedXterm) "exit 1" else ":"}
            trap 'exit 0' TERM
            printf '%s\n' "${'$'}DISPLAY" > "${'$'}TRACE/display"
            printf '%s\n' "${'$'}${'$'}" > "${'$'}TRACE/client"
            while :; do sleep 0.05; done
        """)
        val session = temp.newFolder("session")
        val process = ProcessBuilder(linuxWindowArgs(session.path)).apply {
            environment()["PATH"] = "${bin.path}:${environment()["PATH"]}"
            environment()["TRACE"] = temp.root.path
            redirectError(File("/dev/null"))
        }.start()
        return Fixture(process, session, temp.root)
    }

    private class Fixture(private val process: Process, val session: File, private val trace: File) : AutoCloseable {
        suspend fun show(viewer: suspend () -> Unit) = useLinuxWindow(process, "t6K3T+-q", {
            fail("The window did not stop when stdin was closed")
        }, viewer)

        fun alive(name: String): Boolean {
            val file = File(trace, name)
            val pid = if (file.exists()) file.readText().trim().toIntOrNull() else null
            return pid != null && ProcessBuilder("kill", "-0", pid.toString()).redirectError(File("/dev/null")).start().waitFor() == 0
        }

        override fun close() {
            process.outputStream.close()
            if (!process.waitFor(3, TimeUnit.SECONDS)) {
                process.destroy()
                if (!process.waitFor(3, TimeUnit.SECONDS)) process.destroyForcibly()
            }
        }
    }
}
