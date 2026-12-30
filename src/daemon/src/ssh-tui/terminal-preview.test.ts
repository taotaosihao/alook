import {
  TERMINAL_FILE_INLINE_MAX_BYTES,
  TERMINAL_PREVIEW_MAX_CHARS,
  TerminalFilesResponseSchema,
  TerminalPreviewResponseSchema,
} from "@alook/shared";
import { expect, it, vi } from "vitest";
import type { SshTuiBotBinding } from "./config-store.js";
import { scopedLaunchId, SshTuiTerminals } from "./terminal-preview.js";

const base: SshTuiBotBinding = { sshTarget: "dev", remoteCwd: "/work" };

function terminals(binding: SshTuiBotBinding | undefined, screen: () => Promise<string | null> = async () => "ready") {
  const read = vi.fn(async (_source: unknown, _launchId: string) => screen());
  return { read, terminals: new SshTuiTerminals(() => binding, read) };
}

it("looks at the session that belongs to the chat", async () => {
  const routed = { ...base, routes: { "/team/ops": { sshTarget: "ops" } } };
  const channel = terminals(routed);
  await channel.terminals.preview("bot", "/team/dev/#7");
  await channel.terminals.preview("bot", "/team/ops");
  expect(channel.read.mock.calls).toEqual([
    [expect.objectContaining({ sshTarget: "dev" }), "bot:/team/dev/#7"],
    [expect.objectContaining({ sshTarget: "ops" }), "bot:/team/ops"],
  ]);

  const server = terminals({ ...base, sessionScope: "server" });
  await server.terminals.preview("bot", "/team/dev");
  expect(server.read).toHaveBeenLastCalledWith(expect.anything(), "bot:/team");

  const shared = terminals({ ...routed, sessionScope: "shared" });
  shared.terminals.sharedOpened("bot", "launch-2");
  await shared.terminals.preview("bot", "/team/ops");
  expect(shared.read).toHaveBeenLastCalledWith(expect.objectContaining({ sshTarget: "dev" }), "launch-2");
});

it("says why there is no screen", async () => {
  await expect(terminals(undefined).terminals.preview("bot", "/team/dev")).resolves.toEqual({ state: "not_configured" });
  await expect(terminals(base, async () => null).terminals.preview("bot", "/team/dev")).resolves.toEqual({ state: "idle" });
  await expect(terminals(base, async () => { throw new Error("no route"); }).terminals.preview("bot", "/team/dev")).resolves.toEqual({ state: "unreachable" });
});

it("keeps the end of a very long screen and drops the empty rows below it", async () => {
  await expect(terminals(base, async () => "one\ntwo\n\n\n").terminals.preview("bot", "/a/b")).resolves.toEqual({ state: "live", screen: "one\ntwo" });
  const long = `${"x".repeat(99)}\n`.repeat(TERMINAL_PREVIEW_MAX_CHARS / 50) + "end";
  const reply = TerminalPreviewResponseSchema.parse(await terminals(base, async () => long).terminals.preview("bot", "/a/b"));
  const screen = reply.state === "live" ? reply.screen : "";
  expect(screen.startsWith("x".repeat(99) + "\n")).toBe(true);
  expect(screen.endsWith("\nend")).toBe(true);
});

