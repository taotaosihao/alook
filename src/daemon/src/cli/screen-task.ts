import type { ScreenAction, ScreenElement, ScreenStepRequest } from "@alook/shared/screen-model";

type ToolResult = Record<string, unknown>;

export interface ScreenTaskDevice {
  call(tool: string, args?: Record<string, unknown>): Promise<ToolResult>;
  step(request: ScreenStepRequest): Promise<ScreenAction | null>;
  locate(request: { description: string; jpeg: string; width: number; height: number }): Promise<{ x: number; y: number } | null>;
}

export interface ScreenTaskOptions {
  goal: string;
  app?: string;
  maxSteps: number;
  timeoutMs: number;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  onStep?: (step: string) => void;
}

export type ScreenTaskStatus = "done" | "stuck" | "declined" | "needs_owner" | "unknown" | "limit";
export interface ScreenTaskResult {
  status: ScreenTaskStatus;
  summary: string;
  app: string;
  steps: string[];
}

const NEEDS_OWNER = new Set([
  "confirmation_phone_locked", "confirmation_notifications_off", "confirmation_busy", "confirmation_timed_out",
  "control_stopped", "virtual_confirmation_required", "manual_control", "Device locked", "locked",
  "accessibility_off", "control_disabled", "desktop_app_closed", "permission_missing",
]);
const HISTORY = 40;
const ELEMENTS = 300;
const REPEATS = 3;

function describe(action: ScreenAction, elements: ScreenElement[]): string {
  const name = "id" in action && action.id !== undefined
    ? elements.find(({ id }) => id === action.id)
    : undefined;
  const label = name ? JSON.stringify((name.text || name.description || name.resource || name.type || "").slice(0, 40)) : "";
  switch (action.action) {
    case "click": return `click ${label}`;
    case "input": return `type ${JSON.stringify(action.text.slice(0, 60))}${label ? ` into ${label}` : ""}${action.submit ? " and submit" : ""}`;
    case "scroll": return `scroll ${action.direction} ${label}`;
    case "key": return `press ${action.key}`;
    case "open": return `open ${action.app}`;
    case "locate": return `find and press ${action.description}`;
    default: return action.action;
  }
}

export async function runScreenTask(device: ScreenTaskDevice, options: ScreenTaskOptions): Promise<ScreenTaskResult> {
  const now = options.now ?? Date.now;
  const pause = options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + options.timeoutMs;
  const steps: string[] = [];
  let app = "";
  let elements: ScreenElement[] = [];
  let repeated = { key: "", count: 0 };

  const finish = (status: ScreenTaskStatus, summary: string): ScreenTaskResult => ({ status, summary, app, steps });
  const note = (text: string) => {
    steps.push(text);
    options.onStep?.(text);
  };

  function show(result: ToolResult): boolean {
    if (!Array.isArray(result.nodes)) return false;
    app = typeof result.package === "string" ? result.package : app;
    elements = (result.nodes as ScreenElement[]).slice(0, ELEMENTS);
    return true;
  }

  async function look(): Promise<ScreenTaskResult | null> {
    const result = await device.call("screen_read");
    if (show(result)) return null;
    const error = String(result.error ?? "screen_unavailable");
    return finish(NEEDS_OWNER.has(error) ? "needs_owner" : "stuck", error);
  }

  async function open(name: string): Promise<ToolResult> {
    const wanted = name.trim().toLowerCase();
    const found = await device.call("app_list", { query: name.trim() });
    const apps = Array.isArray(found.entries) ? found.entries as { label?: string; package?: string }[] : [];
    const match = apps.find((entry) => entry.package?.toLowerCase() === wanted)
      ?? apps.find((entry) => entry.label?.toLowerCase() === wanted)
      ?? (apps.length === 1 ? apps[0] : undefined);
    if (!match?.package) {
      return { error: apps.length ? `several apps match: ${apps.slice(0, 8).map((entry) => entry.label).join(", ")}` : "app_not_found" };
    }
    return device.call("app_start", { package: match.package, full: true });
  }

  async function press(description: string): Promise<ToolResult> {
    const picture = await device.call("screenshot", { package: app });
    if (typeof picture.imageBase64 !== "string" || typeof picture.width !== "number" || typeof picture.height !== "number") {
      return { error: String(picture.error ?? "screenshot_unavailable") };
    }
    const size = { width: picture.width, height: picture.height };
    const point = await device.locate({ description, jpeg: picture.imageBase64, ...size });
    if (!point) return { error: "not_found_on_screen" };
    return device.call("tap_point", { ...point, ...size, package: app, description, full: true });
  }

  function act(action: ScreenAction): Promise<ToolResult> {
    switch (action.action) {
      case "click": return device.call("click", { id: action.id, full: true });
      case "input": return device.call("input", {
        text: action.text, full: true,
        ...(action.id ? { id: action.id } : {}), ...(action.append ? { append: true } : {}), ...(action.submit ? { submit: true } : {}),
      });
      case "scroll": return device.call("scroll", { id: action.id, direction: action.direction, full: true });
      case "key": return device.call("screen_key", { key: action.key, full: true });
      case "open": return open(action.app);
      case "locate": return press(action.description);
      default: return Promise.resolve({});
    }
  }

  if (options.app) {
    const opened = await open(options.app);
    note(`open ${options.app} → ${opened.error ?? "ok"}`);
    if (opened.error) return finish(NEEDS_OWNER.has(String(opened.error)) ? "needs_owner" : "stuck", String(opened.error));
  }
  const blocked = await look();
  if (blocked) return blocked;

  for (let step = 0; step < options.maxSteps; step++) {
    if (now() >= deadline) return finish("limit", "time limit reached");
    const action = await device.step({ goal: options.goal, app, elements, history: steps.slice(-HISTORY).map((entry) => entry.slice(0, 400)) });
    if (!action) return finish("stuck", "the model gave no usable step");
    if (action.action === "done") return finish("done", action.summary);
    if (action.action === "stuck") return finish("stuck", action.reason);
    if (action.action === "wait") {
      note("wait");
      await pause(1_000);
      const unavailable = await look();
      if (unavailable) return unavailable;
      continue;
    }

    const name = describe(action, elements);
    const key = JSON.stringify([app, action.action, name]);
    const result = await act(action);
    const error = result.error === undefined ? null : String(result.error);
    note(`${name} → ${error ?? (result.changed === false ? "nothing changed" : "ok")}${result.confirmed === true && !error ? " (approved by the owner)" : ""}`);
    if (error === "user_declined") return finish("declined", "the owner declined this step");
    if (result.confirmed === true && error) return finish("unknown", "the owner approved this step, but its result is unknown. Look before trying again");
    if (error && NEEDS_OWNER.has(error)) return finish("needs_owner", error);

    repeated = error || result.changed === false
      ? { key, count: repeated.key === key ? repeated.count + 1 : 1 }
      : { key: "", count: 0 };
    if (repeated.count >= REPEATS) return finish("stuck", "the same step kept failing");
    if (result.full !== true || !show(result)) {
      const unavailable = await look();
      if (unavailable) return unavailable;
    }
  }
  return finish("limit", "step limit reached");
}
