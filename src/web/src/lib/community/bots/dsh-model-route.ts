export function dshModelRoute(runtime: string | null | undefined, id: string | null | undefined) {
  const slash = id?.indexOf("/") ?? -1
  if (runtime !== "dsh" || !id || slash <= 0 || slash === id.length - 1 || /\s/.test(id)) return null
  return { provider: id.slice(0, slash), model: id.slice(slash + 1) }
}
