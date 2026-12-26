#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("0.3.0-rc.4"); process.exit(0); }
const rows = JSON.parse(readFileSync(process.argv[process.argv.indexOf("--patch") + 1], "utf8"));
const log = (entry) => { if (process.env.FAKE_DSH_LOG) appendFileSync(process.env.FAKE_DSH_LOG, `${JSON.stringify(entry)}\n`); };
log({ start: Date.now(), args: process.argv.slice(2, 5), rows, mode: process.env.DSH_PERMISSION_MODE });
await new Promise((resolve) => setTimeout(resolve, 150));
if (process.env.FAKE_DSH_BROKEN) { console.error("profile is broken"); process.exit(1); }
const listeners = new Map();
const fire = (name, ...values) => { for (const listener of listeners.get(name) ?? []) listener(...values); };
const session = { id: "", header: { id: "" } };
const agent = {
  session, status: "idle", inbox: { remove() {} }, model: { current: () => ({ provider: "p", model: "m" }), select() {} },
  followup(message) {
    agent.status = "running";
    fire("agent/status", { agent, status: "running" });
    fire("session/event", session, { type: "user/message", data: message });
    fire("agent/assistant-stream", { agent, frame: { chunk: { type: "text-delta", text: "hello" } } });
    setTimeout(() => {
      fire("session/event", session, { type: "turn/end", data: { reason: { kind: "completed" } } });
      agent.status = "idle";
      fire("agent/status", { agent, status: "idle" });
    }, 20);
  },
  steer() {}, cancel() {},
};
const services = {
  loader: { await: async () => {} },
  agents: { create: async ({ sessionId }) => { session.id = session.header.id = sessionId; return { agent, dispose: async () => log({ disposed: true }) }; }, resume: async () => { throw new Error("unused"); } },
  sessionPersistence: { open: async () => { throw Object.assign(new Error("not found"), { name: "SessionPersistenceNotFoundError" }); }, flush: async () => {} },
  llm: { resolveCallConfig: async () => {}, listProviders: () => [{ id: "p" }], listModels: async () => [{ id: "m", name: "M" }], resolveModelInfo: async () => ({}) },
  agentDefaultModel: { currentSelection: () => ({ provider: "p", model: "m" }) },
};
const inserted = rows.find((row) => row.insert).insert[0];
const bridge = await import(inserted.name);
console.error("dsh log line on stderr");
log({ loaded: Date.now() });
bridge.apply({ get: (name) => services[name], on: (name, listener) => { listeners.set(name, [...(listeners.get(name) ?? []), listener]); } });
