import { TERMINAL_PREVIEW_MAX_CHARS, TerminalPreviewResponseSchema } from "@alook/shared";
import { expect, it, vi } from "vitest";
import type { SshTuiBotBinding } from "./config-store.js";
import { SshTuiTerminals } from "./terminal-preview.js";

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
