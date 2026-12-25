import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { LOCALE_STORAGE_KEY } from "@/lib/i18n"
import { MessageReplyPreview } from "./message-reply-preview"

afterEach(() => {
  cleanup()
  window.localStorage.removeItem(LOCALE_STORAGE_KEY)
})

describe("MessageReplyPreview", () => {
  it.each([
    ["en", "Original message was deleted"],
    ["zh", "原消息已删除"],
  ])("never shows the stored name of a deleted reply (%s)", (locale, expected) => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
    const view = render(
      <MessageReplyPreview
        reply={{ id: "m1", authorName: "Deleted user", deleted: true, text: "" }}
        authorName="Deleted user"
      />,
    )
    expect(view.container.textContent).toBe(expected)
    expect(view.container.innerHTML).not.toContain("Deleted user")
  })
})
