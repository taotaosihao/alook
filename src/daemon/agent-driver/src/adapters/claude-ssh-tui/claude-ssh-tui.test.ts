import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterEvent, AdapterLaunchContext } from "../../internal/adapter.js";
import {
  assertSafeRemoteCommand,
  assertSafeRemotePath,
  assertSafeSshTarget,
  assertSafeTmuxSession,
  buildClaudeSshTuiEnv,
  buildClaudeTuiArgs,
  buildHardenedSshArgs,
  buildRemoteBootstrapScript,
  classifyClaudeTuiScreen,
  ClaudeJsonlTurnParser,
  ClaudeSshTuiDriver,
  ClaudeSshTuiLane,
  encodeClaudeProjectDir,
  extractTuiStatusSnippet,
  formatEnvExportsPayload,
  isDangerousRootCommand,
  neutralTmuxSessionName,
  PopupDecisionTracker,
  remoteSessionJsonlPath,
  type ClaudeSshTuiConfig,
  type SshCommandProcess,
  type SshExecResult,
  type SshTransport,
} from "./index.js";

function createFakeTailProcess(): SshCommandProcess & { emitLine(line: string): void; closeWith(code: number | null): void } {
  const emitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  let exitCode: number | null = null;
  let signalCode: string | null = null;
  return {
    stdout,
    stderr,
    stdin,
    pid: undefined,
    get exitCode() { return exitCode; },
    get signalCode() { return signalCode; },
    kill(signal) {
      signalCode = signal ?? "SIGTERM";
      emitter.emit("close", exitCode, signalCode);
      return true;
    },
    on(event, listener) {
      emitter.on(event, listener);
    },
    emitLine(line: string) {
      stdout.write(`${line}\n`);
    },
    closeWith(code: number | null) {
      exitCode = code;
      stdout.end();
      emitter.emit("close", code, signalCode);
    },
  };
}

function makeLaunchContext(overrides?: Partial<ClaudeSshTuiConfig>): AdapterLaunchContext<"claude-ssh-tui", ClaudeSshTuiConfig> {
  return {
    backend: "claude-ssh-tui",
    agentId: "bot_alpha",
    launchId: "launch_1",
    workingDirectory: tmpdir(),
    standingPrompt: "NEVER_SEND_TO_REMOTE",
    prompt: "hello",
    prepared: {
      executablePath: "ssh",
      environmentLayers: {
        base: {},
        hostStatic: {},
        identityProtected: {},
        platformProtected: {},
        runtimeProtected: {},
        networkProtected: {},
        credentialSensitive: {},
      },
      async release() {},
    },
    config: {
      runtimeConfig: {
        model: { kind: "default" },
        sshTarget: "root@example.internal",
        remoteCwd: "/srv/app",
        permissionMode: "acceptEdits",
        autoAcceptPrompts: "single",
        ...overrides,
      },
    },
  };
}

