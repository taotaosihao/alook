export interface Said { startMs: number; endMs: number; speaker: string | null; text: string }

const STEP_MS = 100
const MAX_VOICES = 12

const plainText = (text: string): string => [...text.normalize("NFKC").toLowerCase()].filter((character) => /[\p{L}\p{N}]/u.test(character)).join("")

const inOrder = (said: readonly Said[]) => plainText([...said].sort((a, b) => a.startMs - b.startMs).map(({ text }) => text).join(""))

/** Wrong, missing and extra characters as a share of what was really said. */
export function characterErrors(truth: readonly Said[], heard: readonly Said[]): number {
  const [right, found] = [[...inOrder(truth)], [...inOrder(heard)]]
  if (!right.length) return found.length ? 1 : 0
  let row = Uint32Array.from({ length: found.length + 1 }, (_, index) => index)
  right.forEach((character, index) => {
    const next = new Uint32Array(row.length)
    next[0] = index + 1
    for (let at = 1; at < row.length; at++) next[at] = Math.min(row[at]! + 1, next[at - 1]! + 1, row[at - 1]! + (found[at - 1] === character ? 0 : 1))
    row = next
  })
  return row.at(-1)! / right.length
}

function voiceAt(said: readonly Said[]): Map<number, string> {
  const steps = new Map<number, string>()
  for (const { startMs, endMs, speaker } of said) {
    if (speaker !== null) for (let step = Math.floor(startMs / STEP_MS); step < Math.ceil(endMs / STEP_MS); step++) steps.set(step, speaker)
  }
  return steps
}

/** Share of the shared speaking time given to the wrong person. Null when a service does not tell voices apart. */
export function speakerErrors(truth: readonly Said[], heard: readonly Said[]): number | null {
  const found = voiceAt(heard)
  if (!found.size) return null
  const together = new Map<string, Map<string, number>>()
  let total = 0
  for (const [step, person] of voiceAt(truth)) {
    const voice = found.get(step)
    if (voice === undefined) continue
    total += 1
    const people = together.get(voice) ?? new Map<string, number>()
    together.set(voice, people.set(person, (people.get(person) ?? 0) + 1))
  }
  if (!total) return null
  // Every voice stands for at most one person; pick the pairs that agree longest.
  const persons = [...new Set(truth.flatMap(({ speaker }) => speaker ?? []))].slice(0, MAX_VOICES)
  let best = new Map([[0, 0]])
  for (const people of together.values()) {
    const next = new Map(best)
    for (const [taken, steps] of best) {
      persons.forEach((person, index) => {
        if (taken & (1 << index)) return
        const now = taken | (1 << index)
        next.set(now, Math.max(next.get(now) ?? 0, steps + (people.get(person) ?? 0)))
      })
    }
    best = next
  }
  return 1 - Math.max(...best.values()) / total
}

export function middle(values: readonly number[], share = 0.5): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!
}
