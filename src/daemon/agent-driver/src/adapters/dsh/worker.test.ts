import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type { SdkWorkerEvent, SdkWorkerInit, SdkWorkerSession } from "../../internal/sdk-worker-api.js";
import { dshWorker } from "./worker.js";

type Message = { id: string; content: { text: string }[] };

function nativeDsh(options: { savedCwd?: string; missing?: boolean; without?: string } = {}) {
  const listeners = new Map<string, ((...values: any[]) => void)[]>();
  const calls: { name: string; value?: any }[] = [];
  const session = { id: "", header: { id: "" } };
  let selected: any = { provider: "p", model: "fast" };
  const agent: any = {
    session, status: "idle",
    followup: (message: Message) => { calls.push({ name: "followup", value: message }); },
    steer: (message: Message) => { calls.push({ name: "steer", value: message }); },
    cancel: (...value: unknown[]) => { calls.push({ name: "cancel", value }); },
    inbox: { remove: (id: string) => { calls.push({ name: "remove", value: id }); return true; } },
    model: { current: () => selected, select: (route: unknown) => { selected = route; calls.push({ name: "select", value: route }); } },
  };
  if (options.without) delete agent[options.without];
  const handle = { agent, dispose: async () => { calls.push({ name: "dispose" }); } };
  const services: Record<string, any> = {
    loader: { await: async () => {} },
    agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "fast" }) },
    llm: {
      resolveCallConfig: async (route: any) => {
        if (route.model === "nope") throw new Error("unknown model p/nope");
        if (route.reasoningEffort === "wild") throw new Error("unsupported effort");
      },
      listProviders: () => [{ id: "p" }, { id: "broken" }],
      listModels: async (id: string) => { if (id === "broken") throw new Error("offline"); return [{ id: "fast", name: "Fast" }, { id: "deep" }]; },
      resolveModelInfo: async (_provider: string, id: string) => id === "deep"
        ? { reasoning: { efforts: [{ id: "low" }, { id: "max", description: "Slow" }], defaultEffort: "low" } } : {},
    },
    agents: {
      create: async (value: any) => { calls.push({ name: "create", value }); session.id = session.header.id = value.sessionId; return handle; },
      resume: async (value: any) => { calls.push({ name: "resume", value }); session.id = session.header.id = value.resumeSessionId; return handle; },
    },
    sessionPersistence: {
      open: async () => {
        if (options.missing) throw Object.assign(new Error("gone"), { name: "SessionPersistenceNotFoundError" });
        return { header: { cwd: options.savedCwd }, close: async () => {} };
      },
      flush: async () => { calls.push({ name: "flush" }); },
    },
  };
  const fire = (name: string, ...values: unknown[]) => { for (const listener of listeners.get(name) ?? []) listener(...values); };
  const status = (value: string) => { agent.status = value; fire("agent/status", { agent, status: value }); };
  return {
    calls, agent, fire, status,
    ctx: { get: (name: string) => services[name], on: (name: string, listener: () => void) => { listeners.set(name, [...(listeners.get(name) ?? []), listener]); } },
    event: (type: string, data: unknown, from: unknown = session) => fire("session/event", from, { type, data }),
    read: (index: number) => {
      const message = calls.filter((call) => call.name === "followup" || call.name === "steer")[index]!.value;
      fire("session/event", session, { type: "user/message", data: message });
    },
    end: (reason: unknown) => { fire("session/event", session, { type: "turn/end", data: { reason } }); status("idle"); },
  };
}

async function open(native: ReturnType<typeof nativeDsh>, init: Partial<SdkWorkerInit> = {}) {
  const events: SdkWorkerEvent[] = [];
  const session = await dshWorker(native.ctx, { moduleUrl: "", cwd: tmpdir(), config: {}, ...init }, (event) => events.push(event)) as SdkWorkerSession;
  return { session, events, of: (kind: string) => events.filter((event) => event.kind === kind) };
}
const ref = (commandId: string) => ({ commandId, attemptId: `${commandId}-1` });

