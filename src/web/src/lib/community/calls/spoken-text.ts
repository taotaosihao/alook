export type CallLanguage = "zh-CN" | "en-US"

const MAX_CHUNK = 160

/** Turns a chat reply into something that can be read aloud. Code and links stay in the chat. */
export function toSpokenText(markdown: string, codeNotice: string): string {
  return markdown
    .replace(/```[\s\S]*?(?:```|$)/g, `\n${codeNotice}\n`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s>]+>?/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[^\S\n]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, "")
    .replace(/^[^\S\n]*(?:#{1,6}|>+|[-*+]|\d+[.)])[^\S\n]+/gm, "")
    .replace(/[^\S\n]*\|[^\S\n]*/g, ", ")
    .replace(/(\*\*|__|~~|\*)(\S(?:[\s\S]*?\S)?)\1/g, "$2")
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .split("\n").map((line) => line.replace(/^[,\s]+|[,\s]+$/g, "")).filter(Boolean).join("\n")
}

/** Speech engines cut long passages off, so they get a sentence or two at a time. */
export function splitSpeech(text: string): string[] {
  const chunks: string[] = []
  let current = ""
  const push = () => { if (current.trim()) chunks.push(current.trim()); current = "" }
  for (const sentence of text.match(/[^。！？!?\n]+[。！？!?\n]*|[。！？!?\n]+/g) ?? []) {
    if (current && current.length + sentence.length > MAX_CHUNK) push()
    for (let start = 0; start < sentence.length; start += MAX_CHUNK) {
      if (current.length + Math.min(MAX_CHUNK, sentence.length - start) > MAX_CHUNK) push()
      current += sentence.slice(start, start + MAX_CHUNK)
    }
  }
  push()
  return chunks
}

export function speechLanguage(text: string, fallback: CallLanguage): CallLanguage {
  if (/\p{Script=Han}/u.test(text)) return "zh-CN"
  return /[a-z]/i.test(text) ? "en-US" : fallback
}
