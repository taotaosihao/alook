import { describe, expect, it } from "vitest"
import { enMessages } from "./messages/en"
import { zhMessages } from "./messages/zh"
import { formatMessage, isLocaleMode, resolveLocale, resolveSystemLocale } from "./locale"

describe("i18n locale resolution and message catalogs", () => {
  it("resolves system language and manual overrides accurately", () => {
    expect(resolveSystemLocale("zh-CN")).toBe("zh")
    expect(resolveSystemLocale("zh-Hans-CN")).toBe("zh")
    expect(resolveSystemLocale("ZH")).toBe("zh")
    expect(resolveSystemLocale("en-US")).toBe("en")
    expect(resolveSystemLocale("ja-JP")).toBe("en")
    expect(resolveSystemLocale("")).toBe("en")

    expect(resolveLocale("zh", "en-US")).toBe("zh")
    expect(resolveLocale("en", "zh-CN")).toBe("en")
    expect(resolveLocale("system", "zh-CN")).toBe("zh")
    expect(resolveLocale("system", "en-US")).toBe("en")
  })

  it("validates supported locale modes", () => {
    expect(isLocaleMode("system")).toBe(true)
    expect(isLocaleMode("en")).toBe(true)
    expect(isLocaleMode("zh")).toBe(true)
    expect(isLocaleMode("fr")).toBe(false)
    expect(isLocaleMode(null)).toBe(false)
  })

  it("interpolates named placeholders cleanly", () => {
    expect(formatMessage("Friends, {count} new requests", { count: 3 })).toBe("Friends, 3 new requests")
    expect(formatMessage("好友，{count} 条新请求", { count: 5 })).toBe("好友，5 条新请求")
    expect(formatMessage("Unchanged {missing}", {})).toBe("Unchanged {missing}")
  })

  it("keeps English and Chinese message keys in strict 1-to-1 parity", () => {
    const enKeys = Object.keys(enMessages).sort()
    const zhKeys = Object.keys(zhMessages).sort()
    expect(zhKeys).toEqual(enKeys)
    for (const key of enKeys as Array<keyof typeof enMessages>) {
      expect(enMessages[key].trim().length).toBeGreaterThan(0)
      expect(zhMessages[key].trim().length).toBeGreaterThan(0)
    }
  })
})
