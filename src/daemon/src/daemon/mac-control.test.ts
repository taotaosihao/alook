import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { callMacControl } from "./mac-control.js";

let folder: string;
let server: Server | undefined;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "alook-mac-")); });
afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
  await rm(folder, { recursive: true, force: true });
});

async function answering(reply: (socket: Socket, request: string) => void) {
  const path = join(folder, "control.sock");
  server = createServer((socket) => socket.on("data", (data) => reply(socket, data.toString())));
  await new Promise<void>((resolve) => server!.listen(path, resolve));
  return path;
}
const command = { tool: "screen_read", callId: "c1" };

it("sends one request and joins a reply that arrives in parts", async () => {
  const path = await answering((socket, request) => {
    expect(JSON.parse(request)).toEqual({ tool: "screen_read", arguments: {}, callId: "c1" });
    socket.write('{"package":');
    setTimeout(() => socket.end('"com.example"}\n'), 10);
  });
  await expect(callMacControl(command, path)).resolves.toEqual({ package: "com.example" });
});

it("tells a closed app from an unknown result", async () => {
  await expect(callMacControl(command, join(folder, "missing.sock"))).resolves.toEqual({ error: "desktop_app_closed" });
  await expect(callMacControl(command, await answering((socket) => socket.destroy()))).resolves.toEqual({ error: "result_unknown" });
});

it("does not wait forever or accept a broken reply", async () => {
  const path = await answering((socket, request) => { if (request.includes("broken")) socket.end("[1]\n"); });
  await expect(callMacControl(command, path, 30)).resolves.toEqual({ error: "result_unknown" });
  await expect(callMacControl({ tool: "broken", callId: "c2" }, path)).resolves.toEqual({ error: "invalid_reply" });
});
