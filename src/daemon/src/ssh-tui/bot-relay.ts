import { randomUUID } from "node:crypto";
import type { AgentEvent, AgentMessage, AgentSession, BuiltinBackendSpecs, DeliveryReceipt } from "@alook/agent-driver";
import type { DeliveryBatchPreparationContext } from "@alook/agent-driver/host";
import { stripTrailingSlashes } from "../credentials/credential-broker.js";
import type { Logger } from "../logger.js";
import type { Cursor } from "../server/contract.js";
import {
  sanitizeIncomingWakeDetailed,
  type InboundAttachmentRef,
  type PiiTextFilter,
  type RelayTarget,
} from "./message-sanitizer.js";
import {
  extractOutboundFileMarkers,
  MAX_SSH_ATTACHMENT_BYTES,
  MAX_SSH_ATTACHMENTS_PER_TURN,
  sanitizeAttachmentFilename,
  type SshFileBridge,
} from "@alook/agent-driver/host";

const MAX_INLINE_REPLY_BYTES = 1024;
const SUMMARY_SLICE_BYTES = 600;
const SSH_TUI_TURN_SILENCE_MS = 8 * 60 * 60 * 1_000;
const SSH_TUI_TURN_SILENCE_POLICY = {
  nativeIdleTimeoutMs: SSH_TUI_TURN_SILENCE_MS,
  daemonGraceMs: 60_000,
  recoveryGraceMs: 60_000,
  maxRecoveryExtensions: 1,
  normalBudgetMs: SSH_TUI_TURN_SILENCE_MS,
} as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SshTuiRelaySenderDeps {
  readonly serverUrl: string;
  readonly runnerKey: string;
  readonly agentId: string;
  readonly fetchImpl?: typeof fetch;
  readonly piiFilter?: PiiTextFilter;
  readonly requireMention?: boolean;
  readonly mentionTokens?: readonly string[];
  readonly fileBridge?: SshFileBridge;
  readonly standbySessionId?: string;
  readonly prepareDeliveryBatch?: (
    messages: readonly AgentMessage[],
    context?: DeliveryBatchPreparationContext,
  ) => Promise<readonly AgentMessage[]>;
  readonly log?: Logger;
}

export type PreparedRelayDispatch =
  | { readonly kind: "deliver"; readonly message: AgentMessage }
  | { readonly kind: "skip"; readonly skippedAckCursors: readonly Cursor[] };

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return `${buf.subarray(0, end).toString("utf8").trimEnd()}…`;
}

export class SshTuiBotRelay {
  private readonly fetchImpl: typeof fetch;
  private readonly serverBase: string;
  private activeTarget: RelayTarget | null = null;
  private lastKnownTarget: RelayTarget | null = null;
  private bufferedText: string[] = [];
  private readonly pendingQueue: Array<{
    sanitizedPrompt: string;
    attachments: readonly InboundAttachmentRef[];
    relayTarget: RelayTarget;
  }> = [];
  private drainingNext = false;

  constructor(private readonly deps: SshTuiRelaySenderDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.serverBase = stripTrailingSlashes(deps.serverUrl);
  }

  async prepareMessageDetailed(message: AgentMessage): Promise<PreparedRelayDispatch> {
    let baseMessage = message;
    let rawText = message.text;
    if (this.deps.prepareDeliveryBatch) {
      const preparedBatch = await this.deps.prepareDeliveryBatch([message], { delivery: "prompt" });
      if (preparedBatch.length === 0) {
        return { kind: "skip", skippedAckCursors: [] };
      }
      baseMessage = preparedBatch[0]!;
      rawText = preparedBatch.map((m) => m.text).filter((t) => t.length > 0).join("\n\n");
    }
    const detailed = await sanitizeIncomingWakeDetailed(rawText, {
      piiFilter: this.deps.piiFilter,
      requireMention: this.deps.requireMention,
      mentionTokens: this.deps.mentionTokens,
    });
    if (detailed.batches.length === 0) {
      return { kind: "skip", skippedAckCursors: detailed.skippedAckCursors };
    }
    const first = detailed.batches[0]!;
    if (first.relayTarget) {
      this.activeTarget = first.relayTarget;
      this.lastKnownTarget = first.relayTarget;
    }
    for (let i = 1; i < detailed.batches.length; i += 1) {
      const next = detailed.batches[i]!;
      if (next.relayTarget) {
        this.pendingQueue.push({
          sanitizedPrompt: next.sanitizedPrompt,
          attachments: next.attachments,
          relayTarget: next.relayTarget,
        });
      }
    }
    const promptWithAttachments = await this.materializeInboundAttachments(first.sanitizedPrompt, first.attachments);
    return {
      kind: "deliver",
      message: {
        ...baseMessage,
        text: promptWithAttachments,
      },
    };
  }

