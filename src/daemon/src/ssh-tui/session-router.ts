import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AgentEvent,
  AgentMessage,
  AgentSession,
  BuiltinBackendSpecs,
  DeliveryReceipt,
} from "@alook/agent-driver";
import {
  createSshFileBridge,
  type DeliveryBatchPreparationContext,
  type SshFileBridge,
} from "@alook/agent-driver/host";
import type { Logger } from "../logger.js";
import {
  resolveBindingForChannel,
  resolveScopeKey,
  type SshTuiBotBinding,
  type SshTuiSessionScope,
} from "./config-store.js";
import {
  sanitizeIncomingWakeDetailed,
  type PiiTextFilter,
  type SanitizedRelayBatch,
} from "./message-sanitizer.js";
import { SshTuiBotRelay } from "./bot-relay.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_MODEL_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const DEFAULT_MAX_CONCURRENT_SESSIONS = 6;
export const SSH_TUI_TURN_SILENCE_MS = 8 * 60 * 60 * 1_000;
export const SSH_TUI_TURN_SILENCE_POLICY = {
  nativeIdleTimeoutMs: SSH_TUI_TURN_SILENCE_MS,
  daemonGraceMs: 60_000,
  recoveryGraceMs: 60_000,
  maxRecoveryExtensions: 1,
  normalBudgetMs: SSH_TUI_TURN_SILENCE_MS,
} as const;
export const SSH_TUI_SESSIONS_FILENAME = ".ssh-tui-sessions.json";

export interface PersistedScopeSession {
  readonly sessionId: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly updatedAt: string;
}

interface PersistedScopeFile {
  readonly version: 1;
  readonly scopes: Record<string, PersistedScopeSession>;
}

export class SshTuiScopeSessionStore {
  private readonly filePath: string;
  private scopes: Record<string, PersistedScopeSession> = {};

  constructor(workingDirectory: string) {
    this.filePath = join(workingDirectory, SSH_TUI_SESSIONS_FILENAME);
    this.load();
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedScopeFile>;
      if (!parsed || typeof parsed !== "object" || !parsed.scopes || typeof parsed.scopes !== "object") return;
      const next: Record<string, PersistedScopeSession> = {};
      for (const [key, entry] of Object.entries(parsed.scopes)) {
        if (entry && typeof entry.sessionId === "string" && UUID_RE.test(entry.sessionId)) {
          const model = typeof entry.model === "string" && SAFE_MODEL_RE.test(entry.model) ? entry.model : undefined;
          const reasoningEffort = typeof entry.reasoningEffort === "string" && VALID_EFFORTS.has(entry.reasoningEffort.toLowerCase())
            ? entry.reasoningEffort.toLowerCase()
            : undefined;
          next[key] = {
            sessionId: entry.sessionId,
            ...(model ? { model } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString(),
          };
        }
      }
      this.scopes = next;
    } catch {
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      const payload: PersistedScopeFile = { version: 1, scopes: this.scopes };
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
      }
      renameSync(tmp, this.filePath);
    } catch {
    }
  }

  get(scopeKey: string): string | undefined {
    this.load();
    return this.scopes[scopeKey]?.sessionId;
  }

  getEntry(scopeKey: string): PersistedScopeSession | undefined {
    this.load();
    return this.scopes[scopeKey];
  }

  getOrCreate(scopeKey: string): string {
    this.load();
    const existing = this.scopes[scopeKey]?.sessionId;
    if (existing && UUID_RE.test(existing)) return existing;
    const created = randomUUID();
    this.scopes[scopeKey] = { sessionId: created, updatedAt: new Date().toISOString() };
    this.save();
    return created;
  }

  set(scopeKey: string, sessionId: string): void {
    if (!UUID_RE.test(sessionId)) return;
    this.load();
    const prev = this.scopes[scopeKey];
    if (prev?.sessionId === sessionId) return;
    this.scopes[scopeKey] = {
      ...(prev ?? {}),
      sessionId,
      updatedAt: new Date().toISOString(),
    };
    this.save();
  }
}

