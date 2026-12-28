import { createHash } from "node:crypto";

export type ClaudeTuiScreenKind =
  | "permission"
  | "workspace_trust"
  | "auth_required"
  | "ask_user_question"
  | "none";

export interface ClaudeTuiScreenClassification {
  readonly kind: ClaudeTuiScreenKind;
  readonly fingerprint: string;
  readonly summary: string;
  readonly hasSessionOption: boolean;
  readonly dangerousCommand?: string;
}

const DEFAULT_DANGEROUS_PATTERNS: readonly RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*[rR]|--recursive\s+--force|--force\s+--recursive)\s+(?:\/(?:\s|$|\*)|\/\*|~(?:\/|$)|\$HOME(?:\/|$))/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\b[^\n]*\bof=\/dev\//i,
  /\b(?:shutdown|reboot|poweroff|halt)\b/i,
  /\binit\s+[06]\b/i,
  /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/,
  />\s*\/dev\/(?:sd|nvme|vd|hd)[a-z]/i,
];

const AUTH_PATTERNS: readonly RegExp[] = [
  /Select login method/i,
  /^\s*(?:❯\s*)?1\.\s*Claude account with subscription/im,
  /^\s*(?:❯\s*)?2\.\s*Anthropic Console account/im,
  /Paste code here if prompted/i,
  /Opening browser to sign in/i,
  /^Invalid API key\b/im,
];

const ACTIVE_REPL_CHROME_RE = /(?:accept edits on|shift\+tab to cycle|esc to interrupt|bypass permissions on)/i;

const TRUST_PATTERNS: readonly RegExp[] = [
  /Do you trust the files in this folder\?/i,
  /Is this a project you created or one you trust\?/i,
  /Yes,\s*proceed/i,
];

const PERMISSION_PATTERNS: readonly RegExp[] = [
  /Do you want to proceed\?/i,
  /Do you want to make this edit/i,
  /Do you want to create /i,
  /Do you want to run /i,
  /Do you want to delete /i,
  /Do you want to overwrite /i,
  /Allow once/i,
];

const CONFIRM_CHROME_RE = /(?:Esc to cancel|Enter to confirm|❯\s*1\.\s*Yes|^\s*1\.\s*Yes\b)/im;
const SESSION_OPTION_RE = /(?:2\.\s*Yes,?\s*(?:and\s*)?don'?t ask again|2\.\s*Yes,?\s*allow all)/im;
const ASK_QUESTION_RE = /(?:Submit answers|Enter to select\s*[·•]\s*Tab|Use arrow keys to navigate.*(?:select|answer))/i;

function normalizeForFingerprint(screen: string): string {
  return screen
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-24)
    .join("\n");
}

function fingerprintOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function isDangerousRootCommand(
  text: string,
  extraPatterns?: readonly string[],
): string | null {
  for (const pattern of DEFAULT_DANGEROUS_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  for (const raw of extraPatterns ?? []) {
    try {
      const compiled = new RegExp(raw, "i");
      const match = compiled.exec(text);
      if (match) return match[0];
    } catch {
      continue;
    }
  }
  return null;
}

export function classifyClaudeTuiScreen(
  screen: string,
  options?: {
    readonly hasOpenToolCall?: boolean;
    readonly pendingToolText?: string;
    readonly extraDeniedCommandPatterns?: readonly string[];
  },
): ClaudeTuiScreenClassification {
  const normalized = normalizeForFingerprint(screen);
  const fingerprint = fingerprintOf(normalized);
  const bottomTail = normalized.split("\n").slice(-5).join("\n");
  const hasActiveReplChrome = ACTIVE_REPL_CHROME_RE.test(bottomTail);

  if (!hasActiveReplChrome && AUTH_PATTERNS.some((re) => re.test(normalized))) {
    return {
      kind: "auth_required",
      fingerprint,
      summary: "Claude Code requires login or API key verification",
      hasSessionOption: false,
    };
  }

  if (!hasActiveReplChrome && (TRUST_PATTERNS[0]!.test(normalized) || TRUST_PATTERNS[1]!.test(normalized))) {
    return {
      kind: "workspace_trust",
      fingerprint,
      summary: "Claude Code workspace trust prompt",
      hasSessionOption: false,
    };
  }

  if (ASK_QUESTION_RE.test(normalized)) {
    return {
      kind: "ask_user_question",
      fingerprint,
      summary: "Claude Code is waiting for an interactive choice",
      hasSessionOption: false,
    };
  }

  const hasPermissionText = PERMISSION_PATTERNS.some((re) => re.test(normalized));
  const hasConfirmChrome = CONFIRM_CHROME_RE.test(normalized);
  if (hasPermissionText && (hasConfirmChrome || options?.hasOpenToolCall)) {
    const inspectionText = [options?.pendingToolText ?? "", normalized].join("\n");
    const dangerousCommand = isDangerousRootCommand(inspectionText, options?.extraDeniedCommandPatterns);
    const hasSessionOption = SESSION_OPTION_RE.test(normalized);
    return {
      kind: "permission",
      fingerprint,
      summary: dangerousCommand
        ? `Blocked dangerous root command: ${dangerousCommand}`
        : "Claude Code tool permission prompt",
      hasSessionOption,
      ...(dangerousCommand ? { dangerousCommand } : {}),
    };
  }

  return {
    kind: "none",
    fingerprint,
    summary: "",
    hasSessionOption: false,
  };
}

const ANSI_ESCAPE_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const DIVIDER_LINE_RE = /^[\s─━═\-_·•│┃┌┐└┘├┤┬┴┼]+$/;

export function extractTuiStatusSnippet(screen: string, maxLines = 6, maxChars = 360): string {
  const cleaned = screen
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0 && !DIVIDER_LINE_RE.test(line));
  if (cleaned.length === 0) return "";
  const tail = cleaned.slice(-maxLines).join("\n");
  if (tail.length <= maxChars) return tail;
  return `…${tail.slice(-(maxChars - 1))}`;
}

export function normalizeStallSnippetForDiff(snippet: string): string {
  return snippet
    .split("\n")
    .map((line) => line
      .replace(/^[·✢*✶✻✽✳⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/u, "")
      .replace(/\(\s*(?:\d+h\s*)?(?:\d+m\s*)?\d+s(?:\s*·[^)]*)?\)/gi, "(TIME)")
      .replace(/\s+/g, " ")
      .trim())
    .filter((line) => line.length > 0 && !line.startsWith("⎿ Tip:"))
    .join("\n");
}

export class PopupDecisionTracker {
  private readonly attempts = new Map<string, number>();

  constructor(private readonly maxAttempts = 2) {}

  canAttempt(toolCallKey: string | null, fingerprint: string): boolean {
    const key = `${toolCallKey ?? "session"}:${fingerprint}`;
    return (this.attempts.get(key) ?? 0) < this.maxAttempts;
  }

  recordAttempt(toolCallKey: string | null, fingerprint: string): number {
    const key = `${toolCallKey ?? "session"}:${fingerprint}`;
    const next = (this.attempts.get(key) ?? 0) + 1;
    if (this.attempts.size > 128) {
      const oldest = this.attempts.keys().next().value;
      if (oldest !== undefined) this.attempts.delete(oldest);
    }
    this.attempts.set(key, next);
    return next;
  }

  clear(): void {
    this.attempts.clear();
  }
}
