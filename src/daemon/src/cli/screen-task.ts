import {
  SCREEN_HISTORY_MAX, SCREEN_PROGRESS_CHARS, SCREEN_PROGRESS_MAX,
  type ScreenAction, type ScreenElement, type ScreenStepReply, type ScreenStepRequest,
} from "@alook/shared/screen-model";

type ToolResult = Record<string, unknown>;

export interface ScreenTaskDevice {
  call(tool: string, args?: Record<string, unknown>): Promise<ToolResult>;
  step(request: ScreenStepRequest): Promise<ScreenStepReply>;
}

export interface ScreenTaskOptions {
  goal: string;
  app?: string;
  maxSteps: number;
  timeoutMs: number;
  /** Steps of this goal that an earlier run already took. */
  steps?: readonly string[];
  /** A step that was under way when an earlier run ended. */
  acting?: string | null;
  /** Earlier goals of the same task with their results. */
  progress?: readonly string[];
  /** Saves the steps before and after each action, so that a later run can go on. */
  save?: (steps: readonly string[], acting: string | null) => void;
  stopped?: () => boolean;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  onStep?: (step: string) => void;
}

/** `paused` and `interrupted` can simply go on. The others need the bot or the owner first. */
export type ScreenTaskStatus = "done" | "paused" | "interrupted" | "stopped" | "stuck" | "declined" | "needs_owner" | "unknown" | "limit";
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
const ELEMENTS = 300;
const REPEATS = 3;
const RETRY_DELAYS_MS = [1_000, 3_000];

/** The request was refused as it stands, so nothing happened and asking again changes nothing. */
function refused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && (status === 501 || (status >= 400 && status < 500 && status !== 408 && status !== 429));
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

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
    case "tap": return `press ${action.description}`;
    case "look": return "look at the picture";
    default: return action.action;
  }
}