  async materializeInboundAttachments(
    sanitizedPrompt: string,
    attachments: readonly InboundAttachmentRef[],
  ): Promise<string> {
    if (attachments.length === 0 || !this.deps.fileBridge) return sanitizedPrompt;
    const notes: string[] = [];
    const limited = attachments.slice(0, MAX_SSH_ATTACHMENTS_PER_TURN);
    for (const att of limited) {
      const safeDisplayName = sanitizeAttachmentFilename(att.filename, att.id);
      if (att.size !== null && att.size > MAX_SSH_ATTACHMENT_BYTES) {
        notes.push(`[attachment skipped: ${safeDisplayName} exceeds 16 MiB]`);
        continue;
      }
      try {
        const downloaded = await this.downloadAttachment(att.id);
        if (downloaded.data.byteLength > MAX_SSH_ATTACHMENT_BYTES) {
          notes.push(`[attachment skipped: ${safeDisplayName} exceeds 16 MiB]`);
          continue;
        }
        const remotePath = await this.deps.fileBridge.pushToInbox(
          downloaded.filename || att.filename,
          downloaded.data,
          att.id,
        );
        notes.push(`[attachment: ${remotePath}]`);
      } catch (err) {
        this.deps.log?.warn("ssh-tui inbound attachment transfer failed", {
          agentId: this.deps.agentId,
          attachmentId: att.id,
          err: String(err),
        });
        notes.push(`[attachment unavailable: ${safeDisplayName}]`);
      }
    }
    if (attachments.length > MAX_SSH_ATTACHMENTS_PER_TURN) {
      notes.push(`[${attachments.length - MAX_SSH_ATTACHMENTS_PER_TURN} additional attachment(s) omitted]`);
    }
    return notes.length > 0 ? `${notes.join("\n")}\n\n${sanitizedPrompt}` : sanitizedPrompt;
  }

  async prepareMessage(message: AgentMessage): Promise<AgentMessage> {
    const prepared = await this.prepareMessageDetailed(message);
    return prepared.kind === "deliver" ? prepared.message : { ...message, text: "" };
  }

  async ackCursorsOnly(cursors: readonly Cursor[]): Promise<void> {
    if (cursors.length === 0) return;
    await this.ackOnly({ channel: cursors[0]!.channel, ackCursors: cursors });
  }

