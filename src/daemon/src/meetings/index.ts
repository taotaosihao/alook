import type { AgentEvent, BuiltinBackendId, BuiltinBackendSpecs } from "@alook/agent-driver";
import { stripTrailingSlashes } from "../credentials/credential-broker.js";
import type { DaemonTelemetryController } from "../daemon/daemon-telemetry.js";
import { buildBotRuntimeConfig, type DaemonBot } from "../daemon/daemon-types.js";
import type { Logger } from "../logger.js";
import { MeetingSessions } from "./meeting-sessions.js";
import { openMeetingSession } from "./open-meeting-session.js";

const REQUEST_LIMIT_MS = 30_000;

export interface DaemonMeetingsDeps {
  serverUrl: string;
  /** The bots with their current settings. What this computer remembers of a new bot has no runtime yet. */
  listBots: () => Promise<DaemonBot[]>;
  /** The key of one bot, also when it has done nothing since this computer connected. */
  enroll: (agentId: string) => Promise<string>;
  worksElsewhere: (agentId: string) => boolean;
  ensureAgentWorkdir: (agentId: string) => string;
  picturesDirectory: string;
  /** Hides what the owner marked as private before it leaves this computer. */
  hidePrivate: (agentId: string, text: string) => Promise<string>;
  recordTokenUsage: DaemonTelemetryController["recordTokenUsage"];
  stopSignal: AbortSignal;
  log: Logger;
}

export function createDaemonMeetings(deps: DaemonMeetingsDeps): MeetingSessions {
  const hideAll = async (agentId: string, value: unknown): Promise<unknown> => {
    if (typeof value === "string") return deps.hidePrivate(agentId, value);
    if (Array.isArray(value)) return Promise.all(value.map((item) => hideAll(agentId, item)));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, key === "text" || key === "quote" || key === "question" ? await hideAll(agentId, item) : typeof item === "object" ? await hideAll(agentId, item) : item])));
  };
  const call = async (agentId: string, path: string, init: RequestInit) => fetch(`${stripTrailingSlashes(deps.serverUrl)}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${await deps.enroll(agentId)}`, "content-type": "application/json", "x-agent-id": agentId, "x-client": "daemon" },
    signal: AbortSignal.any([deps.stopSignal, AbortSignal.timeout(REQUEST_LIMIT_MS)]),
  });
  return new MeetingSessions({
    log: deps.log.child("meetings"),
    worksElsewhere: deps.worksElsewhere,
    picturesDirectory: deps.picturesDirectory,
    bot: async (agentId) => {
      const bot = (await deps.listBots()).find(({ id }) => id === agentId);
      if (!bot?.runtime) throw new Error("this bot is not set up on this computer");
      return { name: bot.name, home: deps.ensureAgentWorkdir(agentId), runtimeConfig: buildBotRuntimeConfig({ ...bot, runtime: bot.runtime }) };
    },
    open: async ({ botUserId, directory, instructions, runtimeConfig }) => {
      const session = await openMeetingSession({
        directory, instructions, runtimeConfig,
        onStderr: (text) => deps.log.debug("meeting runtime", { agentId: botUserId, text: text.slice(0, 500) }),
      });
      return { ...sessionParts(session), events: countTokens(session.events, (event) => {
        deps.recordTokenUsage({
          agentId: botUserId, backendId: session.backend, usage: event.usage,
          ...(event.model !== undefined ? { model: event.model } : {}),
          ...(event.byModel?.length ? { byModel: event.byModel } : {}),
          ...(event.identity ? { identity: { ...event.identity, source: `meeting:${event.identity.source}` } } : {}),
        });
      }) };
    },
    request: async (agentId, path, body) => {
      const response = await call(agentId, path, { method: "POST", body: JSON.stringify(await hideAll(agentId, body)) });
      return { status: response.status, body: await response.json().catch(() => null) as unknown };
    },
    picture: async (agentId, path) => {
      const response = await call(agentId, path, {});
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    },
  });
}

type Session = Awaited<ReturnType<typeof openMeetingSession>>;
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