it("lists remote workspace files and routes small vs large reads safely", async () => {
  const smallData = Buffer.from("<h1>demo</h1>", "utf8");
  const largeData = Buffer.alloc(TERMINAL_FILE_INLINE_MAX_BYTES + 1024, 0x41);
  const uploadDeviceFile = vi.fn(async () => "df_large_1");

  const t = new SshTuiTerminals(
    (id) => (id === "bot" ? base : undefined),
    async () => "ready",
    () => ({
      async pushToInbox() {
        return "/work/.inbox/x";
      },
      async listWorkspace(subPath) {
        if (subPath === "../etc") throw new Error("Directory path outside remoteCwd");
        return {
          rootPath: "/work",
          currentPath: subPath ? `/work/${subPath}` : "/work",
          entries: [
            { name: "out", path: "/work/out", kind: "dir", size: 0, mtimeMs: 2000 },
            { name: "demo.html", path: "/work/demo.html", kind: "file", size: smallData.byteLength, mtimeMs: 1000 },
          ],
        };
      },
      async pullFromWorkspace(requestedPath) {
        if (requestedPath.includes("big.zip")) {
          return { filename: "big.zip", contentType: "application/zip", data: largeData, isText: false };
        }
        return { filename: "demo.html", contentType: "text/html; charset=utf-8", data: smallData, isText: true };
      },
    }),
  );

  const listRes = TerminalFilesResponseSchema.parse(await t.listFiles("bot", "/team/dev"));
  expect(listRes.state).toBe("list");
  if (listRes.state === "list") {
    expect(listRes.entries.map((e) => e.name)).toEqual(["out", "demo.html"]);
  }

  await expect(t.listFiles("bot", "/team/dev", "../etc")).resolves.toEqual({ state: "outside_workspace" });
  await expect(t.listFiles("missing", "/team/dev")).resolves.toEqual({ state: "not_configured" });

  const smallRes = TerminalFilesResponseSchema.parse(await t.readFile("bot", "/team/dev", "/work/demo.html", uploadDeviceFile));
  expect(smallRes).toEqual({
    state: "file",
    filename: "demo.html",
    contentType: "text/html; charset=utf-8",
    size: smallData.byteLength,
    dataBase64: smallData.toString("base64"),
  });
  expect(uploadDeviceFile).not.toHaveBeenCalled();

  const largeRes = TerminalFilesResponseSchema.parse(await t.readFile("bot", "/team/dev", "/work/big.zip", uploadDeviceFile));
  expect(largeRes).toEqual({
    state: "device_file",
    fileId: "df_large_1",
    filename: "big.zip",
    contentType: "application/zip",
    size: largeData.byteLength,
  });
  expect(uploadDeviceFile).toHaveBeenCalledTimes(1);
});

it("sendInput delivers text and keys to the channel session and returns updated screen or idle", async () => {
  const sent: Array<{ launchId: string; text?: string; key?: string; submit?: boolean }> = [];
  let live = true;
  const t = new SshTuiTerminals(
    (id) => (id === "bot" ? base : undefined),
    async () => "ready",
    undefined,
    async (_source, launchId, input) => {
      sent.push({ launchId, text: input.text, key: input.key, submit: input.submit });
      return live ? "❯ after input\n\n" : null;
    },
  );

  await expect(t.sendInput("bot", "/team/dev", { text: "/status", submit: true })).resolves.toEqual({
    state: "ok",
    screen: "❯ after input",
  });
  expect(sent).toEqual([{ launchId: scopedLaunchId("bot", "/team/dev"), text: "/status", key: undefined, submit: true }]);

  live = false;
  await expect(t.sendInput("bot", "/team/dev", { key: "C-c" })).resolves.toEqual({ state: "idle" });
  await expect(t.sendInput("missing", "/team/dev", { key: "Enter" })).resolves.toEqual({ state: "not_configured" });
});

it("statFile and readFileChunk stream arbitrary-size files without size limits", async () => {
  const chunkBuf = Buffer.from("resumable-slice");
  const t = new SshTuiTerminals(
    (id) => (id === "bot" ? base : undefined),
    async () => "ready",
    () => ({
      async pushToInbox() { return "/work/.inbox/x"; },
      async pullFromWorkspace() { throw new Error("unused"); },
      async statWorkspaceFile(requestedPath) {
        if (requestedPath === "../secret") throw new Error("File path outside remoteCwd");
        return { filename: "archive.tar.gz", contentType: "application/gzip", size: 5_000_000_000, mtimeMs: 1700000000000, etag: "1-5000000000-1700000000000" };
      },
      async readWorkspaceChunk(_requestedPath, offset) {
        return { offset, length: chunkBuf.byteLength, totalSize: 5_000_000_000, mtimeMs: 1700000000000, data: chunkBuf };
      },
    }),
  );

  const statRes = TerminalFilesResponseSchema.parse(await t.statFile("bot", "/team/dev", "archive.tar.gz"));
  expect(statRes).toEqual({
    state: "stat",
    filename: "archive.tar.gz",
    contentType: "application/gzip",
    size: 5_000_000_000,
    mtimeMs: 1700000000000,
    etag: "1-5000000000-1700000000000",
  });
  await expect(t.statFile("bot", "/team/dev", "../secret")).resolves.toEqual({ state: "outside_workspace" });

  const chunkRes = TerminalFilesResponseSchema.parse(await t.readFileChunk("bot", "/team/dev", "archive.tar.gz", 1048576, 524288));
  expect(chunkRes).toEqual({
    state: "chunk",
    offset: 1048576,
    length: chunkBuf.byteLength,
    totalSize: 5_000_000_000,
    mtimeMs: 1700000000000,
    dataBase64: chunkBuf.toString("base64"),
  });
});
