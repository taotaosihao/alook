import { expect, it, vi } from "vitest";
import type { ScreenAction } from "@alook/shared/screen-model";
import { runScreenTask, type ScreenTaskDevice, type ScreenTaskOptions } from "./screen-task.js";

const page = (text: string, extra: Record<string, unknown> = {}) => ({
  package: "com.example", full: true, changed: true, nodes: [{ id: "e1", type: "Button", text }], ...extra,
});
const done: ScreenAction = { action: "done", summary: "到了" };
const click: ScreenAction = { action: "click", id: "e1" };

function setup(actions: (ScreenAction | null)[], tools: Record<string, (args?: Record<string, unknown>) => Record<string, unknown>> = {}) {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const step = vi.fn<ScreenTaskDevice["step"]>(async () => ({ action: actions.length > 1 ? actions.shift()! : actions[0]!, ownerSeq: null }));
  const device: ScreenTaskDevice = {
    call: async (tool, args) => {
      calls.push([tool, args]);
      return tools[tool]?.(args) ?? page("下一页");
    },
    step,
  };
  const run = (options: Partial<ScreenTaskOptions> = {}) =>
    runScreenTask(device, { goal: "打开", maxSteps: 10, timeoutMs: 60_000, pause: async () => {}, ...options });
  return { calls, step, run };
}

it("acts on the returned screen without reading it again, then reports the result", async () => {
  const { calls, step, run } = setup([click, done]);
  await expect(run()).resolves.toMatchObject({ status: "done", summary: "到了", app: "com.example", steps: ['click "下一页" → ok'] });
  expect(calls.map(([tool]) => tool)).toEqual(["screen_read", "click"]);
  expect(step.mock.calls[1]![0].history).toEqual(['click "下一页" → ok']);
});

it("reads the screen again for devices that return only changes", async () => {
  const { calls, run } = setup([click, done], { click: () => ({ changed: true, nodes: [] }) });
  await run();
  expect(calls.map(([tool]) => tool)).toEqual(["screen_read", "click", "screen_read"]);
});

it("stops when the owner declines, is needed, or approved a step whose result is unknown", async () => {
  for (const [result, status] of [
    [{ error: "user_declined" }, "declined"],
    [{ error: "confirmation_timed_out" }, "needs_owner"],
    [{ error: "desktop_app_closed" }, "needs_owner"],
    [{ error: "result_unknown", confirmed: true }, "unknown"],
  ] as const) {
    const { step, run } = setup([click], { click: () => result });
    expect((await run()).status).toBe(status);
    expect(step).toHaveBeenCalledTimes(1);
  }
});

it("gives up on a repeated failure, no usable step, and both limits", async () => {
  const failing = setup([click], { click: () => page("下一页", { changed: false }) });
  expect(await failing.run()).toMatchObject({ status: "stuck", steps: { length: 3 } });
  expect((await setup([null]).run()).status).toBe("stuck");
  expect(await setup([click]).run({ maxSteps: 2 })).toMatchObject({ status: "limit", summary: "step limit reached" });
  let time = 0;
  expect(await setup([click]).run({ timeoutMs: 25, now: () => (time += 10) })).toMatchObject({ status: "paused", steps: { length: 2 } });
});

it("opens an app by its exact name and refuses an unclear one", async () => {
  const entries = [{ label: "微信读书", package: "com.tencent.weread" }, { label: "微信", package: "com.tencent.mm" }];
  const { calls, run } = setup([done], { app_list: () => ({ entries }) });
  await run({ app: "微信" });
  expect(calls).toContainEqual(["app_start", { package: "com.tencent.mm", full: true }]);
  expect(await setup([done], { app_list: () => ({ entries }) }).run({ app: "微" })).toMatchObject({ status: "stuck", summary: expect.stringContaining("微信读书") });
});

it("presses a point only after looking at the picture, and looks by itself after a failure", async () => {
  const shot = { imageBase64: "/9j/AAAA", width: 80, height: 40 };
  const tap: ScreenAction = { action: "tap", x: 50, y: 125, description: "齿轮图标" };
  const { calls, step, run } = setup([{ action: "look" }, tap, done], { screenshot: () => shot });
  expect((await run()).status).toBe("done");
  expect(step.mock.calls.map(([request]) => Boolean(request.picture))).toEqual([false, true, false]);
  expect(calls.at(-1)).toEqual(["tap_point", { x: 4, y: 5, width: 80, height: 40, package: "com.example", description: "齿轮图标", full: true }]);

  const failed = setup([click, done], { click: () => page("下一页", { changed: false }), screenshot: () => shot });
  await failed.run();
  expect(failed.step.mock.calls[1]![0].picture).toEqual({ jpeg: "/9j/AAAA", width: 80, height: 40 });
});

