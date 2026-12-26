import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentEvent, AgentSession, BuiltinBackendSpecs, DshConfig } from "../../contract.js";
import { capabilitiesFor, createAgentDriverRegistry, type AgentBackendRegistrationOf } from "../../registry.js";
import { createAgentDriverSdkWithRegistry } from "../../sdk.js";
import { createFakeAgentDriverHost } from "../../testing/fake-host.js";
import { buildSdkWorkerArtifact } from "../../testing/sdk-worker-artifact.spec.js";

const realDsh = process.env.ALOOK_DSH_BIN;
let artifact: Awaited<ReturnType<typeof buildSdkWorkerArtifact>>;
beforeAll(async () => { artifact = await buildSdkWorkerArtifact(); }, 60_000);
afterAll(() => artifact?.dispose());
const roots: string[] = [];
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 1500; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
}

function setup(command: string, environment: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "alook-dsh-")));
  roots.push(root);
  const sdk = createAgentDriverSdkWithRegistry<BuiltinBackendSpecs>({ host: createFakeAgentDriverHost({ environmentLayers: { base: { PATH: process.env.PATH! }, hostStatic: {}, identityProtected: {}, platformProtected: {}, runtimeProtected: {}, networkProtected: {}, credentialSensitive: {} } }), registry: createAgentDriverRegistry([{
    id: "dsh", contractVersion: 2, capabilities: capabilitiesFor("dsh"), createAdapter: () => new artifact.DshDriver(),
  } as unknown as AgentBackendRegistrationOf<BuiltinBackendSpecs>]) });
  const open = async (resumeSessionId?: string, config: Partial<DshConfig> = {}) => {
    const opened = await sdk.open({ backend: "dsh", config: { model: { kind: "default" }, command, environment, ...config },
      launch: { workingDirectory: root, instructions: { format: "markdown", content: "Always answer as MARKER-BOT." }, launchId: "dsh-test", resumeSessionId } });
    if (!opened.ok) throw new Error(opened.error.message);
    const session: AgentSession<BuiltinBackendSpecs, "dsh"> = opened.session;
    cleanups.push(() => session.stop({ reason: "shutdown", forceAfterMs: 2_000 }));
    const events: AgentEvent<BuiltinBackendSpecs, "dsh">[] = [];
    void (async () => { for await (const event of session.events) events.push(event); })();
    return { session, events };
  };
  return { root, open, sdk };
}

