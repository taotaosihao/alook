export const toolTitles = {
  files: "File transfer",
  pages: "Pinned pages",
} as const

export type MachineTool = keyof typeof toolTitles

export const TODOS_HREF = "/c/me/schedule?tab=tasks"
export const NOTES_HREF = "/c/me/schedule?tab=notes"

export function machineTool(params: URLSearchParams): MachineTool | null {
  const tool = params.get("tool")
  return tool && Object.hasOwn(toolTitles, tool) ? tool as MachineTool : null
}

export function toolHref(tool: MachineTool | null) {
  return tool ? `/c/me/machines?tool=${tool}` : "/c/me/machines"
}

/** Where a saved link to a tool page that has moved should land. */
export function retiredToolHref(params: URLSearchParams): string | null {
  const tool = params.get("tool")
  if (tool === null || machineTool(params)) return null
  return tool === "tasks" ? TODOS_HREF : toolHref(null)
}