describe("claude-ssh-tui config and env policy", () => {
  it("validates sshTarget, remoteCwd, tmux session, and command safely", () => {
    expect(assertSafeSshTarget("root@box.example.com")).toBe("root@box.example.com");
    expect(() => assertSafeSshTarget("-oProxyCommand=bad")).toThrow();
    expect(() => assertSafeSshTarget("host;rm -rf /")).toThrow();
    expect(() => assertSafeRemotePath("relative/path")).toThrow();
    expect(() => assertSafeRemotePath("/srv/app\nrm -rf /")).toThrow();
    expect(() => assertSafeTmuxSession("bad session name")).toThrow();
    expect(() => assertSafeRemoteCommand("claude;id")).toThrow();

    const s1 = neutralTmuxSessionName("bot-1");
    expect(s1).toMatch(/^s-[0-9a-f]{12}$/);
    expect(s1).not.toContain("alook");
    expect(s1).toBe(neutralTmuxSessionName("bot-1"));
    expect(encodeClaudeProjectDir("/srv/my_app/")).toBe("-srv-my-app");
    expect(remoteSessionJsonlPath(undefined, "/srv/my_app", "12345678-1234-1234-1234-1234567890ab"))
      .toBe("$HOME/.claude/projects/-srv-my-app/12345678-1234-1234-1234-1234567890ab.jsonl");
  });

  it("defaults to root-safe acceptEdits and omits dangerously-skip-permissions unless explicitly requested", () => {
    const baseCfg: ClaudeSshTuiConfig = {
      model: { kind: "named", name: "claude-sonnet-4-5" },
      sshTarget: "root@srv",
      remoteCwd: "/root/work",
    };
    const defaultArgs = buildClaudeTuiArgs(baseCfg, "uuid-12345", false);
    expect(defaultArgs).toContain("--permission-mode");
    expect(defaultArgs).toContain("acceptEdits");
    expect(defaultArgs).not.toContain("--dangerously-skip-permissions");
    expect(defaultArgs).toContain("--session-id");

    const bypassArgs = buildClaudeTuiArgs({ ...baseCfg, permissionMode: "bypassPermissions" }, "uuid-12345", true);
    expect(bypassArgs).toContain("--dangerously-skip-permissions");
    expect(bypassArgs).toContain("--resume");
  });

  it("forwards only allowlisted env vars and hard-blocks ALOOK_* and SSH agent variables", () => {
    const hostEnv = {
      ALOOK_API_KEY: "secret",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      ANTHROPIC_BASE_URL: "https://proxy.example.com",
      UNLISTED_SECRET: "nope",
    };
    expect(buildClaudeSshTuiEnv({}, hostEnv)).toEqual({});
    expect(buildClaudeSshTuiEnv({
      forwardEnvNames: ["ANTHROPIC_BASE_URL", "MISSING_VAR"],
      remoteEnv: { IS_SANDBOX: "1", CUSTOM_VAL: "a'b$c" },
      claudeConfigDir: "/root/.claude-bot",
    }, hostEnv)).toEqual({
      ANTHROPIC_BASE_URL: "https://proxy.example.com",
      IS_SANDBOX: "1",
      CUSTOM_VAL: "a'b$c",
      CLAUDE_CONFIG_DIR: "/root/.claude-bot",
    });

    expect(() => buildClaudeSshTuiEnv({ forwardEnvNames: ["ALOOK_API_KEY"] }, hostEnv)).toThrow(/forbidden/i);
    expect(() => buildClaudeSshTuiEnv({ forwardEnvNames: ["SSH_AUTH_SOCK"] }, hostEnv)).toThrow(/forbidden/i);
    expect(() => buildClaudeSshTuiEnv({ remoteEnv: { "BAD-KEY": "1" } }, hostEnv)).toThrow(/Invalid environment/i);
    expect(() => buildClaudeSshTuiEnv({ remoteEnv: { ALOOK_HOME: "/x" } }, hostEnv)).toThrow(/forbidden/i);
  });

  it("executes one-shot stdin bootstrap safely in real POSIX sh, loads quoted env, and removes temp file", () => {
    const dir = mkdtempSync(join(tmpdir(), "alook-env-bootstrap-"));
    const binDir = mkdtempSync(join(tmpdir(), "alook-env-bin-"));
    try {
      const fakeClaude = join(binDir, "claude");
      writeFileSync(fakeClaude, `#!/bin/sh\nprintf '%s|%s|%s' "$SPECIAL" "$IS_SANDBOX" "$*"\n`);
      chmodSync(fakeClaude, 0o755);

      const payload = formatEnvExportsPayload({
        SPECIAL: "hello 'world' $NOT_EXPANDED `id` \"q\"",
        IS_SANDBOX: "1",
      });
      const script = buildRemoteBootstrapScript({
        sessionName: "s-0123456789ab",
        remoteCwd: "/srv/app",
        command: "claude",
        args: ["--permission-mode", "acceptEdits", "--session-id", "sid-12345"],
        hasEnvPayload: true,
      });
      const shimScript = [
        `tmux() {`,
        `  while [ "$#" -gt 1 ]; do shift; done`,
        `  sh -c "$1"`,
        `}`,
        script.replace("/dev/shm", dir),
      ].join("\n");
      const output = execFileSync("/bin/sh", ["-c", shimScript], {
        input: payload,
        env: { PATH: `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`, TMPDIR: dir },
        encoding: "utf8",
      });
      expect(output).toBe("hello 'world' $NOT_EXPANDED `id` \"q\"|1|--permission-mode acceptEdits --session-id sid-12345");
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(binDir, { recursive: true, force: true });
    }
  });

  it("hardens SSH flags with zero forwarding and omits invalid empty SendEnv", () => {
    const controlDir = mkdtempSync(join(tmpdir(), "alook-ssh-ctrl-"));
    try {
      const args = buildHardenedSshArgs({ sshTarget: "root@srv", controlDir }, "tmux ls");
      expect(args).toContain("ForwardAgent=no");
      expect(args).toContain("ForwardX11=no");
      expect(args).toContain("ClearAllForwardings=yes");
      expect(args).toContain("PermitLocalCommand=no");
      expect(args).not.toContain("SendEnv=");
      expect(args).toContain("BatchMode=yes");
      expect(args).toContain("ControlMaster=auto");
      expect(args).not.toContain("-R");
      expect(args).not.toContain("-L");
    } finally {
      rmSync(controlDir, { recursive: true, force: true });
    }
  });
});

