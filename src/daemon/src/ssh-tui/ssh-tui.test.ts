import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadSshTuiBotBindings,
  resolveBindingForChannel,
  resolveScopeKey,
  toClaudeSshTuiConfig,
  type SshTuiBotBinding,
} from "./config-store.js";
import { sanitizeIncomingWakeDetailed, sanitizeIncomingWakeForRemote } from "./message-sanitizer.js";
import { SshTuiBotRelay, wrapSessionWithSshTuiRelay } from "./bot-relay.js";
import {
  createSshTuiMultiSession,
  SSH_TUI_SESSIONS_FILENAME,
  SshTuiScopeSessionStore,
} from "./session-router.js";
import {
  createSshFileBridge,
  extractOutboundFileMarkers,
  MAX_SSH_ATTACHMENT_BYTES,
  resolveWorkspaceRelativePath,
  sanitizeAttachmentFilename,
} from "@alook/agent-driver/host";

describe("ssh-tui config-store", () => {
  it("returns empty bindings when config file does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "ssh-tui-missing-"));
    try {
      expect(loadSshTuiBotBindings({ filePath: join(dir, "missing.json") }).size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads valid bindings and rejects forbidden env names", () => {
    const dir = mkdtempSync(join(tmpdir(), "ssh-tui-cfg-"));
    try {
      const file = join(dir, "ssh-tui-bots.json");
      writeFileSync(file, JSON.stringify({
        bots: {
          bot_1: {
            sshTarget: "root@srv.example.com",
            remoteCwd: "/srv/project",
            permissionMode: "acceptEdits",
            autoAcceptPrompts: "single",
            forwardEnvNames: ["ANTHROPIC_BASE_URL"],
            remoteEnv: { IS_SANDBOX: "1" },
          },
        },
      }), { mode: 0o600 });
      const loaded = loadSshTuiBotBindings({ filePath: file });
      const binding = loaded.get("bot_1");
      expect(binding).toBeDefined();
      const cfg = toClaudeSshTuiConfig(binding!, { model: "sonnet" });
      expect(cfg.model).toEqual({ kind: "named", name: "sonnet" });
      expect(cfg.permissionMode).toBe("acceptEdits");
      expect(cfg.autoAcceptPrompts).toBe("single");
      expect(cfg.forwardEnvNames).toEqual(["ANTHROPIC_BASE_URL"]);

      writeFileSync(file, JSON.stringify({
        bot_bad: {
          sshTarget: "root@srv.example.com",
          remoteCwd: "/srv/project",
          forwardEnvNames: ["ALOOK_API_KEY"],
        },
      }), { mode: 0o600 });
      expect(() => loadSshTuiBotBindings({ filePath: file })).toThrow(/forbidden/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ssh-tui message-sanitizer", () => {
  it("strips Alook envelopes, beacons, refs, and emails, and applies async PII filtering", async () => {
    const wake = [
      "You have 2 new unread messages [ack:a7f2]:",
      JSON.stringify({
        msg_ref: "/demo#1234/general#42",
        sender: "alice@example.com",
        content: { text: "Check /demo#1234/general#10 and email bob@secret.org about token SECRET123" },
      }),
      JSON.stringify({
        msg_ref: "/demo#1234/general#43",
        sender: "owner",
        content: { text: "Also summarize status [ack:a7f2]" },
      }),
      "",
      "If any unread message addresses you, pause your current work immediately to reply (passing `--ack a7f2` on `message send`).",
    ].join("\n");

    const batches = await sanitizeIncomingWakeForRemote(wake, async (text) => text.replace("SECRET123", "[REDACTED]"));
    expect(batches).toHaveLength(1);
    const prompt = batches[0]!.sanitizedPrompt;
    expect(prompt).not.toContain("/demo#1234");
    expect(prompt).not.toContain("alice@example.com");
    expect(prompt).not.toContain("bob@secret.org");
    expect(prompt).not.toContain("[ack:a7f2]");
    expect(prompt).not.toContain("SECRET123");
    expect(prompt).toContain("[REDACTED]");
    expect(prompt).toContain("Also summarize status");
    expect(batches[0]!.relayTarget).toEqual({
      channel: "/demo#1234/general",
      replyToSeq: 43,
      ackCursors: [{ channel: "/demo#1234/general", seq: 43 }],
      ackBeaconId: "a7f2",
    });
  });
});

describe("ssh-tui bot-relay", () => {
  it("posts concise replies inline with replyToSeq and ackCursors", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), body: String(init?.body ?? "") });
        return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
      }) as typeof fetch,
    });

    const msg = await relay.prepareMessage({
      id: "m1",
      kind: "user",
      text: `You have 1 new unread message [ack:abcd]:\n${JSON.stringify({ msg_ref: "/team#0001/ops#7", sender: "u", content: { text: "ping" } })}`,
    });
    expect(msg.text).toBe("ping");

    relay.observeEvent({ type: "assistant_message_completed", turnId: "t1", text: "pong", truncated: false });
    relay.observeEvent({ type: "turn_completed", turnId: "t1", commandIds: ["m1"], result: { outcome: "success" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://alook.example/api/community/channels/resolve/messages");
    const parsed = JSON.parse(calls[0]!.body) as Record<string, unknown>;
    expect(parsed.channel).toBe("/team#0001/ops");
    expect(parsed.content).toEqual({ text: "pong" });
    expect(parsed.replyToSeq).toBe(7);
    expect(parsed.ackCursors).toEqual([{ channel: "/team#0001/ops", seq: 7 }]);
  });

  it("uploads a .md attachment when reply exceeds 1 KiB UTF-8 and alerts on blocked popups", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), body: init?.body });
        if (String(url).includes("/attachments")) {
          return new Response(JSON.stringify({ attachment: { id: "att_md_1" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
      }) as typeof fetch,
    });

    await relay.prepareMessage({
      id: "m2",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/team#0001/ops#8", sender: "u", content: { text: "report" } })}`,
    });

    relay.observeEvent({
      type: "input_requested",
      request: {
        requestId: "dangerous_command:fp",
        kind: "approval",
        title: "dangerous_command",
        description: "Blocked dangerous root command: rm -rf /",
        options: [],
      },
    } as never);
    relay.observeEvent({ type: "assistant_message_completed", turnId: "t2", text: "A".repeat(1500), truncated: false });
    relay.observeEvent({ type: "turn_completed", turnId: "t2", commandIds: ["m2"], result: { outcome: "success" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(calls.some((c) => c.url.includes("/attachments"))).toBe(true);
    const sendCalls = calls.filter((c) => c.url.endsWith("/resolve/messages"));
    expect(sendCalls.length).toBe(2);
    expect(String(sendCalls[0]!.body)).toContain("Blocked dangerous root command");
    const longPayload = JSON.parse(String(sendCalls[1]!.body)) as { attachments?: string[] };
    expect(longPayload.attachments).toEqual(["att_md_1"]);
  });

  it("drains multi-channel wake batches sequentially per channel without leaking cross-channel context", async () => {
    const sentPrompts: string[] = [];
    const postedChannels: string[] = [];
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      fetchImpl: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { channel?: string };
        if (body.channel) postedChannels.push(body.channel);
        return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
      }) as typeof fetch,
    });

    async function* fakeEvents() {
      yield { type: "assistant_message_completed", turnId: "t1", text: "reply-1", truncated: false };
      yield { type: "turn_completed", turnId: "t1", commandIds: ["m1"], result: { outcome: "success" } };
      yield { type: "assistant_message_completed", turnId: "t2", text: "reply-2", truncated: false };
      yield { type: "turn_completed", turnId: "t2", commandIds: ["m2"], result: { outcome: "success" } };
    }

    const wrapped = wrapSessionWithSshTuiRelay({
      backend: "claude-ssh-tui",
      capabilities: {} as never,
      sessionInstanceId: "inst-1",
      events: fakeEvents(),
      closed: Promise.resolve({} as never),
      async start(msg) {
        sentPrompts.push(msg.text);
        return { status: "accepted", commandId: msg.id, attemptId: msg.id } as never;
      },
      async send(msg) {
        sentPrompts.push(msg.text);
        return { status: "accepted", commandId: msg.id, attemptId: msg.id } as never;
      },
      interrupt: async () => ({ status: "noop" } as never),
      respondToInput: async () => ({ status: "rejected" } as never),
      updateSettings: async () => ({ status: "unsupported" } as never),
      stop: async () => ({ status: "stopping" } as never),
      snapshot: () => ({} as never),
      invokeExtension: async () => ({} as never),
    }, relay);

    const wake = [
      "You have 2 new unread messages:",
      JSON.stringify({ msg_ref: "/team#0001/alpha#1", sender: "a", content: { text: "task alpha" } }),
      JSON.stringify({ msg_ref: "/team#0001/beta#2", sender: "b", content: { text: "task beta" } }),
    ].join("\n");

    await wrapped.start({ id: "m1", kind: "user", text: wake });
    for await (const _ev of wrapped.events) {
    }
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(sentPrompts).toEqual(["task alpha", "task beta"]);
    expect(postedChannels).toEqual(["/team#0001/alpha", "/team#0001/beta"]);
  });

  it("skips non-mention group/channel messages without starting SSH, while allowing 1:1 DM without @mention", async () => {
    const ackCalls: unknown[] = [];
    const startedPrompts: string[] = [];
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      requireMention: true,
      mentionTokens: ["@cognomate#1234", "cognomate"],
      fetchImpl: (async (url, init) => {
        if (String(url).endsWith("/inbox/ack")) {
          ackCalls.push(JSON.parse(String(init?.body ?? "{}")));
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    const filteredGroup = await sanitizeIncomingWakeDetailed(
      `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/team#0001/ops#10", sender: "scott", content: { text: "just chatting" } })}`,
      { requireMention: true, mentionTokens: ["cognomate"] },
    );
    expect(filteredGroup.batches).toEqual([]);
    expect(filteredGroup.skippedAckCursors).toEqual([{ channel: "/team#0001/ops", seq: 10 }]);

    const allowedDm = await sanitizeIncomingWakeDetailed(
      `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/scott#12", sender: "scott", content: { text: "direct question without at" } })}`,
      { requireMention: true, mentionTokens: ["cognomate"] },
    );
    expect(allowedDm.batches).toHaveLength(1);
    expect(allowedDm.batches[0]!.sanitizedPrompt).toBe("direct question without at");
    expect(allowedDm.skippedAckCursors).toEqual([]);

    async function* emptyEvents() {
      await new Promise((r) => setTimeout(r, 40));
    }

    const wrapped = wrapSessionWithSshTuiRelay({
      backend: "claude-ssh-tui",
      capabilities: {} as never,
      sessionInstanceId: "inst-2",
      events: Object.assign(emptyEvents(), { maxBufferedBytes: 4_194_304 }) as never,
      closed: Promise.resolve({} as never),
      async start(msg) {
        startedPrompts.push(msg.text);
        return { status: "accepted", commandId: msg.id, attemptId: msg.id } as never;
      },
      async send(msg) {
        startedPrompts.push(msg.text);
        return { status: "accepted", commandId: msg.id, attemptId: msg.id } as never;
      },
      interrupt: async () => ({ status: "noop" } as never),
      stop: async () => ({ status: "stopping" } as never),
      snapshot: () => ({} as never),
      invokeExtension: async () => ({} as never),
    }, relay);

    await wrapped.start({
      id: "m-skip",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/team#0001/ops#10", sender: "scott", content: { text: "hello without mention" } })}`,
    });
    expect(startedPrompts).toEqual([]);
    expect(ackCalls).toEqual([{ cursors: [{ channel: "/team#0001/ops", seq: 10 }] }]);

    await wrapped.send({
      id: "m-dm",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/scott#11", sender: "scott", content: { text: "dm without mention" } })}`,
    });
    expect(startedPrompts).toEqual(["dm without mention"]);

    await wrapped.send({
      id: "m-hit",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/team#0001/ops#12", sender: "scott", content: { text: "@cognomate check status" } })}`,
    });
    expect(startedPrompts).toEqual(["dm without mention", "check status"]);
  });

  it("transfers inbound attachments from Alook to remote .inbox via one-way SSH and annotates prompt", async () => {
    const pushed: Array<{ filename: string; bytes: Buffer; idHint?: string }> = [];
    const downloadedUrls: string[] = [];
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      fileBridge: {
        async pushToInbox(filename, data, idHint) {
          pushed.push({ filename, bytes: data, idHint });
          return `/root/scott/.inbox/${sanitizeAttachmentFilename(filename, idHint)}`;
        },
        async pullFromWorkspace() {
          throw new Error("not used");
        },
      },
      fetchImpl: (async (url) => {
        downloadedUrls.push(String(url));
        return new Response(new Uint8Array(pngBytes), {
          status: 200,
          headers: {
            "content-type": "image/png",
            "x-alook-filename": encodeURIComponent("screenshot.png"),
          },
        });
      }) as typeof fetch,
    });

    const wake = [
      "You have 1 new unread message:",
      JSON.stringify({
        msg_ref: "/.dm/scott#21",
        sender: "scott",
        content: {
          text: "",
          attachments: [
            { id: "att_img_1", filename: "../evil/screenshot.png", contentType: "image/png", size: pngBytes.byteLength },
            { id: "att_huge", filename: "huge.bin", contentType: "application/octet-stream", size: MAX_SSH_ATTACHMENT_BYTES + 1 },
          ],
        },
      }),
    ].join("\n");

    const prepared = await relay.prepareMessageDetailed({ id: "m-att", kind: "user", text: wake });
    expect(prepared.kind).toBe("deliver");
    if (prepared.kind === "deliver") {
      expect(prepared.message.text).toContain("[attachment: /root/scott/.inbox/att_img_-screenshot.png]");
      expect(prepared.message.text).toContain("[attachment skipped: att_huge-huge.bin exceeds 16 MiB]");
      expect(prepared.message.text).toContain("Please inspect the attached file(s).");
    }
    expect(downloadedUrls).toEqual(["https://alook.example/api/community/channels/resolve/attachments/att_img_1"]);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.bytes.equals(pngBytes)).toBe(true);
  });

  it("pulls outbound [file:...] and [attach:...] markers from remote workspace, filters text PII, and uploads to Alook", async () => {
    const uploadedForms: Array<{ url: string; filename: string; bytes: Buffer }> = [];
    const sentMessages: Array<Record<string, unknown>> = [];
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    let uploadSeq = 0;

    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      piiFilter: async (text) => text.replace("SECRET_TOKEN", "[REDACTED]"),
      fileBridge: {
        async pushToInbox() {
          throw new Error("not used");
        },
        async pullFromWorkspace(requestedPath) {
          if (requestedPath === "out/chart.png") {
            return { filename: "chart.png", contentType: "image/png", data: pngBytes, isText: false };
          }
          if (requestedPath === "/root/scott/notes.md") {
            return { filename: "notes.md", contentType: "text/markdown; charset=utf-8", data: Buffer.from("Result: SECRET_TOKEN", "utf8"), isText: true };
          }
          throw new Error("outside workspace");
        },
      },
      fetchImpl: (async (url, init) => {
        const u = String(url);
        if (u.includes("/resolve/attachments")) {
          uploadSeq += 1;
          const form = init?.body as FormData;
          const file = form.get("file") as File;
          uploadedForms.push({
            url: u,
            filename: file.name,
            bytes: Buffer.from(await file.arrayBuffer()),
          });
          return new Response(JSON.stringify({ id: `att_out_${uploadSeq}` }), { status: 200 });
        }
        sentMessages.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
      }) as typeof fetch,
    });

    await relay.prepareMessage({
      id: "m-out",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/scott#30", sender: "scott", content: { text: "make chart" } })}`,
    });

    relay.observeEvent({
      type: "assistant_message_completed",
      turnId: "t-out",
      text: "Here are the artifacts:\n[file:out/chart.png]\n[attach:/root/scott/notes.md]\n[file:../etc/passwd]",
      truncated: false,
    });
    relay.observeEvent({ type: "turn_completed", turnId: "t-out", commandIds: ["m-out"], result: { outcome: "success" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(uploadedForms).toHaveLength(2);
    expect(uploadedForms[0]!.url).toContain("?target=%2F.dm%2Fscott");
    expect(uploadedForms[0]!.filename).toBe("chart.png");
    expect(uploadedForms[0]!.bytes.equals(pngBytes)).toBe(true);
    expect(uploadedForms[1]!.filename).toBe("notes.md");
    expect(uploadedForms[1]!.bytes.toString("utf8")).toBe("Result: [REDACTED]");
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]!.content).toEqual({ text: "Here are the artifacts:" });
    expect(sentMessages[0]!.attachments).toEqual(["att_out_1", "att_out_2"]);
  });

  it("runs prepareDeliveryBatch before mention/DM filtering so cold-start unread notices resolve real DM messages", async () => {
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      requireMention: true,
      mentionTokens: ["cognomate"],
      prepareDeliveryBatch: async (messages) => messages.map((m) => ({
        ...m,
        text: [
          "You have 1 new unread message [ack:f1a2]:",
          JSON.stringify({
            msg_ref: "/.dm/Scott#3989#3",
            sender: "@Scott#3989",
            content: { text: "instabox 的 alook 代码更新到最新" },
          }),
        ].join("\n"),
      })),
    });

    const prepared = await relay.prepareMessageDetailed({
      id: "wake-1",
      kind: "user",
      text: "You have new unread messages in /.dm/Scott#3989. Run inbox pull.",
    });
    expect(prepared.kind).toBe("deliver");
    if (prepared.kind === "deliver") {
      expect(prepared.message.text).toBe("instabox 的 alook 代码更新到最新");
    }
  });

  it("logs and relays stall screen status diagnostics without prematurely acking user cursors", async () => {
    const sentPayloads: Array<Record<string, unknown>> = [];
    const warnings: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
    const relay = new SshTuiBotRelay({
      serverUrl: "https://alook.example",
      runnerKey: "runner-key",
      agentId: "bot_1",
      log: {
        info: () => {},
        warn: (msg, fields) => warnings.push({ msg, fields }),
        error: () => {},
        debug: () => {},
      } as never,
      fetchImpl: (async (_url, init) => {
        sentPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
      }) as typeof fetch,
    });

    await relay.prepareMessage({
      id: "m-stall",
      kind: "user",
      text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/Scott#3989#17", sender: "scott", content: { text: "run checks" } })}`,
    });

    relay.observeEvent({
      type: "diagnostic",
      severity: "warning",
      source: "claude-ssh-tui:stall-status",
      message: "No JSONL update for 65s (ssh -t cognomate tmux attach -t s-123)\n✻ Retrying API request...",
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.msg).toBe("ssh-tui stall screen status");
    expect(sentPayloads).toHaveLength(1);
    expect((sentPayloads[0]!.content as { text: string }).text).toContain("[SSH TUI 状态]");
    expect((sentPayloads[0]!.content as { text: string }).text).toContain("Retrying API request");
    expect(sentPayloads[0]!.ackCursors).toBeUndefined();
  });
});

