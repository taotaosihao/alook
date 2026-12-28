import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScreenStepReply } from "@alook/shared/screen-model";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServerApi } from "../server/contract.js";
import { setApiForTesting } from "./cli-runtime.js";
import { main } from "./index.js";

let dir: string;
const screen = { package: "com.example", full: true, changed: true, nodes: [{ id: "e1", type: "Button", text: "下一页" }] };
const click: ScreenStepReply = { action: { action: "click", id: "e1" }, ownerSeq: 1 };
const done: ScreenStepReply = { action: { action: "done", summary: "到了" }, ownerSeq: 1 };
const step = vi.fn<NonNullable<ServerApi["screenStep"]>>();
const tool = vi.fn<NonNullable<ServerApi["phoneToolCall"]>>();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "screen-test-"));
  vi.stubEnv("ALOOK_HOME", dir);
  vi.stubEnv("ALOOK_AGENT_ID", "bot-1");
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process.stdout, "write").mockImplementation((text) => { printed.push(String(text)); return true; });
  step.mockReset();
  tool.mockReset().mockResolvedValue({ callId: "c", result: screen });
  setApiForTesting({
    phoneTargets: async () => ({ machines: [{ id: "m1", status: "online" }] }), phoneToolCall: tool, screenStep: step,
  } as unknown as ServerApi);
});
afterEach(async () => {
  setApiForTesting(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const printed: string[] = [];

/** Runs may overlap, so each takes its own result by what was printed last when it returns. */
async function run(...args: string[]) {
  await main(["screen", ...args]);
  return JSON.parse(printed.at(-1)!);
}

it("saves an interrupted part, continues it, and gives its result to the next part", async () => {
  step.mockResolvedValueOnce(click).mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 403 }));
  const first = await run("do", "找到张三");
  const id = first.success.task as string;
  expect(first).toMatchObject({ success: { status: "interrupted", steps: ['click "下一页" → ok'] }, hint: expect.stringContaining(`continue ${id}`) });

  step.mockResolvedValueOnce(done);
  expect((await run("continue", id)).success).toMatchObject({ task: id, status: "done", steps: ['click "下一页" → ok'] });
  expect(step.mock.calls.at(-1)![0].request.history).toEqual(['click "下一页" → ok']);
  expect((await run("continue", id)).error).toMatch(/finished/);

  step.mockResolvedValueOnce(done);
  await run("do", "打开聊天", "--task", id);
  expect(step.mock.calls.at(-1)![0].request).toMatchObject({ goal: "打开聊天", history: [], progress: ["找到张三 → done: 到了"] });
  expect((await run("tasks")).success.tasks).toEqual([expect.objectContaining({ id, goal: "打开聊天", status: "done" })]);
  const file = join(dir, "screen-tasks", "bot-1", `${id}.json`);
  expect((await stat(file)).mode & 0o077).toBe(0);
});

it("lets one task use a device at a time, frees a lock left by a dead process, and stops on request", async () => {
  let id = "";
  step.mockImplementationOnce(async () => {
    expect((await run("do", "别的")).error).toMatch(/Another screen task/);
    id = (await run("tasks")).success.tasks[0].id;
    expect((await run("stop", id)).success).toEqual({ task: id, stopping: true });
    return click;
  });
  expect((await run("do", "翻页")).success.status).toBe("stopped");
  expect(tool.mock.calls.map(([call]) => call.tool)).toEqual(["screen_read"]);

  await writeFile(join(dir, "screen-tasks", "m1.lock"), JSON.stringify({ pid: 2 ** 30, since: Date.now() }));
  step.mockResolvedValueOnce(done);
  expect((await run("continue", id)).success.status).toBe("done");
  expect((await readdir(join(dir, "screen-tasks"))).sort()).toEqual(["bot-1"]);

  // The number of a process that ended long ago can belong to another one by now.
  await writeFile(join(dir, "screen-tasks", "m1.lock"), JSON.stringify({ pid: process.pid, since: Date.now() - 2 * 60 * 60_000 }));
  step.mockResolvedValueOnce(done);
  expect((await run("do", "再来")).success.status).toBe("done");
  expect((await run("continue", "../../x")).error).toMatch(/Invalid/);
});
