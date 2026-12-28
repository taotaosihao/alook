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
const CAPTURE_LINES = 35;
const SCREEN_HISTORY_LINES = 100;
const NO_SESSION_EXIT = 3;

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
    const session = assertSafeTmuxSession(sessionName);
    const res = await this.ssh.exec(`tmux has-session -t ${shellQuotePosix(session)} 2>/dev/null`);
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

  async sendKey(sessionName: string, key: "Enter" | "C-c" | "1" | "2" | "Escape"): Promise<void> {
    const session = assertSafeTmuxSession(sessionName);
    const res = await this.ssh.exec(`tmux send-keys -t ${shellQuotePosix(session)} ${key}`, { timeoutMs: 10_000 });
    if (res.code !== 0) {
      throw new Error(`Failed to send key ${key} to tmux ${session}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }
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