describe("claude-ssh-tui popup detector", () => {
  it("classifies permission, trust, auth, question, and dangerous root commands", () => {
    const perm = classifyClaudeTuiScreen([
      "Bash command",
      "  ls -la /srv/app",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. Yes, and don't ask again for ls commands",
      "  3. No, and tell Claude what to do differently (esc)",
      "Esc to cancel",
    ].join("\n"), { hasOpenToolCall: true });
    expect(perm.kind).toBe("permission");
    expect(perm.hasSessionOption).toBe(true);
    expect(perm.dangerousCommand).toBeUndefined();

    const dangerous = classifyClaudeTuiScreen([
      "Bash command",
      "  rm -rf /",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "Esc to cancel",
    ].join("\n"), { hasOpenToolCall: true });
    expect(dangerous.kind).toBe("permission");
    expect(dangerous.dangerousCommand).toBeTruthy();
    expect(isDangerousRootCommand("mkfs.ext4 /dev/sda1")).toBeTruthy();
    expect(isDangerousRootCommand("reboot")).toBeTruthy();
    expect(isDangerousRootCommand("echo safe", ["drop\\s+database"])).toBeNull();
    expect(isDangerousRootCommand("DROP DATABASE prod", ["drop\\s+database"])).toBeTruthy();

    expect(classifyClaudeTuiScreen("Select login method\n1. Claude account with subscription").kind).toBe("auth_required");
    expect(classifyClaudeTuiScreen([
      "● Artifact(quickstart)",
      "  ⎿ Error: Artifacts need a claude.ai login. Then run /login and select \"Claude account with subscription\".",
      "❯ ",
      "  ⏵⏵ accept edits on (shift+tab to cycle)",
    ].join("\n")).kind).toBe("none");
    expect(classifyClaudeTuiScreen("Do you trust the files in this folder?\n❯ 1. Yes, proceed").kind).toBe("workspace_trust");
    expect(classifyClaudeTuiScreen("Use arrow keys to navigate and select an answer\nSubmit answers").kind).toBe("ask_user_question");
    expect(classifyClaudeTuiScreen("Ready.\n> ").kind).toBe("none");
  });

  it("deduplicates and caps popup retry attempts", () => {
    const tracker = new PopupDecisionTracker(2);
    expect(tracker.canAttempt("t1", "fp1")).toBe(true);
    expect(tracker.recordAttempt("t1", "fp1")).toBe(1);
    expect(tracker.canAttempt("t1", "fp1")).toBe(true);
    expect(tracker.recordAttempt("t1", "fp1")).toBe(2);
    expect(tracker.canAttempt("t1", "fp1")).toBe(false);
    expect(tracker.canAttempt("t2", "fp1")).toBe(true);
  });
});

