import type { AdapterEvent, LaneAdmission, LaneSendInput, ProbeResult } from "../../internal/adapter.js";
import type { RuntimeSettingsUpdateResult } from "../../contract.js";
import type { SdkWorkerEvent, SdkWorkerInit, SdkWorkerSession } from "../../internal/sdk-worker-api.js";

/** Runs inside the dsh process as a plugin; its source text is serialized, so it may only use its arguments and globals. */
export async function dshWorker(ctx: any, init: SdkWorkerInit, emit: (event: SdkWorkerEvent) => void): Promise<SdkWorkerSession | ProbeResult> {
  const refuse = (code: string, message: string) => Object.assign(new Error(message), { code });
  const need = (target: any, method: string) => {
    if (typeof target?.[method] !== "function") throw refuse("incompatible_configuration", `This DeepSeek Harness version does not provide ${method}(); update it and retry`);
  };
  const loader = ctx.get("loader");
  need(loader, "await");
  await loader.await();
  const agents = ctx.get("agents");
  const llm = ctx.get("llm");
  const persistence = ctx.get("sessionPersistence");
  need(agents, "create");
  need(agents, "resume");
  need(persistence, "open");
  need(llm, "resolveCallConfig");
  if (init.access === "plan") {
    // The read-only mode holds commands and files; tools such as schedules, messages and plugins are outside it.
    const allowed = new Set(["read", "read_image", "glob", "grep", "bash", "pwsh", "web_search", "web_fetch", "job_list", "job_output", "job_kill"]);
    const registry = ctx.get("tools");
    need(registry, "guard");
    registry.guard((call: any) => {
      let input = call?.arguments;
      try { if (typeof input === "string") input = JSON.parse(input); } catch { input = undefined; }
      // A command may ask for a wider sandbox by itself.
      return allowed.has(call?.name) && input && typeof input === "object" && !("sandbox_permissions" in input)
        ? undefined : "This session can look at things but not change them.";
    });
  }
  const defaultRoute = () => ctx.get("agentDefaultModel")?.currentSelection?.() ?? {};

  if (init.probe) {
    if (!init.probe.includeModels) return { status: "healthy" };
    for (const method of ["listProviders", "listModels", "resolveModelInfo"]) need(llm, method);
    const lists = await Promise.all(llm.listProviders().map(async (provider: any) => {
      try {
        const listed = await llm.listModels(provider.id);
        return await Promise.all(listed.map(async (model: any) => {
          const reasoning = (await llm.resolveModelInfo(provider.id, model.id))?.reasoning;
          return {
            id: `${provider.id}/${model.id}`,
            ...(typeof model.name === "string" && model.name ? { displayName: model.name } : {}),
            supportedReasoningEfforts: (reasoning?.efforts ?? []).map((effort: any) => ({
              value: String(effort.id), ...(typeof effort.description === "string" ? { description: effort.description } : {}),
            })),
            ...(typeof reasoning?.defaultEffort === "string" ? { defaultReasoningEffort: reasoning.defaultEffort } : {}),
          };
        }));
      } catch { return []; }
    }));
    const models = lists.flat().filter((model: any) => model.id.length <= 100 && !/\s/.test(model.id)).slice(0, 1024);
    const selected = defaultRoute();
    const defaultModelId = `${selected.provider}/${selected.model}`;
    return { status: "healthy", ...(models.length ? { reasoning: {
      updateMode: "live_next_turn",
      ...(models.some((model: any) => model.id === defaultModelId) ? { defaultModelId } : {}),
      models,
    } } : {}) };
  }

  const routeFor = async (effort: string | undefined) => {
    const requested = init.config.model;
    const slash = requested?.indexOf("/") ?? -1;
    if (requested && (slash <= 0 || slash === requested.length - 1)) {
      throw refuse("incompatible_configuration", `DeepSeek Harness models are named provider/model; "${requested}" is not`);
    }
    const base = requested ? { provider: requested.slice(0, slash), model: requested.slice(slash + 1) } : defaultRoute();
    const route = { ...base, ...(effort ? { reasoningEffort: effort } : {}) };
    try { await llm.resolveCallConfig(route); }
    catch (error) { throw refuse("incompatible_configuration", error instanceof Error ? error.message : "DeepSeek Harness cannot use this model"); }
    return route;
  };
  const route = await routeFor(init.config.reasoningEffort);

  const failureCodes: Record<string, string> = {
    AUTH: "unauthorized", INVALID_CREDENTIAL: "unauthorized", MISSING_CREDENTIAL: "unauthorized",
    QUOTA: "usage_limit_exceeded", ACCOUNT_QUOTA: "usage_limit_exceeded", RATE_LIMIT: "rate_limited",
    SERVER: "provider_overloaded", UNKNOWN_MODEL: "model_not_found", NO_ADAPTER: "model_not_found",
  };
  const failure = (error: any): AdapterEvent => {
    const code = failureCodes[error?.code] ?? "turn_failed";
    return { kind: "error", code: `dsh.${code}`, message: code === "unauthorized"
      ? "DeepSeek Harness has no working API key. Run `dsh web` on this computer, check the key on its Models page, then retry."
      : typeof error?.message === "string" && error.message ? error.message : "DeepSeek Harness could not finish this turn" };
  };

  let handle: any;
  let closed = false;
  let status = "idle";
  let published = "";
  let active: { owner: string; reason?: any; pending: Map<string, NonNullable<LaneSendInput["inputs"]>> } | undefined;
  const background = new Set<string>();
  const tools = new Map<string, string>();
  const spent = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>();
  const count = (value: unknown): number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

  const activity = () => {
    const next = status !== "idle" || background.size ? "running" : "idle";
    if (next === published) return;
    published = next;
    emit({ kind: "session_activity", observation: { status: next, source: "dsh" } });
  };
  const addUsage = (model: unknown, usage: any) => {
    const name = typeof model === "string" && model ? model : handle?.agent.model?.current?.().model ?? route.model;
    const total = spent.get(name) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    total.input += count(usage?.inputTokens);
    total.output += count(usage?.outputTokens);
    total.cacheRead += count(usage?.cacheReadTokens);
    total.cacheWrite += count(usage?.cacheWriteTokens);
    if (total.input + total.output + total.cacheRead + total.cacheWrite) spent.set(name, total);
  };
  const reportUsage = () => {
    const byModel = [...spent].map(([model, value]) => ({ model, usage: { ...value, cache: value.cacheRead + value.cacheWrite } }));
    spent.clear();
    if (!byModel.length) return;
    const usage = { input: 0, output: 0, cache: 0, cacheRead: 0, cacheWrite: 0 };
    for (const entry of byModel) for (const key of Object.keys(usage) as (keyof typeof usage)[]) usage[key] += entry.usage[key];
    emit({ kind: "telemetry", name: "token_usage", source: "dsh", usage, ...(byModel.length === 1 ? { model: byModel[0]!.model } : { byModel }) });
  };
  const finish = () => {
    if (!active) return;
    const turn = active;
    active = undefined;
    for (const [id, inputs] of turn.pending) {
      let removed = true;
      try { handle.agent.inbox?.remove?.(id); } catch { removed = false; }
      emit({ kind: "input_returned", inputs, evidence: removed ? "explicitly_rejected" : "unknown", reason: "DeepSeek Harness ended the turn before reading this message", retryable: removed });
    }
    for (const [callId, name] of tools) emit({ kind: "tool_output", callId, name, outcome: "unknown" });
    tools.clear();
    const kind = turn.reason?.kind ?? "aborted";
    if (kind === "error") emit(failure(turn.reason.error));
    else if (kind !== "completed" && kind !== "aborted") {
      emit({ kind: "error", code: `dsh.${kind === "max-tokens" ? "max_tokens" : "turn_failed"}`, message: `DeepSeek Harness ended the turn early (${kind})` });
    }
    reportUsage();
    emit({ kind: "turn_end", sessionId: handle.agent.session.id, turnOwner: turn.owner, stopReason: kind,
      outcome: kind === "completed" ? "success" : kind === "aborted" ? "interrupted" : "failed" });
  };

  const onEvent = (session: any, event: any) => {
    const data = event?.data ?? {};
    if (event.type === "assistant/message") addUsage(data.message?.source?.model, data.usage);
    if (event.type === "assistant/attempt") {
      const reports = (data.stream ?? []).filter((entry: any) => entry?.chunk?.type === "usage");
      if (reports.length) addUsage(undefined, reports[reports.length - 1].chunk.usage);
    }
    if (session.header.id !== handle?.agent.session.id) {
      if (event.type === "tool/call") emit({ kind: "internal_progress", source: "dsh", itemType: "subagent", attribution: { scope: "child", agentId: session.header.id } });
      return;
    }
    if (event.type === "job/registered") { background.add(data.jobId); activity(); }
    else if (event.type === "job/settled") { background.delete(data.jobId); activity(); }
    else if (event.type === "request/header") {
      const config = data.header?.config;
      if (typeof config?.model === "string") emit({ kind: "model_observed", observation: {
        model: config.model, source: "session", ...(typeof config.provider === "string" ? { provider: config.provider } : {}),
      } });
    }
    if (!active) return;
    if (event.type === "user/message") {
      const inputs = active.pending.get(data.id);
      if (!inputs) return;
      active.pending.delete(data.id);
      active.reason = undefined;
      if (inputs.length) emit({ kind: "input_observed", inputs, evidence: "user_message" });
    } else if (event.type === "tool/call") {
      let input = data.arguments;
      try { input = JSON.parse(data.arguments); } catch {}
      tools.set(data.callId, data.name);
      emit({ kind: "tool_call", callId: data.callId, name: data.name, input });
    } else if (event.type === "tool/result") {
      const callId = data.message?.toolCallId;
      const name = tools.get(callId);
      if (!name) return;
      tools.delete(callId);
      emit({ kind: "tool_output", callId, name, outcome: data.message.isError ? "failed" : "success", output: data.message.content });
    } else if (event.type === "compaction/start") emit({ kind: "compaction_started" });
    else if (event.type === "compaction/end") emit({ kind: "compaction_finished" });
    else if (event.type === "turn/end") active.reason = data.reason;
  };
  ctx.on("session/event", onEvent);
  ctx.on("agent/assistant-stream", ({ agent, frame }: any) => {
    if (!active || agent !== handle?.agent) return;
    const chunk = frame?.chunk;
    if (typeof chunk?.text !== "string" || !chunk.text) return;
    if (chunk.type === "text-delta") emit({ kind: "assistant_message_delta", text: chunk.text });
    else if (chunk.type === "reasoning-delta") emit({ kind: "assistant_reasoning_delta", text: chunk.text });
  });
  ctx.on("agent/error", ({ agent, error }: any) => {
    if (active && agent === handle?.agent) active.reason ??= { kind: "error", error };
  });
  ctx.on("agent/status", (change: any) => {
    if (closed || change.agent !== handle?.agent) return;
    status = change.status;
    if (status === "idle" && change.agent.status === "idle") finish();
    activity();
  });
  for (const channel of ["subagent/start", "subagent/end"]) {
    ctx.on(channel, (info: any) => {
      if (typeof info?.runId !== "string") return;
      if (channel === "subagent/start") background.add(info.runId);
      else background.delete(info.runId);
      activity();
    });
  }

  if (init.sessionId) {
    const gone = (message: string) => refuse("reset_required", message);
    let stored: any;
    try { stored = await persistence.open(init.sessionId, "read"); }
    catch (error: any) {
      if (/NotFound/i.test(`${error?.name} ${error?.code}`) || /not found|no such|does not exist/i.test(String(error?.message))) {
        throw gone("DeepSeek Harness no longer has this conversation; reset this agent to start a new one");
      }
      throw error;
    }
    const savedCwd = stored.header?.cwd;
    await stored.close?.();
    const { realpath } = process.getBuiltinModule("node:fs/promises");
    const real = (value: string) => realpath(value).catch(() => value);
    if (typeof savedCwd === "string" && await real(savedCwd) !== await real(init.cwd)) {
      throw gone("This DeepSeek Harness conversation belongs to another folder; reset this agent to start a new one");
    }
    handle = await agents.resume({ resumeSessionId: init.sessionId, agentOptions: route });
    handle.agent.model?.select?.(route);
  } else {
    handle = await agents.create({ sessionId: globalThis.crypto.randomUUID(), meta: { cwd: init.cwd }, agentOptions: route });
  }
  for (const method of ["followup", "steer", "cancel"]) need(handle.agent, method);
  status = handle.agent.status;

  return {
    sessionId: handle.agent.session.id,
    acquisition: { status: init.sessionId ? "resumed" : "created", evidence: "native_api" },
    async send(input: LaneSendInput): Promise<LaneAdmission> {
      if (closed) return { ok: false, reason: "closed" };
      const idle = handle.agent.status === "idle";
      if (input.mode === "idle" ? active : !active || idle) return { ok: false, reason: "runtime_busy" };
      const id = globalThis.crypto.randomUUID();
      const owner = active?.owner ?? input.terminalOwner ?? id;
      const mine = active ?? { owner, pending: new Map() };
      active = mine;
      mine.pending.set(id, input.inputs ?? []);
      try {
        handle.agent[idle ? "followup" : "steer"]({ id, role: "user", content: [{ type: "text", text: input.text }], source: { kind: "user" } });
      } catch (error) {
        mine.pending.delete(id);
        if (input.mode === "idle") active = undefined;
        throw error;
      }
      return { ok: true, acceptedAs: input.mode === "busy" ? "steer" : "prompt", receipt: owner };
    },
    async interrupt() {
      if (!active) return false;
      handle.agent.cancel({ kind: "user" }, { keepInbox: false });
      return true;
    },
    async updateSettings(input): Promise<RuntimeSettingsUpdateResult> {
      if (typeof handle.agent.model?.select !== "function") return { status: "unsupported" };
      try { handle.agent.model.select(await routeFor(input.reasoningEffort ?? undefined)); }
      catch (error) {
        return { status: "failed", error: { category: "configuration", code: "unsupported_reasoning_effort",
          message: error instanceof Error ? error.message : "DeepSeek Harness refused this setting", retryable: false } };
      }
      return { status: "acknowledged", effective: "next_turn" };
    },
    async close() {
      closed = true;
      try { await handle.dispose(); } finally { await persistence.flush?.(); }
    },
  };
}