describe("dsh bridge", () => {
  it("runs one turn, adds a message to it, and reports its stream, tools and real usage", async () => {
    const native = nativeDsh();
    const { session, events, of } = await open(native);
    expect(await session.send({ text: "one", mode: "idle", terminalOwner: "owner", inputs: [ref("a")] })).toEqual({ ok: true, acceptedAs: "prompt", receipt: "owner" });
    native.status("running");
    native.read(0);
    expect(await session.send({ text: "two", mode: "busy", inputs: [ref("b")] })).toEqual({ ok: true, acceptedAs: "steer", receipt: "owner" });
    native.event("request/header", { header: { config: { provider: "p", model: "fast" } } });
    native.fire("agent/assistant-stream", { agent: native.agent, frame: { chunk: { type: "reasoning-delta", text: "think" } } });
    native.fire("agent/assistant-stream", { agent: native.agent, frame: { chunk: { type: "text-delta", text: "hi" } } });
    native.event("tool/call", { callId: "c", name: "bash", arguments: "{\"command\":\"ls\"}" });
    native.event("tool/result", { message: { toolCallId: "c", content: "ok", isError: false } });
    native.event("assistant/message", { message: { source: { model: "fast" } }, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5 } });
    native.read(1);
    native.event("assistant/message", { message: { source: { model: "fast" } }, usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 7 } });
    expect(of("turn_end")).toEqual([]);
    native.end({ kind: "completed" });
    expect(native.calls.map((call) => call.name)).toEqual(["create", "followup", "steer"]);
    expect(of("input_observed")).toEqual([
      { kind: "input_observed", inputs: [ref("a")], evidence: "user_message" },
      { kind: "input_observed", inputs: [ref("b")], evidence: "user_message" },
    ]);
    expect(events).toEqual(expect.arrayContaining([
      { kind: "assistant_reasoning_delta", text: "think" },
      { kind: "assistant_message_delta", text: "hi" },
      { kind: "tool_call", callId: "c", name: "bash", input: { command: "ls" } },
      { kind: "tool_output", callId: "c", name: "bash", outcome: "success", output: "ok" },
      { kind: "telemetry", name: "token_usage", source: "dsh", model: "fast", usage: { input: 30, output: 5, cache: 12, cacheRead: 12, cacheWrite: 0 } },
      { kind: "model_observed", observation: { model: "fast", provider: "p", source: "session" } },
    ]));
    expect(of("turn_end")).toEqual([expect.objectContaining({ turnOwner: "owner", outcome: "success" })]);
  });

  it("gives back a message the stopped turn never read", async () => {
    const native = nativeDsh();
    const { session, of } = await open(native);
    await session.send({ text: "one", mode: "idle", inputs: [ref("a")] });
    native.status("running");
    native.read(0);
    await session.send({ text: "two", mode: "busy", inputs: [ref("b")] });
    expect(await session.interrupt()).toBe(true);
    expect(native.calls.at(-1)).toEqual({ name: "cancel", value: [{ kind: "user" }, { keepInbox: false }] });
    native.end({ kind: "aborted" });
    expect(of("input_returned")).toEqual([expect.objectContaining({ inputs: [ref("b")], evidence: "explicitly_rejected", retryable: true })]);
    expect(of("turn_end")).toEqual([expect.objectContaining({ outcome: "interrupted" })]);
    expect(await session.interrupt()).toBe(false);
    expect(await session.send({ text: "again", mode: "idle" })).toMatchObject({ ok: true });
  });

  it.each([
    [{ kind: "error", error: { code: "MISSING_CREDENTIAL", message: "llm-deepseek: no API key" } }, "dsh.unauthorized", /dsh web/],
    [{ kind: "error", error: { code: "RATE_LIMIT", message: "slow down" } }, "dsh.rate_limited", /slow down/],
    [{ kind: "error", error: { code: "NEW_CODE", message: "strange" } }, "dsh.turn_failed", /strange/],
    [{ kind: "max-tokens" }, "dsh.max_tokens", /max-tokens/],
  ])("explains a failed turn: %j", async (reason, code, message) => {
    const native = nativeDsh();
    const { session, of } = await open(native);
    await session.send({ text: "one", mode: "idle" });
    native.status("running");
    native.read(0);
    native.end(reason);
    expect(of("error")).toEqual([expect.objectContaining({ code, message: expect.stringMatching(message) })]);
    expect(of("turn_end")).toEqual([expect.objectContaining({ outcome: "failed" })]);
  });

  it("reports a failure dsh could not write into its log", async () => {
    const native = nativeDsh();
    const { session, of } = await open(native);
    await session.send({ text: "one", mode: "idle" });
    native.status("running");
    native.fire("agent/error", { agent: native.agent, error: { message: "disk full" } });
    native.status("idle");
    expect(of("error")).toEqual([expect.objectContaining({ message: "disk full" })]);
  });

  it("stays awake for background work, joins the turn dsh starts by itself, and ignores its output until then", async () => {
    const native = nativeDsh();
    const { session, of } = await open(native);
    native.event("job/registered", { jobId: "j" });
    native.status("running");
    native.fire("agent/assistant-stream", { agent: native.agent, frame: { chunk: { type: "text-delta", text: "own turn" } } });
    expect(of("assistant_message_delta")).toEqual([]);
    expect(await session.send({ text: "busy", mode: "busy" })).toEqual({ ok: false, reason: "runtime_busy" });
    expect(await session.send({ text: "one", mode: "idle" })).toMatchObject({ ok: true, acceptedAs: "prompt" });
    expect(native.calls.at(-1)!.name).toBe("steer");
    native.read(0);
    native.end({ kind: "completed" });
    expect(of("turn_end")).toHaveLength(1);
    native.event("job/settled", { jobId: "j" });
    expect(of("session_activity").map((event) => (event as any).observation.status)).toEqual(["running", "idle"]);
  });

  it("counts a helper's tokens without showing its text as the bot's", async () => {
    const native = nativeDsh();
    const { session, of } = await open(native);
    await session.send({ text: "one", mode: "idle" });
    native.status("running");
    native.read(0);
    const child = { id: "child", header: { id: "child" } };
    native.event("tool/call", { callId: "x", name: "bash", arguments: "{}" }, child);
    native.event("assistant/message", { message: { source: { model: "deep" } }, usage: { inputTokens: 1, outputTokens: 1 } }, child);
    native.event("assistant/message", { message: { source: { model: "fast" } }, usage: { inputTokens: 2, outputTokens: 2 } });
    native.end({ kind: "completed" });
    expect(of("tool_call")).toEqual([]);
    expect(of("telemetry")).toEqual([expect.objectContaining({ usage: expect.objectContaining({ input: 3, output: 3 }), byModel: [
      expect.objectContaining({ model: "deep" }), expect.objectContaining({ model: "fast" }),
    ] })]);
  });

  it("uses the bot's model and effort when resuming and changes effort live", async () => {
    const native = nativeDsh({ savedCwd: tmpdir() });
    const { session } = await open(native, { sessionId: "old", config: { model: "p/deep", reasoningEffort: "max" } });
    expect(session).toMatchObject({ sessionId: "old", acquisition: { status: "resumed" } });
    expect(native.calls.at(-1)).toEqual({ name: "select", value: { provider: "p", model: "deep", reasoningEffort: "max" } });
    expect(await session.updateSettings!({ reasoningEffort: null })).toEqual({ status: "acknowledged", effective: "next_turn" });
    expect(native.calls.at(-1)).toEqual({ name: "select", value: { provider: "p", model: "deep" } });
    expect(await session.updateSettings!({ reasoningEffort: "wild" })).toMatchObject({ status: "failed" });
    await session.close();
    expect(native.calls.slice(-2).map((call) => call.name)).toEqual(["dispose", "flush"]);
  });

  it.each([
    [{ missing: true }, {}, "reset_required"],
    [{ savedCwd: "/somewhere/else" }, {}, "reset_required"],
    [{ savedCwd: tmpdir() }, { model: "p/nope" }, "incompatible_configuration"],
    [{ savedCwd: tmpdir() }, { model: "bare" }, "incompatible_configuration"],
    [{ savedCwd: tmpdir(), without: "steer" }, {}, "incompatible_configuration"],
  ])("refuses to open: %j %j", async (options, config, code) => {
    await expect(open(nativeDsh(options), { sessionId: "old", config })).rejects.toMatchObject({ code });
  });

  it("lists models without creating a session, skipping a provider that fails", async () => {
    const native = nativeDsh();
    const probe = (includeModels: boolean) => dshWorker(native.ctx, { moduleUrl: "", cwd: tmpdir(), config: {}, probe: { includeModels } }, () => {});
    expect(await probe(false)).toEqual({ status: "healthy" });
    expect(await probe(true)).toEqual({ status: "healthy", reasoning: { updateMode: "live_next_turn", defaultModelId: "p/fast", models: [
      { id: "p/fast", displayName: "Fast", supportedReasoningEfforts: [] },
      { id: "p/deep", supportedReasoningEfforts: [{ value: "low" }, { value: "max", description: "Slow" }], defaultReasoningEffort: "low" },
    ] } });
    expect(native.calls).toEqual([]);
  });
});
