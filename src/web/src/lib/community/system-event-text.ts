import type { MessageKey, TranslateFn } from "@/lib/i18n"

const SYSTEM_TEXT_PATTERNS: readonly [RegExp, MessageKey, readonly string[]][] = [
  [/^Created the group and added (.+)$/, "chat.event.groupCreatedWith", ["names"]],
  [/^Created the group$/, "chat.event.groupCreated", []],
  [/^Added members to the group$/, "chat.event.groupAddedMembers", []],
  [/^Added (.+) to the group$/, "chat.event.groupAdded", ["names"]],
  [/^left the group$/, "chat.event.leftGroup", []],
  [/^(.+) left the group$/, "chat.event.groupLeft", ["name"]],
  [/^Removed (.+) from the group$/, "chat.event.groupRemoved", ["name"]],
  [/^Renamed the group to "(.*)"$/, "chat.event.groupRenamed", ["name"]],
  [/^Cleared the group name$/, "chat.event.groupNameCleared", []],
  [/^Renamed (\S+) to "(.*)"$/, "chat.event.renamed", ["ref", "name"]],
  [/^Marked (\d+) conversations read \((.*)\)$/, "chat.event.markedMany", ["count", "refs"]],
  [/^Marked (.+) read$/, "chat.event.markedRead", ["ref"]],
  [/^Added (\S+) to (\/\S+)$/, "chat.event.reacted", ["emoji", "ref"]],
  [/^Removed (\S+) on (\/\S+)$/, "chat.event.unreacted", ["emoji", "ref"]],
  [/^Tagged (\S+) \((.*)\)$/, "chat.event.tagged", ["ref", "tags"]],
  [/^Removed tags on (\S+) \((.*)\)$/, "chat.event.untagged", ["ref", "tags"]],
  [/^Sent message to (\S+)$/, "chat.event.sent", ["ref"]],
  [/^Updated memory$/, "chat.event.updatedMemory", []],
  [/^Updated notes$/, "chat.event.updatedNotes", []],
]

const WAKE_TEXT_KEYS: Record<string, MessageKey> = {
  Schedule: "chat.event.schedule",
  "Scheduled task": "chat.event.scheduledTask",
  "App trigger": "chat.event.appTrigger",
  "Trigger ran": "chat.event.triggerRan",
  Messaging: "chat.event.messaging",
  "Message received": "chat.event.messageReceived",
}

/** The server stores these lines in English; anything it does not recognise is shown as is. */
export function localizeSystemEventText(text: string, t: TranslateFn): string {
  for (const [pattern, key, names] of SYSTEM_TEXT_PATTERNS) {
    const match = pattern.exec(text)
    if (match) return t(key, Object.fromEntries(names.map((name, index) => [name, match[index + 1]!])))
  }
  return text
}

export function localizeWakeEventText(text: string, t: TranslateFn): string {
  const key = Object.hasOwn(WAKE_TEXT_KEYS, text) ? WAKE_TEXT_KEYS[text] : undefined
  return key ? t(key) : text
}
