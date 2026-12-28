import { expect, it } from "vitest"
import { formatMessageSection, quoteOutsideText } from "@alook/shared"
import { fireEvent, render, screen } from "@/test/react-dom-harness"
import { AutomaticMessageBody, MessageSections, messageParts } from "./message-sections"

it("folds what the phone read and opens it on request", () => {
  const { text, sections } = messageParts(`这是什么？\n\n${formatMessageSection("屏幕 · 微信", quoteOutsideText("张三：明天见"))}`, true)
  expect(text).toBe("这是什么？")
  render(<MessageSections sections={sections} />)
  const toggle = screen.getByRole("button", { name: "Screen · 微信" })
  expect(toggle).toHaveAttribute("aria-expanded", "false")
  expect(screen.queryByText("张三：明天见")).not.toBeInTheDocument()
  fireEvent.click(toggle)
  expect(screen.getByText("张三：明天见")).toBeInTheDocument()
})

it("marks reminders as automatic only among the viewer's own messages", () => {
  const reminder = "[Alook 待办提醒] 交房租\n到期时间：今天"
  expect(messageParts(reminder, false)).toEqual({ text: reminder, sections: [], automatic: null })
  render(<AutomaticMessageBody message={messageParts(reminder, true).automatic!} />)
  expect(screen.getByText("To-do reminder · sent automatically")).toBeInTheDocument()
  expect(screen.getByText(/交房租/)).toBeInTheDocument()
})
