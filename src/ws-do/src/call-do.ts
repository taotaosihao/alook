import { DurableObject } from "cloudflare:workers"
import { createLogger } from "@alook/shared"
import { CallClientMessageSchema, CallPreparationSchema, packCallSound, type CallPreparation, type CallServerMessage } from "@alook/shared/call-live"
import { canHoldCalls, canHoldPhoneCalls, openPhone, openTalk } from "./calls/open-talk"
import type { PhoneTalk } from "./calls/phone-talk"
import type { CallTalk } from "./calls/talk"

const log = createLogger({ service: "call-do" })

const PREPARED = "prepared"
const OPEN_WITHIN_MS = 60_000
const START_WITHIN_MS = 10_000
const MAX_CALL_MS = 60 * 60_000
const IDLE_MS = 10 * 60_000
const CHECK_INTERVAL_MS = 30_000
const MAX_SOUND_FRAME = 32_768
const MAX_CUT_IN_LOGS = 200
/** About five seconds: what was said while the speech services were still connecting. */
const MAX_EARLY_SOUND = 240_000

type Prepared = CallPreparation & { expiresAt: number }

/** One call. It lives as long as its connection, and nothing of the talk is stored. */
export class CallDurableObject extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === "POST" && url.pathname === "/prepare") {
      const parsed = CallPreparationSchema.safeParse(await request.json().catch(() => null))
      if (!parsed.success) return Response.json({ error: "invalid call" }, { status: 400 })
      if (!(parsed.data.phone ? canHoldPhoneCalls : canHoldCalls)(this.env)) return Response.json({ error: "live calls are not set up" }, { status: 501 })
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

  private hold(socket: WebSocket, { botName, bots, memory, phone }: CallPreparation) {
    const startedAt = Date.now()
    let lastActive = startedAt
    let soundBytes = 0
    let early: Uint8Array[] = []
    let earlyBytes = 0
    let talk: CallTalk | PhoneTalk | null = null
    const stop = new AbortController()
    let started = false
    let leaving = false
    let cutIns = 0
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
      clearTimeout(timeUp)
      stop.abort()
      talk?.close()
      try { socket.close(1000) } catch { /* Already closed by the browser. */ }
    }
    const over = (reason: Extract<CallServerMessage, { type: "over" }>["reason"]) => {
      if (ended || leaving) return
      leaving = true
      send({ type: "over", reason })
      if (!talk || !("report" in talk)) return end()
      talk.close()
      void talk.report().then((report) => {
        if (report) send({ type: "report", report })
        end()
      })
    }
    const check = setInterval(() => { if (Date.now() - lastActive > IDLE_MS && !(talk && "isWatching" in talk && talk.isWatching?.())) over("idle") }, CHECK_INTERVAL_MS)
    // A phone call lasts as long as the two people want.
    const timeUp = phone ? undefined : setTimeout(() => { over("expired") }, MAX_CALL_MS)
    const startLimit = setTimeout(() => { if (!started) end() }, START_WITHIN_MS)

    socket.addEventListener("close", end)
    socket.addEventListener("error", end)
    socket.addEventListener("message", ({ data }) => {
      if (ended || leaving) return
      if (typeof data !== "string") {
        const sound = new Uint8Array(data as ArrayBuffer)
        soundBytes += sound.byteLength
        // On the phone somebody may be on hold for long. The sound ends when the call does.
        if (phone) lastActive = Date.now()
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
      if (message.type === "finish") {
        over("finished")
        return
      }
      if (message.type === "pause") {
        if (talk && "pause" in talk) talk.pause(message.on)
        return
      }
      if (message.type === "found") {
        if (talk && "found" in talk) talk.found(message.text)
        return
      }
      if (message.type === "voice") {
        if (talk && "voice" in talk) talk.voice(message.by)
        return
      }
      if (message.type === "cut_in") {
        const { type: _, ...numbers } = message
        if (phone && cutIns++ < MAX_CUT_IN_LOGS) log.info("phone_cut_in", numbers)
        return
      }
      if (message.type !== "start") {
        if (message.type === "say" || message.type === "reply") lastActive = Date.now()
        talk?.receive(message)
        return
      }
      if (started) return
      started = true
      const { language, history, passes, open, voices, tasks, zone, watch, states } = message
      const sendSound = (id: number, sound: Uint8Array) => { if (!ended && !leaving) socket.send(packCallSound(id, sound)) }
      const onLost = () => { over("lost") }
      const opening = phone
        ? openPhone(this.env, phone, { language, voices, tasks, send, sendSound, onLost, onLeave: over }, stop.signal).then((opened) => ({ talk: opened, duplex: true }))
        : openTalk(this.env, botName, { language, history, memory, bots, passes, open, states, zone, watch, send, sendSound, onLost }, stop.signal)
      opening.then((opened) => {
        if (ended || leaving) {
          opened.talk.close()
          return
        }
        talk = opened.talk
        for (const sound of early) talk.hear(sound)
        early = []
        send({ type: "ready", duplex: opened.duplex, ...("passes" in opened && opened.passes ? { passes: true as const } : {}), ...("states" in opened && opened.states ? { states: true as const } : {}), ...(phone ? { phone: true as const } : {}), ...(phone?.listen ? { listens: true as const } : {}) })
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