  observeEvent(event: AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">): void {
    if (event.type === "assistant_message_completed" && event.text.trim().length > 0) {
      this.bufferedText.push(event.text);
      return;
    }
    if (event.type === "input_requested") {
      const target = this.activeTarget ?? this.lastKnownTarget;
      const desc = event.request.description || event.request.title;
      if (target && desc) {
        const alertTarget: RelayTarget = {
          channel: target.channel,
          ...(target.replyToSeq !== undefined ? { replyToSeq: target.replyToSeq } : {}),
          ackCursors: [],
        };
        void this.sendText(alertTarget, `[SSH TUI] ${desc}`, false).catch((err) => {
          this.deps.log?.warn("ssh-tui blocked alert send failed", { agentId: this.deps.agentId, err: String(err) });
        });
      }
      return;
    }
    if (event.type === "diagnostic" && event.source === "claude-ssh-tui:stall-status") {
      this.deps.log?.warn("ssh-tui stall screen status", {
        agentId: this.deps.agentId,
        message: event.message,
      });
      const target = this.activeTarget;
      if (target && event.message.trim().length > 0) {
        const statusTarget: RelayTarget = {
          channel: target.channel,
          ...(target.replyToSeq !== undefined ? { replyToSeq: target.replyToSeq } : {}),
          ackCursors: [],
        };
        void this.sendText(statusTarget, `[SSH TUI 状态] ${event.message}`, false).catch((err) => {
          this.deps.log?.warn("ssh-tui stall status send failed", { agentId: this.deps.agentId, err: String(err) });
        });
      }
      return;
    }
    if (event.type === "turn_completed") {
      const reply = this.bufferedText.join("\n\n").trim();
      this.bufferedText = [];
      const target = this.activeTarget;
      this.activeTarget = null;
      if (event.result.outcome === "success" && reply.length > 0 && target) {
        void this.sendText(target, reply, true).catch((err) => {
          this.deps.log?.warn("ssh-tui relay send failed", { agentId: this.deps.agentId, err: String(err) });
        });
      } else if (event.result.outcome === "success" && reply.length === 0 && target && target.ackCursors.length > 0) {
        void this.ackOnly(target).catch((err) => {
          this.deps.log?.warn("ssh-tui ack failed", { agentId: this.deps.agentId, err: String(err) });
        });
      }
    }
  }

  resolveStandbySessionId(): string {
    const candidate = this.deps.standbySessionId?.trim();
    return candidate && UUID_RE.test(candidate) ? candidate : randomUUID();
  }

  takeNextPendingBatch(): {
    sanitizedPrompt: string;
    attachments: readonly InboundAttachmentRef[];
    relayTarget: RelayTarget;
  } | undefined {
    if (this.drainingNext || this.pendingQueue.length === 0) return undefined;
    const next = this.pendingQueue.shift()!;
    this.activeTarget = next.relayTarget;
    this.lastKnownTarget = next.relayTarget;
    return next;
  }

  setDraining(active: boolean): void {
    this.drainingNext = active;
  }

  setActiveTarget(target: RelayTarget | null): void {
    this.activeTarget = target;
    if (target) this.lastKnownTarget = target;
  }

