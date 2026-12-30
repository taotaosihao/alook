import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs, parseEnv } from "node:util"
import { SteadyTranscriber } from "../src/meetings/steady-transcriber"
import { MEETING_BYTES_PER_MS, MEETING_SAMPLE_RATE, type OpenSocket, type TranscriberConfig } from "../src/meetings/transcriber"
import { readTranscribers } from "../src/meetings/transcribers"
import { characterErrors, middle, speakerErrors, type Said } from "./transcript-score"

const PACKET_MS = 100
const HELP = `Plays one recording to every service in MEETING_TRANSCRIBERS at normal speed and compares the results.
The recording is sent to these services. Use only recordings everybody in them agreed to.

  pnpm meeting:compare --recording talk.wav [--truth talk.json] [--settings src/ws-do/.dev.vars]
                       [--only id,id] [--terms word,word] [--drop-at seconds] [--language zh-CN] [--out folder]

The recording must be a mono 16 kHz 16-bit WAV file:  ffmpeg -i talk.m4a -ac 1 -ar 16000 -c:a pcm_s16le talk.wav
The truth is a list like  [{"startMs":0,"endMs":1800,"speaker":"A","text":"..."}]
--drop-at cuts the connection once, to see whether voices keep their numbers.
MEETING_TRANSCRIBER_PRICES={"id":1.5} adds the price per hour in your currency.`

export function readRecording(file: Uint8Array): Uint8Array {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const name = (at: number) => String.fromCharCode(...file.subarray(at, at + 4))
  if (file.length < 44 || name(0) !== "RIFF" || name(8) !== "WAVE") throw new Error("The recording is not a WAV file")
  let format = false
  for (let at = 12; at + 8 <= file.length;) {
    const size = view.getUint32(at + 4, true)
    if (name(at) === "fmt ") {
      format = view.getUint16(at + 10, true) === 1 && view.getUint32(at + 12, true) === MEETING_SAMPLE_RATE && view.getUint16(at + 22, true) === 16
      if (!format) throw new Error("The recording must be mono, 16 kHz and 16-bit")
    } else if (name(at) === "data") {
      if (!format) break
      return file.subarray(at + 8, Math.min(file.length, at + 8 + size))
    }
    at += 8 + size + size % 2
  }
  throw new Error("The recording has no sound")
}

export interface Outcome {
  id: string; words: Said[]; gaps: [number, number][]; delays: number[]; firstWordMs: number | null; failure?: string
}

export async function play(config: TranscriberConfig, sound: Uint8Array, options: { language: string; terms: string[]; dropAtMs?: number }, openSocket: OpenSocket): Promise<Outcome> {
  const outcome: Outcome = { id: config.id, words: [], gaps: [], delays: [], firstWordMs: null }
  const began = performance.now()
  const line = new SteadyTranscriber(config, options, {
    words: ({ startMs, endMs, speaker, text, final }) => {
      const now = performance.now() - began
      outcome.firstWordMs ??= Math.max(0, now - startMs)
      if (!final) return
      outcome.words.push({ startMs, endMs, speaker, text })
      outcome.delays.push(Math.max(0, now - endMs))
    },
    gap: (startMs, endMs) => { outcome.gaps.push([startMs, endMs]) },
    state: (state, reason) => { if (state === "failed") outcome.failure = reason ?? "failed" },
  }, openSocket)
  line.start()
  const packet = PACKET_MS * MEETING_BYTES_PER_MS
  for (let at = 0; at < sound.length && !outcome.failure; at += packet) {
    const ms = at / MEETING_BYTES_PER_MS
    const early = ms - (performance.now() - began)
    if (early > 0) await new Promise((done) => { setTimeout(done, early) })
    line.hear(sound.slice(at, at + packet))
    if (options.dropAtMs !== undefined && ms <= options.dropAtMs && options.dropAtMs < ms + PACKET_MS) line.drop()
  }
  await line.finish()
  if (!outcome.failure && !outcome.words.length) outcome.failure = "no words arrived"
  return outcome
}

