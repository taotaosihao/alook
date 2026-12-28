import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  AdapterEvent,
  AdapterLaunchContext,
  LaneAdmission,
  LaneInterruptInput,
  LaneSendInput,
  LaneStartInput,
  LaneStopInput,
  RuntimeLane,
  RuntimeLaneEventMap,
} from "../../internal/adapter.js";
import { killProcessTree } from "../../internal/kill-tree.js";
import { Utf8LineFramer } from "../../internal/utf8-lines.js";
import {
  assertSafeRemoteCommand,
  assertSafeRemotePath,
  assertSafeTmuxSession,
  buildClaudeTuiArgs,
  buildTmuxAttachHint,
  neutralTmuxSessionName,
  remoteSessionJsonlPath,
  shellQuotePosix,
  type ClaudeSshTuiConfig,
} from "./config.js";
import { buildClaudeSshTuiEnv } from "./env-policy.js";
import { ClaudeJsonlTurnParser } from "./jsonl-parser.js";
import {
  classifyClaudeTuiScreen,
  extractTuiStatusSnippet,
  normalizeStallSnippetForDiff,
  PopupDecisionTracker,
} from "./popup-detector.js";
import { createSshTransport, type SshCommandProcess, type SshSpawnFn, type SshTransport } from "./ssh-transport.js";
import { RemoteTmuxController } from "./tmux-controller.js";

const DEFAULT_ENTER_VERIFY_TIMEOUT_MS = 2_500;
const DEFAULT_MAX_ENTER_RETRIES = 2;
const DEFAULT_POPUP_POLL_INTERVAL_MS = 1_500;
const DEFAULT_POPUP_SETTLE_MS = 200;
const DEFAULT_MAX_POPUP_RETRIES = 2;
const DEFAULT_STALL_STATUS_INTERVAL_MS = 60_000;
const SCREEN_PROGRESS_HEARTBEAT_MS = 20_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ClaudeSshTuiLaneDeps {
  readonly transport?: SshTransport;
  readonly spawn?: SshSpawnFn;
  readonly hostEnv?: NodeJS.ProcessEnv;
  readonly pasteEnterDelayMs?: number;
  readonly now?: () => number;
}

export class ClaudeSshTuiLane implements RuntimeLane {
  private readonly emitter = new EventEmitter();
  private readonly ssh: SshTransport;
  private readonly tmux: RemoteTmuxController;
  private readonly parser: ClaudeJsonlTurnParser;
  private readonly popupTracker: PopupDecisionTracker;
  private readonly sessionName: string;
  private readonly attachOnly: boolean;
  private readonly command: string;
  private readonly remoteCwd: string;
  private readonly config: ClaudeSshTuiConfig & { readonly sshTarget: string; readonly remoteCwd: string };
  private readonly hostEnv: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly onRawStdoutLine?: (line: string) => void;

  private sessionId: string | null = null;
  private ownedSession = false;
  private closed = false;
  private stopping = false;
  private started = false;
  private stopPromise?: Promise<void>;
  private tailProcess: SshCommandProcess | null = null;
  private enterRetryTimer?: ReturnType<typeof setTimeout>;
  private popupPollTimer?: ReturnType<typeof setInterval>;
  private enterRetriesUsed = 0;
  private activeTurnReceipt: string | null = null;
  private alertedFingerprints = new Set<string>();
  private pollingPopup = false;
  private lastJsonlActivityMs = 0;
  private lastStallStatusReportMs = 0;
  private lastStallStatusSnippet = "";
  private lastObservedScreenSnippet = "";
  private lastScreenProgressEmitMs = 0;

