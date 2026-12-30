import { tauriInvoke } from "@alook/shared/mode"
import { getNativeDesktopPlatform } from "@/lib/desktop-chrome/tauri-chrome-adapter"
import { isOutdatedNativeError } from "@/lib/community/native-error"

/** On, unless the owner switched it off on this device. The picture is the other way round. */
const USUAL = { sound: true, picture: false } as const
type Part = "sound" | "picture"
const chosen: Partial<Record<Part, boolean>> = {}

/** What a meeting app on this computer plays and shows. */
export interface ComputerShare { sound: MediaStream | null; picture: MediaStream | null; /** What else has to stop. */ close?: () => void }
export const nothingShared: ComputerShare = { sound: null, picture: null }

export const inMacApp = () => getNativeDesktopPlatform() === "macos"

/** Chromium and the Mac app can hand over what the computer plays, so a meeting in any app can be heard. */
export function canShareComputer(): boolean {
  if (typeof navigator === "undefined") return false
  if (inMacApp()) return true
  const { userAgentData, mediaDevices } = navigator as Navigator & { userAgentData?: { mobile: boolean } }
  return userAgentData?.mobile === false && typeof mediaDevices?.getDisplayMedia === "function"
}

/** Older macOS web views have no way to choose a window. */
export const canSharePicture = () => canShareComputer() && typeof navigator.mediaDevices?.getDisplayMedia === "function"

export function wantsFromComputer(part: Part): boolean {
  if (!(part === "picture" ? canSharePicture() : canShareComputer())) return false
  const now = chosen[part]
  if (now !== undefined) return now
  try {
    const kept = localStorage.getItem(part === "sound" ? "alook:meeting-computer-sound" : "alook:meeting-picture")
    return kept === null ? USUAL[part] : kept === "on"
  } catch { return USUAL[part] }
}

export function chooseFromComputer(part: Part, on: boolean) {
  chosen[part] = on
  try { localStorage.setItem(part === "sound" ? "alook:meeting-computer-sound" : "alook:meeting-picture", on ? "on" : "off") } catch { /* It is only asked again. */ }
}

export class NothingShared extends Error {
  constructor(readonly reason: "canceled" | "missing" | "macMissing" | "macOld" | "appOld" | "noPicture") { super(`computer: ${reason}`) }
}

export function stopSharing({ sound, picture, close }: ComputerShare) {
  for (const track of [...sound?.getTracks() ?? [], ...picture?.getTracks() ?? []]) track.stop()
  close?.()
}

/** Asks for what the owner wants to share. Browsers allow that only right after a click. */
export async function openComputer(): Promise<ComputerShare> {
  const sound = wantsFromComputer("sound")
  const picture = wantsFromComputer("picture")
  if (!sound && !picture) return nothingShared
  if (!inMacApp()) return share(sound, picture)
  const shared = picture ? await share(false, true) : nothingShared
  try {
    return sound ? { ...shared, ...await openMacSound() } : shared
  } catch (error) {
    stopSharing(shared)
    throw error
  }
}

async function share(sound: boolean, picture: boolean): Promise<ComputerShare> {
  let shared: MediaStream
  try {
    shared = await navigator.mediaDevices.getDisplayMedia({
      // Slides and text, not films. It also keeps the recording small.
      video: picture ? { frameRate: { max: 5 }, width: { max: 1_280 }, height: { max: 1_280 } } : true,
      audio: sound ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
      // Newer than the types: offer the sound of the whole computer, also when a single window is chosen.
      ...(sound ? { systemAudio: "include", windowAudio: "system" } : {}), monitorTypeSurfaces: "include", selfBrowserSurface: "exclude",
    } as DisplayMediaStreamOptions)
  } catch (error) {
    throw new NothingShared(inMacApp() && !(error instanceof DOMException && error.name === "NotAllowedError") ? "noPicture" : "canceled")
  }
  const [views, sounds] = [shared.getVideoTracks(), shared.getAudioTracks()]
  const missing = sound && sounds.length === 0
  if (!picture || missing) for (const track of views) track.stop()
  if (missing) throw new NothingShared("missing")
  return { sound: sound ? new MediaStream(sounds) : null, picture: picture ? new MediaStream(views) : null }
}

type NativeChannel = { onmessage: (message: string) => void }
type NativeWindow = Window & { __TAURI__?: { core?: { Channel?: new () => NativeChannel } } }
const MAC_RATE = 16_000
/** Sound comes in pieces of 80 ms, and not always on time. */
const MAC_LATE_SECONDS = 0.2

/** The web view of the Mac app cannot hear other apps, so the app itself does and passes it on. */
async function openMacSound(): Promise<Pick<ComputerShare, "sound" | "close">> {
  const Channel = (window as NativeWindow).__TAURI__?.core?.Channel
  if (!Channel) throw new NothingShared("appOld")
  const context = new AudioContext({ sampleRate: MAC_RATE })
  const out = context.createMediaStreamDestination()
  const channel = new Channel()
  let next = 0
  channel.onmessage = (message) => {
    if (context.state === "suspended") void context.resume()
    const bytes = Uint8Array.from(atob(message), (letter) => letter.charCodeAt(0))
    const samples = Float32Array.from(new Int16Array(bytes.buffer), (sample) => sample / 32_768)
    const buffer = context.createBuffer(1, samples.length, MAC_RATE)
    buffer.copyToChannel(samples, 0)
    // After a silence, or when far behind, it starts afresh.
    if (next < context.currentTime || next > context.currentTime + 5 * MAC_LATE_SECONDS) next = context.currentTime + MAC_LATE_SECONDS
    const piece = new AudioBufferSourceNode(context, { buffer })
    piece.connect(out)
    piece.start(next)
    next += buffer.duration
  }
  try {
    await tauriInvoke("computer_sound_start", { channel })
  } catch (error) {
    void context.close()
    throw new NothingShared(isOutdatedNativeError(error) ? "appOld" : error === "unsupported" ? "macOld" : "macMissing")
  }
  return {
    sound: out.stream,
    close: () => {
      void context.close()
      tauriInvoke("computer_sound_stop").catch(() => undefined)
    },
  }
}
