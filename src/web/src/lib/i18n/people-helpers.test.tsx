import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { BOT_WEBHOOK_PROVIDER_META } from "@alook/shared"
import { localizedProviderMeta } from "@/components/community/bots/webhook-provider-copy"
import { displayStatusText } from "@/lib/community/social/status-text"
import { richMessage } from "@/lib/i18n/rich-message"

describe("people area display helpers", () => {
  it("keeps the English provider copy equal to the shared source", () => {
    for (const provider of Object.keys(BOT_WEBHOOK_PROVIDER_META) as Array<keyof typeof BOT_WEBHOOK_PROVIDER_META>) {
      expect(localizedProviderMeta(provider)).toEqual(BOT_WEBHOOK_PROVIDER_META[provider])
    }
  })

  it("shows custom status text unchanged", () => {
    expect(displayStatusText("🧪", "my own words")).toBe("my own words")
  })

  it("places nodes in message order", () => {
    const html = renderToStaticMarkup(<p>{richMessage("{year}年 {name}", { name: <b>Ada</b>, year: "2026" })}</p>)
    expect(html).toBe("<p>2026年 <b>Ada</b></p>")
  })
})