  constructor(
    private readonly ctx: AdapterLaunchContext<"claude-ssh-tui", ClaudeSshTuiConfig>,
    deps: ClaudeSshTuiLaneDeps = {},
    onRawStdoutLine?: (line: string) => void,
  ) {
    const config = ctx.config.runtimeConfig;
    if (!config) throw new Error("claude-ssh-tui requires runtimeConfig");
    if (!config.sshTarget?.trim()) throw new Error("claude-ssh-tui requires sshTarget");
    if (!config.remoteCwd?.trim()) throw new Error("claude-ssh-tui requires remoteCwd");
    const sshTarget = config.sshTarget;
    const remoteCwd = assertSafeRemotePath(config.remoteCwd);
    this.config = { ...config, sshTarget, remoteCwd };
    this.remoteCwd = remoteCwd;
    this.command = assertSafeRemoteCommand(config.command?.trim() || "claude");
    this.attachOnly = Boolean(config.remoteTmuxSession?.trim());
    this.sessionName = this.attachOnly
      ? assertSafeTmuxSession(config.remoteTmuxSession!)
      : neutralTmuxSessionName(ctx.agentId);
    this.hostEnv = deps.hostEnv ?? process.env;
    this.now = deps.now ?? (() => Date.now());
    this.onRawStdoutLine = onRawStdoutLine;
    this.ssh = deps.transport ?? createSshTransport(this.config, {
      localCwd: ctx.workingDirectory,
      spawn: deps.spawn,
      hostEnv: this.hostEnv,
    });
    this.tmux = new RemoteTmuxController(this.ssh, deps.pasteEnterDelayMs);
    this.parser = new ClaudeJsonlTurnParser(this.now);
    this.popupTracker = new PopupDecisionTracker(config.maxPopupRetries ?? DEFAULT_MAX_POPUP_RETRIES);
  }

  get currentSessionId(): string | null {
    return this.sessionId ?? this.parser.currentSessionId;
  }

  on<K extends keyof RuntimeLaneEventMap>(
    event: K,
    listener: (value: RuntimeLaneEventMap[K]) => void,
  ): void {
    this.emitter.on(event, listener);
  }