describe("claude-ssh-tui JSONL parser", () => {
  it("tracks user echo, tool calls, tool results, usage, sidechains, and turn completion", () => {
    const parser = new ClaudeJsonlTurnParser(() => 1_000);
    parser.beginTurn("turn-1", "Check disk usage", [{ commandId: "cmd-1", attemptId: "att-1" }]);

    const userEvents = parser.normalizeLine(JSON.stringify({
      type: "user",
      sessionId: "sess-1",
      message: { role: "user", content: "Check disk usage" },
    }));
    expect(userEvents).toEqual([
      { kind: "input_observed", inputs: [{ commandId: "cmd-1", attemptId: "att-1" }], evidence: "user_message" },
    ]);
    expect(parser.hasPendingUserConfirmation).toBe(false);

    const sidechain = parser.normalizeLine(JSON.stringify({
      type: "assistant",
      isSidechain: true,
      uuid: "child-1",
      message: { content: [{ type: "tool_use", id: "sc-1", name: "Bash", input: { command: "ls" } }] },
    }));
    expect(sidechain[0]?.attribution).toEqual({ scope: "child", agentId: "child-1" });
    expect(parser.openToolCount).toBe(0);

    const toolUse = parser.normalizeLine(JSON.stringify({
      type: "assistant",
      message: {
        id: "msg-1",
        model: "claude-sonnet-4-5",
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 },
        stop_reason: "tool_use",
        content: [
          { type: "text", text: "Checking..." },
          { type: "tool_use", id: "call-1", name: "Bash", input: { command: "df -h" } },
        ],
      },
    }));
    expect(parser.openToolCount).toBe(1);
    expect(toolUse.some((e) => e.kind === "tool_call" && e.callId === "call-1")).toBe(true);

    parser.normalizeLine(JSON.stringify({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: "50% used", is_error: false }] },
    }));
    expect(parser.openToolCount).toBe(0);

    const finalEvents = parser.normalizeLine(JSON.stringify({
      type: "assistant",
      message: {
        id: "msg-2",
        stop_reason: "end_turn",
        usage: { input_tokens: 50, output_tokens: 30 },
        content: [{ type: "text", text: "Disk is 50% used." }],
      },
    }));
    expect(finalEvents).toEqual(expect.arrayContaining([
      { kind: "assistant_message_completed", text: "Disk is 50% used." },
      expect.objectContaining({ kind: "telemetry", name: "token_usage" }),
      { kind: "turn_end", sessionId: "sess-1", turnOwner: "turn-1", outcome: "success", stopReason: "end_turn" },
    ]));
  });

  it("does not end the turn on a thinking-only end_turn line before the following text block", () => {
    const parser = new ClaudeJsonlTurnParser(() => 2_000);
    parser.beginTurn("turn-2", "Explain design");

    const thinkingEvents = parser.normalizeLine(JSON.stringify({
      type: "assistant",
      sessionId: "sess-2",
      message: {
        id: "msg-split",
        stop_reason: "end_turn",
        content: [{ type: "thinking", thinking: "" }],
      },
    }));
    expect(thinkingEvents.some((e) => e.kind === "turn_end")).toBe(false);
    expect(parser.hasActiveTurn).toBe(true);

    const textEvents = parser.normalizeLine(JSON.stringify({
      type: "assistant",
      sessionId: "sess-2",
      message: {
        id: "msg-split",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Final answer after thinking." }],
      },
    }));
    expect(textEvents).toEqual(expect.arrayContaining([
      { kind: "assistant_message_completed", text: "Final answer after thinking." },
      { kind: "turn_end", sessionId: "sess-2", turnOwner: "turn-2", outcome: "success", stopReason: "end_turn" },
    ]));
    expect(parser.hasActiveTurn).toBe(false);
  });
});

