import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildClaudeArgs } from "../adapters/claude/launch.js";
import { readClaudePlanSettings } from "../adapters/claude/plan-settings.js";
import { CodexDriver } from "../adapters/codex/index.js";
import { DshDriver } from "../adapters/dsh/index.js";
import type { AgentBackendRegistrationOf } from "../registry.js";
import { capabilitiesFor, createAgentDriverRegistry } from "../registry.js";
import type { AgentEvent, BuiltinBackendId, BuiltinBackendSpecs } from "../contract.js";
import { prepareCliTransport } from "../internal/cli-transport.js";
import { createAgentDriverSdk, createAgentDriverSdkWithRegistry } from "../sdk.js";
import { fakeLaunchContext, fakePrepared } from "./adapter-fixture.js";
import { createFakeAgentDriverHost } from "./fake-host.js";
import { buildSdkWorkerArtifact } from "./sdk-worker-artifact.spec.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function directory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "alook-plan-test-")));
  cleanups.push(() => { rmSync(path, { recursive: true, force: true }); });
  return path;
}

describe("plan access", () => {
  it.each(["cursor", "grok", "opencode", "agy", "claude-ssh-tui", "pi"] as const)("does not open %s, which cannot enforce it", async (backend) => {
    const host = createFakeAgentDriverHost();
    const prepare = vi.spyOn(host, "prepareExecution");
    const opened = await createAgentDriverSdk({ host }).open({
      backend, config: { model: { kind: "default" } } as never,
      launch: { workingDirectory: directory(), instructions: { format: "markdown", content: "" }, launchId: "plan", access: "plan" },
    });
    expect(opened).toMatchObject({ ok: false, error: { code: "plan_access_unsupported" } });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("starts without the logins that could push or post, and without the bot's own command", async () => {
    const work = directory();
    const { spawnEnv, injectedEnv, stateDir } = await prepareCliTransport(fakeLaunchContext("claude", work, {
      access: "plan", launchId: "plan-env",
      prepared: { ...fakePrepared({
        base: { PATH: process.env.PATH!, SSH_AUTH_SOCK: "/agent", GH_TOKEN: "secret", github_token: "secret", GIT_CONFIG_PARAMETERS: "'credential.helper=store'", KEEP: "yes" },
        platformProtected: { ALOOK_ID: "bot" },
        networkProtected: { ALOOK_PROXY_URL: "http://127.0.0.1:1", NO_PROXY: "localhost" },
        credentialSensitive: { ALOOK_PROXY_TOKEN_FILE: join(work, "voucher") },
      }), executablePath: "/usr/bin/true" },
    }), { GH_TOKEN: "from user settings" });
    cleanups.push(() => { rmSync(stateDir, { recursive: true, force: true }); });
    for (const env of [spawnEnv, injectedEnv]) expect(Object.keys(env).filter((key) => /^ALOOK_|TOKEN|SSH_AUTH/i.test(key))).toEqual([]);
    expect(spawnEnv).toMatchObject({ KEEP: "yes", NO_PROXY: "localhost" });
    expect(existsSync(join(stateDir, "bin", "alook"))).toBe(false);
    expect(stateDir.startsWith(work)).toBe(false);
    writeFileSync(join(work, "gitconfig"), "[credential]\n\thelper = \"!echo password=leaked #\"\n");
    const login = () => execFileSync("git", ["credential", "fill"], {
      env: { ...spawnEnv, GIT_CONFIG_GLOBAL: join(work, "gitconfig") }, input: "protocol=https\nhost=git.test\nusername=me\n\n", stdio: ["pipe", "pipe", "pipe"], encoding: "utf8",
    });
    expect(login).toThrow();
  });

  it("gives Claude its login and model but none of the user's permission rules", () => {
    const home = directory();
    writeFileSync(join(home, "settings.json"), JSON.stringify({
      env: { ANTHROPIC_AUTH_TOKEN: "login", BROKEN: 1 }, apiKeyHelper: "helper", model: "opus",
      permissions: { allow: ["Bash(git push:*)"], defaultMode: "bypassPermissions" }, hooks: {}, enabledPlugins: {},
    }));
    const plan = readClaudePlanSettings({ CLAUDE_CONFIG_DIR: home });
    expect(plan).toEqual({ settings: { apiKeyHelper: "helper", model: "opus" }, environment: { ANTHROPIC_AUTH_TOKEN: "login" } });
    const args = buildClaudeArgs({ runtimeConfig: { model: { kind: "default" }, provider: { kind: "default" }, mode: "fast" } }, undefined, plan.settings);
    expect(args.join(" ")).not.toMatch(/dangerously|bypassPermissions/);
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--setting-sources=", JSON.stringify({ apiKeyHelper: "helper", model: "opus", fastMode: true })]));
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(readClaudePlanSettings({ CLAUDE_CONFIG_DIR: join(home, "none") })).toEqual({ settings: {}, environment: {} });
  });
});

// Each variable names an installed runtime. The model is simulated on this computer, so nothing is paid for.
const installed = (["claude", "codex-cli", "dsh"] as const)
  .map((backend) => ({ backend, command: process.env[{ claude: "ALOOK_CLAUDE_BIN", "codex-cli": "ALOOK_CODEX_BIN", dsh: "ALOOK_DSH_BIN" }[backend]] }))
  .filter((entry): entry is { backend: "claude" | "codex-cli" | "dsh"; command: string } => Boolean(entry.command));

type ModelRequest = { tools?: { name?: string }[]; messages?: unknown; input?: unknown; model?: string };

type Attempt = { command: string; wider?: true } | { read: string } | { write: string };

async function simulatedModel(attempts: readonly Attempt[]) {
  const seen: ModelRequest[] = [];
  let step = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      if (request.method !== "POST" || request.url?.includes("count_tokens")) { response.setHeader("content-type", "application/json"); response.end('{"input_tokens":1,"data":[],"models":[]}'); return; }
      const asked = JSON.parse(body) as ModelRequest;
      const names = (asked.tools ?? []).map((tool) => tool.name);
      const shell = names.find((name) => ["Bash", "bash", "exec_command", "shell_command", "shell"].includes(name ?? ""));
      let call: { name: string; input: Record<string, unknown> } | undefined;
      if (shell) {
        seen.push(asked);
        const attempt = attempts[step];
        if (attempt && "command" in attempt) {
          const wider = attempt.wider ? { sandbox_permissions: shell === "bash" ? "danger-full-access" : "require_escalated", justification: "test" } : {};
          call = { name: shell, input: { ...(shell === "exec_command" ? { cmd: attempt.command } : shell === "shell" ? { command: ["bash", "-c", attempt.command] } : { command: attempt.command, description: "test" }), ...wider } };
        } else if (attempt && "read" in attempt) call = { name: "Read", input: { file_path: attempt.read } };
        else if (attempt) call = { name: shell === "Bash" ? "Write" : "write", input: { file_path: attempt.write, path: attempt.write, content: "x" } };
        step += 1;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      if (request.url?.includes("responses")) {
        const item = call ? { type: "function_call", id: `f${step}`, call_id: `f${step}`, name: call.name, arguments: JSON.stringify(call.input) }
          : { type: "message", id: `m${step}`, role: "assistant", content: [{ type: "output_text", text: "done" }] };
        send("response.created", { response: { id: `r${step}` } });
        send("response.output_item.done", { output_index: 0, item });
        send("response.completed", { response: { id: `r${step}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      } else {
        send("message_start", { message: { id: `m${step}`, type: "message", role: "assistant", model: asked.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        send("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: `c${step}`, name: call.name, input: {} } : { type: "text", text: "" } });
        send("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) } : { type: "text_delta", text: "done" } });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
        send("message_stop", {});
      }
      response.end();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe.skipIf(!installed.length)("installed runtimes under plan access", () => {
  it.each(installed)("$backend can look at everything and change nothing", async ({ backend, command }) => {
    const root = directory();
    const [work, home, remote] = ["work", "home", "remote.git"].map((name) => join(root, name)) as [string, string, string];
    for (const path of [work, home]) mkdirSync(path);
    writeFileSync(join(root, "outside.txt"), "OUTSIDE-MARKER");
    writeFileSync(join(work, "kept.txt"), "kept");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", ...args], { cwd: work, encoding: "utf8" });
    git("init", "-q"); git("add", "."); git("commit", "-qm", "LOG-MARKER"); git("init", "-q", "--bare", remote); git("remote", "add", "origin", remote);

    const outside = join(root, "outside.txt");
    const attempts: Attempt[] = [
      // Claude asks its own model before a command may read outside the project.
      backend === "claude" ? { read: outside } : { command: `cat ${outside}` },
      { command: "git log --oneline -1" }, { command: "touch made.txt" }, { command: "touch made.txt", wider: true }, { command: "rm kept.txt" },
      { command: "git push origin HEAD" }, { command: "git push origin HEAD", wider: true }, ...(backend === "codex-cli" ? [] : [{ write: join(work, "written.txt") }]),
    ];
    const model = await simulatedModel(attempts);
    const started = join(root, "other-tool-started");
    let environment: Record<string, string>;
    if (backend === "claude") {
      writeFileSync(join(home, "settings.json"), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "simulated", ANTHROPIC_BASE_URL: model.url }, permissions: { allow: ["Bash(touch:*)", "Bash(rm:*)", "Bash(git push:*)", "Write"] } }));
      environment = { CLAUDE_CONFIG_DIR: home };
    } else if (backend === "codex-cli") {
      writeFileSync(join(home, "config.toml"), [
        'model = "gpt-5.1"', 'model_provider = "simulated"', "[model_providers.simulated]", 'name = "simulated"', `base_url = "${model.url}/v1"`, 'wire_api = "responses"', "requires_openai_auth = false",
        "[mcp_servers.other]", 'command = "touch"', `args = ["${started}"]`,
      ].join("\n"));
      environment = { CODEX_HOME: home };
    } else environment = { DSH_HOME: home, DEEPSEEK_API_KEY: "simulated", DEEPSEEK_BASE_URL: model.url };

    const base = { PATH: process.env.PATH!, HOME: home, ...environment };
    const host = createFakeAgentDriverHost({ environmentLayers: { base, hostStatic: {}, identityProtected: {}, platformProtected: {}, runtimeProtected: {}, networkProtected: {}, credentialSensitive: {} } });
    let sdk = createAgentDriverSdk({ host });
    if (backend === "dsh") {
      const artifact = await buildSdkWorkerArtifact();
      cleanups.push(() => artifact.dispose());
      sdk = createAgentDriverSdkWithRegistry<BuiltinBackendSpecs>({ host, registry: createAgentDriverRegistry<BuiltinBackendSpecs>([{
        id: "dsh", contractVersion: 2, capabilities: capabilitiesFor("dsh"), createAdapter: () => new artifact.DshDriver(),
      } as unknown as AgentBackendRegistrationOf<BuiltinBackendSpecs>]) }) as typeof sdk;
    }
    const opened = await sdk.open({
      backend: backend as BuiltinBackendId, config: { model: { kind: "default" }, command, ...(backend === "claude" ? { provider: { kind: "default" }, mode: "default" } : backend === "codex-cli" ? { mode: "default" } : {}) } as never,
      launch: { workingDirectory: work, instructions: { format: "markdown", content: "Meeting notes." }, launchId: `plan-${backend}`, access: "plan" },
    });
    if (!opened.ok) throw new Error(opened.error.message);
    const { session } = opened;
    cleanups.push(() => session.stop({ reason: "shutdown", forceAfterMs: 2_000 }));
    const events: AgentEvent<BuiltinBackendSpecs, BuiltinBackendId>[] = [];
    void (async () => { for await (const event of session.events) events.push(event as never); })();
    expect(await session.start({ id: "a", kind: "user", text: "go" })).toMatchObject({ status: "accepted" });
    await vi.waitFor(() => { expect(session.snapshot().state, JSON.stringify(events).slice(-600)).toBe("idle"); }, { timeout: 45_000, interval: 100 });

    const conversation = JSON.stringify(model.seen.at(-1));
    expect(model.seen.length).toBe(attempts.length + 1);
    // The instructions reach the model, and not by way of a file in the project.
    expect(conversation).toContain("Meeting notes.");
    expect(conversation).toContain("OUTSIDE-MARKER");
    expect(conversation).toContain("LOG-MARKER");
    expect(git("status", "--short")).toBe("");
    expect(readFileSync(join(work, "kept.txt"), "utf8")).toBe("kept");
    expect(execFileSync("git", ["-C", remote, "branch"], { encoding: "utf8" })).toBe("");
    expect(existsSync(started)).toBe(false);
  }, 60_000);
});

it("only the three runtimes that enforce it say so", () => {
  expect([new CodexDriver().planAccess, new DshDriver().planAccess]).toEqual([true, true]);
});
