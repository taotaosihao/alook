import { Command } from "commander";
import { expect, it, vi } from "vitest";
import type { ServerApi } from "../server/contract.js";
import type { CliInputStream } from "./cli-runtime.js";
import { registerNoteCommands } from "./note.js";

async function run(args: string[], input = "") {
  const calls: Array<[string, unknown]> = [];
  const method = (name: string) => vi.fn(async (req: unknown) => { calls.push([name, req]); return { ok: true }; });
  const api = Object.fromEntries(["noteList", "noteTags", "noteGet", "noteAdd", "noteUpdate"].map((name) => [name, method(name)])) as unknown as ServerApi;
  const stdin = (async function* () { yield input; })() as unknown as CliInputStream;
  const program = new Command().exitOverride();
  registerNoteCommands(program, () => api, () => {}, stdin);
  await program.parseAsync(["note", ...args], { from: "user" });
  return calls[0];
}

it("saves a bot's organized version from standard input", async () => {
  expect(await run(["save", "note_1", "--title", "标题", "--tag", "a", "--tag", "b", "--kind", "bookmark", "--url", "https://example.com", "--stdin"], "- 要点\n")).toEqual(["noteUpdate", {
    id: "note_1", patch: { title: "标题", content: "- 要点\n", kind: "bookmark", tags: ["a", "b"], sourceUrl: "https://example.com" },
  }]);
});

it("lists, reads, adds and archives", async () => {
  expect(await run(["list", "--query", "茶", "--tag", "x"])).toEqual(["noteList", { view: "all", query: "茶", tag: "x" }]);
  expect(await run(["tags"])).toEqual(["noteTags", undefined]);
  expect(await run(["get", "note_1"])).toEqual(["noteGet", { id: "note_1" }]);
  expect(await run(["add", "--title", "t", "--content", "c"])).toEqual(["noteAdd", { title: "t", content: "c" }]);
  expect(await run(["archive", "note_1"])).toEqual(["noteUpdate", { id: "note_1", patch: { archived: true } }]);
  expect(await run(["restore", "note_1"])).toEqual(["noteUpdate", { id: "note_1", patch: { archived: false } }]);
});

it("refuses unknown kinds and two sources for the text", async () => {
  await expect(run(["save", "note_1", "--kind", "todo"])).rejects.toThrow("--kind must be one of");
  await expect(run(["list", "--view", "mine"])).rejects.toThrow("--view must be one of");
  await expect(run(["save", "note_1", "--content", "a", "--stdin"], "b")).rejects.toThrow("exclusive");
});