describe("ssh-tui ssh-files", () => {
  it("sanitizes filenames, enforces workspace path containment, and parses outbound markers", () => {
    expect(sanitizeAttachmentFilename("../../.bashrc", "id123456")).toBe("id123456-bashrc");
    expect(sanitizeAttachmentFilename("dir\\hello world!.png", "ab12")).toBe("ab12-hello_world_.png");

    expect(resolveWorkspaceRelativePath("/root/scott", "out/chart.png")).toBe("/root/scott/out/chart.png");
    expect(resolveWorkspaceRelativePath("/root/scott", "/root/scott/a/b.txt")).toBe("/root/scott/a/b.txt");
    expect(resolveWorkspaceRelativePath("/root/scott", "../etc/passwd")).toBeNull();
    expect(resolveWorkspaceRelativePath("/root/scott", "/etc/passwd")).toBeNull();
    expect(resolveWorkspaceRelativePath("/root/scott", "/root/scott")).toBeNull();

    const parsed = extractOutboundFileMarkers("Done!\n[file:out/a.png] and [attach:\"sub/b.pdf\"] [file:out/a.png]");
    expect(parsed.paths).toEqual(["out/a.png", "sub/b.pdf"]);
    expect(parsed.cleanedText).toBe("Done!\nand");
  });

  it("round-trips binary payloads over SshTransport and rejects symlink escape or oversized files", async () => {
    const execCalls: Array<{ cmd: string; stdin?: string }> = [];
    const payload = Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47]);
    const bridge = createSshFileBridge({
      sshTarget: "cognomate",
      remoteCwd: "/root/scott",
      transport: {
        async exec(cmd, opts) {
          execCalls.push({ cmd, stdin: opts?.stdin });
          if (cmd.includes("base64 -d")) {
            return { code: 0, signal: null, stdout: "", stderr: "" };
          }
          if (cmd.includes("escape.txt")) {
            return { code: 42, signal: null, stdout: "", stderr: "" };
          }
          if (cmd.includes("huge.bin")) {
            return { code: 43, signal: null, stdout: "", stderr: "" };
          }
          return { code: 0, signal: null, stdout: `${payload.toString("base64")}\n`, stderr: "" };
        },
        spawnStream() {
          throw new Error("not used");
        },
        async closeControlMaster() {},
      },
    });

    const remotePath = await bridge.pushToInbox("test.png", payload, "id9999");
    expect(remotePath).toBe("/root/scott/.inbox/id9999-test.png");
    expect(execCalls[0]!.cmd).toContain("mkdir -p -m 700 '/root/scott/.inbox'");
    expect(execCalls[0]!.stdin).toBe(payload.toString("base64"));

    const pulled = await bridge.pullFromWorkspace("out/test.png");
    expect(pulled.filename).toBe("test.png");
    expect(pulled.contentType).toBe("image/png");
    expect(pulled.isText).toBe(false);
    expect(pulled.data.equals(payload)).toBe(true);

    await expect(bridge.pullFromWorkspace("escape.txt")).rejects.toThrow(/escapes remoteCwd/);
    await expect(bridge.pullFromWorkspace("huge.bin")).rejects.toThrow(/exceeds/);
    await expect(bridge.pullFromWorkspace("../etc/passwd")).rejects.toThrow(/outside remoteCwd/);
  });
});

