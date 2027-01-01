import type { CallBot } from "./call-live"

/** About a look-up or work that is over, or not wanted. */
const NOT_WANTED = /(?:不用|不必|不要|不需要|先?别|没有?)(?:再|去|帮我|给我|你)*(?:查|搜|找|改|写|发|做|记)|[查搜找]\S{0,2}(?:到|完|好|出来)了?[吗没]|[查搜找]得怎么?样|记(?:住|下)了?[吗没]|\b(?:don['’]t|do not|no need|never mind|did you|have you)\b/i
const LOOK_UP = /查(?:查|一查|一?下|清楚)|搜(?:搜|一搜|一?下)|(?:上网|网上|联网)(?:去|帮我)?(?:查|搜|找|看)|(?:帮我|给我|去|你|请|再|来|^)搜索(?!功能|框|结果|引擎)|\b(?:look (?:\w+ )?up|search (?:for|the web|online)|google|find out)\b/i
const WORK = /(?:帮我?|给我|替我|麻烦你?|请你?)[^，。！？,.!?]{0,8}?(?:查|搜|改|写|发|建|删|整理|订|预约|提交|部署|跑一?下|下载|安装|生成|修)|(?:^|[，。,.\s]|请|去|你|再)把[^，。！？,.!?]{1,30}(?:改|换|删|发|加|存|写|移|合并|提交|关)|\b(?:please|can you|could you) (?:check|change|write|send|create|delete|fix|update|book|add)\b/i
const REMEMBER = /(?:^|[，。,.\s]|你|请|帮我|要|先|给我)(?:记住|记一下|记下来?|记着)|别忘了我|\bremember (?:that|my|this|i)\b/i
const CALL = "(?:让|叫|请|找|喊|派|问问?|问一?下|告诉|通知|交给|转给|ask|tell|have|get|let)"
/** Somebody is to do it who is none of the bots, as far as one can hear. */
const SOMEBODY = new RegExp(`${CALL}(?!我|你|他|她|它|大家|别人|谁|一?下|me\\b|you\\b)\\s*[^，。！？,.!?\\s]{1,8}\\s*(?:去|帮|来|查|搜|看|改|写|做|to\\b)`, "i")

/** Somebody is to get the work, whatever the name sounded like. “这张通知” is a thing. */
const FOR_SOMEBODY = /(?:让|叫|喊|派|问问|告诉|(?<![张个份条则的看这那])通知|交给|转给)(?!我|你|一?下|个|什么|啥|车)[^\s，。！？、,.!?]|\b(?:ask|tell|let) (?!me\b|you\b|it\b|us\b)\w/i
const TO_SOMEBODY = /^[^，,。\s]{2,4}[，,]\s*(?:你|帮|去|来|请)/

const plain = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, " ").trim()
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*")

/** The bots that are told to do something by their name. */
function named(words: string, bots: readonly CallBot[]): CallBot[] {
  const text = plain(words)
  const found = bots.flatMap((bot) => {
    const name = plain(bot.name)
    if (name.length < 2) return []
    const said = escape(name)
    return new RegExp(`${CALL}\\s*${said}|^(?:(?:嗯|那|嘿|诶|喂|hey|hi|ok) ?)?${said}(?= |你|帮|去|来|再|$)`, "i").test(text) ? [{ bot, name }] : []
  })
  return found.filter(({ name }) => !found.some((other) => other.name !== name && other.name.includes(name))).map(({ bot }) => bot)
}

export const isCalled = (words: string, bot: CallBot) => named(words, [bot]).length > 0

/** The bot for a request that is plain enough to pass on without thinking about it first. The bot of the call comes first in `bots`. With `searches` the one who thinks can look something up as well, which is quicker. */
export function directOrder(words: string, bots: readonly CallBot[], searches = false): CallBot | null {
  if (bots.length === 0 || NOT_WANTED.test(words)) return null
  const called = named(words, bots)
  if (called.length > 0) return called.length === 1 ? called[0]! : null
  if (REMEMBER.test(words)) return bots.find(({ keeper }) => keeper) ?? bots[0]!
  // “帮我查天气” is no more work than “查天气”.
  if (searches ? !WORK.test(words.replace(/[查搜]|\bcheck\b/gi, "")) : !LOOK_UP.test(words) && !WORK.test(words)) return null
  return bots.length > 1 && SOMEBODY.test(words) ? null : bots[0]!
}

export const namesSomebody = (words: string) => FOR_SOMEBODY.test(words)

/** Whether the caller can have meant this bot. Speech models mishear names, so it need not be the exact one. */
export function mayMean(words: string, { name }: CallBot): boolean {
  return plain(words).includes(plain(name)) || namesSomebody(words) || TO_SOMEBODY.test(words)
}

const COMMON = /好的|稍等|这就|马上|立刻|立即|现在就|处理|办|帮[我你您]?|给我|替我|麻烦|请|你|我|再|去|来|还|一下|下|查|搜索?|找|看|问|让|叫|把|改|写|发|做|弄|的|了|吗|呢|吧|是|这个|那个|什么|多少|怎么样?|现在|今天|明天|上网|网上|到底|\b(?:look|search|find|check|please|can|could|you|what|which|this|that|the|for|and|again|about|with|how|now|web|online|one|moment|let|will|sure|okay|right|away|just|second)\b/gi
/** What a request is about, in pairs of characters or in words. */
function topicsOf(text: string): Set<string> {
  const rest = plain(text).replace(COMMON, " ")
  const pairs = (rest.match(/\p{Script=Han}+/gu) ?? []).flatMap((run) => run.length < 3 ? [run] : [...run].slice(1).map((_, at) => run.slice(at, at + 2)))
  return new Set([...pairs, ...(rest.match(/[a-z0-9]{3,}/g) ?? [])])
}

/** Whether somebody who only reads this would know what it is about. */
export const saysWhat = (text: string) => topicsOf(text).size > 0

const REFUSES = /不|别|等|没|算了|\b(?:no|not|don['’]t|wait|never)\b/i
const AGREES = /换(?:成|给|一?个)?|好|行|可以|同意|没问题|对|嗯|那|就|由|交给|\b(?:yes|yeah|ok|fine|do|does|it|switch|to|instead)\b/gi

/** The one of `others` that shall do what was `asked` about, when the answer to “shall another one do it?” is plain enough. A bare yes that comes `late`, after other words, may mean something else. */
export function acceptedOffer(words: string, others: readonly CallBot[], asked: string, late = false): CallBot | null {
  if (REFUSES.test(words)) return null
  const text = plain(words)
  const called = others.filter((bot) => isNamed(words, bot))
  if (called.length > 1) return null
  const [bot] = called
  const rest = (bot ? text.replaceAll(plain(bot.name), " ") : text).replace(AGREES, " ")
  if (!saysWhat(rest)) return bot ?? (rest === text || late ? null : others[0] ?? null)
  return bot && maySameTopic(rest, asked) ? bot : null
}

const isNamed = (words: string, { name }: CallBot) => plain(words).includes(plain(name))

/** Whether this only asks which of the `others` shall do it, and answers nothing. */
export const asksWhich = (words: string, others: readonly CallBot[]) => others.filter((bot) => isNamed(words, bot)).length > 1
  && /还是|或|\bor\b/i.test(words) && !/都|随便|任|不|\b(?:either|any|both|whoever|not)\b/i.test(words)

/** The request alone, without the bot that it was for at first. */
export function withoutCall(words: string, { name }: Pick<CallBot, "name">): string {
  return words.trim().replace(new RegExp(`^(?:${CALL}\\s*)?${escape(name)}(?:[\\s，,：:]|去|来|你|帮[我忙]?|to\\b)*`, "i"), "") || words
}

/** Words for something that was said before. “这周” and a “那” that only opens the sentence are not. */
const BACK = /(?<!^)那(?!么)|^那(?:个|些|边|里|张|份|条|段|件)|这(?!就|周|个?(?:星期|礼拜|月)|[两几]天|一?年)|它|她|(?<!其)他|刚才|刚刚|上面|前面说|\b(?:it|that|th[eo]se|them|they|he|him|she|her|there|this(?! (?:week|month|year|morning|afternoon|evening)))\b/i

/** Whether `bot` would need to know what was said before to understand this. */
export const pointsBack = (words: string, { name }: Pick<CallBot, "name">) => BACK.test(words.trim()) || !saysWhat(words.replaceAll(name, " "))

/** False only when both say what they are about and have nothing in common. */
export function maySameTopic(one: string, other: string): boolean {
  const [a, b] = [topicsOf(one), topicsOf(other)]
  return a.size === 0 || b.size === 0 || [...a].some((topic) => [...b].some((known) => known.includes(topic) || topic.includes(known)))
}
