import type { CallBot, CallClientMessage, CallStage, CallTask } from "@alook/shared/call-live"
import type { CallLanguage } from "@alook/shared/call-text"
import { HANDOFF } from "./minicpm-prompt"

/** After this long without a result the caller hears once how far it is. */
const NO_RESULT_MS = 20_000
/** A phone that changes its network is away for a moment. */
const AWAY_MS = 5_000
/** An answer to whether another bot shall do it comes this soon. */
const OFFER_MS = 60_000
/** More names than this nobody wants to hear. */
const NAMES_IN_OFFER = 2

/** Nobody has said how far a task is. */
type Known = CallStage | "unknown"
/** `told` is what the caller has heard about it since. */
export type HandedTask = { bot: CallBot; text: string; since: number; quiet: boolean; stage?: CallStage; told: Set<Known> }
type Entry = { id: string; task: HandedTask }

const STAGES = ["begun", "stopped", "busy", "waiting", "away", "unknown"] as const satisfies readonly Known[]
type Lines = Record<Known, (names: string) => string> & { and: string; or: string; gap: string; offer: (names: string) => string }
const lines: Record<CallLanguage, Lines> = {
  "zh-CN": {
    begun: (names) => `${names}还在办，一有结果我就告诉你。`,
    stopped: (names) => `${names}停下来了，还没有给结果。`,
    busy: (names) => `已经发给${names}了，${names}还在忙别的。`,
    waiting: (names) => `已经发给${names}了，还没有开始办。`,
    away: (names) => `${names}现在连不上，要等上线才能办。`,
    unknown: (names) => `已经发给${names}了，还没有结果，一有结果我就告诉你。`,
    and: "、", or: "还是", gap: "",
    offer: (names) => `要不要换${names || "别的助手"}来办？`,
  },
  "en-US": {
    begun: (names) => `${names} is still on it. I’ll tell you as soon as there is a result.`,
    stopped: (names) => `${names} has stopped and has not given a result.`,
    busy: (names) => `It went to ${names}, who is still busy with something else.`,
    waiting: (names) => `It went to ${names}, who has not begun yet.`,
    away: (names) => `${names} can’t be reached now, so it has to wait.`,
    unknown: (names) => `It went to ${names}. There is no result yet. I’ll tell you as soon as there is one.`,
    and: ", ", or: " or ", gap: " ",
    offer: (names) => `Shall ${names || "another bot"} do it instead?`,
  },
}

/** For the model to tell after a while, or as soon as it is so. */
const news: Record<Known, (name: string, text: string) => string> = {
  begun: (name, text) => `${name} has no result yet about ${text}. Tell the caller in a few words that ${name} is still working on it. Do not guess the result.`,
  stopped: (name, text) => `${name} has stopped working and gave no result about ${text}. Tell the caller so in a few words. Do not guess the result.`,
  busy: (name, text) => `${name} got ${text}, but is still busy with something else. Tell the caller so in a few words. Do not say that it is being worked on.`,
  waiting: (name, text) => `${name} got ${text}, but has not begun with it. Tell the caller so in a few words. Do not say that it is being worked on.`,
  away: (name, text) => `${name} cannot be reached now, so ${text} has to wait until ${name} is back. Tell the caller so in a few words. Do not say that it is being worked on.`,
  unknown: (name, text) => `${name} got ${text}, and there is no result yet. Tell the caller so in a few words. Do not say that it is being worked on, because nobody knows. Do not guess the result.`,
}

const askWhether = (names: string | null) => names === null ? "" : ` Then ask whether ${names || "another bot"} shall do it instead, and wait for the answer. Once they have answered, pass on their words with ${HANDOFF}, never your own.`

/** What the bots were given and have no result for yet, how far it is, and what the caller knows of that. Nothing counts as being worked on before its bot has begun. */
export class HandedTasks {
  private readonly all = new Map<string, HandedTask>()
  /** The bots that cannot be reached, and since when. */
  private readonly away = new Map<string, number>()
  /** The caller was asked whether another bot shall do this. */
  private offered: { id: string; at: number; answered: boolean } | null = null

  /** With `mayMove` a request can go to another bot later. */
  constructor(private readonly bots: readonly CallBot[], private readonly language: CallLanguage, private readonly mayMove: boolean, before: readonly CallTask[] = []) {
    for (const { id, bot, text, seconds, quiet, stage } of before) {
      const told = new Set<Known>(seconds * 1_000 > NO_RESULT_MS || stage === "away" ? [stage ?? "unknown"] : [])
      this.all.set(id, { bot: bots.find((one) => one.id === bot) ?? bots[0]!, text, since: Date.now() - seconds * 1_000, quiet: quiet ?? false, stage, told })
    }
  }

  add(id: string, bot: CallBot, text: string) {
    this.all.set(id, { bot, text, since: Date.now(), quiet: false, told: new Set() })
  }