const percent = (value: number | null) => value === null ? "-" : `${(value * 100).toFixed(1)}%`
const seconds = (value: number | null) => value === null ? "-" : `${(value / 1_000).toFixed(1)} s`

export function table(outcomes: readonly Outcome[], truth: readonly Said[] | undefined, prices: Readonly<Record<string, unknown>>): string {
  const rows = outcomes.map((outcome) => [
    outcome.id,
    truth ? percent(characterErrors(truth, outcome.words)) : "-",
    truth ? percent(speakerErrors(truth, outcome.words)) : "-",
    String(new Set(outcome.words.flatMap(({ speaker }) => speaker ?? [])).size || "-"),
    seconds(outcome.firstWordMs), seconds(middle(outcome.delays)), seconds(middle(outcome.delays, 0.95)),
    seconds(outcome.gaps.reduce((sum, [start, end]) => sum + end - start, 0)),
    typeof prices[outcome.id] === "number" ? String(prices[outcome.id]) : "-",
    outcome.failure ?? "ok",
  ])
  const head = ["service", "wrong characters", "wrong speaker", "voices", "first words after", "final after (median)", "final after (95%)", "missing", "price per hour", "result"]
  return [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n")
}

const openNodeSocket: OpenSocket = (address, headers) => new Promise((done, fail) => {
  // Node accepts headers here; browsers and the shared types do not.
  const socket = new (WebSocket as unknown as new (address: string, options: object) => WebSocket)(address, { headers })
  socket.addEventListener("open", () => { done(socket) })
  // The address holds a signature, so it stays out of the message.
  socket.addEventListener("error", () => { fail(new Error("connection failed")) })
})

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    recording: { type: "string" }, truth: { type: "string" }, settings: { type: "string" }, only: { type: "string" }, terms: { type: "string" },
    "drop-at": { type: "string" }, language: { type: "string", default: "zh-CN" }, out: { type: "string" }, help: { type: "boolean" },
  } })
  if (values.help || !values.recording) { console.log(HELP); return }
  const at = (path: string) => resolve(process.env.INIT_CWD ?? ".", path)
  const settings = { ...(values.settings ? parseEnv(readFileSync(at(values.settings), "utf8")) : {}), ...process.env }
  const only = values.only?.split(",")
  const configs = readTranscribers(settings).filter(({ id }) => !only || only.includes(id))
  if (!configs.length) throw new Error("No service to compare. Fill in MEETING_TRANSCRIBERS.")
  const sound = readRecording(readFileSync(at(values.recording)))
  const truth = values.truth ? JSON.parse(readFileSync(at(values.truth), "utf8")) as Said[] : undefined
  const prices = settings.MEETING_TRANSCRIBER_PRICES ? JSON.parse(settings.MEETING_TRANSCRIBER_PRICES) as Record<string, unknown> : {}
  const dropAt = values["drop-at"] === undefined ? undefined : Number(values["drop-at"]) * 1_000
  if (dropAt !== undefined && !(dropAt >= 0)) throw new Error("--drop-at must be a number of seconds")
  console.log(`Playing ${seconds(sound.length / MEETING_BYTES_PER_MS)} to ${configs.map(({ id }) => id).join(", ")} ...`)
  const outcomes = await Promise.all(configs.map((config) => play(config, sound, {
    language: values.language, terms: values.terms?.split(",").filter(Boolean) ?? [], ...(dropAt === undefined ? {} : { dropAtMs: dropAt }),
  }, openNodeSocket)))
  console.log(`\n${table(outcomes, truth, prices)}`)
  if (values.out) {
    mkdirSync(at(values.out), { recursive: true })
    for (const outcome of outcomes) writeFileSync(join(at(values.out), `${outcome.id}.json`), JSON.stringify(outcome, null, 2), { mode: 0o600 })
  }
}

if (process.argv[1]?.endsWith("compare-transcribers.ts")) {
  main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1 })
}
