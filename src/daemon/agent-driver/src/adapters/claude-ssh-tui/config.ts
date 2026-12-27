import { createHash } from "node:crypto";
import type {
  ClaudeSshTuiAutoAcceptMode,
  ClaudeSshTuiConfig,
  ClaudeSshTuiPermissionMode,
} from "../../contract.js";
import { SAFE_EFFORT_ARG_RE, SAFE_MODEL_ARG_RE, SAFE_SESSION_ID_ARG_RE } from "../../internal/probe.js";

export type {
  ClaudeSshTuiAutoAcceptMode,
  ClaudeSshTuiConfig,
  ClaudeSshTuiPermissionMode,
};

const SAFE_SSH_TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9_@.:-]{0,255}$/;
const SAFE_TMUX_SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SAFE_REMOTE_COMMAND_RE = /^[A-Za-z0-9_./+-]{1,256}$/;
const CONTROL_CHAR_RE = /[\0\r\n]/;

export function shellQuotePosix(value: string): string {
  if (value.includes("\0")) {
    throw new Error("Value must not contain null bytes");
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function assertSafeSshTarget(target: string): string {
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith("-") || !SAFE_SSH_TARGET_RE.test(trimmed)) {
    throw new Error(`Invalid sshTarget: ${JSON.stringify(target)}`);
  }
  return trimmed;
}

export function assertSafeRemotePath(remotePath: string): string {
  const trimmed = remotePath.trim();
  if (!trimmed || !trimmed.startsWith("/") || CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(`remoteCwd must be an absolute POSIX path: ${JSON.stringify(remotePath)}`);
  }
  return trimmed;
}

export function assertSafeTmuxSession(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || !SAFE_TMUX_SESSION_RE.test(trimmed)) {
    throw new Error(`Invalid tmux session name: ${JSON.stringify(name)}`);
  }
  return trimmed;
}

export function assertSafeRemoteCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed || trimmed.startsWith("-") || !SAFE_REMOTE_COMMAND_RE.test(trimmed)) {
    throw new Error(`Invalid remote command: ${JSON.stringify(command)}`);
  }
  return trimmed;
}

export function neutralTmuxSessionName(agentId: string): string {
  const digest = createHash("sha256").update(agentId).digest("hex").slice(0, 12);
  return `s-${digest}`;
}

export function encodeClaudeProjectDir(remoteCwd: string): string {
  const normalized = assertSafeRemotePath(remoteCwd).replace(/\/+$/, "") || "/";
  return normalized.replace(/[^A-Za-z0-9]/g, "-");
}

export function remoteSessionJsonlPath(configDir: string | undefined, remoteCwd: string, sessionId: string): string {
  if (!SAFE_SESSION_ID_ARG_RE.test(sessionId)) {
    throw new Error(`Invalid Claude sessionId: ${JSON.stringify(sessionId)}`);
  }
  const base = configDir ? assertSafeRemotePath(configDir).replace(/\/+$/, "") : "$HOME/.claude";
  const encoded = encodeClaudeProjectDir(remoteCwd);
  return `${base}/projects/${encoded}/${sessionId}.jsonl`;
}

export function buildClaudeTuiArgs(config: ClaudeSshTuiConfig, sessionId: string, resume: boolean): string[] {
  if (!SAFE_SESSION_ID_ARG_RE.test(sessionId)) {
    throw new Error(`Invalid Claude sessionId: ${JSON.stringify(sessionId)}`);
  }
  const mode = config.permissionMode ?? "acceptEdits";
  const args: string[] = [];
  if (mode === "bypassPermissions") {
    args.push("--allow-dangerously-skip-permissions", "--dangerously-skip-permissions", "--permission-mode", "bypassPermissions");
  } else {
    args.push("--permission-mode", mode);
  }
  if (config.model.kind !== "default") {
    if (!SAFE_MODEL_ARG_RE.test(config.model.name)) {
      throw new Error(`Invalid Claude model: ${JSON.stringify(config.model.name)}`);
    }
    args.push("--model", config.model.name);
  }
  if (config.reasoningEffort) {
    if (!SAFE_EFFORT_ARG_RE.test(config.reasoningEffort)) {
      throw new Error(`Invalid reasoningEffort: ${JSON.stringify(config.reasoningEffort)}`);
    }
    args.push("--effort", config.reasoningEffort);
  }
  args.push(resume ? "--resume" : "--session-id", sessionId);
  return args;
}

export function buildTmuxAttachHint(config: { readonly sshTarget: string; readonly sshConfigPath?: string }, sessionName: string): string {
  const parts = ["ssh", "-t"];
  if (config.sshConfigPath) {
    parts.push("-F", shellQuotePosix(config.sshConfigPath));
  }
  parts.push(assertSafeSshTarget(config.sshTarget), "tmux", "attach", "-t", assertSafeTmuxSession(sessionName));
  return parts.join(" ");
}
