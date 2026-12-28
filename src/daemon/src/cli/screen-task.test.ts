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
  const step = vi.fn<ScreenTaskDevice["step"]>(async () => actions.length > 1 ? actions.shift()! : actions[0]!);
  const device: ScreenTaskDevice = {
    call: async (tool, args) => {
      calls.push([tool, args]);
      return tools[tool]?.(args) ?? page("下一页");
    },
    step,
    locate: vi.fn(async () => ({ x: 4, y: 5 })),
  };
  const run = (options: Partial<ScreenTaskOptions> = {}) =>
    runScreenTask(device, { goal: "打开", maxSteps: 10, timeoutMs: 60_000, pause: async () => {}, ...options });
  return { calls, step, device, run };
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
  expect(await setup([click]).run({ timeoutMs: 25, now: () => (time += 10) })).toMatchObject({ status: "limit", summary: "time limit reached" });
});

it("opens an app by its exact name and refuses an unclear one", async () => {
  const entries = [{ label: "微信读书", package: "com.tencent.weread" }, { label: "微信", package: "com.tencent.mm" }];
  const { calls, run } = setup([done], { app_list: () => ({ entries }) });
  await run({ app: "微信" });
  expect(calls).toContainEqual(["app_start", { package: "com.tencent.mm", full: true }]);
  expect(await setup([done], { app_list: () => ({ entries }) }).run({ app: "微" })).toMatchObject({ status: "stuck", summary: expect.stringContaining("微信读书") });
});

it("finds an unnamed icon in a picture and presses that point", async () => {
  const picture = { imageBase64: "/9j/AAAA", width: 80, height: 40 };
  const { calls, device, run } = setup([{ action: "locate", description: "齿轮图标" }, done], { screenshot: () => picture });
  expect((await run()).status).toBe("done");
  expect(device.locate).toHaveBeenCalledWith({ description: "齿轮图标", jpeg: "/9j/AAAA", width: 80, height: 40 });
  expect(calls.at(-1)).toEqual(["tap_point", { x: 4, y: 5, width: 80, height: 40, package: "com.example", description: "齿轮图标", full: true }]);
});
