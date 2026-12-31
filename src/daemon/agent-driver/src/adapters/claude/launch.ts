/**
 * Claude Code launch configuration — args, command resolution, and spawn spec.
 *
 * Claude is run in full stream-json mode (`--input-format stream-json
 * --output-format stream-json --include-partial-messages`). That is precisely
 * what makes same-turn steering possible: stdin is a long-lived NDJSON channel
 * onto which new user messages can be appended at safe boundaries.
 */
import type { AdapterLaunchConfig } from "../../internal/adapter.js";
import { resolveLaunchFieldsOrDefault } from "../../internal/config.js";
import {
  assertSafeDriverArg,
  SAFE_DISALLOWED_TOOLS_ARG_RE,
  SAFE_EFFORT_ARG_RE,
  SAFE_MODEL_ARG_RE,
  SAFE_SESSION_ID_ARG_RE,
} from "../../internal/probe.js";

/** Tools the host disables by default — runtime-native scheduling/plan tools that
 *  would bypass the host's reminder/task model. Overridable via
 *  `launchRuntimeFields.disallowedTools`. */
const CLAUDE_DISALLOWED_TOOLS = "EnterPlanMode,ExitPlanMode,ScheduleWakeup,CronCreate,CronList,CronDelete";

const PLAN_TOOLS = "Read,Grep,Glob,WebSearch,WebFetch";

/**
 * Claude's own plan mode would do, but it also tells the model to write a plan file instead of answering.
 * Without asking, the same viewing commands run and everything else is refused. The user's own settings may
 * allow more, `git push` included, so a plan session loads no settings files and gets `planSettings` instead.
 */
const PLAN_ARGS = [
  "--permission-mode", "dontAsk",
  "--tools", `${PLAN_TOOLS},Bash`,
  "--allowed-tools", PLAN_TOOLS,
  "--strict-mcp-config",
  "--setting-sources=",
];

const FULL_ARGS = [
  "--allow-dangerously-skip-permissions",
  "--dangerously-skip-permissions",
  "--permission-mode",
  "bypassPermissions",
];

export function buildClaudeArgs(config: AdapterLaunchConfig, appendSystemPrompt?: string, planSettings?: Record<string, unknown>): string[] {
  const f = resolveLaunchFieldsOrDefault(config.runtimeConfig);
  const args = [
    ...(planSettings ? PLAN_ARGS : FULL_ARGS),
    "--verbose",
    "--output-format",
    "stream-json",
    "--input-format",
    "stream-json",
    "--replay-user-messages",
    "--include-partial-messages",
  ];
  const disallowed = f.disallowedTools === undefined ? CLAUDE_DISALLOWED_TOOLS : f.disallowedTools;
  if (disallowed && !planSettings) {
    args.push("--disallowed-tools", assertSafeDriverArg("disallowedTools", disallowed, SAFE_DISALLOWED_TOOLS_ARG_RE));
  }
  const trimmedAppend = appendSystemPrompt?.trim();
  if (trimmedAppend) args.push(`--append-system-prompt=${trimmedAppend}`);
  if (f.model) args.push("--model", assertSafeDriverArg("model", f.model, SAFE_MODEL_ARG_RE));
  if (f.reasoningEffort) args.push("--effort", assertSafeDriverArg("reasoningEffort", f.reasoningEffort, SAFE_EFFORT_ARG_RE));
  const settings = { ...planSettings, ...(f.fastMode ? { fastMode: true } : {}) };
  if (Object.keys(settings).length) args.push("--settings", JSON.stringify(settings));
  if (config.sessionId) args.push("--resume", assertSafeDriverArg("sessionId", config.sessionId, SAFE_SESSION_ID_ARG_RE));
  return args;
}