export interface OpenScopedChildParams {
  readonly scopeKey: string;
  readonly channel: string;
  readonly binding: SshTuiBotBinding;
  readonly sessionId: string;
}

export interface CreateSshTuiMultiSessionOptions {
  readonly agentId: string;
  readonly workingDirectory: string;
  readonly baseBinding: SshTuiBotBinding;
  readonly serverUrl: string;
  readonly runnerKey: string;
  readonly mentionTokens?: readonly string[];
  readonly piiFilter?: PiiTextFilter;
  readonly standbySessionId?: string;
  readonly prepareDeliveryBatch?: (
    messages: readonly AgentMessage[],
    context?: DeliveryBatchPreparationContext,
  ) => Promise<readonly AgentMessage[]>;
  readonly fetchImpl?: typeof fetch;
  readonly log?: Logger;
  readonly createFileBridge?: (binding: SshTuiBotBinding) => SshFileBridge;
  readonly openChildSession: (params: OpenScopedChildParams) => Promise<AgentSession<Record<string, unknown>, string>>;
}

interface QueuedScopeWork {
  readonly batch: SanitizedRelayBatch;
  readonly baseMessage: AgentMessage;
  readonly channel: string;
  readonly binding: SshTuiBotBinding;
}

interface ChildSlot {
  readonly scopeKey: string;
  readonly session: AgentSession<Record<string, unknown>, string>;
  readonly relay: SshTuiBotRelay;
  readonly queue: QueuedScopeWork[];
  started: boolean;
  busy: boolean;
  lastUsedAt: number;
}