  /** The caller does not want to hear about it any more. */
  silence(id: string) {
    const task = this.all.get(id)
    if (task) task.quiet = true
  }

  finish(ids: readonly string[]): HandedTask[] {
    const done = ids.flatMap((id) => this.all.get(id) ?? [])
    for (const id of ids) this.all.delete(id)
    return done
  }

  clear() { this.all.clear() }

  /** What the caller waits for. */
  waited(): Entry[] {
    return [...this.all].flatMap(([id, task]) => task.quiet ? [] : [{ id, task }])
  }

  /** For the one who thinks about what the caller says. */
  known(now: number): CallTask[] {
    return this.waited().map(({ id, task }) => {
      const stage = this.stageOf(task)
      return { id, bot: task.bot.id, text: task.text, seconds: (now - task.since) / 1_000, ...(stage === "unknown" ? {} : { stage }) }
    })
  }

  update({ tasks, away }: Extract<CallClientMessage, { type: "progress" }>) {
    for (const id of this.away.keys()) if (!away.includes(id)) this.away.delete(id)
    for (const id of away) if (!this.away.has(id)) this.away.set(id, Date.now())
    for (const [id, task] of this.all) task.stage = tasks.find((one) => one.id === id)?.stage
  }

  private stageOf({ bot, stage }: HandedTask): Known {
    return this.away.has(bot.id) ? "away" : stage ?? "unknown"
  }

  /** Who could do it instead. */
  others({ bot }: HandedTask): CallBot[] {
    return this.mayMove ? this.bots.filter(({ id }) => id && id !== bot.id && !this.away.has(id)) : []
  }

  /** The names as the caller is going to hear them. Null when nobody can take over. */
  private offer({ id, task }: Entry): string | null {
    const others = this.others(task)
    if (others.length === 0) return null
    this.offered = { id, at: Date.now(), answered: false }
    return others.length > NAMES_IN_OFFER ? "" : others.map(({ name }) => name).join(lines[this.language].or)
  }

  /** What the caller was last asked about, while they may still answer. `late` when they have said something since. */
  asked(): (Entry & { at: number; late: boolean }) | null {
    const { id, at, answered: late } = this.offered ?? { id: "", at: 0, answered: false }
    const task = Date.now() - at < OFFER_MS ? this.all.get(id) : undefined
    return task && !task.quiet && this.stageOf(task) !== "begun" ? { id, task, at, late } : null
  }

  /** The caller has said something, be it the answer or not. */
  answered() {
    if (this.offered) this.offered.answered = true
  }

  /** For the model to tell who has got it. */
  sent(id: string): string {
    const task = this.all.get(id)!
    const { name } = task.bot
    if (this.stageOf(task) !== "away") return `The request was sent to ${name}, and the result will come later. Tell the caller in a few words that you have sent it to ${name}. Do not say that ${name} is working on it, because that is not known yet. Do not guess the result.`
    task.told.add("away")
    return `The request was left for ${name}, who cannot be reached now and gets it once back. Tell the caller so in a few words. Do not say that it is being worked on.${askWhether(this.offer({ id, task }))}`
  }

  /** What the caller should hear now without having asked, one thing at a time. */
  news(now: number): string | null {
    for (const { id, task } of this.waited()) {
      const stage = this.stageOf(task)
      const waits = task.told.size > 0
      const isDue = stage === "away" ? now - this.away.get(task.bot.id)! > AWAY_MS
        : (stage === "begun" && waits) || (!waits && now - task.since >= NO_RESULT_MS)
      if (!isDue || task.told.has(stage)) continue
      task.told.add(stage)
      const text = JSON.stringify(task.text)
      if (stage === "begun" && waits) return `${task.bot.name} has begun with ${text} now. Tell the caller so in a few words. Do not guess the result.`
      return news[stage](task.bot.name, text) + askWhether(stage === "begun" || stage === "unknown" ? null : this.offer({ id, task }))
    }
    return null
  }

  /** How far everything is that the caller waits for, in words to say. */
  progress(): string {
    const waited = this.waited()
    const line = lines[this.language]
    const isLong = (task: HandedTask) => this.stageOf(task) === "away" || Date.now() - task.since > NO_RESULT_MS
    const parts = STAGES.flatMap((stage) => {
      const names = new Set(waited.filter(({ task }) => this.stageOf(task) === stage).map(({ task }) => task.bot.name))
      return names.size > 0 ? [line[stage]([...names].join(line.and))] : []
    })
    const stuck = waited.find(({ task }) => isLong(task) && !["begun", "unknown"].includes(this.stageOf(task)))
    const others = stuck ? this.offer(stuck) : null
    for (const { task } of waited) if (isLong(task)) task.told.add(this.stageOf(task))
    return [...parts, ...(others === null ? [] : [line.offer(others)])].join(line.gap)
  }
}