describe.skipIf(process.platform === "win32")("dsh launch", () => {
  const fake = () => {
    const root = mkdtempSync(join(tmpdir(), "alook-fake-dsh-"));
    roots.push(root);
    const command = join(root, "dsh");
    copyFileSync(fileURLToPath(new URL("../../testing/fixtures/fake-dsh.mjs", import.meta.url)), command);
    chmodSync(command, 0o755);
    const log = join(root, "log");
    return { command, env: { FAKE_DSH_LOG: log }, log: () => readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
  };

  it("runs a turn through a private patch, starts one process at a time and leaves nothing behind", async () => {
    const dsh = fake();
    const { open } = setup(dsh.command, dsh.env);
    const opened = await Promise.all([open(), open()]);
    await Promise.all(opened.map(async ({ session, events }) => {
      expect(await session.start({ id: "a", kind: "user", text: "hi" })).toMatchObject({ status: "accepted" });
      await waitUntil(() => session.snapshot().state === "idle", "turn");
      expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed", result: expect.objectContaining({ outcome: "success" }) }));
      await session.stop({ reason: "shutdown", forceAfterMs: 2_000 });
    }));
    const log = dsh.log();
    const starts = log.filter((entry) => entry.start);
    expect(starts[1].start).toBeGreaterThanOrEqual(log.find((entry) => entry.loaded).loaded);
    expect(starts[0]).toMatchObject({ args: ["--profile", "acp", "--patch"], mode: "danger-full-access" });
    expect(starts[0].rows).toEqual([
      { id: "acp", disabled: true },
      expect.objectContaining({ id: "session-log-deepseek", config: { enabled: false } }),
      { insert: [expect.objectContaining({ id: "alook-dsh-bridge" })] },
    ]);
    expect(log.filter((entry) => entry.disposed)).toHaveLength(2);
    for (const { rows } of starts) expect(existsSync(fileURLToPath(rows[2].insert[0].name))).toBe(false);
  }, 20_000);

  it("keeps a permission mode the bot sets itself", async () => {
    const dsh = fake();
    const { open } = setup(dsh.command, { ...dsh.env, DSH_PERMISSION_MODE: "read-only" });
    const { session } = await open();
    await session.start({ id: "a", kind: "user", text: "hi" });
    expect(dsh.log()[0].mode).toBe("read-only");
  }, 20_000);

  it("reports a start that fails and lets the next one run", async () => {
    const dsh = fake();
    const broken = setup(dsh.command, { ...dsh.env, FAKE_DSH_BROKEN: "1" });
    expect(await (await broken.open()).session.start({ id: "a", kind: "user", text: "hi" })).toMatchObject({ status: "rejected" });
    const { session } = await setup(dsh.command, dsh.env).open();
    expect(await session.start({ id: "a", kind: "user", text: "hi" })).toMatchObject({ status: "accepted" });
  }, 20_000);

  it("reads version and models", async () => {
    const { command } = fake();
    const { sdk } = setup(command, {});
    expect(await sdk.probe({ backend: "dsh", command, includeModels: true })).toMatchObject({
      status: "healthy", version: expect.stringContaining("0.3.0-rc.4"), reasoning: { defaultModelId: "p/m", models: [expect.objectContaining({ id: "p/m" })] },
    });
  }, 20_000);
});

// ALOOK_DSH_BIN names an installed dsh; the model is simulated on this computer.
describe.skipIf(!realDsh)("installed dsh", () => {
  type Request = { model: string; messages: { content: unknown }[]; system?: unknown; output_config?: { effort?: string }; dsh_session_log?: unknown };
  async function model(answer: (request: Request, index: number) => { status?: number; command?: string; text?: string; waitMs?: number }) {
    const requests: Request[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", async () => {
        const parsed = JSON.parse(body) as Request;
        const index = requests.push(parsed) - 1;
        const { status = 200, command, text = "done", waitMs = 0 } = answer(parsed, index);
        if (status !== 200) {
          response.writeHead(status, { "content-type": "application/json" });
          return response.end(JSON.stringify({ error: { type: "authentication_error", message: "bad key" } }));
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send("message_start", { message: { id: `m${index}`, type: "message", role: "assistant", model: parsed.model, content: [], stop_reason: null, usage: { input_tokens: 900, cache_read_input_tokens: 100, output_tokens: 1 } } });
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        send("content_block_stop", { index: 0 });
        if (command) {
          send("content_block_start", { index: 1, content_block: { type: "tool_use", id: `c${index}`, name: "bash", input: {} } });
          send("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command, description: "test" }) } });
          send("content_block_stop", { index: 1 });
        }
        send("message_delta", { delta: { stop_reason: command ? "tool_use" : "end_turn" }, usage: { output_tokens: 20 } });
        send("message_stop", {});
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => { server.closeAllConnections(); server.close(); });
    const home = mkdtempSync(join(tmpdir(), "alook-dsh-home-"));
    roots.push(home);
    return { requests, home, env: { DSH_HOME: home, DEEPSEEK_API_KEY: "simulated", DEEPSEEK_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } };
  }

  it("works, takes a message mid-turn, counts tokens, resumes and changes effort", async () => {
    const provider = await model((_request, index) => index === 0 ? { command: "sleep 1; echo tool-ran > made.txt; echo tool-ran" } : { text: `answer ${index}` });
    const { root, open } = setup(realDsh!, provider.env);
    const { session, events } = await open();
    expect(await session.start({ id: "first", kind: "user", text: "first message" })).toMatchObject({ status: "accepted" });
    await waitUntil(() => events.some((event) => event.type === "tool_started"), "tool");
    expect(await session.send({ id: "second", kind: "user", text: "second message" })).toMatchObject({ status: "accepted", delivery: "steer" });
    await waitUntil(() => session.snapshot().state === "idle", "turn");
    expect(events.filter((event) => event.type === "turn_completed")).toEqual([
      expect.objectContaining({ commandIds: ["first", "second"], result: expect.objectContaining({ outcome: "success" }) }),
    ]);
    expect(readFileSync(join(root, "made.txt"), "utf8")).toContain("tool-ran");
    expect(JSON.stringify(provider.requests[0])).toContain("MARKER-BOT");
    expect(JSON.stringify(provider.requests[1]!.messages.at(-1))).toMatch(/tool-ran.*second message/);
    expect(events).toContainEqual(expect.objectContaining({ type: "token_usage", usage: expect.objectContaining({ input: 1800, output: 40, cache: 200 }) }));
    expect(await session.updateSettings!({ reasoningEffort: "max" })).toMatchObject({ status: "acknowledged" });
    await session.send({ id: "third", kind: "user", text: "third" });
    await waitUntil(() => provider.requests.length === 3 && session.snapshot().state === "idle", "third");
    expect(provider.requests[2]!.output_config?.effort).toBe("max");
    const id = session.snapshot().backendSessionId!;
    await session.stop({ reason: "shutdown", forceAfterMs: 3_000 });

    const resumed = await open(id, { model: { kind: "named", name: "deepseek-official/deepseek-v4-pro" } });
    expect(await resumed.session.start({ id: "later", kind: "user", text: "later" })).toMatchObject({ status: "accepted" });
    await waitUntil(() => resumed.session.snapshot().state === "idle", "resumed");
    expect(provider.requests[3]!.model).toBe("deepseek-v4-pro");
    expect(JSON.stringify(provider.requests[3]!.messages)).toContain("first message");
    expect(provider.requests.some((request) => "dsh_session_log" in request)).toBe(false);
    const missing = await open("11111111-1111-4111-8111-111111111111");
    expect(await missing.session.start({ id: "gone", kind: "user", text: "gone" })).toMatchObject({ status: "rejected", error: { code: "reset_required" } });
  }, 60_000);

  it("stops a running turn and works again", async () => {
    const provider = await model((_request, index) => index === 0 ? { waitMs: 8_000 } : {});
    const { open } = setup(realDsh!, provider.env);
    const { session, events } = await open();
    await session.start({ id: "a", kind: "user", text: "slow" });
    await waitUntil(() => provider.requests.length === 1, "request");
    expect(await session.interrupt({ requestId: "stop", reason: "user" })).toMatchObject({ status: "accepted" });
    await waitUntil(() => session.snapshot().state === "idle", "stopped");
    expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed", result: expect.objectContaining({ outcome: "interrupted" }) }));
    await session.send({ id: "b", kind: "user", text: "again" });
    await waitUntil(() => events.filter((event) => event.type === "turn_completed").length === 2, "again");
    expect(events.filter((event) => event.type === "turn_completed").at(-1)).toMatchObject({ result: { outcome: "success" } });
  }, 60_000);

  it("explains a refused key and lists models without saving a session", async () => {
    const provider = await model(() => ({ status: 401 }));
    const { open } = setup(realDsh!, provider.env);
    const { session, events } = await open();
    await session.start({ id: "a", kind: "user", text: "hi" });
    await waitUntil(() => session.snapshot().state === "idle", "failure");
    expect(JSON.stringify(events)).toContain("dsh.unauthorized");
    const previous = { home: process.env.DSH_HOME, key: process.env.DEEPSEEK_API_KEY };
    const home = mkdtempSync(join(tmpdir(), "alook-dsh-probe-"));
    roots.push(home);
    process.env.DSH_HOME = home;
    process.env.DEEPSEEK_API_KEY = "simulated";
    try {
      const { sdk } = setup(realDsh!, {});
      const probe = await sdk.probe({ backend: "dsh", command: realDsh, includeModels: true });
      expect(probe).toMatchObject({ status: "healthy", reasoning: { models: expect.arrayContaining([expect.objectContaining({ id: "deepseek-official/deepseek-v4-pro" })]) } });
      expect(existsSync(join(home, "sessions"))).toBe(false);
    } finally {
      for (const [key, value] of [["DSH_HOME", previous.home], ["DEEPSEEK_API_KEY", previous.key]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  }, 60_000);
});