  async sendText(target: RelayTarget, text: string, allowAttachment: boolean): Promise<void> {
    let workingText = text;
    const attachmentIds: string[] = [];
    const uploadedFilenames: string[] = [];

    if (allowAttachment && this.deps.fileBridge) {
      const extracted = extractOutboundFileMarkers(text);
      workingText = extracted.cleanedText;
      for (const remotePath of extracted.paths) {
        try {
          const pulled = await this.deps.fileBridge.pullFromWorkspace(remotePath);
          let payloadBytes = pulled.data;
          if (pulled.isText && this.deps.piiFilter) {
            const filtered = await this.deps.piiFilter(pulled.data.toString("utf8"));
            payloadBytes = Buffer.from(filtered, "utf8");
          }
          const uploadedId = await this.uploadAttachmentBuffer(
            target.channel,
            pulled.filename,
            pulled.contentType,
            payloadBytes,
          );
          if (uploadedId) {
            attachmentIds.push(uploadedId);
            uploadedFilenames.push(pulled.filename);
          }
        } catch (err) {
          this.deps.log?.warn("ssh-tui outbound attachment transfer failed", {
            agentId: this.deps.agentId,
            remotePath,
            err: String(err),
          });
        }
      }
    }

    const byteLen = Buffer.byteLength(workingText, "utf8");
    let bodyText = workingText;

    if (allowAttachment && byteLen > MAX_INLINE_REPLY_BYTES) {
      const uploadedId = await this.uploadAttachmentBuffer(
        target.channel,
        "reply.md",
        "text/markdown; charset=utf-8",
        Buffer.from(workingText, "utf8"),
      );
      if (uploadedId) {
        attachmentIds.push(uploadedId);
        bodyText = truncateUtf8(workingText, SUMMARY_SLICE_BYTES);
      } else {
        bodyText = truncateUtf8(workingText, MAX_INLINE_REPLY_BYTES - 16);
      }
    }

    if (bodyText.length === 0 && uploadedFilenames.length > 0) {
      bodyText = uploadedFilenames.join(", ");
    }

    const payload: Record<string, unknown> = {
      channel: target.channel,
      content: { text: bodyText },
      nonce: `ssh-tui-${randomUUID()}`,
      ...(target.replyToSeq !== undefined ? { replyToSeq: target.replyToSeq } : {}),
      ...(target.ackCursors.length > 0 ? { ackCursors: target.ackCursors } : {}),
      ...(attachmentIds.length > 0 ? { attachments: attachmentIds } : {}),
    };

    const res = await this.fetchImpl(`${this.serverBase}/api/community/channels/resolve/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.deps.runnerKey}`,
        "content-type": "application/json",
        "x-agent-id": this.deps.agentId,
        "x-client": "daemon",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`relay send failed (${res.status})`);
    }
  }

  private async ackOnly(target: RelayTarget): Promise<void> {
    const res = await this.fetchImpl(`${this.serverBase}/api/community/users/me/inbox/ack`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.deps.runnerKey}`,
        "content-type": "application/json",
        "x-agent-id": this.deps.agentId,
        "x-client": "daemon",
      },
      body: JSON.stringify({ cursors: target.ackCursors }),
    });
    if (!res.ok) {
      throw new Error(`relay ack failed (${res.status})`);
    }
  }

  private async downloadAttachment(attachmentId: string): Promise<{ readonly filename: string; readonly data: Buffer }> {
    const res = await this.fetchImpl(
      `${this.serverBase}/api/community/channels/resolve/attachments/${encodeURIComponent(attachmentId)}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${this.deps.runnerKey}`,
          "x-agent-id": this.deps.agentId,
          "x-client": "daemon",
        },
      },
    );
    if (!res.ok) {
      throw new Error(`attachment download failed (${res.status})`);
    }
    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_SSH_ATTACHMENT_BYTES) {
        throw new Error(`attachment exceeds ${MAX_SSH_ATTACHMENT_BYTES} bytes`);
      }
    }
    const encodedFilename = res.headers.get("x-alook-filename");
    let filename = "";
    if (encodedFilename) {
      try {
        filename = decodeURIComponent(encodedFilename);
      } catch {
        filename = encodedFilename;
      }
    }
    const data = Buffer.from(await res.arrayBuffer());
    return { filename, data };
  }

  private async uploadAttachmentBuffer(
    channel: string,
    filename: string,
    contentType: string,
    data: Buffer,
  ): Promise<string | null> {
    try {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)], { type: contentType }), filename);
      const res = await this.fetchImpl(
        `${this.serverBase}/api/community/channels/resolve/attachments?target=${encodeURIComponent(channel)}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.deps.runnerKey}`,
            "x-agent-id": this.deps.agentId,
            "x-client": "daemon",
          },
          body: form,
        },
      );
      if (!res.ok) return null;
      const json = (await res.json()) as { id?: string; attachment?: { id?: string } };
      return json.attachment?.id ?? json.id ?? null;
    } catch {
      return null;
    }
  }
}

export function wrapSessionWithSshTuiRelay(
  session: AgentSession<Record<string, unknown>, string>,
  relay: SshTuiBotRelay,
): AgentSession<BuiltinBackendSpecs, "claude-ssh-tui"> {
  const syntheticQueue: AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">[] = [];
  let notifySynthetic: (() => void) | null = null;
  let sourceDone = false;

  const pushSynthetic = (event: AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">) => {
    syntheticQueue.push(event);
    notifySynthetic?.();
    notifySynthetic = null;
  };

  const pumpSource = async () => {
    try {
      for await (const rawEvent of session.events) {
        const event = rawEvent as AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">;
        relay.observeEvent(event);
        pushSynthetic(event);
        if (event.type === "turn_completed") {
          const next = relay.takeNextPendingBatch();
          if (next) {
            relay.setDraining(true);
            try {
              const promptWithAttachments = await relay.materializeInboundAttachments(
                next.sanitizedPrompt,
                next.attachments,
              );
              await session.send({
                id: `relay:${randomUUID()}`,
                kind: "user",
                text: promptWithAttachments,
              });
            } finally {
              relay.setDraining(false);
            }
          }
        }
      }
    } finally {
      sourceDone = true;
      notifySynthetic?.();
      notifySynthetic = null;
    }
  };
  let pumpStarted = false;
  const ensurePumpStarted = () => {
    if (pumpStarted) return;
    pumpStarted = true;
    void pumpSource();
  };

  const relayEvents = async function* (): AsyncGenerator<AgentEvent<BuiltinBackendSpecs, "claude-ssh-tui">, void, void> {
    ensurePumpStarted();
    while (true) {
      while (syntheticQueue.length > 0) {
        yield syntheticQueue.shift()!;
      }
      if (sourceDone) return;
      await new Promise<void>((resolve) => {
        notifySynthetic = resolve;
      });
    }
  };

  let syntheticSequence = 1;
  let underlyingStarted = false;
  let announcedSessionStarted = false;

  const handleDispatch = async (
    _kind: "start" | "send",
    message: AgentMessage,
  ): Promise<DeliveryReceipt> => {
    const prepared = await relay.prepareMessageDetailed(message);
    if (prepared.kind === "skip") {
      if (prepared.skippedAckCursors.length > 0) {
        await relay.ackCursorsOnly(prepared.skippedAckCursors).catch(() => {});
      }
      const turnId = `skipped:${randomUUID()}`;
      const nowMs = Date.now();
      if (!announcedSessionStarted) {
        announcedSessionStarted = true;
        pushSynthetic({
          sequence: syntheticSequence++,
          sessionInstanceId: session.sessionInstanceId,
          at: nowMs,
          type: "session_started",
          backendSessionId: relay.resolveStandbySessionId(),
        });
      }
      pushSynthetic({
        sequence: syntheticSequence++,
        sessionInstanceId: session.sessionInstanceId,
        at: nowMs,
        type: "turn_started",
        turnId,
        commandIds: [message.id],
      });
      pushSynthetic({
        sequence: syntheticSequence++,
        sessionInstanceId: session.sessionInstanceId,
        at: nowMs,
        type: "turn_completed",
        turnId,
        commandIds: [message.id],
        result: { outcome: "success", stopReason: "mention_required_skip" } as never,
      });
      return {
        status: "accepted",
        delivery: "prompt",
        commandId: message.id,
        turnId,
      };
    }
    if (!underlyingStarted) {
      underlyingStarted = true;
      return session.start(prepared.message);
    }
    return session.send(prepared.message);
  };

  const eventStream = Object.assign(relayEvents(), {
    maxBufferedBytes: session.events.maxBufferedBytes,
  }) as AgentSession<BuiltinBackendSpecs, "claude-ssh-tui">["events"];

  return {
    get backend() { return "claude-ssh-tui" as const; },
    get capabilities() { return session.capabilities as never; },
    get sessionInstanceId() { return session.sessionInstanceId; },
    get events() { return eventStream; },
    get closed() { return session.closed; },
    start(message: AgentMessage): Promise<DeliveryReceipt> {
      return handleDispatch("start", message);
    },
    send(message: AgentMessage): Promise<DeliveryReceipt> {
      return handleDispatch("send", message);
    },
    interrupt: (input) => session.interrupt(input),
    ...(session.respondToInput ? { respondToInput: (input: Parameters<NonNullable<typeof session.respondToInput>>[0]) => session.respondToInput!(input) } : {}),
    ...(session.updateSettings ? { updateSettings: (input: Parameters<NonNullable<typeof session.updateSettings>>[0]) => session.updateSettings!(input) } : {}),
    stop: (input) => session.stop(input),
    snapshot: () => {
      const base = session.snapshot() as unknown as Record<string, unknown>;
      const diagnostics = base.diagnostics && typeof base.diagnostics === "object"
        ? base.diagnostics as Record<string, unknown>
        : {};
      return {
        ...base,
        diagnostics: {
          ...diagnostics,
          turnSilence: SSH_TUI_TURN_SILENCE_POLICY,
        },
      } as never;
    },
    invokeExtension: (name, input) => session.invokeExtension(name as never, input as never) as never,
  };
}