const http = (status: number) => Object.assign(new Error(`failed ${status}`), { status });

it("asks again after a passing failure, but never sends an action twice", async () => {
  let reads = 0;
  let clicks = 0;
  const { calls, step, run } = setup([click, done], {
    screen_read: () => { if (reads++ === 0) throw http(502); return page("下一页"); },
    click: () => { clicks++; throw http(504); },
  });
  step.mockRejectedValueOnce(new Error("fetch failed"));
  const result = await run();
  expect(result).toMatchObject({ status: "done", steps: ['click "下一页" → result unknown, look before repeating it'] });
  expect(clicks).toBe(1);
  expect(calls.map(([tool]) => tool)).toEqual(["screen_read", "screen_read", "click", "screen_read", "screenshot"]);
});

it("keeps the steps when the connection stays away or the request is refused", async () => {
  const { step, run } = setup([click]);
  step.mockResolvedValueOnce({ action: click, ownerSeq: null }).mockRejectedValue(http(503));
  await expect(run()).resolves.toMatchObject({ status: "interrupted", summary: "failed 503", steps: ['click "下一页" → ok'] });
  expect(step).toHaveBeenCalledTimes(4);
  const denied = setup([click]);
  denied.step.mockRejectedValue(http(403));
  expect((await denied.run()).status).toBe("interrupted");
  expect(denied.step).toHaveBeenCalledOnce();
});

it("goes on from saved steps by looking at the screen first, without repeating the step it was cut off in", async () => {
  const saved: [string[], string | null][] = [];
  const { calls, step, run } = setup([click, done]);
  const result = await run({ steps: ["open 微信 → ok"], acting: 'type "你好"', progress: ["找到张三 → done: 找到了"], save: (steps, acting) => { saved.push([[...steps], acting]); } });
  const before = ["open 微信 → ok", 'type "你好" → result unknown, look before repeating it'];
  expect(step.mock.calls[0]![0]).toMatchObject({ history: before, progress: ["找到张三 → done: 找到了"] });
  expect(calls.map(([tool]) => tool)).toEqual(["screen_read", "click"]);
  expect(saved.slice(1)).toEqual([[before, 'click "下一页"'], [[...before, 'click "下一页" → ok'], null]]);
  expect(result.steps).toHaveLength(3);
});

it("stops on request and pauses when the owner says something new", async () => {
  const stopped = setup([click]);
  expect((await stopped.run({ stopped: () => stopped.calls.length > 2 })).status).toBe("stopped");
  expect(stopped.calls.filter(([tool]) => tool === "click")).toHaveLength(2);
  const { calls, step, run } = setup([click]);
  step.mockResolvedValueOnce({ action: click, ownerSeq: 7 }).mockResolvedValueOnce({ action: click, ownerSeq: 9 });
  expect(await run()).toMatchObject({ status: "paused", summary: expect.stringContaining("new message") });
  expect(calls.filter(([tool]) => tool === "click")).toHaveLength(1);
});

it("goes on by itself after a short takeover, and leaves a long one to the owner", async () => {
  let owned = 0;
  const tools = {
    click: () => { owned = 2; return { error: "manual_control" }; },
    screen_read: () => (owned > 0 ? { error: "manual_control" } : page("下一页")),
    status: () => ({ screen: --owned > 0 ? "manual" : "virtual" }),
  };
  const { calls, step, run } = setup([click, done], tools);
  expect((await run()).status).toBe("done");
  expect(calls.map(([tool]) => tool)).toEqual(["screen_read", "click", "screen_read", "status", "status", "screen_read"]);
  expect(step.mock.calls[1]![0].history).toEqual(['click "下一页" → manual_control', "the owner used the screen and gave it back"]);

  let time = 0;
  const long = setup([click], { ...tools, status: () => ({ screen: "manual" }) });
  await expect(long.run({ now: () => time, pause: async (ms) => { time += ms; } })).resolves.toMatchObject({ status: "needs_owner", summary: "manual_control" });
  expect(time).toBe(60_000);
});
