import type { Command } from "commander";
import { SCREEN_GOAL_MAX } from "@alook/shared/screen-model";
import { silentCommand } from "./command-helpers.js";
import { chooseScreenMachine } from "./cli-phone-commands.js";
import { agentId, CliError, getApi, printEnvelope } from "./cli-runtime.js";
import { runScreenTask, type ScreenTaskStatus } from "./screen-task.js";
import { ScreenTaskStore, type StoredScreenTask } from "./screen-task-store.js";

function limit(value: string, name: string, max: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new CliError(`${name} must be a whole number from 1 to ${max}.`);
  return number;
}

function nextStep(status: ScreenTaskStatus, id: string, summary = ""): string {
  if (status === "needs_owner" && summary === "manual_control") {
    return `The owner has taken over the screen. Leave it to them. After they give it back: alook screen continue ${id}`;
  }
  switch (status) {
    case "done": return `Check the result. For the next part: alook screen do "<goal>" --task ${id}. Tell the owner when a part that matters is finished.`;
    case "paused":
    case "interrupted": return `Progress is saved. Read new messages, then go on with: alook screen continue ${id}`;
    case "needs_owner": return `Tell the owner what is needed. After they have done it: alook screen continue ${id}`;
    case "unknown": return `The approved step may have happened. Look at the screen or ask the owner before: alook screen continue ${id}`;
    case "declined":
    case "stopped": return "Do not go on unless the owner asks for it.";
    default: return `Try a clearer or smaller goal: alook screen do "<goal>" --task ${id}`;
  }
}

function overview({ id, machineId, goal, status, summary, progress, steps, updatedAt }: StoredScreenTask) {
  return { id, machineId, goal, status, summary, progress, steps: steps.length, updatedAt: new Date(updatedAt).toISOString() };
}

async function run(store: ScreenTaskStore, task: StoredScreenTask, timeoutMs: number, release: () => void): Promise<void> {
  try {
    const { phoneToolCall, screenStep } = screenApi();
    const { machineId, id } = task;
    const first = task.steps.length === 0 && !task.acting;
    const acting = task.acting;
    store.clearStop(id);
    task.status = "running";
    store.save(task);
    const result = await runScreenTask({
      call: async (tool, args) => (await phoneToolCall({
        machineId, tool,
        ...(args ? { arguments: args } : {}),
        ...(task.unattended ? { unattended: true } : {}),
      })).result,
      step: (request) => screenStep({ machineId, request }),
    }, {
      goal: task.goal, maxSteps: task.maxSteps, timeoutMs, steps: task.steps, acting, progress: task.progress,
      ...(first && task.app ? { app: task.app } : {}),
      save: (steps, next) => {
        task.steps = [...steps];
        task.acting = next;
        store.save(task);
      },
      stopped: () => store.isStopRequested(id),
      onStep: (step) => process.stderr.write(`${step}\n`),
    });
    Object.assign(task, { status: result.status, summary: result.summary, steps: result.steps });
    if (result.status !== "interrupted") task.acting = null;
    store.save(task);
    printEnvelope({ success: { task: id, machineId, ...result, steps: result.steps.slice(-20) }, hint: nextStep(result.status, id, result.summary) });
  } finally {
    release();
  }
}

function screenApi() {
  const { phoneToolCall, phoneTargets, screenStep } = getApi();
  if (!phoneToolCall || !phoneTargets || !screenStep) throw new CliError("Screen control is unavailable.");
  return { phoneToolCall, phoneTargets, screenStep };
}

export function registerScreenCommands(program: Command) {
  const screen = silentCommand(program, "screen", "operate an allowed Android phone or Mac, also for long work in several parts");
  const open = (command: Command) => new ScreenTaskStore(agentId(command.optsWithGlobals()));

  silentCommand(screen, "do <goal>", "work on one part of a task on screen; the owner approves anything sent, paid or deleted, so allow this command 240 seconds")
    .option("--task <id>", "add this as the next part of an earlier task")
    .option("--machine <id>", "target machine id (auto-selected if only one is authorized)")
    .option("--app <name>", "open this app first")
    .option("--max-steps <n>", "step limit for this part", "60")
    .option("--timeout <seconds>", "time for this run; afterwards it can be continued", "90")
    .option("--unattended", "run on the phone's virtual display when supported")
    .action(async function (this: Command, goal: string, options: { task?: string; machine?: string; app?: string; maxSteps: string; timeout: string; unattended?: boolean }) {
      const text = goal.trim();
      if (!text || text.length > SCREEN_GOAL_MAX) throw new CliError(`Describe the goal in 1 to ${SCREEN_GOAL_MAX} characters.`);
      const maxSteps = limit(options.maxSteps, "--max-steps", 200);
      const timeoutMs = limit(options.timeout, "--timeout", 900) * 1_000;
      const api = screenApi();
      const store = open(this);
      const part = { goal: text, app: options.app ?? null, maxSteps };
      if (options.task) {
        if (options.machine) throw new CliError("--task already belongs to a device. Leave out --machine.");
        const { machineId } = store.get(options.task);
        const release = store.hold(machineId);
        const task = store.get(options.task);
        task.progress.push(`${task.goal} → ${task.status}: ${task.summary}`);
        Object.assign(task, part, { steps: [], acting: null, summary: "", ...(options.unattended ? { unattended: true } : {}) });
        await run(store, task, timeoutMs, release);
        return;
      }
      const machineId = await chooseScreenMachine(api, options.machine);
      const release = store.hold(machineId);
      await run(store, store.create({ ...part, machineId, unattended: options.unattended === true }), timeoutMs, release);
    });

  silentCommand(screen, "continue <id>", "go on with a paused or interrupted part; the screen is read again first")
    .option("--timeout <seconds>", "time for this run", "90")
    .action(async function (this: Command, id: string, options: { timeout: string }) {
      const timeoutMs = limit(options.timeout, "--timeout", 900) * 1_000;
      const store = open(this);
      const release = store.hold(store.get(id).machineId);
      const task = store.get(id);
      if (task.status === "done") {
        release();
        throw new CliError("This part is finished.", nextStep("done", id));
      }
      // A part that used up its steps gets as many again when it is continued on purpose.
      if (task.status === "limit") task.maxSteps += task.steps.length;
      await run(store, task, timeoutMs, release);
    });

  silentCommand(screen, "tasks", "list saved screen tasks, newest first").action(function (this: Command) {
    printEnvelope({ success: { tasks: open(this).list().slice(0, 20).map(overview) } });
  });

  silentCommand(screen, "stop <id>", "stop a running task before its next step").action(function (this: Command, id: string) {
    const store = open(this);
    store.get(id);
    store.requestStop(id);
    printEnvelope({ success: { task: id, stopping: true } });
  });
}
