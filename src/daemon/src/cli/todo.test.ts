import { describe, expect, it } from "vitest";
import { Command } from "commander";
import { createServer } from "node:http";
import { registerTodoCommands } from "./todo.js";
import { createProxyServerApi } from "./proxy-server-api.js";
import { CredentialBroker, startCredentialProxy } from "../credentials/credential-proxy.js";

it("runs todo commands through the real credential proxy with structured bodies", async () => {
  const seen: Array<{ method: string; path: string; body: unknown; auth?: string; idempotency?: string }> = [];
  const upstream = createServer((req, res) => {
    let raw = ""; req.on("data", chunk => { raw += chunk });
    req.on("end", () => {
      seen.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : null, auth: req.headers.authorization, idempotency: req.headers["idempotency-key"] as string | undefined });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.method === "GET" ? { todos: [], hasMore: false, nextCursor: null } : { todo: { id: "todo_1", title: "Work", dueAt: null, doneAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } }));
    });
  });
  await new Promise<void>(resolve => upstream.listen(0,"127.0.0.1", resolve));
  const broker = new CredentialBroker({ upstreamBaseUrl: `http://127.0.0.1:${(upstream.address() as { port: number }).port}` });
  const proxy = await startCredentialProxy(broker);
  const reg = broker.mint("bot_1", "launch_1", ["read", "send"], "cmk_private_fixture");
  try {
    const api = createProxyServerApi({ proxyUrl: proxy.url, voucher: reg.voucher });
    async function run(...args: string[]) {
      const result: unknown[] = []; const program = new Command().exitOverride();
      registerTodoCommands(program, () => api, value => result.push(value));
      await program.parseAsync(["todo", ...args], { from: "user" }); return result[0];
    }
    expect(await run("list", "--completed")).toHaveProperty("success.todos");
    await run("add", "--title", "Work", "--due-at", "2026-12-22T15:00:00+08:00");
    await run("update", "todo_1", "--clear-due");
    await run("done", "todo_1"); await run("reopen", "todo_1", "--due-at", "2026-12-23T15:00:00+08:00");
    expect(seen.map(row => row.body)).toEqual([null, { title: "Work", dueAt: "2026-12-22T07:00:00.000Z" }, { dueAt: null }, { status: "done" }, { status: "open", dueAt: "2026-12-23T07:00:00.000Z" }]);
    expect(seen.every(row => row.auth === "Bearer cmk_private_fixture")).toBe(true);
    expect(seen[1]?.idempotency).toMatch(/^[a-f0-9-]{36}$/);
    const previous = seen.length;
    await expect(run("update", "todo_1", "--clear-due", "--due-at", "2026-01-01T00:00:00Z")).rejects.toThrow(/exclusive/);
    await expect(run("add", "--title", "Work", "--due-at", "2026-01-01T00:00:00")).rejects.toThrow(/timezone/);
    expect(seen).toHaveLength(previous);
  } finally { await proxy.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
});
