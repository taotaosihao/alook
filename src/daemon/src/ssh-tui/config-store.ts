import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  assertSafeRemoteCommand,
  assertSafeRemotePath,
  assertSafeSshTarget,
  assertSafeTmuxSession,
  isDeniedEnvName,
  isValidEnvName,
  type ClaudeSshTuiAutoAcceptMode,
  type ClaudeSshTuiConfig,
  type ClaudeSshTuiPermissionMode,
} from "@alook/agent-driver/host";

export type SshTuiSessionScope = "channel" | "server" | "shared";

export interface SshTuiRouteOverride {
  readonly sshTarget?: string;
  readonly remoteCwd?: string;
  readonly remoteTmuxSession?: string;
  readonly permissionMode?: ClaudeSshTuiPermissionMode;
  readonly autoAcceptPrompts?: ClaudeSshTuiAutoAcceptMode;
  readonly allowAutoAcceptTrust?: boolean;
  readonly forwardEnvNames?: readonly string[];
  readonly remoteEnv?: Readonly<Record<string, string>>;
  readonly extraDeniedCommandPatterns?: readonly string[];
  readonly sshConfigPath?: string;
  readonly controlDir?: string;
  readonly claudeConfigDir?: string;
  readonly command?: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly requireMention?: boolean;
  readonly mentionHandles?: readonly string[];
}

export interface SshTuiBotBinding {
  readonly sshTarget: string;
  readonly remoteCwd: string;
  readonly remoteTmuxSession?: string;
  readonly permissionMode?: ClaudeSshTuiPermissionMode;
  readonly autoAcceptPrompts?: ClaudeSshTuiAutoAcceptMode;
  readonly allowAutoAcceptTrust?: boolean;
  readonly forwardEnvNames?: readonly string[];
  readonly remoteEnv?: Readonly<Record<string, string>>;
  readonly extraDeniedCommandPatterns?: readonly string[];
  readonly sshConfigPath?: string;
  readonly controlDir?: string;
  readonly claudeConfigDir?: string;
  readonly command?: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly enterVerifyTimeoutMs?: number;
  readonly maxEnterRetries?: number;
  readonly popupPollIntervalMs?: number;
  readonly popupSettleMs?: number;
  readonly maxPopupRetries?: number;
  readonly stallStatusIntervalMs?: number;
  readonly requireMention?: boolean;
  readonly mentionHandles?: readonly string[];
  readonly sessionScope?: SshTuiSessionScope;
  readonly maxConcurrentSessions?: number;
  readonly routes?: Readonly<Record<string, SshTuiRouteOverride>>;
}

export const SSH_TUI_CONFIG_FILENAME = "ssh-tui-bots.json";

const PERMISSION_MODES = new Set<ClaudeSshTuiPermissionMode>(["acceptEdits", "default", "bypassPermissions"]);
const AUTO_ACCEPT_MODES = new Set<ClaudeSshTuiAutoAcceptMode>(["single", "session", "off"]);
const SESSION_SCOPES = new Set<SshTuiSessionScope>(["channel", "server", "shared"]);

export function resolveSshTuiConfigPath(baseDir?: string): string {
  const base = baseDir ?? process.env.ALOOK_HOME ?? process.env.ALOOK_DATA_DIR ?? join(homedir(), ".alook");
  return join(base, SSH_TUI_CONFIG_FILENAME);
}

function asOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

function asOptionalPositiveInt(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${key} must be a non-negative integer`);
  }
  return value;
}

function asOptionalStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  return [...value];
}

function asOptionalEnvMap(obj: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${key} must be an object mapping strings to strings`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!isValidEnvName(k)) throw new Error(`${key}: invalid env name ${JSON.stringify(k)}`);
    if (isDeniedEnvName(k)) throw new Error(`${key}: forwarding ${k} is forbidden`);
    if (typeof v !== "string") throw new Error(`${key}.${k} must be a string`);
    if (v.includes("\0")) throw new Error(`${key}.${k} must not contain null bytes`);
    out[k] = v;
  }
  return out;
}

