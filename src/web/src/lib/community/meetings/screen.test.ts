import "fake-indexeddb/auto"
import { afterEach, expect, it, vi } from "vitest"
import type { MeetingLine, MeetingNote } from "@alook/shared/community-meeting"
import { looksNew } from "./screen-recorder"
import { forgetScreen, keepPart, partStarts, readPart, recordedMeetings, screenPartAt } from "./screen-recordings"
import { SpokenHints } from "./spoken-hints"

afterEach(() => { vi.unstubAllGlobals() })

it("keeps the parts of each meeting on this device until the meeting is deleted", async () => {
  const video = new Blob(["film"], { type: "video/webm" })
  for (const [meetingId, startMs] of [["m1", 15_000], ["m1", 0], ["m2", 0]] as const) await keepPart({ owner: "me", meetingId, startMs }, video)
  await keepPart({ owner: "somebody", meetingId: "m3", startMs: 0 }, video)
  await keepPart({ owner: "me", meetingId: "m1", startMs: 30_000 }, new Blob())
  // The last part is complete only after the recording stops.
  let complete: (video: Blob) => void = () => undefined
  void keepPart({ owner: "me", meetingId: "m1", startMs: 45_000 }, new Promise((resolve) => { complete = resolve }))
  setTimeout(() => { complete(video) }, 20)
  const starts = await partStarts("m1")
  expect(starts).toEqual([0, 15_000, 45_000])
  expect([-1, 0, 14_999, 15_000, 29_999, 30_000].map((ms) => screenPartAt(starts, ms))).toEqual([undefined, 0, 0, 15_000, 15_000, undefined])
  expect(await readPart("m1", 15_000)).toMatchObject({ meetingId: "m1", startMs: 15_000 })
  expect(await recordedMeetings("me")).toEqual(["m1", "m2"])
  await forgetScreen("m1")
  expect(await partStarts("m1")).toEqual([])
  expect(await recordedMeetings("me")).toEqual(["m2"])
  expect(await recordedMeetings("somebody")).toEqual(["m3"])
})

it("sees another slide, but not a pointer or a face that moves", () => {
  const view = (change: (spot: number) => number) => Uint8ClampedArray.from({ length: 32 * 32 * 4 }, (_, index) => index % 4 === 3 ? 255 : change(Math.floor(index / 4)))
  const slide = view(() => 200)
  expect(looksNew(null, slide)).toBe(true)
  expect(looksNew(slide, view(() => 210))).toBe(false)
  expect(looksNew(slide, view((spot) => spot < 60 ? 20 : 200))).toBe(false)
  expect(looksNew(slide, view((spot) => spot < 200 ? 20 : 200))).toBe(true)
})

it("reads out only what is new, once, and falls silent at once", () => {
  const said: string[] = []
  const cancel = vi.fn()
  vi.stubGlobal("speechSynthesis", { speak: ({ text }: { text: string }) => { said.push(text) }, cancel })
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} })
  const ask = (key: string, version: number, text: string, kind = "ask") => ({ key, version, kind, text, confirmedAt: null }) as unknown as MeetingNote
  const answer = (seq: number, text: string) => ({ seq, kind: "answer", text }) as MeetingLine
  const hints = new SpokenHints("zh")
  hints.update([ask("a", 1, "旧的")], [answer(1, "旧的回答")])
  hints.update([ask("a", 1, "旧的"), ask("b", 1, "谁来回滚"), ask("c", 1, "已查到", "finding")], [answer(1, "旧的回答"), answer(4, "十五万")])
  hints.update([ask("a", 1, "旧的"), ask("b", 1, "谁来回滚"), ask("b", 2, "谁来按回滚")], [answer(1, "旧的回答"), answer(4, "十五万")])
  expect(said).toEqual(["十五万", "谁来回滚", "谁来按回滚"])
  hints.stop()
  expect(cancel).toHaveBeenCalledOnce()
})
