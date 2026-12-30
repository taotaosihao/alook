import { setTimeout as delay } from "node:timers/promises";
import {
  assertSafeRemotePath,
  assertSafeTmuxSession,
  shellQuotePosix,
} from "./config.js";
import {
  buildRemoteBootstrapScript,
  formatEnvExportsPayload,
} from "./env-policy.js";
import type { SshTransport } from "./ssh-transport.js";

const DEFAULT_PASTE_ENTER_DELAY_MS = 150;
const POST_INPUT_CAPTURE_DELAY_MS = 80;
const CAPTURE_LINES = 35;
const SCREEN_HISTORY_LINES = 100;
const NO_SESSION_EXIT = 3;

export const ALLOWED_TERMINAL_INPUT_KEYS = [
  "Enter",
  "Escape",
  "C-c",
  "C-d",
  "C-l",
  "Tab",
  "BTab",
  "Up",
  "Down",
  "Left",
  "Right",
  "BSpace",
  "Space",
] as const;
export type TmuxInputKey = (typeof ALLOWED_TERMINAL_INPUT_KEYS)[number];
const ALLOWED_KEY_SET = new Set<string>(ALLOWED_TERMINAL_INPUT_KEYS);

export interface SendTerminalInputOptions {
  readonly text?: string;
  readonly key?: TmuxInputKey;
  readonly submit?: boolean;
}

export interface EnsureSessionOptions {
  readonly sessionName: string;
  readonly remoteCwd: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly attachOnly: boolean;
}

export class RemoteTmuxController {
  constructor(
    private readonly ssh: SshTransport,
    private readonly pasteEnterDelayMs = DEFAULT_PASTE_ENTER_DELAY_MS,
  ) {}

  async hasSession(sessionName: string): Promise<boolean> {
    const clean = sessionName.startsWith("=") ? sessionName.slice(1) : sessionName;
    assertSafeTmuxSession(clean);
    const res = await this.ssh.exec(`tmux has-session -t ${shellQuotePosix(sessionName)} 2>/dev/null`);
    return res.code === 0;
  }