function validateRouteOverride(raw: unknown, label: string): SshTuiRouteOverride {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`ssh-tui route ${label} must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  const sshTargetRaw = asOptionalString(obj, "sshTarget");
  const remoteCwdRaw = asOptionalString(obj, "remoteCwd");
  const remoteTmuxRaw = asOptionalString(obj, "remoteTmuxSession");
  const commandRaw = asOptionalString(obj, "command");
  const claudeConfigDirRaw = asOptionalString(obj, "claudeConfigDir");
  const permissionModeRaw = asOptionalString(obj, "permissionMode");
  if (permissionModeRaw && !PERMISSION_MODES.has(permissionModeRaw as ClaudeSshTuiPermissionMode)) {
    throw new Error(`ssh-tui route ${label}: invalid permissionMode ${JSON.stringify(permissionModeRaw)}`);
  }
  const autoAcceptRaw = asOptionalString(obj, "autoAcceptPrompts");
  if (autoAcceptRaw && !AUTO_ACCEPT_MODES.has(autoAcceptRaw as ClaudeSshTuiAutoAcceptMode)) {
    throw new Error(`ssh-tui route ${label}: invalid autoAcceptPrompts ${JSON.stringify(autoAcceptRaw)}`);
  }
  const forwardEnvNames = asOptionalStringArray(obj, "forwardEnvNames");
  if (forwardEnvNames) {
    for (const name of forwardEnvNames) {
      if (!isValidEnvName(name)) throw new Error(`route ${label} forwardEnvNames: invalid env name ${JSON.stringify(name)}`);
      if (isDeniedEnvName(name)) throw new Error(`route ${label} forwardEnvNames: forwarding ${name} is forbidden`);
    }
  }
  const remoteEnv = asOptionalEnvMap(obj, "remoteEnv");
  const extraDeniedCommandPatterns = asOptionalStringArray(obj, "extraDeniedCommandPatterns");
  const allowAutoAcceptTrust = asOptionalBoolean(obj, "allowAutoAcceptTrust");
  const sshConfigPath = asOptionalString(obj, "sshConfigPath");
  const controlDir = asOptionalString(obj, "controlDir");
  const model = asOptionalString(obj, "model");
  const reasoningEffort = asOptionalString(obj, "reasoningEffort");
  const requireMention = asOptionalBoolean(obj, "requireMention");
  const mentionHandles = asOptionalStringArray(obj, "mentionHandles");
  return {
    ...(sshTargetRaw ? { sshTarget: assertSafeSshTarget(sshTargetRaw) } : {}),
    ...(remoteCwdRaw ? { remoteCwd: assertSafeRemotePath(remoteCwdRaw) } : {}),
    ...(remoteTmuxRaw ? { remoteTmuxSession: assertSafeTmuxSession(remoteTmuxRaw) } : {}),
    ...(permissionModeRaw ? { permissionMode: permissionModeRaw as ClaudeSshTuiPermissionMode } : {}),
    ...(autoAcceptRaw ? { autoAcceptPrompts: autoAcceptRaw as ClaudeSshTuiAutoAcceptMode } : {}),
    ...(allowAutoAcceptTrust !== undefined ? { allowAutoAcceptTrust } : {}),
    ...(forwardEnvNames ? { forwardEnvNames } : {}),
    ...(remoteEnv ? { remoteEnv } : {}),
    ...(extraDeniedCommandPatterns ? { extraDeniedCommandPatterns } : {}),
    ...(sshConfigPath ? { sshConfigPath } : {}),
    ...(controlDir ? { controlDir } : {}),
    ...(claudeConfigDirRaw ? { claudeConfigDir: assertSafeRemotePath(claudeConfigDirRaw) } : {}),
    ...(commandRaw ? { command: assertSafeRemoteCommand(commandRaw) } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(requireMention !== undefined ? { requireMention } : {}),
    ...(mentionHandles ? { mentionHandles } : {}),
  };
}

function asOptionalRoutes(obj: Record<string, unknown>, agentId: string): Record<string, SshTuiRouteOverride> | undefined {
  const value = obj.routes;
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`ssh-tui config for ${agentId}: routes must be an object`);
  }
  const out: Record<string, SshTuiRouteOverride> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const trimmed = key.trim();
    if (!trimmed.startsWith("/")) {
      throw new Error(`ssh-tui config for ${agentId}: route key ${JSON.stringify(key)} must start with "/"`);
    }
    out[trimmed] = validateRouteOverride(entry, `${agentId}:${trimmed}`);
  }
  return out;
}

export function validateSshTuiBotBinding(raw: unknown, agentId: string): SshTuiBotBinding {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`ssh-tui config for ${agentId} must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  const sshTargetRaw = asOptionalString(obj, "sshTarget");
  const remoteCwdRaw = asOptionalString(obj, "remoteCwd");
  if (!sshTargetRaw) throw new Error(`ssh-tui config for ${agentId} requires sshTarget`);
  if (!remoteCwdRaw) throw new Error(`ssh-tui config for ${agentId} requires remoteCwd`);

  const sshTarget = assertSafeSshTarget(sshTargetRaw);
  const remoteCwd = assertSafeRemotePath(remoteCwdRaw);
  const remoteTmuxRaw = asOptionalString(obj, "remoteTmuxSession");
  const remoteTmuxSession = remoteTmuxRaw ? assertSafeTmuxSession(remoteTmuxRaw) : undefined;
  const commandRaw = asOptionalString(obj, "command");
  const command = commandRaw ? assertSafeRemoteCommand(commandRaw) : undefined;
  const claudeConfigDirRaw = asOptionalString(obj, "claudeConfigDir");
  const claudeConfigDir = claudeConfigDirRaw ? assertSafeRemotePath(claudeConfigDirRaw) : undefined;

  const permissionModeRaw = asOptionalString(obj, "permissionMode");
  if (permissionModeRaw && !PERMISSION_MODES.has(permissionModeRaw as ClaudeSshTuiPermissionMode)) {
    throw new Error(`ssh-tui config for ${agentId}: invalid permissionMode ${JSON.stringify(permissionModeRaw)}`);
  }
  const autoAcceptRaw = asOptionalString(obj, "autoAcceptPrompts");
  if (autoAcceptRaw && !AUTO_ACCEPT_MODES.has(autoAcceptRaw as ClaudeSshTuiAutoAcceptMode)) {
    throw new Error(`ssh-tui config for ${agentId}: invalid autoAcceptPrompts ${JSON.stringify(autoAcceptRaw)}`);
  }

  const forwardEnvNames = asOptionalStringArray(obj, "forwardEnvNames");
  if (forwardEnvNames) {
    for (const name of forwardEnvNames) {
      if (!isValidEnvName(name)) throw new Error(`forwardEnvNames: invalid env name ${JSON.stringify(name)}`);
      if (isDeniedEnvName(name)) throw new Error(`forwardEnvNames: forwarding ${name} is forbidden`);
    }
  }

  const sessionScopeRaw = asOptionalString(obj, "sessionScope");
  if (sessionScopeRaw && !SESSION_SCOPES.has(sessionScopeRaw as SshTuiSessionScope)) {
    throw new Error(`ssh-tui config for ${agentId}: invalid sessionScope ${JSON.stringify(sessionScopeRaw)}`);
  }
  const maxConcurrentSessions = asOptionalPositiveInt(obj, "maxConcurrentSessions");
  const routes = asOptionalRoutes(obj, agentId);

  return {
    sshTarget,
    remoteCwd,
    ...(remoteTmuxSession ? { remoteTmuxSession } : {}),
    ...(permissionModeRaw ? { permissionMode: permissionModeRaw as ClaudeSshTuiPermissionMode } : {}),
    ...(autoAcceptRaw ? { autoAcceptPrompts: autoAcceptRaw as ClaudeSshTuiAutoAcceptMode } : {}),
    ...(asOptionalBoolean(obj, "allowAutoAcceptTrust") !== undefined ? { allowAutoAcceptTrust: asOptionalBoolean(obj, "allowAutoAcceptTrust") } : {}),
    ...(forwardEnvNames ? { forwardEnvNames } : {}),
    ...(asOptionalEnvMap(obj, "remoteEnv") ? { remoteEnv: asOptionalEnvMap(obj, "remoteEnv") } : {}),
    ...(asOptionalStringArray(obj, "extraDeniedCommandPatterns") ? { extraDeniedCommandPatterns: asOptionalStringArray(obj, "extraDeniedCommandPatterns") } : {}),
    ...(asOptionalString(obj, "sshConfigPath") ? { sshConfigPath: asOptionalString(obj, "sshConfigPath") } : {}),
    ...(asOptionalString(obj, "controlDir") ? { controlDir: asOptionalString(obj, "controlDir") } : {}),
    ...(claudeConfigDir ? { claudeConfigDir } : {}),
    ...(command ? { command } : {}),
    ...(asOptionalString(obj, "model") ? { model: asOptionalString(obj, "model") } : {}),
    ...(asOptionalString(obj, "reasoningEffort") ? { reasoningEffort: asOptionalString(obj, "reasoningEffort") } : {}),
    ...(asOptionalPositiveInt(obj, "enterVerifyTimeoutMs") !== undefined ? { enterVerifyTimeoutMs: asOptionalPositiveInt(obj, "enterVerifyTimeoutMs") } : {}),
    ...(asOptionalPositiveInt(obj, "maxEnterRetries") !== undefined ? { maxEnterRetries: asOptionalPositiveInt(obj, "maxEnterRetries") } : {}),
    ...(asOptionalPositiveInt(obj, "popupPollIntervalMs") !== undefined ? { popupPollIntervalMs: asOptionalPositiveInt(obj, "popupPollIntervalMs") } : {}),
    ...(asOptionalPositiveInt(obj, "popupSettleMs") !== undefined ? { popupSettleMs: asOptionalPositiveInt(obj, "popupSettleMs") } : {}),
    ...(asOptionalPositiveInt(obj, "maxPopupRetries") !== undefined ? { maxPopupRetries: asOptionalPositiveInt(obj, "maxPopupRetries") } : {}),
    ...(asOptionalPositiveInt(obj, "stallStatusIntervalMs") !== undefined ? { stallStatusIntervalMs: asOptionalPositiveInt(obj, "stallStatusIntervalMs") } : {}),
    ...(asOptionalBoolean(obj, "requireMention") !== undefined ? { requireMention: asOptionalBoolean(obj, "requireMention") } : {}),
    ...(asOptionalStringArray(obj, "mentionHandles") ? { mentionHandles: asOptionalStringArray(obj, "mentionHandles") } : {}),
    ...(sessionScopeRaw ? { sessionScope: sessionScopeRaw as SshTuiSessionScope } : {}),
    ...(maxConcurrentSessions !== undefined ? { maxConcurrentSessions } : {}),
    ...(routes ? { routes } : {}),
  };
}

