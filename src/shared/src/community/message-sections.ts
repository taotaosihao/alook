export interface MessageSection {
  title: string;
  body: string;
}

export interface AutomaticMessage {
  title: string;
  body: string;
}

const HEADER = /^\[Alook 附加信息 · ([^\]\n]{1,160})\]$/;
const QUICK_CHAT_PREFIX = "[Alook 快聊]\n";
const AUTOMATIC = /^(?:\[手机任务\] )?\[Alook (待办提醒|手机规则)\] ?/;

export function sectionTitle(...parts: Array<string | null | undefined>): string {
  return parts
    .map((part) => (part ?? "").replace(/[\]\s]+/g, " ").trim())
    .filter(Boolean)
    .join(" · ")
    .slice(0, 160)
    .trim();
}

export function formatMessageSection(title: string, body: string): string {
  return `[Alook 附加信息 · ${title}]\n${body}`;
}

/** Quoting every line keeps outside text from opening a section or reading as the owner's words. */
export function quoteOutsideText(text: string): string {
  return text.split(/\r\n?|\n/).map((line) => (line ? `> ${line}` : ">")).join("\n");
}

export function splitMessageSections(content: string): { text: string; sections: MessageSection[] } {
  const body = content.startsWith(QUICK_CHAT_PREFIX) ? content.slice(QUICK_CHAT_PREFIX.length) : content;
  if (!body.includes("[Alook 附加信息 · ")) return { text: body, sections: [] };
  const own: string[] = [];
  const found: Array<{ title: string; lines: string[] }> = [];
  for (const line of body.split("\n")) {
    const title = HEADER.exec(line)?.[1];
    if (title) found.push({ title, lines: [] });
    else (found.at(-1)?.lines ?? own).push(line);
  }
  return {
    text: found.length > 0 ? own.join("\n").trim() : body,
    sections: found.map(({ title, lines }) => ({
      title,
      body: lines.map((line) => line.replace(/^> ?/, "")).join("\n").trim(),
    })),
  };
}

/** Reminders and phone rules are sent under the owner's name; this tells them apart from typed messages. */
export function automaticMessage(content: string): AutomaticMessage | null {
  const match = AUTOMATIC.exec(content);
  return match ? { title: match[1]!, body: content.slice(match[0].length).trim() } : null;
}