  async ensureSession(options: EnsureSessionOptions): Promise<{ readonly created: boolean }> {
    const exists = await this.hasSession(options.sessionName);
    if (exists) {
      return { created: false };
    }
    if (options.attachOnly) {
      throw new Error(`Configured remoteTmuxSession ${options.sessionName} does not exist`);
    }
    const envPayload = formatEnvExportsPayload(options.env);
    const script = buildRemoteBootstrapScript({
      sessionName: options.sessionName,
      remoteCwd: options.remoteCwd,
      command: options.command,
      args: options.args,
      hasEnvPayload: envPayload.length > 0,
    });
    const res = await this.ssh.exec(script, { stdin: envPayload || undefined, timeoutMs: 25_000 });
    if (res.code !== 0) {
      throw new Error(`Failed to create remote tmux session ${options.sessionName}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }
    return { created: true };
  }

  async injectPrompt(sessionName: string, text: string): Promise<void> {
    const session = assertSafeTmuxSession(sessionName);
    const qSession = shellQuotePosix(session);
    const loadRes = await this.ssh.exec(
      `tmux load-buffer -b ${shellQuotePosix(`b-${session}`)} - && tmux paste-buffer -p -d -b ${shellQuotePosix(`b-${session}`)} -t ${qSession}`,
      { stdin: text, timeoutMs: 15_000 },
    );
    if (loadRes.code !== 0) {
      throw new Error(`Failed to paste prompt into tmux ${session}: ${loadRes.stderr.trim() || `exit ${loadRes.code}`}`);
    }
    if (this.pasteEnterDelayMs > 0) {
      await delay(this.pasteEnterDelayMs);
    }
    await this.sendKey(session, "Enter");
  }

  async sendKey(sessionName: string, key: TmuxInputKey | "1" | "2"): Promise<void> {
    const session = assertSafeTmuxSession(sessionName);
    if (key !== "1" && key !== "2" && !ALLOWED_KEY_SET.has(key)) {
      throw new Error(`Unsupported tmux key: ${String(key)}`);
    }
    const res = await this.ssh.exec(`tmux send-keys -t ${shellQuotePosix(session)} ${key}`, { timeoutMs: 10_000 });
    if (res.code !== 0) {
      throw new Error(`Failed to send key ${key} to tmux ${session}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }
  }

  /** Sends text (safely pasted via tmux buffer) and/or an allowlisted key, then captures the updated screen. Returns null when no session exists. */
  async sendInput(sessionName: string, input: SendTerminalInputOptions): Promise<string | null> {
    const session = assertSafeTmuxSession(sessionName);
    const exists = await this.hasSession(`=${session}`);
    if (!exists) return null;
    const qSession = shellQuotePosix(session);
    if (input.text !== undefined && input.text.length > 0) {
      const bufName = shellQuotePosix(`in-${session}`);
      const loadRes = await this.ssh.exec(
        `tmux load-buffer -b ${bufName} - && tmux paste-buffer -p -d -b ${bufName} -t ${qSession}`,
        { stdin: input.text, timeoutMs: 15_000 },
      );
      if (loadRes.code !== 0) {
        throw new Error(`Failed to paste input into tmux ${session}: ${loadRes.stderr.trim() || `exit ${loadRes.code}`}`);
      }
      if (input.submit) {
        if (this.pasteEnterDelayMs > 0) {
          await delay(this.pasteEnterDelayMs);
        }
        await this.sendKey(session, "Enter");
      }
    }
    if (input.key !== undefined) {
      await this.sendKey(session, input.key);
    }
    if (POST_INPUT_CAPTURE_DELAY_MS > 0 && this.pasteEnterDelayMs > 0) {
      await delay(POST_INPUT_CAPTURE_DELAY_MS);
    }
    return this.captureScreen(session);
  }

  async capturePane(sessionName: string, lines = CAPTURE_LINES): Promise<string> {
    const session = assertSafeTmuxSession(sessionName);
    const clamped = Math.max(10, Math.min(200, Math.floor(lines)));
    const res = await this.ssh.exec(
      `tmux capture-pane -p -S -${clamped} -t ${shellQuotePosix(session)}`,
      { timeoutMs: 10_000 },
    );
    if (res.code !== 0) {
      throw new Error(`Failed to capture tmux pane ${session}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }
    return res.stdout;
  }

  /** The screen as someone attached to the session sees it, with colors and some history. Null without a session. */
  async captureScreen(sessionName: string): Promise<string | null> {
    const session = assertSafeTmuxSession(sessionName);
    const res = await this.ssh.exec(
      `tmux has-session -t ${shellQuotePosix(`=${session}`)} 2>/dev/null || exit ${NO_SESSION_EXIT}; tmux capture-pane -p -e -S -${SCREEN_HISTORY_LINES} -t ${shellQuotePosix(session)}`,
      { timeoutMs: 10_000 },
    );
    if (res.code === NO_SESSION_EXIT) return null;
    if (res.code !== 0) {
      throw new Error(`Failed to capture tmux screen ${session}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }
    return res.stdout;
  }

  async killSession(sessionName: string): Promise<void> {
    const session = assertSafeTmuxSession(sessionName);
    await this.ssh.exec(`tmux kill-session -t ${shellQuotePosix(session)} 2>/dev/null || true`, { timeoutMs: 10_000 });
  }

  async waitForPromptReady(sessionName: string, timeoutMs = 15_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const pane = await this.capturePane(sessionName, 20);
        if (pane.includes("❯") || /^>\s*$/m.test(pane)) {
          return true;
        }
      } catch {
        return false;
      }
      await delay(250);
    }
    return false;
  }

  async discoverLatestSessionId(config: { readonly claudeConfigDir?: string; readonly remoteCwd: string }): Promise<string | null> {
    const cwd = assertSafeRemotePath(config.remoteCwd).replace(/\/+$/, "") || "/";
    const encoded = cwd.replace(/[^A-Za-z0-9]/g, "-");
    const base = config.claudeConfigDir
      ? `${shellQuotePosix(assertSafeRemotePath(config.claudeConfigDir).replace(/\/+$/, ""))}/projects/${shellQuotePosix(encoded)}`
      : `"$HOME"/.claude/projects/${shellQuotePosix(encoded)}`;
    const res = await this.ssh.exec(
      `ls -1t ${base}/*.jsonl 2>/dev/null | head -n 1`,
      { timeoutMs: 10_000 },
    );
    const line = res.stdout.trim();
    if (!line) return null;
    const match = /([A-Za-z0-9_-]{8,128})\.jsonl$/.exec(line);
    return match?.[1] ?? null;
  }
}
