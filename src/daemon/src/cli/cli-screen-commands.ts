import type { Command } from "commander";
import { SCREEN_GOAL_MAX } from "@alook/shared/screen-model";
import { silentCommand } from "./command-helpers.js";
import { chooseScreenMachine } from "./cli-phone-commands.js";
import { CliError, getApi, printEnvelope } from "./cli-runtime.js";
import { runScreenTask } from "./screen-task.js";

function limit(value: string, name: string, max: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new CliError(`${name} must be a whole number from 1 to ${max}.`);
  return number;
}

export function registerScreenCommands(program: Command) {
  const screen = silentCommand(program, "screen", "operate an allowed Android phone or Mac");
  silentCommand(screen, "do <goal>", "finish one small goal on screen; the owner approves anything sent, paid or deleted")
    .option("--machine <id>", "target machine id (auto-selected if only one is authorized)")
    .option("--app <name>", "open this app first")
    .option("--max-steps <n>", "step limit", "25")
    .option("--timeout <seconds>", "time limit", "180")
    .option("--unattended", "run on the phone's virtual display when supported")
    .action(async (goal: string, options: { machine?: string; app?: string; maxSteps: string; timeout: string; unattended?: boolean }) => {
      const api = getApi();
      if (!api.phoneToolCall || !api.phoneTargets || !api.screenStep || !api.screenLocate) throw new CliError("Screen control is unavailable.");
      const text = goal.trim();
      if (!text || text.length > SCREEN_GOAL_MAX) throw new CliError(`Describe the goal in 1 to ${SCREEN_GOAL_MAX} characters.`);
      const maxSteps = limit(options.maxSteps, "--max-steps", 60);
      const timeoutMs = limit(options.timeout, "--timeout", 900) * 1_000;
      const machineId = await chooseScreenMachine(api, options.machine);
      const { phoneToolCall, screenStep, screenLocate } = api;
      const result = await runScreenTask({
        call: async (tool, args) => (await phoneToolCall({
          machineId, tool,
          ...(args ? { arguments: args } : {}),
          ...(options.unattended ? { unattended: true } : {}),
        })).result,
        step: async (request) => (await screenStep({ machineId, request })).action,
        locate: async (request) => (await screenLocate({ machineId, request })).point,
      }, {
        goal: text, maxSteps, timeoutMs,
        ...(options.app ? { app: options.app } : {}),
        onStep: (step) => process.stderr.write(`${step}\n`),
      });
      printEnvelope({ success: { machineId, ...result } });
    });
}
