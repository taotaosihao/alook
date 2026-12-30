import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_BACKEND_IDS } from "@alook/agent-driver";
import { MEETING_RUNTIMES } from "@alook/shared/community-meeting";
import { afterEach, expect, it, vi } from "vitest";
import { createLogger } from "../logger.js";
import { createLookOnlyRuntime } from "../look-only/runtime.js";
import { createDaemonMeetings } from "./index.js";

const open = vi.hoisted(() => vi.fn());
vi.mock("../look-only/open-session.js", () => ({ openLookOnlySession: open }));

let server: Server | undefined;
const home = mkdtempSync(join(tmpdir(), "alook-meetings-test-"));
afterEach(() => { server?.close(); rmSync(home, { recursive: true, force: true }); });

it("offers meetings only to runtimes that exist", () => {
  expect(BUILTIN_BACKEND_IDS).toEqual(expect.arrayContaining([...MEETING_RUNTIMES]));
});

it("takes part with a bot that has done nothing yet on this computer, with its current settings", async () => {
  const asked: { path?: string; key?: string }[] = [];
  server = createServer((request, response) => {
    asked.push({ path: request.url, key: request.headers.authorization });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ role: "lead", meeting: { id: "meet_1", title: "", projectPath: "", language: "zh", ended: false, startedAt: "2026-12-28T10:00:00.000Z", speakers: {} }, upTo: 1, lines: [] }));
  });
  await new Promise<void>((resolve) => { server!.listen(0, "127.0.0.1", resolve); });
  const opened = new Promise<{ directory: string; runtimeConfig: { runtime: string; model: unknown } }>((resolve) => {
    open.mockImplementation((input: never) => { resolve(input); return Promise.reject(new Error("enough")); });
  });
  const stop = new AbortController();
  const log = createLogger({ header: "test", level: "silent" } as never);
  const meetings = createDaemonMeetings({
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    runtime: createLookOnlyRuntime({
      listBots: () => Promise.resolve([{ id: "bot", name: "Coder", discriminator: "0001", runtime: "codex-cli", modelName: "new-model" }]),
      worksElsewhere: () => false,
      ensureAgentWorkdir: () => home,
      recordTokenUsage: () => undefined,
      log,
    }, "meeting"),
    enroll: (agentId) => Promise.resolve(`key-of-${agentId}`),
    picturesDirectory: join(home, "pictures"),
    hidePrivate: (_agentId, text) => Promise.resolve(text),
    stopSignal: stop.signal,
    log,
  });
  expect(meetings.wake({ meetingId: "meet_1", botUserId: "bot", projectPath: "" })).toBe("listening");
  expect(await opened).toMatchObject({ directory: home, runtimeConfig: { runtime: "codex-cli" } });
  expect(JSON.stringify((await opened).runtimeConfig.model)).toContain("new-model");
  expect(asked[0]).toEqual({ path: "/api/community/meetings/meet_1/work", key: "Bearer key-of-bot" });
  stop.abort();
  await meetings.closeAll();
});
