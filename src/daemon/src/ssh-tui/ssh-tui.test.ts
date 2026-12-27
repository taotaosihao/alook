import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSshTuiBotBindings, toClaudeSshTuiConfig } from "./config-store.js";
import { sanitizeIncomingWakeDetailed, sanitizeIncomingWakeForRemote } from "./message-sanitizer.js";
import { SshTuiBotRelay, wrapSessionWithSshTuiRelay } from "./bot-relay.js";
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
