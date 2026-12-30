import { MEETING_SOUND_KEPT_MS, MEETING_SOUND_RATE, type MeetingClientMessage, type MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { ApiError } from "@/lib/errors"
import { inMacApp, nothingShared, stopSharing, type ComputerShare } from "./computer"
import { recordScreen } from "./screen-recorder"

/** What the microphone worklet sends at once. */
const FRAME_MS = 80
const LONGEST_WAIT_MS = 15_000

export type RecorderStop = "denied" | "unavailable" | "unshared" | Extract<MeetingServerMessage, { type: "over" }>["reason"]
export type RecorderState = { phase: "starting" | "recording" | "reconnecting" | "silenced" } | { phase: "stopped"; reason?: RecorderStop }
export interface MeetingRecorder { stop: () => void }
/** Where the picture of the meeting goes: the recording stays on this device, a still goes to the bot. */
export interface ScreenTarget { owner: string; meetingId: string; onStill: (still: Blob, atMs: number) => Promise<boolean>; onEnd: () => void }

/** Sound that the server has not settled yet. Positions count from the start of the meeting. */
export class SoundTail {
  private frames: ArrayBuffer[] = []
  private startMs = 0
  private placed = false

  add(frame: ArrayBuffer) {
    this.frames.push(frame)
    if (this.frames.length * FRAME_MS > MEETING_SOUND_KEPT_MS) this.drop(1)
  }

  /** The end of all sound so far, or null before the server said where the meeting is. */
  get endMs(): number | null { return this.placed ? this.startMs + this.frames.length * FRAME_MS : null }

  /** Where to go on when the server is at `ms`. `lostUntil` is set when older sound is no longer there. */
  from(ms: number): { lostUntil: number | null; frames: readonly ArrayBuffer[] } {
    // The meeting may be older than this recorder.
    if (!this.placed) this.startMs = ms
    this.placed = true
    this.settle(ms)
    return { lostUntil: this.startMs > ms ? this.startMs : null, frames: this.frames }
  }

  settle(ms: number) {
    if (this.placed) this.drop(Math.max(0, Math.min(this.frames.length, Math.floor((ms - this.startMs) / FRAME_MS))))
  }

  private drop(count: number) {
    this.frames.splice(0, count)
    this.startMs += count * FRAME_MS
  }
}

/** Records in this page: the microphone, mixed with what the computer plays if that was shared. It goes on through lost connections, and as long as the page stays open. */
export function openBrowserRecorder({ connect, computer = nothingShared, screen, onState }: { connect: () => Promise<string>; computer?: ComputerShare; screen?: ScreenTarget; onState: (state: RecorderState) => void }): MeetingRecorder {
  const tail = new SoundTail()
  let context: AudioContext | null = null
  let microphone: MediaStream | null = null
  let filming: ReturnType<typeof recordScreen> | null = null
  let socket: WebSocket | null = null
  let ready = false
  let stopped = false
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const post = (message: MeetingClientMessage) => { socket?.send(JSON.stringify(message)) }

  function end(reason?: RecorderStop) {
    if (stopped) return
    stopped = true
    clearTimeout(retry)
    if (ready && !reason) post({ type: "stop" })
    socket?.close()
    filming?.stop()
    stopSharing(computer)
    for (const track of microphone?.getTracks() ?? []) track.stop()
    void context?.close()
    onState({ phase: "stopped", ...(reason ? { reason } : {}) })
  }

  async function listen() {
    try {
      // Voices from across a room, so nothing that is meant for a headset. Through loudspeakers the microphone would hear the others a second time.
      // The Mac app has no such setting: there it would turn the meeting down.
      const echoCancellation = (computer.sound && !inMacApp() ? "all" : false) as boolean
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation, noiseSuppression: false, autoGainControl: true }, video: false })
      if (stopped) { for (const track of microphone.getTracks()) track.stop(); return }
      microphone.getAudioTracks()[0]?.addEventListener("ended", () => { end("unavailable") })
      computer.sound?.getAudioTracks()[0]?.addEventListener("ended", () => { end("unshared") })
      context = new AudioContext()
      await context.audioWorklet.addModule("/call-microphone.js")
      if (stopped) return
      const worklet = new AudioWorkletNode(context, "call-microphone", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit", processorOptions: { rate: MEETING_SOUND_RATE } })
      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        tail.add(data)
        if (ready) socket?.send(data)
      }
      const all = new GainNode(context)
      for (const source of [microphone, computer.sound]) if (source) context.createMediaStreamSource(source).connect(all)
      all.connect(worklet).connect(new GainNode(context, { gain: 0 })).connect(context.destination)
      void context.resume()
      if (computer.picture && screen) {
        const sound = context.createMediaStreamDestination()
        all.connect(sound)
        filming = recordScreen({ ...screen, picture: computer.picture, sound: sound.stream, nowMs: () => tail.endMs })
      }
    } catch (error) {
      end(error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "unavailable")
      return
    }
    void open()
  }

  async function open() {
    let address: string
    try {
      address = await connect()
    } catch (error) {
      if (error instanceof ApiError && error.status < 500 && error.status !== 429) end("ended")
      else again()
      return
    }
    if (stopped) return
    const next = new WebSocket(address)
    socket = next
    next.addEventListener("open", () => { if (socket === next) post({ type: "record" }) })
    next.addEventListener("close", () => {
      if (stopped || socket !== next) return
      ready = false
      again()
    })
    next.addEventListener("message", ({ data }: MessageEvent<string>) => {
      if (stopped || socket !== next) return
      const message = JSON.parse(data) as MeetingServerMessage
      if (message.type === "heard") tail.settle(message.ms)
      else if (message.type === "over") end(message.reason)
      else if (message.type === "ready") {
        const { lostUntil, frames } = tail.from(message.ms)
        if (lostUntil !== null) post({ type: "skip", ms: lostUntil })
        for (const frame of frames) next.send(frame)
        ready = true
        failures = 0
        onState({ phase: "recording" })
      }
    })
  }

  function again() {
    if (stopped) return
    onState({ phase: "reconnecting" })
    retry = setTimeout(() => { void open() }, Math.min(1_000 * 2 ** failures, LONGEST_WAIT_MS))
    failures += 1
  }

  onState({ phase: "starting" })
  void listen()
  return { stop: () => { end() } }
}

type NativeBridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null }

/** The Android app records in a service of its own, which goes on with a locked screen and without this page. */
export function nativeRecorder(): NativeBridge | null {
  return typeof window === "undefined" ? null : (window as Window & { alookMeetingRecorder?: NativeBridge }).alookMeetingRecorder ?? null
}
