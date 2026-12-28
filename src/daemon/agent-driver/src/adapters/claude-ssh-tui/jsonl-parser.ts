import type { InputReference } from "../../contract.js";
import type { AdapterEvent } from "../../internal/adapter.js";
import { tryParseJsonLine } from "../../internal/utils.js";

interface PendingToolCall {
  readonly callId: string;
  readonly name: string;
  readonly inputText: string;
  readonly openedAtMs: number;
}

interface PendingUserMatch {
  readonly needle: string;
  readonly inputs: readonly InputReference[];
}

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function extractUserText(record: Record<string, unknown>): string | null {
  const message = record.message;
  if (!message || typeof message !== "object") return null;
  const content = (message as Record<string, unknown>).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") parts.push(block);
    else if (block && typeof block === "object" && (block as Record<string, unknown>).type === "text") {
      const text = (block as Record<string, unknown>).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function normalizeMatchText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 80);
}

export class ClaudeJsonlTurnParser {
  private readonly openTools = new Map<string, PendingToolCall>();
  private readonly emittedAssistantBlocks = new Map<string, string>();
  private activeTurnOwner: string | undefined;
  private pendingUser: PendingUserMatch | null = null;
  private turnEnded = false;
  private lastModel: string | undefined;
  private sessionId: string | null = null;
  private inputTokens = 0;
  private outputTokens = 0;
  private cacheReadTokens = 0;
  private cacheWriteTokens = 0;
  private lastAssistantStopReason: string | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  get hasActiveTurn(): boolean {
    return Boolean(this.activeTurnOwner && !this.turnEnded);
  }

  get hasPendingUserConfirmation(): boolean {
    return this.pendingUser !== null;
  }

  get openToolCount(): number {
    return this.openTools.size;
  }

  oldestOpenTool(): PendingToolCall | undefined {
    let oldest: PendingToolCall | undefined;
    for (const tool of this.openTools.values()) {
      if (!oldest || tool.openedAtMs < oldest.openedAtMs) oldest = tool;
    }
    return oldest;
  }

  beginTurn(turnOwner: string, promptText: string, inputs?: readonly InputReference[]): void {
    this.activeTurnOwner = turnOwner;
    this.turnEnded = false;
    this.openTools.clear();
    this.emittedAssistantBlocks.clear();
    this.lastAssistantStopReason = null;
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.cacheReadTokens = 0;
    this.cacheWriteTokens = 0;
    this.pendingUser = {
      needle: normalizeMatchText(promptText),
      inputs: inputs ?? [],
    };
  }

  resetPendingTurn(): void {
    this.activeTurnOwner = undefined;
    this.pendingUser = null;
    this.turnEnded = true;
    this.openTools.clear();
  }

  normalizeLine(line: string): AdapterEvent[] {
    const record = tryParseJsonLine(line) as Record<string, unknown> | null;
    if (!record || typeof record !== "object") return [];

    if (typeof record.sessionId === "string" && record.sessionId) {
      this.sessionId = record.sessionId;
    } else if (typeof record.session_id === "string" && record.session_id) {
      this.sessionId = record.session_id;
    }

    if (record.isSidechain === true) {
      return this.normalizeSidechain(record);
    }

    const type = typeof record.type === "string" ? record.type : "";
    const out: AdapterEvent[] = [];

    if (type === "user") {
      this.handleUser(record, out);
      return out;
    }
    if (!this.activeTurnOwner || this.turnEnded) return out;

    if (type === "assistant") {
      this.handleAssistant(record, out);
      return out;
    }
    if (type === "system") {
      this.handleSystem(record, out);
      return out;
    }
    return out;
  }