export function resolveScopeKey(channel: string, scopeMode: SshTuiSessionScope = "channel"): string {
  const normalized = channel.trim();
  if (scopeMode === "shared" || !normalized) return "default";
  if (scopeMode === "server") {
    const parts = normalized.replace(/^\/+/, "").split("/");
    const server = parts[0];
    if (server && !server.startsWith(".")) {
      return `/${server}`;
    }
  }
  return normalized;
}

export function resolveBindingForChannel(base: SshTuiBotBinding, channel: string): SshTuiBotBinding {
  const routes = base.routes;
  if (!routes) return base;
  const normalized = channel.trim();
  if (!normalized) return base;

  const candidates: string[] = [normalized];
  const parts = normalized.replace(/^\/+/, "").split("/");
  if (parts.length >= 3) {
    candidates.push(`/${parts[0]}/${parts[1]}`);
  }
  if (parts.length >= 2 && parts[0] && !parts[0].startsWith(".")) {
    candidates.push(`/${parts[0]}`);
  }

  let matched: SshTuiRouteOverride | undefined;
  for (const key of candidates) {
    if (routes[key]) {
      matched = routes[key];
      break;
    }
  }
  if (!matched) return base;

  const mergedEnv = base.remoteEnv || matched.remoteEnv
    ? { ...(base.remoteEnv ?? {}), ...(matched.remoteEnv ?? {}) }
    : undefined;
  return {
    ...base,
    ...matched,
    ...(mergedEnv ? { remoteEnv: mergedEnv } : {}),
  };
}