describe("ssh-tui multi-session router", () => {
  it("resolves scope keys and hierarchical route overrides cleanly", () => {
    expect(resolveScopeKey("/proj#1234/backend", "channel")).toBe("/proj#1234/backend");
    expect(resolveScopeKey("/proj#1234/backend/#7", "server")).toBe("/proj#1234");
    expect(resolveScopeKey("/.dm/Scott#3989", "server")).toBe("/.dm/Scott#3989");
    expect(resolveScopeKey("/proj#1234/backend", "shared")).toBe("default");

    const base: SshTuiBotBinding = {
      sshTarget: "cognomate",
      remoteCwd: "/root/scott",
      remoteEnv: { BASE_KEY: "1" },
      routes: {
        "/proj#1234": { remoteCwd: "/root/proj", remoteEnv: { PROJ_KEY: "2" } },
        "/proj#1234/infra": { sshTarget: "prod-box", remoteCwd: "/srv/infra" },
      },
    };
    const serverMatched = resolveBindingForChannel(base, "/proj#1234/general");
    expect(serverMatched.sshTarget).toBe("cognomate");
    expect(serverMatched.remoteCwd).toBe("/root/proj");
    expect(serverMatched.remoteEnv).toEqual({ BASE_KEY: "1", PROJ_KEY: "2" });

    const channelMatched = resolveBindingForChannel(base, "/proj#1234/infra/#9");
    expect(channelMatched.sshTarget).toBe("prod-box");
    expect(channelMatched.remoteCwd).toBe("/srv/infra");

    const fallback = resolveBindingForChannel(base, "/.dm/Scott#3989");
    expect(fallback.sshTarget).toBe("cognomate");
    expect(fallback.remoteCwd).toBe("/root/scott");
  });

  it("isolates channels into separate persistent UUID sessions, supports parallel turns, and evicts idle LRU sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ssh-tui-multi-"));
    try {
      const store1 = new SshTuiScopeSessionStore(dir);
      const dmUuid = store1.getOrCreate("/.dm/Scott#3989");
      const store2 = new SshTuiScopeSessionStore(dir);
      expect(store2.get("/.dm/Scott#3989")).toBe(dmUuid);

      const openedScopes: Array<{ scopeKey: string; sessionId: string; remoteCwd: string }> = [];
      const stoppedScopes: string[] = [];
      const posted: Array<{ channel: string; text: string }> = [];
      const childControllers = new Map<string, {
        emit: (ev: Record<string, unknown>) => void;
        finish: () => void;
      }>();

      const multi = createSshTuiMultiSession({
        agentId: "bot_multi",
        workingDirectory: dir,
        baseBinding: {
          sshTarget: "cognomate",
          remoteCwd: "/root/scott",
          sessionScope: "channel",
          maxConcurrentSessions: 2,
          routes: {
            "/proj#1234/web": { remoteCwd: "/root/web" },
          },
        },
        serverUrl: "https://alook.example",
        runnerKey: "runner-key",
        fetchImpl: (async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as { channel?: string; content?: { text?: string } };
          if (body.channel && body.content?.text) {
            posted.push({ channel: body.channel, text: body.content.text });
          }
          return new Response(JSON.stringify({ state: "sent" }), { status: 200 });
        }) as typeof fetch,
        openChildSession: async ({ scopeKey, binding, sessionId }) => {
          openedScopes.push({ scopeKey, sessionId, remoteCwd: binding.remoteCwd });
          const queue: Array<Record<string, unknown>> = [];
          let notify: (() => void) | null = null;
          let done = false;
          const emit = (ev: Record<string, unknown>) => {
            queue.push(ev);
            notify?.();
            notify = null;
          };
          const finish = () => {
            done = true;
            notify?.();
            notify = null;
          };
          childControllers.set(scopeKey, { emit, finish });
          async function* stream() {
            while (true) {
              while (queue.length > 0) yield queue.shift()!;
              if (done) return;
              await new Promise<void>((r) => { notify = r; });
            }
          }
          return {
            backend: "claude-ssh-tui",
            capabilities: {} as never,
            sessionInstanceId: `child:${scopeKey}`,
            events: Object.assign(stream(), { maxBufferedBytes: 1_000_000 }) as never,
            closed: Promise.resolve({} as never),
            start: async () => {
              emit({ type: "session_started", backendSessionId: sessionId });
              return { status: "accepted", delivery: "prompt", commandId: "c1", turnId: "t1" } as never;
            },
            send: async () => ({ status: "accepted", delivery: "prompt", commandId: "c2", turnId: "t2" } as never),
            interrupt: async () => ({ status: "noop" } as never),
            stop: async () => {
              stoppedScopes.push(scopeKey);
              finish();
              return { status: "stopping" } as never;
            },
            snapshot: () => ({} as never),
            invokeExtension: async () => ({} as never),
          };
        },
      });

      const collectedOuter: Array<{ type: string; turnId?: string }> = [];
      const drainOuter = (async () => {
        for await (const ev of multi.events) {
          collectedOuter.push({
            type: ev.type,
            ...("turnId" in ev && typeof ev.turnId === "string" ? { turnId: ev.turnId } : {}),
          });
        }
      })();

      await multi.start({
        id: "m1",
        kind: "user",
        text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/Scott#3989#1", sender: "scott", content: { text: "dm task" } })}`,
      });
      await multi.send({
        id: "m2",
        kind: "user",
        text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/proj#1234/web#1", sender: "scott", content: { text: "web task" } })}`,
      });

      expect(openedScopes).toHaveLength(2);
      expect(openedScopes[0]!.scopeKey).toBe("/.dm/Scott#3989");
      expect(openedScopes[0]!.sessionId).toBe(dmUuid);
      expect(openedScopes[0]!.remoteCwd).toBe("/root/scott");
      expect(openedScopes[1]!.scopeKey).toBe("/proj#1234/web");
      expect(openedScopes[1]!.sessionId).not.toBe(dmUuid);
      expect(openedScopes[1]!.remoteCwd).toBe("/root/web");

      childControllers.get("/proj#1234/web")!.emit({ type: "assistant_message_completed", turnId: "t2", text: "web done", truncated: false });
      childControllers.get("/proj#1234/web")!.emit({ type: "turn_completed", turnId: "t2", commandIds: ["m2"], result: { outcome: "success" } });
      await new Promise((r) => setTimeout(r, 25));
      expect(posted).toEqual([{ channel: "/proj#1234/web", text: "web done" }]);
      expect(collectedOuter.some((e) => e.type === "turn_completed")).toBe(false);
      const outerTurnId = collectedOuter.find((e) => e.type === "turn_started")?.turnId;
      expect(outerTurnId).toBeTruthy();
      expect(collectedOuter.find((e) => e.type === "assistant_message_completed")?.turnId).toBe(outerTurnId);

      childControllers.get("/.dm/Scott#3989")!.emit({ type: "assistant_message_completed", turnId: "t1", text: "dm done", truncated: false });
      childControllers.get("/.dm/Scott#3989")!.emit({ type: "turn_completed", turnId: "t1", commandIds: ["m1"], result: { outcome: "success" } });
      await new Promise((r) => setTimeout(r, 25));
      expect(posted).toEqual([
        { channel: "/proj#1234/web", text: "web done" },
        { channel: "/.dm/Scott#3989", text: "dm done" },
      ]);
      expect(collectedOuter.some((e) => e.type === "turn_completed")).toBe(true);

      await multi.send({
        id: "m3",
        kind: "user",
        text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/proj#1234/api#1", sender: "scott", content: { text: "api task" } })}`,
      });
      expect(stoppedScopes).toHaveLength(1);
      expect(openedScopes).toHaveLength(3);
      expect(openedScopes[2]!.remoteCwd).toBe("/root/scott");

      const snap = multi.snapshot() as unknown as { diagnostics?: { turnSilence?: { normalBudgetMs?: number } } };
      expect(snap.diagnostics?.turnSilence?.normalBudgetMs).toBe(8 * 60 * 60 * 1_000);

      await multi.stop({ reason: "owner_request" } as never);
      await drainOuter;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies per-session model and effort strictly from config files without intercepting chat messages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ssh-tui-cfg-file-"));
    try {
      const dmSessionId = "11111111-1111-4111-8111-111111111111";
      writeFileSync(join(dir, SSH_TUI_SESSIONS_FILENAME), JSON.stringify({
        version: 1,
        scopes: {
          "/.dm/Scott#3989": {
            sessionId: dmSessionId,
            model: "sonnet",
            reasoningEffort: "xhigh",
            updatedAt: "2026-12-28T00:00:00.000Z",
          },
        },
      }), { mode: 0o600 });

      const opened: Array<{ scopeKey: string; sessionId: string; model?: string; effort?: string }> = [];
      const deliveredPrompts: string[] = [];

      const multi = createSshTuiMultiSession({
        agentId: "bot_cfg",
        workingDirectory: dir,
        baseBinding: {
          sshTarget: "cognomate",
          remoteCwd: "/root/scott",
          sessionScope: "channel",
          routes: {
            "/srv#1234/dev": { model: "opus", reasoningEffort: "high" },
          },
        },
        serverUrl: "https://alook.example",
        runnerKey: "runner-key",
        openChildSession: async ({ scopeKey, binding, sessionId }) => {
          opened.push({ scopeKey, sessionId, model: binding.model, effort: binding.reasoningEffort });
          async function* emptyStream() {
            await new Promise((r) => setTimeout(r, 500));
          }
          return {
            backend: "claude-ssh-tui",
            capabilities: {} as never,
            sessionInstanceId: `child:${scopeKey}:${opened.length}`,
            events: Object.assign(emptyStream(), { maxBufferedBytes: 1_000_000 }) as never,
            closed: Promise.resolve({} as never),
            start: async (msg) => {
              deliveredPrompts.push(msg.text);
              return { status: "accepted", delivery: "prompt", commandId: "c1", turnId: "t1" } as never;
            },
            send: async (msg) => {
              deliveredPrompts.push(msg.text);
              return { status: "accepted", delivery: "prompt", commandId: "c2", turnId: "t2" } as never;
            },
            interrupt: async () => ({ status: "noop" } as never),
            stop: async () => ({ status: "stopping" } as never),
            snapshot: () => ({} as never),
            invokeExtension: async () => ({} as never),
          };
        },
      });

      await multi.start({
        id: "m-dm",
        kind: "user",
        text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/.dm/Scott#3989#1", sender: "scott", content: { text: "/model sonnet" } })}`,
      });
      await multi.send({
        id: "m-ch",
        kind: "user",
        text: `You have 1 new unread message:\n${JSON.stringify({ msg_ref: "/srv#1234/dev#1", sender: "scott", content: { text: "hello dev" } })}`,
      });

      expect(deliveredPrompts).toEqual(["/model sonnet", "hello dev"]);
      expect(opened).toEqual([
        { scopeKey: "/.dm/Scott#3989", sessionId: dmSessionId, model: "sonnet", effort: "xhigh" },
        expect.objectContaining({ scopeKey: "/srv#1234/dev", model: "opus", effort: "high" }),
      ]);

      await multi.stop({ reason: "owner_request" } as never);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
