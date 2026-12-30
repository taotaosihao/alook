import { nothingShared, type ComputerShare } from "./computer"
import { nativeRecorder, openBrowserRecorder, type MeetingRecorder, type RecorderState, type ScreenTarget } from "./meeting-recorder"

/** `computer` and `picture`: what the computer plays and shows is recorded too. */
type MeetingRecording = RecorderState & { meetingId: string; computer?: boolean; picture?: boolean }
interface MeetingStoreState {
  /** The meeting on screen. Recording does not depend on it. */
  openId: string | null
  recording: MeetingRecording | null
  /** Hints are read out while this device records. */
  aloud: boolean
}

const empty: MeetingStoreState = { openId: null, recording: null, aloud: false }

/** The one meeting that this device records, wherever the user goes in the app. */
class MeetingStore {
  private state = empty
  private readonly listeners = new Set<() => void>()
  private recorder: MeetingRecorder | null = null
  private native: ReturnType<typeof nativeRecorder> = null

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    this.attach()
    return () => { this.listeners.delete(listener) }
  }
  readonly read = () => this.state
  readonly readOnServer = () => empty

  readonly open = (id: string | null) => { this.update({ openId: id }) }
  readonly readAloud = (aloud: boolean) => { this.update({ aloud }) }

  record(meetingId: string, title: string, connect: () => Promise<string>, computer: ComputerShare = nothingShared, screen?: Pick<ScreenTarget, "owner" | "onStill">) {
    this.stop()
    if (this.native) {
      const { native } = this
      const starting = { meetingId, phase: "starting" as const }
      this.update({ recording: starting })
      // The owner may have paused again before the address came.
      const wanted = () => this.state.recording === starting
      connect().then(
        (address) => { if (wanted()) native.postMessage(JSON.stringify({ type: "start", meetingId, address, title })) },
        () => { if (wanted()) this.update({ recording: { meetingId, phase: "stopped", reason: "unavailable" } }) },
      )
      return
    }
    let picture = computer.picture !== null && screen !== undefined
    let now: RecorderState = { phase: "starting" }
    const show = () => { this.update({ recording: { ...now, meetingId, computer: computer.sound !== null, picture } }) }
    this.recorder = openBrowserRecorder({
      connect, computer,
      screen: screen && { ...screen, meetingId, onEnd: () => { picture = false; show() } },
      onState: (state) => { now = state; show() },
    })
  }

  readonly stop = () => {
    if (this.native) {
      this.native.postMessage(JSON.stringify({ type: "stop" }))
      const { recording } = this.state
      if (recording && recording.phase !== "stopped") this.update({ recording: { meetingId: recording.meetingId, phase: "stopped" } })
    }
    this.recorder?.stop()
    this.recorder = null
  }

  /** Another account may be next, so nothing of this one stays. */
  readonly leave = () => {
    this.stop()
    this.update(empty)
  }

  /** The service may have been recording since before this page was loaded. */
  private attach() {
    if (this.native) return
    this.native = nativeRecorder()
    if (!this.native) return
    this.native.onmessage = ({ data }) => {
      const { meetingId, ...state } = JSON.parse(data) as RecorderState & { meetingId?: string }
      if (meetingId) this.update({ recording: { ...state, meetingId } })
    }
    this.native.postMessage(JSON.stringify({ type: "state" }))
  }

  private update(change: Partial<MeetingStoreState>) {
    this.state = { ...this.state, ...change }
    if (this.state.recording?.phase === "stopped") this.state.aloud = false
    for (const listener of this.listeners) listener()
  }
}

export const meetingStore = new MeetingStore()
