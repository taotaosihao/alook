import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostCommand, MachineTunnelResFrame } from "../server/contract.js";
import { registerDaemonWsHandlers, type RegisterDaemonWsHandlersDeps } from "./daemon-ws-handlers.js";
import { WS_CONTROL_COMMAND_CONSUMED } from "../server/ws-control-channel.js";
import { macControlSocket } from "./mac-control.js";

const command = { type: "machine:phone_tool", requestId: "r1", ownerUserId: "u1", machineId: "m1", callId: "c1", tool: "screen_read" };
let home: string;
let server: Server | undefined;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "alook-ws-"));
  vi.stubEnv("HOME", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
  await rm(home, { recursive: true, force: true });
});

function send(platform: NodeJS.Platform, frame: Record<string, unknown>) {
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
  return new Promise<MachineTunnelResFrame>((resolve) => {
    const handlers: ((command: HostCommand) => unknown)[] = [];
    const channel = {
      onCommand: (handler: (command: HostCommand) => unknown) => { handlers.push(handler); return () => {}; },
      onWakeDesiredAdvance: () => () => {}, onMembershipFrame: () => () => {}, onReconnect: () => () => {}, onOpen: () => () => {},
      reportMachineTunnelRes: resolve,
    };
    const deps = {
      opts: { ownerUserId: "u1" }, channel, selfMachineId: "m1", isStopping: () => false,
      log: { info() {}, warn() {}, error() {}, debug() {} }, botSync: {}, recovery: {}, imConnectorManager: {}, workThreads: {},
      stopSignal: new AbortController().signal, getFollowWatchdog: () => null, getLocalClones: () => null,
      meetings: { wake: () => "listening" as const },
      lookups: { answer: async ({ question }: { question: string }) => ({ state: "done", text: question }) },
      sshTuiTerminals: { preview: async (botUserId: string, chat: string) => ({ state: "live", screen: `${botUserId} ${chat}` }) },
    };
    registerDaemonWsHandlers(deps as unknown as RegisterDaemonWsHandlersDeps);
    const sent = { ...command, ...frame } as unknown as HostCommand;
    handlers.some((handler) => handler(sent) === WS_CONTROL_COMMAND_CONSUMED);
  });
}

it("passes screen tools to the desktop app on a Mac", async () => {
  const path = macControlSocket();
  await mkdir(dirname(path), { recursive: true });
  server = createServer((socket) => socket.once("data", (data) => socket.end(`{"echo":"${JSON.parse(data.toString()).callId}"}\n`)));
  await new Promise<void>((resolve) => server!.listen(path, resolve));
  await expect(send("darwin", {})).resolves.toEqual({ type: "machine:tunnel_res", requestId: "r1", status: 200, phoneTool: { result: { echo: "c1" } } });
});

it("refuses other owners, other machines and other systems", async () => {
  for (const [platform, frame] of [["linux", {}], ["darwin", { ownerUserId: "u2" }], ["darwin", { machineId: "m2" }]] as const) {
    await expect(send(platform, frame)).resolves.toMatchObject({ requestId: "r1", status: 403 });
  }
});

it("shows a bot's terminal to the owner of this machine only", async () => {
  const ask = { type: "machine:terminal_preview", botUserId: "b1", channel: "/team/dev" };
  await expect(send("linux", ask)).resolves.toEqual({
    type: "machine:tunnel_res", requestId: "r1", status: 200, terminalPreview: { state: "live", screen: "b1 /team/dev" },
  });
  for (const other of [{ ownerUserId: "u2" }, { machineId: "m2" }]) {
    const reply = await send("linux", { ...ask, ...other });
    expect(reply).toMatchObject({ status: 403 });
    expect(reply.terminalPreview).toBeUndefined();
  }
});

it("looks something up for the owner of this machine only", async () => {
  const ask = { type: "machine:lookup", botUserId: "b1", question: "free on Thursday?" };
  await expect(send("linux", ask)).resolves.toEqual({ type: "machine:tunnel_res", requestId: "r1", status: 200, lookup: { state: "done", text: "free on Thursday?" } });
  const refused = await send("linux", { ...ask, ownerUserId: "u2" });
  expect(refused).toMatchObject({ status: 403 });
  expect(refused.lookup).toBeUndefined();
});
