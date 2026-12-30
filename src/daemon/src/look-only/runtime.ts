import type { AgentEvent, BuiltinBackendId, BuiltinBackendSpecs } from "@alook/agent-driver";
import type { DaemonTelemetryController } from "../daemon/daemon-telemetry.js";
import { buildBotRuntimeConfig, type DaemonBot } from "../daemon/daemon-types.js";
import type { Logger } from "../logger.js";
import type { LookOnlyRuntime } from "./look-only-session.js";
import { openLookOnlySession } from "./open-session.js";

export interface LookOnlyRuntimeDeps {
  /** The bots with their current settings. What this computer remembers of a new bot has no runtime yet. */
  listBots: () => Promise<DaemonBot[]>;
  worksElsewhere: (agentId: string) => boolean;
  ensureAgentWorkdir: (agentId: string) => string;
  recordTokenUsage: DaemonTelemetryController["recordTokenUsage"];
  log: Logger;
}

/** `purpose` names the use of tokens. */
export function createLookOnlyRuntime(deps: LookOnlyRuntimeDeps, purpose: "meeting" | "call"): LookOnlyRuntime {
  return {
    worksElsewhere: deps.worksElsewhere,
    bot: async (agentId) => {
      const bot = (await deps.listBots()).find(({ id }) => id === agentId);
      if (!bot?.runtime) throw new Error("this bot is not set up on this computer");
      return { name: bot.name, home: deps.ensureAgentWorkdir(agentId), runtimeConfig: buildBotRuntimeConfig({ ...bot, runtime: bot.runtime }) };
    },
    open: async ({ botUserId, directory, instructions, runtimeConfig }) => {
      const session = await openLookOnlySession({
        directory, instructions, runtimeConfig,
        onStderr: (text) => deps.log.debug("look-only runtime", { purpose, agentId: botUserId, text: text.slice(0, 500) }),
      });
      return { ...sessionParts(session), events: countTokens(session.events, (event) => {
        deps.recordTokenUsage({
          agentId: botUserId, backendId: session.backend, usage: event.usage,
          ...(event.model !== undefined ? { model: event.model } : {}),
          ...(event.byModel?.length ? { byModel: event.byModel } : {}),
          ...(event.identity ? { identity: { ...event.identity, source: `${purpose}:${event.identity.source}` } } : {}),
        });
      }) };
    },
  };
}

type Session = Awaited<ReturnType<typeof openLookOnlySession>>;
type SessionEvent = AgentEvent<BuiltinBackendSpecs, BuiltinBackendId>;

const sessionParts = (session: Session) => ({
  capabilities: session.capabilities,
  start: session.start.bind(session), send: session.send.bind(session), interrupt: session.interrupt.bind(session), stop: session.stop.bind(session),
});

function countTokens(events: Session["events"], onUsage: (event: Extract<SessionEvent, { type: "token_usage" }>) => void): Session["events"] {
  return {
    maxBufferedBytes: events.maxBufferedBytes,
    async *[Symbol.asyncIterator]() {
      for await (const event of events) {
        if (event.type === "token_usage") onUsage(event);
        yield event;
      }
    },
  } as Session["events"];
}
