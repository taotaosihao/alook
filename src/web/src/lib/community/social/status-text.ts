import { translate, type MessageKey } from "@/lib/i18n"

const PRESET_KEYS: Record<string, MessageKey> = {
  "🎧 Vibing": "people.status.vibing",
  "🎮 Gaming": "people.status.gaming",
  "🦥 Chillin'": "people.status.chillin",
  "🍟 Snack break": "people.status.snackBreak",
  "📞 On a call": "people.status.onACall",
  "🚪 Afk": "people.status.afk",
  "😴 Do not disturb": "people.status.doNotDisturb",
  "💤 Idle": "people.status.idle",
  "🌀 Waking up": "people.status.wakingUp",
  "🌙 Wrapping up": "people.status.wrappingUp",
  "⚡ Working": "people.status.working",
  "🛠️ Cooking": "people.status.cooking",
  "🧠 Thinking": "people.status.thinking",
  "🔧 Tinkering": "people.status.tinkering",
  "🚀 Building": "people.status.building",
  "🔥 Crafting": "people.status.crafting",
  "⚡ Working on it": "people.status.workingOnIt",
  "🧠 Thinking hard": "people.status.thinkingHard",
  "🚀 On it": "people.status.onIt",
  "🔥 In the zone": "people.status.inTheZone",
}

/**
 * Display copy for a status. Presets are stored in English and compared by
 * value, so only what is shown changes; a custom status is returned as written.
 */
export function displayStatusText<T extends string | null | undefined>(emoji: string | null | undefined, text: T): T | string {
  if (!emoji || !text) return text
  const key = `${emoji} ${text}`
  return Object.hasOwn(PRESET_KEYS, key) ? translate(PRESET_KEYS[key]!) : text
}