describe("ClaudeSshTuiLane orchestration", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("auto-accepts safe permission prompts, blocks dangerous root commands, retries swallowed Enter, and cleans owned session only", async () => {
    vi.useFakeTimers();
    const commands: Array<{ cmd: string; stdin?: string }> = [];
    const sentKeys: string[] = [];
    let screenText = [
      "Bash command",
      "  ls -la /srv/app",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "Esc to cancel",
    ].join("\n");
    const fakeTail = createFakeTailProcess();
    const transport: SshTransport = {
      async exec(remoteCommand, opts): Promise<SshExecResult> {
        commands.push({ cmd: remoteCommand, stdin: opts?.stdin });
        if (remoteCommand.startsWith("tmux has-session")) return { code: 1, signal: null, stdout: "", stderr: "" };
        if (remoteCommand.startsWith("tmux capture-pane")) return { code: 0, signal: null, stdout: screenText, stderr: "" };
        if (remoteCommand.startsWith("tmux send-keys")) {
          const match = /tmux send-keys -t '[^']+' (\S+)/.exec(remoteCommand);
          if (match?.[1]) sentKeys.push(match[1]);
        }
        return { code: 0, signal: null, stdout: "", stderr: "" };
      },
      spawnStream: () => fakeTail,
      async closeControlMaster() {},
    };

    const events: AdapterEvent[] = [];
    const driver = new ClaudeSshTuiDriver({ transport, pasteEnterDelayMs: 0 });
    const lane = await driver.openLane(makeLaunchContext({
      enterVerifyTimeoutMs: 1_000,
      maxEnterRetries: 2,
      popupPollIntervalMs: 500,
      popupSettleMs: 0,
    }));
    lane.on("runtime_event", (ev) => events.push(ev));

    const startRes = await lane.start({ text: "Run status check", terminalOwner: "t-1" });
    expect(startRes.ok).toBe(true);
    expect(commands.some((c) => c.cmd.includes("load-buffer") && c.stdin === "Run status check")).toBe(true);
    expect(commands.some((c) => c.cmd.includes("NEVER_SEND_TO_REMOTE"))).toBe(false);

    await vi.advanceTimersByTimeAsync(1_100);
    expect(sentKeys).toContain("Enter");

    fakeTail.emitLine(JSON.stringify({
      type: "user",
      sessionId: "sess-1",
      message: { role: "user", content: "Run status check" },
    }));
    fakeTail.emitLine(JSON.stringify({
      type: "assistant",
      message: { id: "m1", stop_reason: "tool_use", content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls -la" } }] },
    }));

    await vi.advanceTimersByTimeAsync(600);
    expect(sentKeys).toContain("1");

    screenText = [
      "Bash command",
      "  rm -rf /",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "Esc to cancel",
    ].join("\n");
    const keysBeforeDanger = sentKeys.length;
    await vi.advanceTimersByTimeAsync(600);
    expect(sentKeys.length).toBe(keysBeforeDanger);
    expect(events.some((e) => e.kind === "input_requested" && e.request.title === "dangerous_command")).toBe(true);

    await lane.stop({ reason: "owner_request" });
    expect(commands.some((c) => c.cmd.startsWith("tmux kill-session"))).toBe(true);
  });

  it("does not kill a pre-existing attached tmux session on stop", async () => {
    const commands: string[] = [];
    const fakeTail = createFakeTailProcess();
    const transport: SshTransport = {
      async exec(remoteCommand): Promise<SshExecResult> {
        commands.push(remoteCommand);
        if (remoteCommand.startsWith("tmux has-session")) return { code: 0, signal: null, stdout: "", stderr: "" };
        if (remoteCommand.startsWith("ls -1t")) return { code: 0, signal: null, stdout: "/root/.claude/projects/-srv-app/existing-1234.jsonl\n", stderr: "" };
        return { code: 0, signal: null, stdout: "", stderr: "" };
      },
      spawnStream: () => fakeTail,
      async closeControlMaster() {},
    };
    const lane = new ClaudeSshTuiLane(makeLaunchContext({
      remoteTmuxSession: "my-existing",
      popupPollIntervalMs: 0,
    }), { transport, pasteEnterDelayMs: 0 });
    const res = await lane.start({ text: "hello" });
    expect(res.ok).toBe(true);
    await lane.stop({ reason: "owner_request" });
    expect(commands.some((c) => c.startsWith("tmux kill-session"))).toBe(false);
  });

  it("emits stall screen status diagnostic after 60s of JSONL inactivity and suppresses unchanged screen updates", async () => {
    vi.useFakeTimers();
    let nowMs = 10_000;
    let screenText = [
      "────────────────────────",
      "\u001b[33m✻ Retrying API request (attempt 2/5)... (1m 5s · ↓ 2.1k tokens)\u001b[0m",
      "────────────────────────",
      "❯ ",
      "⏵⏵ accept edits on",
    ].join("\n");
    expect(extractTuiStatusSnippet(screenText)).toBe("✻ Retrying API request (attempt 2/5)... (1m 5s · ↓ 2.1k tokens)\n❯\n⏵⏵ accept edits on");

    const fakeTail = createFakeTailProcess();
    const transport: SshTransport = {
      async exec(remoteCommand): Promise<SshExecResult> {
        if (remoteCommand.startsWith("tmux has-session")) return { code: 1, signal: null, stdout: "", stderr: "" };
        if (remoteCommand.startsWith("tmux capture-pane")) return { code: 0, signal: null, stdout: screenText, stderr: "" };
        return { code: 0, signal: null, stdout: "", stderr: "" };
      },
      spawnStream: () => fakeTail,
      async closeControlMaster() {},
    };

    const events: AdapterEvent[] = [];
    const lane = new ClaudeSshTuiLane(makeLaunchContext({
      enterVerifyTimeoutMs: 600_000,
      popupPollIntervalMs: 500,
      stallStatusIntervalMs: 60_000,
    }), { transport, pasteEnterDelayMs: 0, now: () => nowMs });
    lane.on("runtime_event", (ev) => events.push(ev));

    const startRes = await lane.start({ text: "long task" });
    expect(startRes.ok).toBe(true);

    nowMs += 30_000;
    await vi.advanceTimersByTimeAsync(600);
    expect(events.filter((e) => e.kind === "runtime_diagnostic" && e.source === "claude-ssh-tui:stall-status")).toHaveLength(0);

    nowMs += 35_000;
    await vi.advanceTimersByTimeAsync(600);
    const stallEvents = events.filter((e) => e.kind === "runtime_diagnostic" && e.source === "claude-ssh-tui:stall-status");
    expect(stallEvents).toHaveLength(1);
    expect(stallEvents[0]!.kind === "runtime_diagnostic" ? stallEvents[0]!.message : "").toContain("Retrying API request");

    screenText = [
      "────────────────────────",
      "\u001b[33m✽ Retrying API request (attempt 2/5)... (5m 5s · ↓ 2.1k tokens)\u001b[0m",
      "────────────────────────",
      "❯ ",
      "⏵⏵ accept edits on",
    ].join("\n");
    nowMs += 240_000;
    await vi.advanceTimersByTimeAsync(600);
    expect(events.filter((e) => e.kind === "runtime_diagnostic" && e.source === "claude-ssh-tui:stall-status")).toHaveLength(1);

    screenText = [
      "────────────────────────",
      "● Running 1 shell command: pnpm test",
      "❯ ",
      "⏵⏵ accept edits on",
    ].join("\n");
    nowMs += 65_000;
    await vi.advanceTimersByTimeAsync(600);
    expect(events.filter((e) => e.kind === "runtime_diagnostic" && e.source === "claude-ssh-tui:stall-status")).toHaveLength(2);

    await lane.stop({ reason: "owner_request" });
  });

  it("ignores non-UUID requested sessionId such as ssh-tui-standby and starts with a fresh UUID", async () => {
    const launchCmds: string[] = [];
    const fakeTail = createFakeTailProcess();
    const transport: SshTransport = {
      async exec(remoteCommand): Promise<SshExecResult> {
        launchCmds.push(remoteCommand);
        if (remoteCommand.startsWith("tmux has-session")) return { code: 1, signal: null, stdout: "", stderr: "" };
        if (remoteCommand.startsWith("tmux capture-pane")) return { code: 0, signal: null, stdout: "❯ \n", stderr: "" };
        return { code: 0, signal: null, stdout: "", stderr: "" };
      },
      spawnStream: () => fakeTail,
      async closeControlMaster() {},
    };
    const lane = new ClaudeSshTuiLane(makeLaunchContext({ popupPollIntervalMs: 0 }), {
      transport,
      pasteEnterDelayMs: 0,
    });
    const res = await lane.start({ text: "hello", sessionId: "ssh-tui-standby" });
    expect(res.ok).toBe(true);
    expect(lane.currentSessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(launchCmds.some((c) => c.includes("ssh-tui-standby"))).toBe(false);
    await lane.stop({ reason: "owner_request" });
  });

  it("RemoteTmuxController.sendInput pastes text safely, sends allowlisted keys, and returns null when idle", async () => {
    const calls: Array<{ cmd: string; stdin?: string }> = [];
    let sessionAlive = true;
    const transport: SshTransport = {
      async exec(remoteCommand, opts): Promise<SshExecResult> {
        calls.push({ cmd: remoteCommand, stdin: opts?.stdin });
        if (remoteCommand.startsWith("tmux has-session")) {
          if (remoteCommand.includes("capture-pane")) {
            return sessionAlive
              ? { code: 0, signal: null, stdout: "❯ updated screen\n", stderr: "" }
              : { code: 3, signal: null, stdout: "", stderr: "" };
          }
          return { code: sessionAlive ? 0 : 1, signal: null, stdout: "", stderr: "" };
        }
        return { code: 0, signal: null, stdout: "", stderr: "" };
      },
      spawnStream: () => createFakeTailProcess(),
      async closeControlMaster() {},
    };
    const { RemoteTmuxController } = await import("./tmux-controller.js");
    const tmux = new RemoteTmuxController(transport, 0);

    const screen = await tmux.sendInput("s-abc12345", { text: "/status && echo 中文", submit: true });
    expect(screen).toBe("❯ updated screen\n");
    expect(calls.some((c) => c.cmd.includes("load-buffer") && c.stdin === "/status && echo 中文")).toBe(true);
    expect(calls.some((c) => c.cmd.includes("send-keys") && c.cmd.endsWith("Enter"))).toBe(true);

    calls.length = 0;
    const keyScreen = await tmux.sendInput("s-abc12345", { key: "C-c" });
    expect(keyScreen).toBe("❯ updated screen\n");
    expect(calls.some((c) => c.cmd.includes("send-keys") && c.cmd.endsWith("C-c"))).toBe(true);

    sessionAlive = false;
    await expect(tmux.sendInput("s-abc12345", { key: "Escape" })).resolves.toBeNull();
  });

  it("createSshTransport waits for close so stdout chunks arriving after exit are not truncated, and pullFromWorkspace verifies byte size", async () => {
    const { createSshTransport } = await import("./ssh-transport.js");
    const { createSshFileBridge } = await import("./ssh-files.js");

    const fullPayload = Buffer.alloc(128 * 1024, 0x61);
    const fullB64 = fullPayload.toString("base64");
    const half = Math.floor(fullB64.length / 2);

    const transport = createSshTransport(
      { sshTarget: "user@host", controlDir: "/tmp/alook-ssh-test" },
      {
        spawn: () => {
          const proc = new EventEmitter();
          const stdout = new PassThrough();
          const handle: SshCommandProcess = {
            pid: 99999,
            exitCode: null,
            signalCode: null,
            stdout,
            stderr: new PassThrough(),
            stdin: new PassThrough(),
            kill: () => true,
            on: (event, listener) => proc.on(event, listener),
          };
          queueMicrotask(() => {
            stdout.emit("data", Buffer.from(`SIZE:${fullPayload.byteLength}\n${fullB64.slice(0, half)}`));
            proc.emit("exit", 0, null);
            setTimeout(() => {
              stdout.emit("data", Buffer.from(fullB64.slice(half)));
              proc.emit("close", 0, null);
            }, 10);
          });
          return handle;
        },
      },
    );

    const bridge = createSshFileBridge({ sshTarget: "user@host", remoteCwd: "/work", transport });
    const pulled = await bridge.pullFromWorkspace("big.txt");
    expect(pulled.data.byteLength).toBe(fullPayload.byteLength);
    expect(pulled.data.equals(fullPayload)).toBe(true);

    const truncatedBridge = createSshFileBridge({
      sshTarget: "user@host",
      remoteCwd: "/work",
      transport: {
        async exec() {
          return { code: 0, signal: null, stdout: `SIZE:100\n${Buffer.from("short").toString("base64")}\n`, stderr: "" };
        },
        spawnStream: () => createFakeTailProcess(),
        async closeControlMaster() {},
      },
    });
    await expect(truncatedBridge.pullFromWorkspace("short.txt")).rejects.toThrow(/truncated/);

    const chunkedBridge = createSshFileBridge({
      sshTarget: "user@host",
      remoteCwd: "/work",
      transport: {
        async exec(remoteCommand) {
          if (remoteCommand.includes("'ino'")) {
            return { code: 0, signal: null, stdout: JSON.stringify({ size: 100_000_000, mtimeMs: 1700000000000, ino: 42 }) + "\n", stderr: "" };
          }
          const slice = Buffer.from("chunk-payload");
          return {
            code: 0,
            signal: null,
            stdout: `${JSON.stringify({ totalSize: 100_000_000, mtimeMs: 1700000000000, length: slice.byteLength })}\n${slice.toString("base64")}`,
            stderr: "",
          };
        },
        spawnStream: () => createFakeTailProcess(),
        async closeControlMaster() {},
      },
    });
    const stat = await chunkedBridge.statWorkspaceFile!("huge.bin");
    expect(stat).toMatchObject({ filename: "huge.bin", size: 100_000_000, etag: "42-100000000-1700000000000" });
    const chunk = await chunkedBridge.readWorkspaceChunk!("huge.bin", 65536, 13);
    expect(chunk.offset).toBe(65536);
    expect(chunk.data.toString("utf8")).toBe("chunk-payload");
    await expect(chunkedBridge.statWorkspaceFile!("../etc/passwd")).rejects.toThrow(/outside remoteCwd/);
  });
});
