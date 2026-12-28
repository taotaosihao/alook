import type {
  AdapterLaunchContext,
  BackendAdapter,
  ProbeResult,
  RuntimeLane,
  RuntimeLaneOpenOptions,
} from "../../internal/adapter.js";
import { assertSafeRemoteCommand, type ClaudeSshTuiConfig } from "./config.js";
import { ClaudeSshTuiLane, type ClaudeSshTuiLaneDeps } from "./lane.js";
import { createSshTransport, type SshTransport } from "./ssh-transport.js";

export type {
  ClaudeSshTuiAutoAcceptMode,
  ClaudeSshTuiConfig,
  ClaudeSshTuiPermissionMode,
} from "./config.js";
export {
  assertSafeRemoteCommand,
  assertSafeRemotePath,
  assertSafeSshTarget,
  assertSafeTmuxSession,
  buildClaudeTuiArgs,
  buildTmuxAttachHint,
  encodeClaudeProjectDir,
  neutralTmuxSessionName,
  remoteSessionJsonlPath,
  shellQuotePosix,
} from "./config.js";
export {
  buildClaudeSshTuiEnv,
  buildRemoteBootstrapScript,
  formatEnvExportsPayload,
  isDeniedEnvName,
  isValidEnvName,
} from "./env-policy.js";
export {
  classifyClaudeTuiScreen,
  extractTuiStatusSnippet,
  isDangerousRootCommand,
  PopupDecisionTracker,
  type ClaudeTuiScreenClassification,
  type ClaudeTuiScreenKind,
} from "./popup-detector.js";
export { ClaudeJsonlTurnParser } from "./jsonl-parser.js";
export {
  buildHardenedSshArgs,
  createSshTransport,
  resolveControlDir,
  type SshCommandProcess,
  type SshExecResult,
  type SshSpawnFn,
  type SshSpawnOptions,
  type SshTransport,
} from "./ssh-transport.js";
export { RemoteTmuxController, type EnsureSessionOptions } from "./tmux-controller.js";
export { ClaudeSshTuiLane, type ClaudeSshTuiLaneDeps } from "./lane.js";

export class ClaudeSshTuiDriver implements BackendAdapter<"claude-ssh-tui", ClaudeSshTuiConfig> {
  readonly id = "claude-ssh-tui" as const;
  readonly modelCatalogOrigin = "adapter_suggestions" as const;
  readonly instructionDelivery = { kind: "native" } as const;
  readonly execution = {
    lifetime: "session",
    transport: { kind: "ssh_tmux", protocol: "claude.ssh-tmux-jsonl.v1" },
    wakeStart: "immediate",
    terminalOwnership: "prompt_invocation",
  } as const;

  constructor(private readonly deps: ClaudeSshTuiLaneDeps & { readonly probeConfig?: { readonly sshTarget: string; readonly sshConfigPath?: string; readonly controlDir?: string; readonly command?: string } } = {}) {}

  async probe(command?: string): Promise<ProbeResult> {
    const probeCfg = this.deps.probeConfig;
    if (!probeCfg) {
      return { status: "unhealthy", lastError: "ssh_tui_not_configured" };
    }
    const transport: SshTransport = this.deps.transport ?? createSshTransport(probeCfg, {
      spawn: this.deps.spawn,
      hostEnv: this.deps.hostEnv,
    });
    const remoteBin = assertSafeRemoteCommand(command?.trim() || probeCfg.command?.trim() || "claude");
    const res = await transport.exec(
      `command -v tmux >/dev/null 2>&1 && command -v ${remoteBin} >/dev/null 2>&1 && ${remoteBin} --version`,
      { timeoutMs: 15_000 },
    );
    if (res.code !== 0) {
      return { status: "unhealthy", lastError: res.stderr.trim() || `probe_exit_${res.code ?? "null"}` };
    }
    return { status: "healthy", version: res.stdout.trim().split("\n")[0] };
  }

  async openLane(
    ctx: AdapterLaunchContext<"claude-ssh-tui", ClaudeSshTuiConfig>,
    options?: RuntimeLaneOpenOptions,
  ): Promise<RuntimeLane> {
    return new ClaudeSshTuiLane(ctx, this.deps, options?.onRawStdoutLine);
  }
}
