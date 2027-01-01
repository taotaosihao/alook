import type { CallStage } from "@alook/shared/call-live"
import type { CallMessage } from "./call-store"
import type { PassedTask } from "./call-session"

/** The chat with one of the bots that got something to do. */
export type CallChat = { bot: string; messages: readonly CallMessage[]; working: boolean }
export type CallResult = { id: string; text: string; tasks: string[] }
/** How the bots of this person are now. Null while that is not known. */
export type BotStates = ReadonlyMap<string, { online: boolean; working: boolean }>

const YES = /^(?:收到|好的|好嘞|好|嗯+|行|没问题|明白了?|了解|知道了|ok(?:ay)?|got it|sure|on it|will do)$/i
const WILL = /^(?:那|请)?(?:让我|我们?|咱们?)?(?:这就|马上|立刻|立即|现在|正在|正|先|再|去|来|会|要|开始|稍后|一会儿?|待会儿?|等下|[帮给][你您])*(?:看|查|找|搜|确认|处理|弄|问|办|核实|整理|改|写|翻|分析|告诉|回复)|^稍等|^等我|^等一?下|^(?:let me (?!know)|i['’]ll |i will |i am |i['’]m |looking|checking|working on|one moment|give me )/i
/** Behind this it is more than a promise. */
const FOUND = /了(?!解)|[查找看搜问翻][到过完]|完成|搞定|(?<!不)是(?!不是|否|什么|哪|谁|怎)|可以|应该|建议|没有|\d(?!\d*\s*(?:分钟|秒|min|sec))|\b(?:done|found|was|were|is|are)\b/i

/** Only says that it got the request, or that it is about to begin. A result that is taken for this would be lost. */
export function isReceipt(text: string): boolean {
  const parts = text.split(/[\s，,。.！!？?；;：:、~～…]*[，,。.！!？?；;：:、~～…\n][\s，,。.！!？?；;：:、~～…]*/).map((part) => part.trim()).filter(Boolean)
  return text.length <= 60 && parts.every((part) => YES.test(part) || (WILL.test(part) && !FOUND.test(part)))
}

/** Which messages of the bots are results. `settled` when nothing has changed in the chats for a moment. */
export function findResults(tasks: readonly PassedTask[], chats: readonly CallChat[], settled: boolean, needsChat: string): CallResult[] {
  return chats.flatMap(({ bot, messages, working }) => {
    const own = tasks.filter((task) => task.bot.id === bot && task.message)
    const waiting = own.filter(({ done }) => !done)
    const text = (message: CallMessage) => message.content?.trim() || needsChat
    const replies = messages.filter((message) => message.authorId === bot && !isReceipt(text(message)))
    const quoted = replies.flatMap((message) => {
      const task = own.find((one) => one.message!.id === message.replyTo?.id)
      return task ? [{ id: message.id, text: text(message), tasks: [task.id] }] : []
    })
    // Without a quote the last word counts, once the bot has stopped and has read everything it was given. It may also come after all is done.
    const last = replies.at(-1)
    const left = waiting.filter((task) => !quoted.some((result) => result.tasks.includes(task.id)))
    const about = left.length > 0 ? left : own
    if (working || !settled || !last || last.replyTo || about.length === 0 || about.some(({ message }) => message!.seq > (last.seq ?? 0))) return quoted
    return [...quoted, { id: last.id, text: text(last), tasks: about.map(({ id }) => id) }]
  })
}

/** How far the bots are with what they were given. A bot has begun when it starts to work after that or writes about it, and only then. `settled` as above. The same array when nothing is new. */
export function followTasks(tasks: readonly PassedTask[], chats: readonly CallChat[], bots: BotStates | null, settled: boolean): readonly PassedTask[] {
  const next = tasks.map((task) => {
    if (task.done) return task
    const { message: sent, bot } = task
    const chat = chats.find((one) => one.bot === bot.id)
    const state = bots?.get(bot.id)
    const working = state?.working ?? chat?.working ?? false
    const busy = Boolean(task.busy) && working
    const wrote = sent && chat?.messages.some(({ authorId, replyTo, seq = 0 }) => authorId === bot.id && (replyTo ? replyTo.id === sent.id : !busy && seq > sent.seq))
    const begun = Boolean(task.begun || wrote || (working && !busy))
    const stage: CallStage | undefined = !state ? undefined : !state.online ? "away" : !begun ? busy ? "busy" : "waiting" : working || !settled ? "begun" : "stopped"
    return stage === task.stage && busy === Boolean(task.busy) && begun === Boolean(task.begun) ? task : { ...task, stage, busy, begun }
  })
  return next.every((task, index) => task === tasks[index]) ? tasks : next
}