export function loadSshTuiBotBindings(options?: {
  readonly filePath?: string;
  readonly onWarning?: (message: string) => void;
}): Map<string, SshTuiBotBinding> {
  const filePath = options?.filePath ?? resolveSshTuiConfigPath();
  const map = new Map<string, SshTuiBotBinding>();
  if (!existsSync(filePath)) return map;

  try {
    const mode = statSync(filePath).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      options?.onWarning?.(`ssh-tui config ${filePath} is readable by group/others (mode ${mode.toString(8)}); recommend chmod 600`);
    }
  } catch {
  }

  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid ssh-tui config file ${filePath}: root must be an object`);
  }
  const root = parsed as Record<string, unknown>;
  const botsSection = root.bots && typeof root.bots === "object" && !Array.isArray(root.bots)
    ? root.bots as Record<string, unknown>
    : root;

  for (const [agentId, entry] of Object.entries(botsSection)) {
    if (!agentId.trim()) continue;
    map.set(agentId, validateSshTuiBotBinding(entry, agentId));
  }
  return map;
}

export function toClaudeSshTuiConfig(
  binding: SshTuiBotBinding,
  runtimeFallback?: { readonly model?: string; readonly reasoningEffort?: string },
): ClaudeSshTuiConfig {
  const modelName = binding.model ?? runtimeFallback?.model;
  return {
    sshTarget: binding.sshTarget,
    remoteCwd: binding.remoteCwd,
    ...(binding.remoteTmuxSession ? { remoteTmuxSession: binding.remoteTmuxSession } : {}),
    permissionMode: binding.permissionMode ?? "acceptEdits",
    autoAcceptPrompts: binding.autoAcceptPrompts ?? "single",
    ...(binding.allowAutoAcceptTrust !== undefined ? { allowAutoAcceptTrust: binding.allowAutoAcceptTrust } : {}),
    ...(binding.forwardEnvNames ? { forwardEnvNames: binding.forwardEnvNames } : {}),
    ...(binding.remoteEnv ? { remoteEnv: binding.remoteEnv } : {}),
    ...(binding.extraDeniedCommandPatterns ? { extraDeniedCommandPatterns: binding.extraDeniedCommandPatterns } : {}),
    ...(binding.sshConfigPath ? { sshConfigPath: binding.sshConfigPath } : {}),
    ...(binding.controlDir ? { controlDir: binding.controlDir } : {}),
    ...(binding.claudeConfigDir ? { claudeConfigDir: binding.claudeConfigDir } : {}),
    ...(binding.command ? { command: binding.command } : {}),
    model: modelName ? { kind: "named", name: modelName } : { kind: "default" },
    ...(binding.reasoningEffort ?? runtimeFallback?.reasoningEffort
      ? { reasoningEffort: binding.reasoningEffort ?? runtimeFallback?.reasoningEffort }
      : {}),
    ...(binding.enterVerifyTimeoutMs !== undefined ? { enterVerifyTimeoutMs: binding.enterVerifyTimeoutMs } : {}),
    ...(binding.maxEnterRetries !== undefined ? { maxEnterRetries: binding.maxEnterRetries } : {}),
    ...(binding.popupPollIntervalMs !== undefined ? { popupPollIntervalMs: binding.popupPollIntervalMs } : {}),
    ...(binding.popupSettleMs !== undefined ? { popupSettleMs: binding.popupSettleMs } : {}),
    ...(binding.maxPopupRetries !== undefined ? { maxPopupRetries: binding.maxPopupRetries } : {}),
    ...(binding.stallStatusIntervalMs !== undefined ? { stallStatusIntervalMs: binding.stallStatusIntervalMs } : {}),
  };
}