/** Works on one goal until it is reached, cannot go on, or its time is up. */
export async function runScreenTask(device: ScreenTaskDevice, options: ScreenTaskOptions): Promise<ScreenTaskResult> {
  const now = options.now ?? Date.now;
  const pause = options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + options.timeoutMs;
  const steps = [...options.steps ?? []];
  let app = "";
  let elements: ScreenElement[] = [];
  let picture: ScreenStepRequest["picture"];
  let ownerSeq: number | null = null;
  let repeated = { key: "", count: 0 };

  const finish = (status: ScreenTaskStatus, summary: string): ScreenTaskResult => ({ status, summary, app, steps });
  const note = (text: string) => {
    steps.push(text);
    options.save?.(steps, null);
    options.onStep?.(text);
  };

  /** Only for what changes nothing on the device. */
  async function retry<T>(ask: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await ask();
      } catch (error) {
        const wait = RETRY_DELAYS_MS[attempt];
        if (wait === undefined || refused(error)) throw error;
        await pause(wait);
      }
    }
  }

  function show(result: ToolResult): boolean {
    if (!Array.isArray(result.nodes)) return false;
    app = typeof result.package === "string" ? result.package : app;
    elements = (result.nodes as ScreenElement[]).slice(0, ELEMENTS);
    return true;
  }

  /** The owner may use the screen for a moment. Returns whether they gave it back within this run. */
  async function givenBack(): Promise<boolean> {
    while (now() < deadline && !options.stopped?.()) {
      await pause(2_000);
      if ((await retry(() => device.call("status"))).screen !== "manual") return true;
    }
    return false;
  }

  async function read(): Promise<ScreenTaskResult | null> {
    let result = await retry(() => device.call("screen_read"));
    if (result.error === "manual_control" && await givenBack()) {
      note("the owner used the screen and gave it back");
      result = await retry(() => device.call("screen_read"));
    }
    if (show(result)) return null;
    const error = String(result.error ?? "screen_unavailable");
    return finish(NEEDS_OWNER.has(error) ? "needs_owner" : "stuck", error);
  }

  async function photograph(): Promise<ToolResult> {
    const shot = await retry(() => device.call("screenshot", { package: app }));
    if (typeof shot.imageBase64 !== "string" || typeof shot.width !== "number" || typeof shot.height !== "number") {
      return { error: String(shot.error ?? "screenshot_unavailable") };
    }
    picture = { jpeg: shot.imageBase64, width: shot.width, height: shot.height };
    return {};
  }

  async function open(name: string): Promise<ToolResult> {
    const wanted = name.trim().toLowerCase();
    const found = await retry(() => device.call("app_list", { query: name.trim() }));
    const apps = Array.isArray(found.entries) ? found.entries as { label?: string; package?: string }[] : [];
    const match = apps.find((entry) => entry.package?.toLowerCase() === wanted)
      ?? apps.find((entry) => entry.label?.toLowerCase() === wanted)
      ?? (apps.length === 1 ? apps[0] : undefined);
    if (!match?.package) {
      return { error: apps.length ? `several apps match: ${apps.slice(0, 8).map((entry) => entry.label).join(", ")}` : "app_not_found" };
    }
    return device.call("app_start", { package: match.package, full: true });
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
      case "tap": {
        const { width, height } = picture!;
        return device.call("tap_point", {
          x: Math.min(width - 1, Math.round(action.x * width / 1_000)),
          y: Math.min(height - 1, Math.round(action.y * height / 1_000)),
          width, height, package: app, description: action.description, full: true,
        });
      }
      default: return Promise.resolve({});
    }
  }

  async function work(): Promise<ScreenTaskResult> {
    if (options.acting) note(`${options.acting} → result unknown, look before repeating it`);
    if (options.app) {
      const opened = await open(options.app);
      note(`open ${options.app} → ${opened.error ?? "ok"}`);
      if (opened.error) return finish(NEEDS_OWNER.has(String(opened.error)) ? "needs_owner" : "stuck", String(opened.error));
    }
    const blocked = await read();
    if (blocked) return blocked;

    while (steps.length < options.maxSteps) {
      if (options.stopped?.()) return finish("stopped", "stopped on request");
      if (now() >= deadline) return finish("paused", "time for this run is up");
      const reply = await retry(() => device.step({
        goal: options.goal, app, elements,
        history: steps.slice(-SCREEN_HISTORY_MAX).map((entry) => entry.slice(0, 400)),
        ...(options.progress?.length ? { progress: options.progress.slice(-SCREEN_PROGRESS_MAX).map((entry) => entry.slice(0, SCREEN_PROGRESS_CHARS)) } : {}),
        ...(picture ? { picture } : {}),
      }));
      if (reply.ownerSeq !== null) {
        if (ownerSeq !== null && reply.ownerSeq > ownerSeq) return finish("paused", "the owner sent a new message. Read it before going on");
        ownerSeq = reply.ownerSeq;
      }
      const action = reply.action;
      if (!action) return finish("stuck", "the model gave no usable step");
      if (action.action === "done") return finish("done", action.summary);
      if (action.action === "stuck") return finish("stuck", action.reason);
      if (options.stopped?.()) return finish("stopped", "stopped on request");
      if (action.action === "wait") {
        note("wait");
        picture = undefined;
        await pause(1_000);
        const unavailable = await read();
        if (unavailable) return unavailable;
        continue;
      }

      const name = describe(action, elements);
      const key = JSON.stringify([app, action.action, name]);
      if (action.action === "look") {
        const { error } = await photograph();
        note(`${name} → ${error === undefined ? "ok" : String(error)}`);
        repeated = error === undefined ? repeated : { key, count: repeated.key === key ? repeated.count + 1 : 1 };
        if (repeated.count >= REPEATS) return finish("stuck", "the same step kept failing");
        continue;
      }

      options.save?.(steps, name);
      let result: ToolResult;
      try {
        result = await act(action);
      } catch (error) {
        if (refused(error)) throw error;
        // It may have happened. The screen tells, so it is never simply sent again.
        result = { error: "result unknown, look before repeating it" };
      }
      const error = result.error === undefined ? null : String(result.error);
      note(`${name} → ${error ?? (result.changed === false ? "nothing changed" : "ok")}${result.confirmed === true && !error ? " (approved by the owner)" : ""}`);
      if (error === "user_declined") return finish("declined", "the owner declined this step");
      if (result.confirmed === true && error) return finish("unknown", "the owner approved this step, but its result is unknown. Look before trying again");
      // Reading the screen waits until the owner gives it back.
      if (error && error !== "manual_control" && NEEDS_OWNER.has(error)) return finish("needs_owner", error);

      const failed = error !== null || result.changed === false;
      repeated = failed ? { key, count: repeated.key === key ? repeated.count + 1 : 1 } : { key: "", count: 0 };
      if (repeated.count >= REPEATS) return finish("stuck", "the same step kept failing");
      picture = undefined;
      if (result.full !== true || !show(result)) {
        const unavailable = await read();
        if (unavailable) return unavailable;
      }
      // The list alone was not enough here, so the next step sees the screen as well.
      if (failed && error !== "manual_control") await photograph().catch(() => undefined);
    }
    return finish("limit", "step limit reached");
  }

  try {
    return await work();
  } catch (error) {
    return finish("interrupted", reason(error));
  }
}