  private normalizeSidechain(record: Record<string, unknown>): AdapterEvent[] {
    const out: AdapterEvent[] = [];
    const attribution = { scope: "child" as const, ...(typeof record.uuid === "string" ? { agentId: record.uuid } : {}) };
    if (record.type === "assistant") {
      const message = record.message as Record<string, unknown> | undefined;
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const block of content) {
        if (block?.type === "tool_use") {
          out.push({ kind: "tool_call", callId: block.id, name: block.name ?? "unknown_tool", input: block.input, attribution });
        }
      }
    }
    return out;
  }

  private handleUser(record: Record<string, unknown>, out: AdapterEvent[]): void {
    const message = record.message as Record<string, unknown> | undefined;
    const content = message?.content;

    if (Array.isArray(content)) {
      let emittedToolResult = false;
      for (const block of content) {
        if (block && typeof block === "object" && (block as Record<string, unknown>).type === "tool_result") {
          emittedToolResult = true;
          const b = block as Record<string, unknown>;
          const callId = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
          const pending = callId ? this.openTools.get(callId) : undefined;
          if (callId) this.openTools.delete(callId);
          out.push({
            kind: "tool_output",
            ...(callId ? { callId } : {}),
            name: pending?.name ?? "tool",
            outcome: b.is_error === true ? "failed" : "success",
            output: b.content,
          });
        }
      }
      if (emittedToolResult) return;
    }

    if (record.isMeta === true || !this.pendingUser) return;
    const userText = extractUserText(record);
    if (!userText) return;
    const normalized = normalizeMatchText(userText);
    const needle = this.pendingUser.needle;
    if (!needle || normalized === needle || normalized.includes(needle) || needle.includes(normalized)) {
      const inputs = this.pendingUser.inputs;
      this.pendingUser = null;
      if (inputs.length > 0) {
        out.push({ kind: "input_observed", inputs, evidence: "user_message" });
      } else {
        out.push({ kind: "internal_progress", source: "claude_ssh_tui", itemType: "user_echo" });
      }
    }
  }

  private handleAssistant(record: Record<string, unknown>, out: AdapterEvent[]): void {
    const message = record.message as Record<string, unknown> | undefined;
    if (!message || typeof message !== "object") return;

    if (typeof message.model === "string" && message.model && message.model !== this.lastModel) {
      this.lastModel = message.model;
      out.push({ kind: "model_observed", observation: { model: message.model, source: "response" } });
    }

    const usage = message.usage as Record<string, unknown> | undefined;
    if (usage && typeof usage === "object") {
      this.inputTokens += safeCount(usage.input_tokens);
      this.outputTokens += safeCount(usage.output_tokens);
      this.cacheReadTokens += safeCount(usage.cache_read_input_tokens);
      this.cacheWriteTokens += safeCount(usage.cache_creation_input_tokens);
    }

    const msgId = typeof message.id === "string" && message.id ? message.id : null;
    const content = Array.isArray(message.content) ? message.content : [];
    const textParts: string[] = [];
    let openedTool = false;

    for (let i = 0; i < content.length; i += 1) {
      const block = content[i] as Record<string, unknown> | undefined;
      if (!block || typeof block !== "object") continue;
      if (block.type === "thinking" && typeof block.thinking === "string") {
        const key = msgId ? `${msgId}:${i}:thinking` : null;
        if (key && this.emittedAssistantBlocks.get(key) === block.thinking) continue;
        if (key) this.emittedAssistantBlocks.set(key, block.thinking);
        out.push({ kind: "assistant_reasoning_completed", text: block.thinking });
      } else if (block.type === "text" && typeof block.text === "string") {
        const key = msgId ? `${msgId}:${i}:text` : null;
        if (key && this.emittedAssistantBlocks.get(key) === block.text) continue;
        if (key) this.emittedAssistantBlocks.set(key, block.text);
        textParts.push(block.text);
      } else if (block.type === "tool_use") {
        openedTool = true;
        const callId = typeof block.id === "string" ? block.id : "";
        const name = typeof block.name === "string" ? block.name : "unknown_tool";
        const key = msgId && callId ? `${msgId}:tool:${callId}` : null;
        if (key && this.emittedAssistantBlocks.has(key)) continue;
        if (key) this.emittedAssistantBlocks.set(key, callId);
        let inputText = "";
        try {
          inputText = JSON.stringify(block.input ?? "");
        } catch {
          inputText = String(block.input ?? "");
        }
        if (callId) {
          this.openTools.set(callId, { callId, name, inputText, openedAtMs: this.now() });
        }
        out.push({ kind: "tool_call", ...(callId ? { callId } : {}), name, input: block.input });
      }
    }

    if (textParts.length > 0) {
      out.push({ kind: "assistant_message_completed", text: textParts.join("") });
    }

    const stopReason = typeof message.stop_reason === "string" ? message.stop_reason : null;
    this.lastAssistantStopReason = stopReason;
    if (stopReason === "end_turn" && textParts.length > 0 && !openedTool && this.openTools.size === 0) {
      this.finishTurn(out, "success", "end_turn");
    }
  }

  private handleSystem(record: Record<string, unknown>, out: AdapterEvent[]): void {
    const subtype = typeof record.subtype === "string" ? record.subtype : "";
    if (subtype === "turn_duration" || subtype === "stop_hook_summary") {
      if (this.openTools.size === 0) {
        this.finishTurn(out, "success", this.lastAssistantStopReason ?? subtype);
      }
      return;
    }
    if (subtype === "compact_boundary") {
      out.push({ kind: "compaction_finished" });
      return;
    }
    if (subtype === "api_error") {
      const errorObj = record.error as Record<string, unknown> | undefined;
      const message = typeof errorObj?.message === "string"
        ? errorObj.message
        : typeof record.message === "string"
          ? record.message
          : "Claude API error";
      out.push({ kind: "error", code: "claude_ssh_tui.api_error", message });
    }
  }

  private finishTurn(out: AdapterEvent[], outcome: "success" | "failed" | "interrupted", stopReason: string): void {
    if (!this.activeTurnOwner || this.turnEnded) return;
    const owner = this.activeTurnOwner;
    this.turnEnded = true;
    this.pendingUser = null;
    const total = this.inputTokens + this.outputTokens + this.cacheReadTokens + this.cacheWriteTokens;
    if (total > 0) {
      out.push({
        kind: "telemetry",
        name: "token_usage",
        source: "claude-ssh-tui",
        ...(this.lastModel ? { model: this.lastModel } : {}),
        usage: {
          input: this.inputTokens,
          output: this.outputTokens,
          cache: this.cacheReadTokens + this.cacheWriteTokens,
          cacheRead: this.cacheReadTokens,
          cacheWrite: this.cacheWriteTokens,
        },
      });
    }
    out.push({
      kind: "turn_end",
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      turnOwner: owner,
      outcome,
      stopReason,
    });
  }
}
