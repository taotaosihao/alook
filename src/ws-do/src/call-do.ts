import { DurableObject } from "cloudflare:workers"
import { createLogger } from "@alook/shared"
import { CallClientMessageSchema, CallPreparationSchema, packCallSound, type CallPreparation, type CallServerMessage } from "@alook/shared/call-live"
import { canHoldCalls, openTalk } from "./calls/open-talk"
import type { CallTalk } from "./calls/talk"

const log = createLogger({ service: "call-do" })

const PREPARED = "prepared"
const OPEN_WITHIN_MS = 60_000
const START_WITHIN_MS = 10_000
const MAX_CALL_MS = 60 * 60_000
const IDLE_MS = 10 * 60_000
const CHECK_INTERVAL_MS = 30_000
const MAX_SOUND_FRAME = 32_768
/** About five seconds: what was said while the speech services were still connecting. */
const MAX_EARLY_SOUND = 240_000

type Prepared = CallPreparation & { expiresAt: number }

/** One call. It lives as long as its connection, and nothing of the talk is stored. */
export class CallDurableObject extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === "POST" && url.pathname === "/prepare") {
      if (!canHoldCalls(this.env)) return Response.json({ error: "live calls are not set up" }, { status: 501 })
      const parsed = CallPreparationSchema.safeParse(await request.json().catch(() => null))
      if (!parsed.success) return Response.json({ error: "invalid call" }, { status: 400 })
      const expiresAt = Date.now() + OPEN_WITHIN_MS
      await this.ctx.storage.put<Prepared>(PREPARED, { ...parsed.data, expiresAt })
      await this.ctx.storage.setAlarm(expiresAt)
      return Response.json({ ok: true })
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 })
    const prepared = await this.ctx.storage.get<Prepared>(PREPARED)
    await this.ctx.storage.deleteAll()
    if (!prepared || prepared.expiresAt < Date.now()) return new Response("Call not found", { status: 404 })
    const { 0: client, 1: server } = new WebSocketPair()
    server.binaryType = "arraybuffer"
    server.accept()
    this.hold(server, prepared)
    return new Response(null, { status: 101, webSocket: client })
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  private hold(socket: WebSocket, { botName }: CallPreparation) {
    const startedAt = Date.now()
    let lastActive = startedAt
    let soundBytes = 0
    let early: Uint8Array[] = []
    let earlyBytes = 0
    let talk: CallTalk | null = null
    const stop = new AbortController()
    let started = false
    let ended = false

    const send = (message: CallServerMessage) => {
      if (ended) return
      if (message.type === "hearing" || message.type === "asked" || message.type === "quick") lastActive = Date.now()
      socket.send(JSON.stringify(message))
    }
    const end = () => {
      if (ended) return
      ended = true
      clearInterval(check)
      clearTimeout(startLimit)
      stop.abort()
      talk?.close()
      try { socket.close(1000) } catch { /* Already closed by the browser. */ }
    }
    const over = (reason: "idle" | "expired" | "lost") => {
      send({ type: "over", reason })
      end()
    }
    const check = setInterval(() => {
      if (Date.now() - startedAt > MAX_CALL_MS) over("expired")
      else if (Date.now() - lastActive > IDLE_MS) over("idle")
    }, CHECK_INTERVAL_MS)
    const startLimit = setTimeout(() => { if (!started) end() }, START_WITHIN_MS)

    socket.addEventListener("close", end)
    socket.addEventListener("error", end)
    socket.addEventListener("message", ({ data }) => {
      if (ended) return
      if (typeof data !== "string") {
        const sound = new Uint8Array(data as ArrayBuffer)
        soundBytes += sound.byteLength
        // Twice as much as anybody can say in that time is not a microphone.
        if (sound.byteLength > MAX_SOUND_FRAME || sound.byteLength % 2 !== 0 || soundBytes > (Date.now() - startedAt + 10_000) * 96) end()
        else if (talk) talk.hear(sound)
        else if (earlyBytes < MAX_EARLY_SOUND) {
          early.push(sound)
          earlyBytes += sound.byteLength
        }
        return
      }
      const message = parseMessage(data)
      if (!message) return
      if (message.type !== "start") {
        if (message.type === "say" || message.type === "reply") lastActive = Date.now()
        talk?.receive(message)
        return
      }
      if (started) return
      started = true
      openTalk(this.env, botName, {
        language: message.language,
        history: message.history,
        send,
        sendSound: (id, sound) => { if (!ended) socket.send(packCallSound(id, sound)) },
        onLost: () => { over("lost") },
      }, stop.signal).then((opened) => {
        if (ended) {
          opened.talk.close()
          return
        }
        talk = opened.talk
        for (const sound of early) talk.hear(sound)
        early = []
        send({ type: "ready", duplex: opened.duplex })
      }).catch((error: unknown) => {
        if (ended) return
        log.warn("call_open_failed", { error: String(error) })
        over("lost")
      })
    })
  }
}

function parseMessage(data: string) {
  try {
    return CallClientMessageSchema.parse(JSON.parse(data))
  } catch {
    return null
  }
}