export function createSshTuiMultiSession(
  options: CreateSshTuiMultiSessionOptions,
): AgentSession<BuiltinBackendSpecs, "claude-ssh-tui"> {
  const sessionScope: SshTuiSessionScope = options.baseBinding.sessionScope ?? "channel";
  const maxConcurrent = Math.max(1, options.baseBinding.maxConcurrentSessions ?? DEFAULT_MAX_CONCURRENT_SESSIONS);
  const store = new SshTuiScopeSessionStore(options.workingDirectory);
  const outerInstanceId = `ssh-tui-multi:${randomUUID()}`;

  const ackRelay = new SshTuiBotRelay({
    serverUrl: options.serverUrl,
    runnerKey: options.runnerKey,
    agentId: options.agentId,
    fetchImpl: options.fetchImpl,
    piiFilter: options.piiFilter,
    requireMention: options.baseBinding.requireMention,
    mentionTokens: options.mentionTokens,
    standbySessionId: options.standbySessionId,
    log: options.log,
  });

  const children = new Map<string, ChildSlot>();
  const opening = new Map<string, Promise<ChildSlot>>();
  const activeTurns = new Set<string>();
  const outerQueue: AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">[] = [];
  let notifyOuter: (() => void) | null = null;
  let closedFlag = false;
  let announcedSessionStarted = false;
  let outerTurnActive = false;
  let outerTurnId = "";
  let outerCommandIds: string[] = [];
  let seq = 1;
  let resolveClosed!: (value: never) => void;
  const closedPromise = new Promise<never>((resolve) => {
    resolveClosed = resolve;
  });

  const pushOuter = (event: AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">) => {
    outerQueue.push(event);
    notifyOuter?.();
    notifyOuter = null;
  };

  const ensureSessionStarted = (sessionId: string) => {
    if (announcedSessionStarted) return;
    announcedSessionStarted = true;
    pushOuter({
      sequence: seq++,
      sessionInstanceId: outerInstanceId,
      at: Date.now(),
      type: "session_started",
      backendSessionId: UUID_RE.test(sessionId) ? sessionId : ackRelay.resolveStandbySessionId(),
    });
  };

  const ensureOuterTurnStarted = (commandId: string): string => {
    if (!outerTurnActive) {
      outerTurnActive = true;
      outerTurnId = `multi-turn:${randomUUID()}`;
      outerCommandIds = [commandId];
      pushOuter({
        sequence: seq++,
        sessionInstanceId: outerInstanceId,
        at: Date.now(),
        type: "turn_started",
        turnId: outerTurnId,
        commandIds: [...outerCommandIds],
      });
    } else if (!outerCommandIds.includes(commandId)) {
      outerCommandIds.push(commandId);
    }
    return outerTurnId;
  };

  const maybeCompleteOuterTurn = () => {
    if (!outerTurnActive || activeTurns.size > 0) return;
    outerTurnActive = false;
    const finishedTurnId = outerTurnId;
    const finishedCmdIds = [...outerCommandIds];
    outerTurnId = "";
    outerCommandIds = [];
    pushOuter({
      sequence: seq++,
      sessionInstanceId: outerInstanceId,
      at: Date.now(),
      type: "turn_completed",
      turnId: finishedTurnId,
      commandIds: finishedCmdIds,
      result: { outcome: "success" } as never,
    });
  };

  const evictIdleIfNeeded = async () => {
    if (children.size < maxConcurrent) return;
    let oldestIdle: ChildSlot | undefined;
    for (const slot of children.values()) {
      if (slot.busy || slot.queue.length > 0) continue;
      if (!oldestIdle || slot.lastUsedAt < oldestIdle.lastUsedAt) {
        oldestIdle = slot;
      }
    }
    if (!oldestIdle) return;
    children.delete(oldestIdle.scopeKey);
    await oldestIdle.session.stop({ reason: "idle_evict" } as never).catch(() => {});
  };

  const pumpChild = async (slot: ChildSlot) => {
    try {
      for await (const rawEvent of slot.session.events) {
        const event = rawEvent as AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">;
        slot.relay.observeEvent(event);

        if (event.type === "session_started") {
          if (UUID_RE.test(event.backendSessionId)) {
            store.set(slot.scopeKey, event.backendSessionId);
          }
          ensureSessionStarted(event.backendSessionId);
          continue;
        }
        if (event.type === "turn_started") {
          continue;
        }
        if (event.type === "turn_completed") {
          slot.busy = false;
          slot.lastUsedAt = Date.now();
          if (slot.queue.length > 0 && !closedFlag) {
            void drainScope(slot);
          } else {
            activeTurns.delete(slot.scopeKey);
            if (activeTurns.size > 0 && outerTurnActive) {
              pushOuter({
                sequence: seq++,
                sessionInstanceId: outerInstanceId,
                at: Date.now(),
                type: "internal_progress",
                turnId: outerTurnId,
                source: "claude-ssh-tui:multi-scope",
                itemType: "child_turn_completed",
              } as AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">);
            }
            maybeCompleteOuterTurn();
          }
          continue;
        }
        const forwarded = outerTurnActive && "turnId" in event
          ? { ...event, turnId: outerTurnId }
          : event;
        pushOuter({
          ...forwarded,
          sequence: seq++,
          sessionInstanceId: outerInstanceId,
        } as AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">);
      }
    } catch (err) {
      options.log?.warn("ssh-tui child session stream error", {
        agentId: options.agentId,
        scopeKey: slot.scopeKey,
        err: String(err),
      });
    } finally {
      if (children.get(slot.scopeKey) === slot) {
        children.delete(slot.scopeKey);
      }
      slot.busy = false;
      activeTurns.delete(slot.scopeKey);
      maybeCompleteOuterTurn();
    }
  };

  const getOrOpenChild = async (work: QueuedScopeWork, scopeKey: string): Promise<ChildSlot> => {
    const existing = children.get(scopeKey);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    const inflight = opening.get(scopeKey);
    if (inflight) return inflight;

    const promise = (async () => {
      await evictIdleIfNeeded();
      const sessionId = store.getOrCreate(scopeKey);
      const saved = store.getEntry(scopeKey);
      const effectiveBinding: SshTuiBotBinding = {
        ...work.binding,
        ...(saved?.model ? { model: saved.model } : {}),
        ...(saved?.reasoningEffort ? { reasoningEffort: saved.reasoningEffort } : {}),
      };
      const childSession = await options.openChildSession({
        scopeKey,
        channel: work.channel,
        binding: effectiveBinding,
        sessionId,
      });
      const fileBridge = options.createFileBridge
        ? options.createFileBridge(effectiveBinding)
        : createSshFileBridge({
            sshTarget: effectiveBinding.sshTarget,
            remoteCwd: effectiveBinding.remoteCwd,
            sshConfigPath: effectiveBinding.sshConfigPath,
            controlDir: effectiveBinding.controlDir,
          });
      const relay = new SshTuiBotRelay({
        serverUrl: options.serverUrl,
        runnerKey: options.runnerKey,
        agentId: options.agentId,
        fetchImpl: options.fetchImpl,
        piiFilter: options.piiFilter,
        requireMention: effectiveBinding.requireMention,
        mentionTokens: options.mentionTokens,
        fileBridge,
        standbySessionId: sessionId,
        log: options.log,
      });
      const slot: ChildSlot = {
        scopeKey,
        session: childSession,
        relay,
        queue: [],
        started: false,
        busy: false,
        lastUsedAt: Date.now(),
      };
      children.set(scopeKey, slot);
      void pumpChild(slot);
      return slot;
    })();

    opening.set(scopeKey, promise);
    try {
      return await promise;
    } finally {
      opening.delete(scopeKey);
    }
  };

  const drainScope = async (slot: ChildSlot): Promise<void> => {
    if (slot.busy || closedFlag) return;
    const next = slot.queue.shift();
    if (!next) return;
    slot.busy = true;
    slot.lastUsedAt = Date.now();
    activeTurns.add(slot.scopeKey);
    ensureOuterTurnStarted(next.baseMessage.id);
    try {
      const promptWithAttachments = await slot.relay.materializeInboundAttachments(
        next.batch.sanitizedPrompt,
        next.batch.attachments,
      );
      slot.relay.setActiveTarget(next.batch.relayTarget);
      const msg: AgentMessage = {
        ...next.baseMessage,
        text: promptWithAttachments,
      };
      if (!slot.started) {
        slot.started = true;
        await slot.session.start(msg);
      } else {
        await slot.session.send(msg);
      }
    } catch (err) {
      slot.busy = false;
      activeTurns.delete(slot.scopeKey);
      options.log?.warn("ssh-tui scoped dispatch failed", {
        agentId: options.agentId,
        scopeKey: slot.scopeKey,
        err: String(err),
      });
      maybeCompleteOuterTurn();
    }
  };

  const handleDispatch = async (message: AgentMessage): Promise<DeliveryReceipt> => {
    let baseMessage = message;
    let rawText = message.text;
    if (options.prepareDeliveryBatch) {
      const preparedBatch = await options.prepareDeliveryBatch([message], { delivery: "prompt" });
      if (preparedBatch.length === 0) {
        const turnId = `skipped:${randomUUID()}`;
        ensureSessionStarted(ackRelay.resolveStandbySessionId());
        if (!outerTurnActive) {
          const nowMs = Date.now();
          pushOuter({
            sequence: seq++,
            sessionInstanceId: outerInstanceId,
            at: nowMs,
            type: "turn_started",
            turnId,
            commandIds: [message.id],
          });
          pushOuter({
            sequence: seq++,
            sessionInstanceId: outerInstanceId,
            at: nowMs,
            type: "turn_completed",
            turnId,
            commandIds: [message.id],
            result: { outcome: "success", stopReason: "empty_batch_skip" } as never,
          });
        }
        return { status: "accepted", delivery: "prompt", commandId: message.id, turnId };
      }
      baseMessage = preparedBatch[0]!;
      rawText = preparedBatch.map((m) => m.text).filter((t) => t.length > 0).join("\n\n");
    }

    const detailed = await sanitizeIncomingWakeDetailed(rawText, {
      piiFilter: options.piiFilter,
      requireMention: options.baseBinding.requireMention,
      mentionTokens: options.mentionTokens,
    });

    if (detailed.batches.length === 0) {
      if (detailed.skippedAckCursors.length > 0) {
        await ackRelay.ackCursorsOnly(detailed.skippedAckCursors).catch(() => {});
      }
      const turnId = `skipped:${randomUUID()}`;
      ensureSessionStarted(ackRelay.resolveStandbySessionId());
      if (!outerTurnActive) {
        const nowMs = Date.now();
        pushOuter({
          sequence: seq++,
          sessionInstanceId: outerInstanceId,
          at: nowMs,
          type: "turn_started",
          turnId,
          commandIds: [message.id],
        });
        pushOuter({
          sequence: seq++,
          sessionInstanceId: outerInstanceId,
          at: nowMs,
          type: "turn_completed",
          turnId,
          commandIds: [message.id],
          result: { outcome: "success", stopReason: "mention_required_skip" } as never,
        });
      }
      return { status: "accepted", delivery: "prompt", commandId: message.id, turnId };
    }

    const turnId = ensureOuterTurnStarted(baseMessage.id);
    for (const batch of detailed.batches) {
      const channel = batch.relayTarget?.channel ?? "default";
      const scopeKey = resolveScopeKey(channel, sessionScope);
      const routeBinding = resolveBindingForChannel(options.baseBinding, channel);
      const work: QueuedScopeWork = {
        batch,
        baseMessage,
        channel,
        binding: routeBinding,
      };
      const slot = await getOrOpenChild(work, scopeKey);
      slot.queue.push(work);
      if (!slot.busy) {
        await drainScope(slot);
      }
    }

    return {
      status: "accepted",
      delivery: "prompt",
      commandId: baseMessage.id,
      turnId,
    };
  };

  const outerEvents = async function* (): AsyncGenerator<AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">, void, void> {
    while (true) {
      while (outerQueue.length > 0) {
        yield outerQueue.shift()!;
      }
      if (closedFlag) return;
      await new Promise<void>((resolve) => {
        notifyOuter = resolve;
      });
    }
  };

  const eventStream = Object.assign(outerEvents(), {
    maxBufferedBytes: 4_194_304,
  }) as AgentSession<BuiltinBackendSpecs, "claude-ssh-tui">["events"];

  return {
    get backend() { return "claude-ssh-tui" as const; },
    get capabilities() {
      return {
        modelSelection: "launchable",
        providerConfiguration: false,
        reasoningEffort: true,
        fastMode: false,
        disallowedTools: false,
        commandOverride: true,
        resume: "by_id",
        sessionLifetime: "persistent",
        midTurnDelivery: "next_turn_queue",
        interrupt: true,
      } as never;
    },
    get sessionInstanceId() { return outerInstanceId; },
    get events() { return eventStream; },
    get closed() { return closedPromise; },
    start(message: AgentMessage): Promise<DeliveryReceipt> {
      return handleDispatch(message);
    },
    send(message: AgentMessage): Promise<DeliveryReceipt> {
      return handleDispatch(message);
    },
    async interrupt(input) {
      await Promise.all([...children.values()].map((slot) => slot.session.interrupt(input).catch(() => ({ status: "noop" }))));
      return { status: "accepted" } as never;
    },
    async stop(input) {
      closedFlag = true;
      await Promise.all([...children.values()].map((slot) => slot.session.stop(input).catch(() => {})));
      children.clear();
      activeTurns.clear();
      notifyOuter?.();
      notifyOuter = null;
      resolveClosed({ reason: "requested", code: 0, signal: null } as never);
      return { status: "stopping" } as never;
    },
    snapshot() {
      return {
        backend: "claude-ssh-tui",
        sessionInstanceId: outerInstanceId,
        activeScopes: [...children.keys()],
        diagnostics: {
          turnSilence: SSH_TUI_TURN_SILENCE_POLICY,
        },
      } as never;
    },
    invokeExtension: async () => ({ ok: false, error: { code: "unsupported", message: "unsupported" } }) as never,
  };
}
