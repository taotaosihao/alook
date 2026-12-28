import { expect, it, vi } from "vitest"
import { render, setupUser } from "@/test/react-dom-harness"
import { ScheduleSections } from "./schedule-sections"

it("switches between the calendar and to-dos and reports only real changes", async () => {
  const change = vi.fn()
  const back = vi.fn()
  const user = setupUser()
  const view = render(<ScheduleSections section="calendar" onSectionChange={change} onBack={back} />)
  expect(view.getByRole("tab", { name: "Calendar" })).toHaveAttribute("aria-selected", "true")
  await user.click(view.getByRole("tab", { name: "Calendar" }))
  expect(change).not.toHaveBeenCalled()
  await user.click(view.getByRole("tab", { name: "To-dos" }))
  expect(change).toHaveBeenCalledExactlyOnceWith("todos")
  await user.click(view.getByRole("tab", { name: "Notes" }))
  expect(change).toHaveBeenLastCalledWith("notes")
  await user.click(view.getByRole("button", { name: "Back" }))
  expect(back).toHaveBeenCalledOnce()
})
