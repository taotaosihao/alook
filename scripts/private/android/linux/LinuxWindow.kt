package ai.alook.android

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull

internal const val LINUX_VNC_PORT = 5901
private const val LINUX_DISPLAY = ":72"
private const val WINDOW_READY = 'R'

internal fun linuxWindowArgs(directory: String) = listOf("bash", "-ec", """
    umask 077
    session=${'$'}1
    server=
    client=
    finish() {
        for pid in "${'$'}client" "${'$'}server"; do
            if [[ -n "${'$'}pid" ]]; then kill "${'$'}pid" 2>/dev/null || :; fi
        done
        for pid in "${'$'}client" "${'$'}server"; do
            if [[ -n "${'$'}pid" ]]; then wait "${'$'}pid" 2>/dev/null || :; fi
        done
        rm -f -- "${'$'}session/password" "${'$'}session/display" "${'$'}XAUTHORITY" "${'$'}XAUTHORITY-n"
        rmdir -- "${'$'}session" 2>/dev/null || :
    }
    export XAUTHORITY="${'$'}session/xauthority"
    trap finish EXIT
    trap 'exit 0' HUP INT TERM
    IFS= read -r password
    [[ ${'$'}{#password} -eq 8 ]]
    printf '%s\n' "${'$'}password" | tigervncpasswd -f > "${'$'}session/password"
    unset password
    cookie=${'$'}(od -An -tx1 -N16 /dev/urandom | tr -d '[:space:]')
    [[ ${'$'}{#cookie} -eq 32 ]]
    : > "${'$'}XAUTHORITY"
    printf 'add %s MIT-MAGIC-COOKIE-1 %s\n' '$LINUX_DISPLAY' "${'$'}cookie" | xauth -q -i -f "${'$'}XAUTHORITY" source -
    [[ -s "${'$'}XAUTHORITY" ]]
    unset cookie
    Xtigervnc $LINUX_DISPLAY -rfbport $LINUX_VNC_PORT -localhost yes -nolisten tcp -nolisten local \
        -SecurityTypes VncAuth -PasswordFile "${'$'}session/password" -geometry 600x800 \
        -AcceptCutText=0 -SendCutText=0 -auth "${'$'}XAUTHORITY" \
        -displayfd 3 3>"${'$'}session/display" >/dev/null 2>&1 &
    server=${'$'}!
    for ((i = 0; i < 100; i++)); do
        kill -0 "${'$'}server" 2>/dev/null || exit 21
        [[ -s "${'$'}session/display" ]] && break
        if IFS= read -rt 0; then exit 0; fi
        sleep 0.1
    done
    [[ -s "${'$'}session/display" ]] || exit 21
    DISPLAY=unix/$LINUX_DISPLAY xterm -fn 10x20 -geometry 59x39+0+0 </dev/null >/dev/null 2>&1 &
    client=${'$'}!
    sleep 0.2
    kill -0 "${'$'}client" 2>/dev/null || exit 22
    printf '$WINDOW_READY'
    while kill -0 "${'$'}server" 2>/dev/null && kill -0 "${'$'}client" 2>/dev/null; do
        result=0
        IFS= read -rt 1 || result=${'$'}?
        [[ "${'$'}result" -gt 128 ]] || break
    done
""".trimIndent(), "alook-vnc", directory)

internal suspend fun useLinuxWindow(
    process: Process,
    password: String,
    terminate: () -> Unit,
    show: suspend () -> Unit,
) {
    try {
        currentCoroutineContext().ensureActive()
        process.outputStream.write("$password\n".toByteArray(Charsets.US_ASCII))
        process.outputStream.flush()
        val ready = withTimeoutOrNull(15_000) {
            while (process.isAlive && process.inputStream.available() == 0) delay(50)
            process.isAlive && process.inputStream.read() == WINDOW_READY.code
        }
        if (ready != true) {
            val code = if (process.isAlive) null else process.exitValue()
            error(when (code) {
                21, null -> "Xvnc 未能启动，请检查显示 :72 和端口 5901 是否被占用"
                22 -> "xterm 未能启动，请检查图形窗口软件包后重试"
                else -> "Linux 窗口初始化失败，请检查图形窗口软件包后重试"
            })
        }
        show()
    } finally {
        runCatching { process.outputStream.close() }
        try {
            if (!process.waitFor(3, TimeUnit.SECONDS)) terminate()
        } finally {
            process.inputStream.close()
        }
    }
}