  async start(input: LaneStartInput): Promise<LaneAdmission> {
    if (this.started) {
      return { ok: false, reason: "runtime_error", error: "runtime lane already started" };
    }
    this.started = true;
    const receipt = input.terminalOwner ?? `claude-ssh-tui:${randomUUID()}`;
    try {
      const rawRequestedId = input.sessionId ?? this.ctx.config.sessionId;
      const requestedId = rawRequestedId && UUID_RE.test(rawRequestedId) ? rawRequestedId : undefined;
      const env = buildClaudeSshTuiEnv(this.config, this.hostEnv);
      let resolvedId = requestedId ?? randomUUID();
      let resume = false;

      if (requestedId) {
        resume = await this.remoteSessionExists(requestedId);
      } else if (this.attachOnly) {
        const discovered = await this.tmux.discoverLatestSessionId(this.config);
        if (discovered) {
          resolvedId = discovered;
          resume = true;
        }
      }

      const args = buildClaudeTuiArgs(this.config, resolvedId, resume);
      const ensured = await this.tmux.ensureSession({
        sessionName: this.sessionName,
        remoteCwd: this.remoteCwd,
        command: this.command,
        args,
        env,
        attachOnly: this.attachOnly,
      });
      this.ownedSession = ensured.created && !this.attachOnly;
      this.sessionId = resolvedId;

      if (this.attachOnly && !requestedId) {
        const discoveredAfter = await this.tmux.discoverLatestSessionId(this.config);
        if (discoveredAfter) {
          this.sessionId = discoveredAfter;
          resume = true;
        }
      }

      if (ensured.created) {
        await this.tmux.waitForPromptReady(this.sessionName, 15_000);
      }

      this.emitEvent({
        kind: "session_init",
        sessionId: this.sessionId,
        acquisition: {
          status: ensured.created ? (resume ? "resumed" : "created") : "unverified",
          evidence: "native_protocol",
        },
      });

      this.startTailWatcher(this.sessionId, resume);
      this.startPopupPolling();
      await this.dispatchTurnPrompt(receipt, input.text, input.inputs);
      return { ok: true, acceptedAs: "prompt", receipt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitEvent({ kind: "error", code: "claude_ssh_tui.start_failed", message });
      return { ok: false, reason: "runtime_error", error: message };
    }
  }

  async send(input: LaneSendInput): Promise<LaneAdmission> {
    if (this.closed || this.stopping) {
      return { ok: false, reason: "closed" };
    }
    if (input.mode === "busy" || this.parser.hasActiveTurn) {
      return { ok: false, reason: "runtime_busy", error: "claude-ssh-tui queues messages until the active turn ends" };
    }
    const receipt = input.terminalOwner ?? `claude-ssh-tui:${randomUUID()}`;
    try {
      await this.dispatchTurnPrompt(receipt, input.text, input.inputs);
      return { ok: true, acceptedAs: "prompt", receipt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: "runtime_error", error: message };
    }
  }

  async interrupt(_input: LaneInterruptInput): Promise<boolean> {
    if (this.closed || this.stopping) return false;
    try {
      await this.tmux.sendKey(this.sessionName, "C-c");
      this.clearEnterRetryTimer();
      return true;
    } catch {
      return false;
    }
  }

  stop(input: LaneStopInput = {}): Promise<void> {
    this.stopPromise ??= this.performStop(input);
    return this.stopPromise;
  }

  private async performStop(_input: LaneStopInput): Promise<void> {
    if (this.closed) return;
    this.stopping = true;
    this.clearEnterRetryTimer();
    this.clearPopupPollTimer();
    await this.stopTailWatcher();
    if (this.ownedSession) {
      try {
        await this.tmux.killSession(this.sessionName);
      } catch {
      }
      this.ownedSession = false;
    }
    if (!this.closed) {
      this.closed = true;
      this.emitter.emit("exit", { code: 0, signal: null, reason: "requested" });
    }
  }

  private async dispatchTurnPrompt(
    receipt: string,
    text: string,
    inputs?: LaneStartInput["inputs"],
  ): Promise<void> {
    this.activeTurnReceipt = receipt;
    this.enterRetriesUsed = 0;
    this.lastJsonlActivityMs = this.now();
    this.lastStallStatusReportMs = 0;
    this.lastStallStatusSnippet = "";
    this.lastObservedScreenSnippet = "";
    this.lastScreenProgressEmitMs = 0;
    this.alertedFingerprints.clear();
    this.popupTracker.clear();
    this.parser.beginTurn(receipt, text, inputs);
    this.emitEvent({ kind: "turn_owner", receipt });
    await this.tmux.injectPrompt(this.sessionName, text);
    this.scheduleEnterVerify();
  }

  private scheduleEnterVerify(): void {
    this.clearEnterRetryTimer();
    const timeoutMs = this.config.enterVerifyTimeoutMs ?? DEFAULT_ENTER_VERIFY_TIMEOUT_MS;
    const maxRetries = this.config.maxEnterRetries ?? DEFAULT_MAX_ENTER_RETRIES;
    this.enterRetryTimer = setTimeout(() => {
      if (this.closed || this.stopping || !this.parser.hasPendingUserConfirmation) return;
      if (this.enterRetriesUsed >= maxRetries) {
        this.emitEvent({
          kind: "runtime_diagnostic",
          severity: "warn",
          source: "claude-ssh-tui",
          message: `Prompt was not observed in JSONL after ${maxRetries} Enter retries. Check: ${buildTmuxAttachHint(this.config, this.sessionName)}`,
        });
        return;
      }
      this.enterRetriesUsed += 1;
      void this.tmux.sendKey(this.sessionName, "Enter").catch(() => {});
      this.scheduleEnterVerify();
    }, timeoutMs);
    this.enterRetryTimer.unref?.();
  }

  private clearEnterRetryTimer(): void {
    if (this.enterRetryTimer) {
      clearTimeout(this.enterRetryTimer);
      this.enterRetryTimer = undefined;
    }
  }

  private async remoteSessionExists(sessionId: string): Promise<boolean> {
    const jsonlPath = remoteSessionJsonlPath(this.config.claudeConfigDir, this.remoteCwd, sessionId);
    const escapedPath = jsonlPath.startsWith("$HOME/")
      ? `"$HOME"/${shellQuotePosix(jsonlPath.slice("$HOME/".length))}`
      : shellQuotePosix(jsonlPath);
    const res = await this.ssh.exec(`test -s ${escapedPath}`, { timeoutMs: 10_000 });
    return res.code === 0;
  }

  private startTailWatcher(sessionId: string, existingFile = false): void {
    const jsonlPath = remoteSessionJsonlPath(this.config.claudeConfigDir, this.remoteCwd, sessionId);
    const escapedPath = jsonlPath.startsWith("$HOME/")
      ? `"$HOME"/${shellQuotePosix(jsonlPath.slice("$HOME/".length))}`
      : shellQuotePosix(jsonlPath);
    const remoteCmd = existingFile
      ? `file=${escapedPath}; exec tail -n 0 -F "$file" 2>/dev/null`
      : `file=${escapedPath}; while [ ! -f "$file" ]; do sleep 0.15; done; exec tail -n +1 -F "$file" 2>/dev/null`;
    const proc = this.ssh.spawnStream(remoteCmd);
    this.tailProcess = proc;

    const framer = new Utf8LineFramer(16 * 1024 * 1024);
    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      this.lastJsonlActivityMs = this.now();
      this.lastStallStatusReportMs = 0;
      this.lastStallStatusSnippet = "";
      this.onRawStdoutLine?.(trimmed);
      for (const event of this.parser.normalizeLine(trimmed)) {
        if (event.kind === "input_observed" || (event.kind === "internal_progress" && event.itemType === "user_echo")) {
          this.clearEnterRetryTimer();
        }
        if (event.kind === "turn_end") {
          this.clearEnterRetryTimer();
          this.activeTurnReceipt = null;
        }
        this.emitEvent(event);
      }
    };

    proc.stdout?.on("data", (chunk) => {
      for (const line of framer.write(chunk)) {
        processLine(line);
      }
    });
    proc.stdout?.on("end", () => {
      for (const line of framer.write("\n")) {
        processLine(line);
      }
      framer.clear();
    });
    proc.stderr?.on("data", (chunk) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      if (text.trim()) this.emitter.emit("stderr", text);
    });
    proc.on("error", (err) => {
      if (!this.stopping) this.emitter.emit("error", err);
    });
    proc.on("close", (code, signal) => {
      if (this.tailProcess === proc) this.tailProcess = null;
      if (!this.stopping && !this.closed) {
        this.closed = true;
        this.clearEnterRetryTimer();
        this.clearPopupPollTimer();
        this.emitter.emit("exit", { code, signal, reason: "runtime_exit" });
      }
    });
  }

  private async stopTailWatcher(): Promise<void> {
    const proc = this.tailProcess;
    this.tailProcess = null;
    if (!proc) return;
    if (proc.pid) {
      await killProcessTree(proc.pid, { graceMs: 1_000 });
    } else {
      proc.kill("SIGTERM");
    }
  }

  private startPopupPolling(): void {
    this.clearPopupPollTimer();
    const intervalMs = this.config.popupPollIntervalMs ?? DEFAULT_POPUP_POLL_INTERVAL_MS;
    if (intervalMs <= 0) return;
    this.popupPollTimer = setInterval(() => {
      void this.pollPopupOnce();
    }, intervalMs);
    this.popupPollTimer.unref?.();
  }

  private clearPopupPollTimer(): void {
    if (this.popupPollTimer) {
      clearInterval(this.popupPollTimer);
      this.popupPollTimer = undefined;
    }
  }

  private async pollPopupOnce(): Promise<void> {
    if (this.closed || this.stopping || this.pollingPopup) return;
    this.pollingPopup = true;
    try {
      const screen = await this.tmux.capturePane(this.sessionName);
      const oldestTool = this.parser.oldestOpenTool();
      const classification = classifyClaudeTuiScreen(screen, {
        hasOpenToolCall: Boolean(oldestTool),
        pendingToolText: oldestTool?.inputText,
        extraDeniedCommandPatterns: this.config.extraDeniedCommandPatterns,
      });
      if (classification.kind === "none") {
        this.maybeReportStallScreenStatus(screen);
        return;
      }

      const attachHint = buildTmuxAttachHint(this.config, this.sessionName);
      const autoAccept = this.config.autoAcceptPrompts ?? "single";

      if (classification.kind === "auth_required" || classification.kind === "ask_user_question") {
        this.emitBlockedAlertOnce(classification.fingerprint, classification.kind, `${classification.summary}. Attach with: ${attachHint}`);
        return;
      }

      if (classification.kind === "workspace_trust") {
        if (!this.config.allowAutoAcceptTrust) {
          this.emitBlockedAlertOnce(classification.fingerprint, "workspace_trust", `${classification.summary}. Attach with: ${attachHint}`);
          return;
        }
        if (this.popupTracker.canAttempt("trust", classification.fingerprint)) {
          this.popupTracker.recordAttempt("trust", classification.fingerprint);
          await this.sleepSettle();
          await this.tmux.sendKey(this.sessionName, "Enter");
        }
        return;
      }

      if (classification.dangerousCommand) {
        this.emitBlockedAlertOnce(
          classification.fingerprint,
          "dangerous_command",
          `${classification.summary}. Auto-accept refused. Attach with: ${attachHint}`,
        );
        return;
      }

      if (autoAccept === "off") {
        this.emitBlockedAlertOnce(
          classification.fingerprint,
          "permission_prompt",
          `${classification.summary}. Auto-accept is disabled. Attach with: ${attachHint}`,
        );
        return;
      }

      const toolKey = oldestTool?.callId ?? this.activeTurnReceipt;
      if (!this.popupTracker.canAttempt(toolKey, classification.fingerprint)) {
        this.emitBlockedAlertOnce(
          classification.fingerprint,
          "popup_retry_exhausted",
          `Auto-accept retry limit reached for permission prompt. Attach with: ${attachHint}`,
        );
        return;
      }
      this.popupTracker.recordAttempt(toolKey, classification.fingerprint);
      await this.sleepSettle();
      const key = autoAccept === "session" && classification.hasSessionOption ? "2" : "1";
      await this.tmux.sendKey(this.sessionName, key);
    } catch {
    } finally {
      this.pollingPopup = false;
    }
  }

  private async sleepSettle(): Promise<void> {
    const settleMs = this.config.popupSettleMs ?? DEFAULT_POPUP_SETTLE_MS;
    if (settleMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, settleMs);
        timer.unref?.();
      });
    }
  }

  private emitBlockedAlertOnce(fingerprint: string, code: string, message: string): void {
    if (this.alertedFingerprints.has(fingerprint)) return;
    this.alertedFingerprints.add(fingerprint);
    this.emitEvent({
      kind: "input_requested",
      request: {
        requestId: `${code}:${fingerprint}`,
        kind: code === "ask_user_question" ? "question" : "approval",
        title: code,
        description: message,
        options: [],
      },
    });
    this.emitEvent({
      kind: "runtime_diagnostic",
      severity: "warn",
      source: "claude-ssh-tui",
      message,
    });
  }

  private maybeReportStallScreenStatus(screen: string): void {
    if (!this.parser.hasActiveTurn || this.lastJsonlActivityMs <= 0) return;
    const currentMs = this.now();
    const snippet = extractTuiStatusSnippet(screen);
    if (snippet && snippet !== this.lastObservedScreenSnippet) {
      this.lastObservedScreenSnippet = snippet;
      if (currentMs - this.lastScreenProgressEmitMs >= SCREEN_PROGRESS_HEARTBEAT_MS) {
        this.lastScreenProgressEmitMs = currentMs;
        this.emitEvent({
          kind: "internal_progress",
          source: "claude_ssh_tui",
          itemType: "tui_activity",
        });
      }
    }
    const intervalMs = this.config.stallStatusIntervalMs ?? DEFAULT_STALL_STATUS_INTERVAL_MS;
    if (intervalMs <= 0) return;
    const elapsedMs = currentMs - this.lastJsonlActivityMs;
    if (elapsedMs < intervalMs) return;

    const normalizedKey = normalizeStallSnippetForDiff(snippet);
    if (this.lastStallStatusReportMs > 0) {
      if (normalizedKey === this.lastStallStatusSnippet) {
        return;
      }
      if (currentMs - this.lastStallStatusReportMs < intervalMs) {
        return;
      }
    }

    this.lastStallStatusReportMs = currentMs;
    this.lastStallStatusSnippet = normalizedKey;
    const elapsedSec = Math.floor(elapsedMs / 1000);
    const attachHint = buildTmuxAttachHint(this.config, this.sessionName);
    this.emitEvent({
      kind: "runtime_diagnostic",
      severity: "warning",
      source: "claude-ssh-tui:stall-status",
      message: `No JSONL update for ${elapsedSec}s (${attachHint})\n${snippet || "(empty screen)"}`,
    });
  }

  private emitEvent(event: AdapterEvent): void {
    this.emitter.emit("runtime_event", event);
  }
}
