export const toolTitles = {
  workbench: "Tools",
  settings: "Settings",
  files: "File transfer",
  tasks: "Tasks & reminders",
  pages: "Pinned tools",
  preview: "Live screen",
  startup: "Startup",
} as const

export type MachineTool = keyof typeof toolTitles

export function machineTool(params: URLSearchParams): MachineTool | null {
  const tool = params.get("tool")
  return tool && Object.hasOwn(toolTitles, tool) ? tool as MachineTool : null
}

export function toolHref(tool: MachineTool | null) {
  return tool ? `/c/me/machines?tool=${tool}` : "/c/me/machines"
}

export function toolSection(tool: MachineTool | null) {
  if (tool === "tasks" || tool === "pages" || tool === "workbench") return "workbench"
  if (tool === "startup" || tool === "settings") return "settings"
  return null
}
