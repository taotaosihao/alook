import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { fireEvent, render, screen, within } from "@/test/react-dom-harness"
import { LOCALE_ATTR, LOCALE_STORAGE_KEY } from "@/lib/i18n"
import { TEXT_SCALE_ATTR, TEXT_SCALE_STORAGE_KEY } from "@/lib/theme/text-scale"
import { AppearanceSettings } from "./appearance-settings"

const state = vi.hoisted(() => ({
  theme: "system" as string | undefined,
  setTheme: vi.fn(),
}))

vi.mock("next-themes", () => ({ useTheme: () => ({ theme: state.theme, setTheme: state.setTheme }) }))

beforeEach(() => {
  state.theme = "system"
  state.setTheme.mockReset()
  document.documentElement.removeAttribute(TEXT_SCALE_ATTR)
  window.localStorage.removeItem(TEXT_SCALE_STORAGE_KEY)
  document.documentElement.removeAttribute(LOCALE_ATTR)
  document.documentElement.lang = "en"
  window.localStorage.removeItem(LOCALE_STORAGE_KEY)
})

afterEach(() => {
  document.documentElement.removeAttribute(TEXT_SCALE_ATTR)
  window.localStorage.removeItem(TEXT_SCALE_STORAGE_KEY)
  document.documentElement.removeAttribute(LOCALE_ATTR)
  document.documentElement.lang = "en"
  window.localStorage.removeItem(LOCALE_STORAGE_KEY)
})

it("exposes only default Light, Dark, and System theme choices without server theme styles", () => {
  const view = render(<AppearanceSettings />)
  expect(screen.queryByRole("group", { name: "Style" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "Shipmas" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "AI Builders" })).not.toBeInTheDocument()

  const group = screen.getByRole("group", { name: "Theme" })
  expect(within(group).getAllByRole("button")).toHaveLength(3)
  expect(within(group).getByRole("button", { name: "Light" })).toBeEnabled()
  expect(within(group).getByRole("button", { name: "Dark" })).toBeEnabled()
  expect(within(group).getByRole("button", { name: "System" })).toBeEnabled()
  expect(within(group).getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true")

  fireEvent.click(within(group).getByRole("button", { name: "Dark" }))
  expect(state.setTheme).toHaveBeenCalledExactlyOnceWith("dark")
  state.theme = "dark"
  view.rerender(<AppearanceSettings />)
  expect(within(group).getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true")
  expect(within(group).getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "false")
})

it("updates root text scale preference from the Text size group", () => {
  render(<AppearanceSettings />)
  const textSizeGroup = screen.getByRole("group", { name: "Text size" })
  expect(within(textSizeGroup).getAllByRole("button")).toHaveLength(4)
  expect(within(textSizeGroup).getByRole("button", { name: "Default" })).toHaveAttribute("aria-pressed", "true")

  fireEvent.click(within(textSizeGroup).getByRole("button", { name: "Large" }))
  expect(document.documentElement.getAttribute(TEXT_SCALE_ATTR)).toBe("large")
  expect(within(textSizeGroup).getByRole("button", { name: "Large" })).toHaveAttribute("aria-pressed", "true")
})

it("switches interface language between System, Chinese, and English", () => {
  render(<AppearanceSettings />)
  const languageGroup = screen.getByRole("group", { name: "Language" })
  expect(within(languageGroup).getAllByRole("button")).toHaveLength(3)
  expect(within(languageGroup).getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true")

  fireEvent.click(within(languageGroup).getByRole("button", { name: "简体中文" }))
  expect(document.documentElement.getAttribute(LOCALE_ATTR)).toBe("zh")
  expect(document.documentElement.lang).toBe("zh-CN")
  expect(screen.getByRole("group", { name: "主题" })).toBeInTheDocument()
  expect(screen.getByRole("group", { name: "字体大小" })).toBeInTheDocument()
  expect(screen.getByRole("group", { name: "语言" })).toBeInTheDocument()

  fireEvent.click(screen.getByRole("button", { name: "English" }))
  expect(document.documentElement.getAttribute(LOCALE_ATTR)).toBe("en")
  expect(document.documentElement.lang).toBe("en")
  expect(screen.getByRole("group", { name: "Theme" })).toBeInTheDocument()
})
