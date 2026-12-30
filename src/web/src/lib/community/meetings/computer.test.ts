import { afterEach, beforeEach, expect, it, vi } from "vitest"

const native = vi.hoisted(() => ({ platform: "unknown", invoke: vi.fn() }))
vi.mock("@/lib/desktop-chrome/tauri-chrome-adapter", () => ({ getNativeDesktopPlatform: () => native.platform }))
vi.mock("@alook/shared/mode", () => ({ tauriInvoke: native.invoke }))

const track = () => ({ stop: vi.fn() })
class FakeStream {
  constructor(readonly tracks: { stop: () => void }[] = []) {}
  getTracks() { return this.tracks }
}
const getDisplayMedia = vi.fn()
const share = (video: object[], audio: object[]) => ({ getVideoTracks: () => video, getAudioTracks: () => audio })
/** The choice is remembered per page, so each test gets a new one. */
const load = async () => { vi.resetModules(); return import("./computer") }

let kept: Map<string, string>
beforeEach(() => {
  kept = new Map()
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) })
  vi.stubGlobal("navigator", { userAgentData: { mobile: false }, mediaDevices: { getDisplayMedia } })
  vi.stubGlobal("MediaStream", FakeStream)
})
afterEach(() => { native.platform = "unknown"; vi.unstubAllGlobals(); vi.clearAllMocks() })

it("offers nothing on a phone, where only the room can be heard", async () => {
  vi.stubGlobal("navigator", { userAgentData: { mobile: true }, mediaDevices: { getDisplayMedia } })
  const computer = await load()
  expect(computer.canShareComputer()).toBe(false)
  expect(await computer.openComputer()).toEqual({ sound: null, picture: null })
  expect(getDisplayMedia).not.toHaveBeenCalled()
})

it("takes the sound by default and gives the picture back, unless the owner wants it", async () => {
  const computer = await load()
  const [view, sound] = [track(), track()]
  getDisplayMedia.mockResolvedValue(share([view], [sound]))
  expect(await computer.openComputer()).toMatchObject({ sound: { tracks: [sound] }, picture: null })
  expect(view.stop).toHaveBeenCalledOnce()
  computer.chooseFromComputer("picture", true)
  const both = await computer.openComputer()
  expect(both).toMatchObject({ sound: { tracks: [sound] }, picture: { tracks: [view] } })
  expect(view.stop).toHaveBeenCalledOnce()
  computer.stopSharing(both)
  expect(view.stop).toHaveBeenCalledTimes(2)
  expect(sound.stop).toHaveBeenCalledOnce()
  computer.chooseFromComputer("sound", false)
  getDisplayMedia.mockResolvedValue(share([view], []))
  expect(await computer.openComputer()).toMatchObject({ sound: null, picture: { tracks: [view] } })
  expect(getDisplayMedia).toHaveBeenLastCalledWith(expect.objectContaining({ audio: false }))
  expect([...kept]).toEqual([["alook:meeting-picture", "on"], ["alook:meeting-computer-sound", "off"]])
})

it("lets go of the picture when no sound came with it", async () => {
  const computer = await load()
  computer.chooseFromComputer("picture", true)
  const view = track()
  getDisplayMedia.mockResolvedValue(share([view], []))
  await expect(computer.openComputer()).rejects.toMatchObject({ reason: "missing" })
  expect(view.stop).toHaveBeenCalledOnce()
})

it("turns what the Mac app hears into sound for the page, and stops the app again", async () => {
  native.platform = "macos"
  vi.stubGlobal("navigator", {})
  const played: { at: number; samples: number[] }[] = []
  const channels: { onmessage: (message: string) => void }[] = []
  vi.stubGlobal("window", { __TAURI__: { core: { Channel: class { onmessage = () => undefined; constructor() { channels.push(this) } } } } })
  const close = vi.fn()
  vi.stubGlobal("AudioContext", class {
    currentTime = 10; state = "running"; close = close; resume = vi.fn()
    createMediaStreamDestination() { return { stream: new FakeStream([]) } }
    createBuffer(_: number, length: number, rate: number) { const samples: number[] = []; return { duration: length / rate, samples, copyToChannel: (from: Float32Array) => { samples.push(...from) } } }
  })
  vi.stubGlobal("AudioBufferSourceNode", class {
    constructor(_: unknown, private readonly options: { buffer: { samples: number[] } }) {}
    connect() { /* Nobody listens here. */ }
    start(at: number) { played.push({ at, samples: this.options.buffer.samples }) }
  })
  const computer = await load()
  expect([computer.canShareComputer(), computer.canSharePicture()]).toEqual([true, false])
  const opened = await computer.openComputer()
  expect(getDisplayMedia).not.toHaveBeenCalled()
  expect(native.invoke).toHaveBeenCalledWith("computer_sound_start", { channel: channels[0] })
  const frame = btoa(String.fromCharCode(...new Uint8Array(new Int16Array([16_384, -16_384]).buffer)))
  channels[0]!.onmessage(frame)
  channels[0]!.onmessage(frame)
  expect(played[0]).toEqual({ at: 10.2, samples: [0.5, -0.5] })
  expect(played[1]!.at).toBeCloseTo(10.2 + 2 / 16_000)
  native.invoke.mockResolvedValue(undefined)
  computer.stopSharing(opened)
  expect(native.invoke).toHaveBeenLastCalledWith("computer_sound_stop")
  expect(close).toHaveBeenCalledOnce()
})

it.each([["unsupported", "macOld"], ["failed", "macMissing"], ["Command computer_sound_start not found", "appOld"]])("explains what the Mac needs when it answers %s", async (answer, reason) => {
  native.platform = "macos"
  vi.stubGlobal("window", { __TAURI__: { core: { Channel: class {} } } })
  vi.stubGlobal("AudioContext", class { close = vi.fn(); createMediaStreamDestination() { return {} } })
  native.invoke.mockRejectedValue(answer)
  const computer = await load()
  await expect(computer.openComputer()).rejects.toMatchObject({ reason })
})
