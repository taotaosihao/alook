import { extractChannelRefsFromText } from "@alook/shared"
import { describe, expect, it } from "vitest"
import { createTranslator } from "@/lib/i18n/translate"
import { localizeSystemEventText, localizeWakeEventText } from "./system-event-text"

const en = createTranslator("en")
const zh = createTranslator("zh")

const SERVER_TEXTS = [
  "Created the group and added Ana, Bo",
  "Created the group",
  "Added members to the group",
  "Added Bo to the group",
  "left the group",
  "Removed Bo from the group",
  'Renamed the group to "Team {name}"',
  "Cleared the group name",
  'Renamed /server/general to "lobby"',
  "Marked 2 conversations read (/server/general, /server/random)",
  "Marked /server/general read",
  "Added 👍 to /server/general#12",
  "Removed 👍 on /server/general#12",
  "Tagged /server/posts#3 (bug, ui)",
  "Removed tags on /server/posts#3 (bug)",
  "Sent message to /server/general",
  "Updated memory",
  "Updated notes",
]

describe("system event text", () => {
  it.each(SERVER_TEXTS)("keeps %s unchanged in English and translates it to Chinese", (text) => {
    expect(localizeSystemEventText(text, en)).toBe(text)
    const translated = localizeSystemEventText(text, zh)
    expect(translated).toMatch(/[\u4e00-\u9fff]/)
    expect([...extractChannelRefsFromText(translated)].sort()).toEqual([...extractChannelRefsFromText(text)].sort())
  })

  it("leaves unknown text as is", () => {
    expect(localizeSystemEventText("Something new happened", zh)).toBe("Something new happened")
    expect(localizeWakeEventText("Weekly report", zh)).toBe("Weekly report")
    expect(localizeWakeEventText("Scheduled task", zh)).toBe("定时任务")
  })
})
