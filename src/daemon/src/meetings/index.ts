import { stripTrailingSlashes } from "../credentials/credential-broker.js";
import type { Logger } from "../logger.js";
import type { LookOnlyRuntime } from "../look-only/look-only-session.js";
import { MeetingSessions } from "./meeting-sessions.js";

const REQUEST_LIMIT_MS = 30_000;

export interface DaemonMeetingsDeps {
  serverUrl: string;
  runtime: LookOnlyRuntime;
  /** The key of one bot, also when it has done nothing since this computer connected. */
  enroll: (agentId: string) => Promise<string>;
  picturesDirectory: string;
  /** Hides what the owner marked as private before it leaves this computer. */
  hidePrivate: (agentId: string, text: string) => Promise<string>;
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
    runtime: deps.runtime,
    picturesDirectory: deps.picturesDirectory,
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
