import source0 from "./server-settings.tsx?raw"
import source1 from "./settings-shell.tsx?raw"
import source2 from "./user-settings.tsx?raw"
import { describe, expect, it } from "vitest"

const sources: Record<string, string> = {
  "server-settings.tsx": source0,
  "settings-shell.tsx": source1,
  "user-settings.tsx": source2,
}
const readSettings = (path: string) => {
  if (!(path in sources)) throw new Error("unregistered contract source: " + path)
  return sources[path]
}

describe("shared settings shell", () => {
  it("owns the responsive tabs, header, content frame, and test IDs", () => {
    const source = readSettings("settings-shell.tsx")

    expect(source).toContain("useBreakpoint()")
    expect(source).toContain('breakpoint === "mobile" ? "horizontal" : "vertical"')
    expect(source).toContain("styles.shell")
    expect(source).toContain("data-testid={tid.settingsNav}")
    expect(source).toContain("data-testid={tid.settingsContent}")
    expect(source).toContain("data-testid={tid.settingsClose}")
    expect(source).toContain("data-testid={tid.settingsLabel}")
    expect(source).toContain('className="size-11 sm:size-8"')
    expect(source).toContain("sm:p-8 sm:pt-4")
    expect(source).not.toContain("items-center border-b border-border")
    // Panels stay mounted and share one content column (QA #20).
    expect(source).toContain("<TabsContent {...rest} keepMounted>")
    expect(source).toContain('data-slot="settings-panel-column"')
  })

  it("is the only settings layout used by both user and server settings", () => {
    for (const file of ["user-settings.tsx", "server-settings.tsx"]) {
      const source = readSettings(file)
      expect(source).toContain("<SettingsShell")
      expect(source).toContain("<SettingsShellPanel")
      expect(source).not.toContain("<Tabs ")
      expect(source).not.toContain("SETTINGS_NAV_CLASS")
      expect(source).not.toContain("SETTINGS_TABS_LIST_CLASS")
    }
  })
})
