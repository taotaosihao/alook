import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { main } from "./index.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "phone-test-"));
  const path = join(dir, "adb");
  await writeFile(path, `#!/usr/bin/env node
const fs = require("node:fs");
if (process.env.ALOOK_MACHINE_KEY) process.exit(2);
fs.appendFileSync(__dirname + "/calls", JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.FAKE_FAILURE) process.exit(1);
if (process.argv[4] === "exec-out") process.stdout.write(Buffer.from(process.env.FAKE_PNG || "", "base64"));
else console.log("Physical size: 720x1280\\nOverride size: 360x640");
`, { mode: 0o700 });
  vi.stubEnv("ALOOK_ADB", path);
  vi.stubEnv("ALOOK_MACHINE_KEY", "must-not-inherit");
  vi.stubEnv("ALOOK_PHONE_SERIAL", "phone-1");
  vi.stubEnv("ALOOK_PHONE_CONTROL", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function run(...args: string[]) {
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await main(["phone", ...args]);
    return JSON.parse(String(output.mock.calls[0][0]));
  } finally {
    output.mockRestore();
  }
}

it("refuses unspecified phones and shell arguments before adb", async () => {
  expect((await run("tap", "1;id", "2")).error).toMatch(/integer/);
  vi.stubEnv("ALOOK_PHONE_SERIAL", undefined);
  expect((await run("status")).error).toMatch(/SERIAL/);
  await expect(stat(join(dir, "calls"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("pins every command, reads override size and never resends uncertain input", async () => {
  expect((await run("status")).success).toEqual({ width: 360, height: 640 });
  expect((await run("tap", "10", "20")).success.dispatched).toBe(true);
  vi.stubEnv("FAKE_FAILURE", "1");
  expect((await run("back")).hint).toMatch(/unknown/);
  expect((await readFile(join(dir, "calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line))).toEqual([
    ["-s", "phone-1", "shell", "wm", "size"],
    ["-s", "phone-1", "shell", "input", "tap", "10", "20"],
    ["-s", "phone-1", "shell", "input", "keyevent", "4"],
  ]);
});

it("rejects missing screenshots and saves a private local PNG", async () => {
  const path = join(dir, "test.png");
  expect((await run("screenshot", path)).error).toMatch(/PNG/);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  vi.stubEnv("FAKE_PNG", png);
  const { success } = await run("screenshot", path);
  expect(success).toMatchObject({ width: 1, height: 1 });
  expect((await stat(success.path)).mode & 0o777).toBe(0o600);
  expect((await run("screenshot", path)).code).toBe("EEXIST");
  await writeFile(path, "old");
  expect((await run("screenshot", path, "--overwrite")).success).toMatchObject({ path, width: 1, height: 1 });
  expect(await readFile(path)).toEqual(Buffer.from(png, "base64"));
});

it("allows explicitly enabled private bot calls with validated coordinates", async () => {
  expect((await run("swipe", "0", "1", "2", "9;id")).error).toMatch(/integer/);
  expect((await run("swipe", "0", "1", "2", "3")).success.dispatched).toBe(true);
  expect((await run("home")).success.dispatched).toBe(true);
  vi.stubEnv("ALOOK_AGENT_ID", "group-bot");
  vi.stubEnv("ALOOK_PROXY_URL", "http://localhost/private");
  expect((await run("back")).success.dispatched).toBe(true);
  expect((await readFile(join(dir, "calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line))).toEqual([
    ["-s", "phone-1", "shell", "input", "swipe", "0", "1", "2", "3"],
    ["-s", "phone-1", "shell", "input", "keyevent", "3"],
    ["-s", "phone-1", "shell", "input", "keyevent", "4"],
  ]);
});

it("tells a bot which tools a phone has", async () => {
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await main(["phone", "call", "-h"]);
    const help = output.mock.calls.map(([text]) => String(text)).join("");
    for (const tool of ["screen_read", "notification_reply", "file_search", "call_apps", "call_app_set"]) expect(help).toContain(tool);
  } finally {
    output.mockRestore();
  }
});

it("lists authorized remote phones and invokes phone tools via proxy API", async () => {
  const received: Array<{ method: string; url: string; body: unknown }> = [];
  let phones = [{ id: "m_phone_1", displayName: "Pixel", hostname: "pixel", platform: "android", status: "online" }];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      received.push({ method: req.method || "", url: req.url || "", body });
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url === "/api/community/machines/phone-targets") {
        res.end(JSON.stringify({ machines: phones }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/community/machines/m_phone_1/phone-tool") {
        res.end(JSON.stringify({ result: { ok: true, tool: (body as { tool?: string })?.tool } }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const tokenFile = join(dir, "proxy.token");
  await writeFile(tokenFile, "test-token", { mode: 0o600 });
  try {
    vi.stubEnv("ALOOK_PROXY_URL", `http://127.0.0.1:${port}`);
    vi.stubEnv("ALOOK_PROXY_TOKEN_FILE", tokenFile);
    vi.stubEnv("ALOOK_AGENT_ID", "bot_1");
    expect((await run("devices")).success).toEqual({ machines: phones });
    expect((await run("call", "screen", "--args", "{\"ocr\":true}", "--unattended")).success).toEqual({
      result: { ok: true, tool: "screen" },
    });
    expect(received.at(-1)).toMatchObject({
      method: "POST",
      url: "/api/community/machines/m_phone_1/phone-tool",
      body: { tool: "screen", arguments: { ocr: true }, unattended: true },
    });
    expect((await run("call", "screen", "--args", "not-json")).error).toMatch(/JSON/);
    phones = [];
    expect((await run("call", "screen")).error).toMatch(/No Android phones or Macs/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
