import path from "node:path"
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin"
import { defineProject } from "vitest/config"

const migrations = await readD1Migrations(path.resolve(import.meta.dirname, "../web/migrations"))

function okStub(): Response {
  return Response.json({ ok: true })
}

const wsDoWorkerScript = `
const todoAlarmFailures = new Map();
export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__todo_alarm_test") {
      return request.json().then(({ owner, failures }) => { todoAlarmFailures.set(owner, failures); return Response.json({ ok: true }); });
    }
    if (url.pathname.endsWith("/sync-alarm")) {
      return request.json().then(({ ownerUserId }) => {
        const failures = todoAlarmFailures.get(ownerUserId) || 0;
        if (failures) { todoAlarmFailures.set(ownerUserId, failures - 1); return Response.json({ error: "test alarm unavailable" }, { status: 503 }); }
        return Response.json({ nextAlarmMs: Date.now() + 1000 });
      });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      server.send(JSON.stringify({
        forwarded: true,
        pathname: url.pathname,
        search: url.search,
        hasInternal: request.headers.has("X-Alook-Internal"),
      }));
      server.close(1000, "done");
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/presence/users") {
      return Response.json({ online: [], offline: [] });
    }
    if (url.pathname === "/presence/server") {
      return Response.json({ onlineUserIds: [] });
    }
    if (url.pathname === "/rate-limit/check") {
      return Response.json({ allowed: true, retryAfterSec: 0 });
    }
    if (url.pathname === "/broadcast/community/message-delivery") {
      return Response.json({ failedUserIds: [] });
    }
    if (url.pathname === "/rate-limit/automation") {
      return Response.json({ allowed: true });
    }
    if (url.pathname.endsWith("/forward-diagnostics-collect")) {
      return Response.json({ attempted: 1 });
    }
    return Response.json({ ok: true, sent: 1, unsupported: 0 });
  },
};
`

export default defineProject({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          BETTER_AUTH_SECRET: "api-runtime-test-secret",
          ALOOK_PUBLIC_URL: "https://agents.example.com",
          ALOOK_PAGE_ORIGIN: "https://alook.page",
          ALOOK_PAGE_SERVICE_KEY: "runtime-page-service-key-32bytes-ok",
          ENCRYPTION_KEY: "api-runtime-encryption-key",
        },
        compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public", "enable_request_signal"],
        serviceBindings: {
          EMAIL_WORKER: okStub,
          ALOOK_PAGE_HOST: (request: Request) => {
            const url = new URL(request.url)
            if (url.pathname.startsWith("/alook/direct-open/")) {
              return Response.json({
                directUrl: "https://alook.page/direct/runtime-open",
                contentOrigin: "https://alook.page",
              })
            }
            return okStub()
          },
          QUEUE_WORKER: okStub,
        },
        workers: [
          {
            name: "alook-ws-do",
            modules: true,
            script: wsDoWorkerScript,
            compatibilityDate: "2026-09-07",
          },
        ],
      },
    }),
  ],
  test: {
    name: "api-runtime",
    // workerd rejects oversized WebSocket RPC frames when @cloudflare/vitest-plugin inlines fsModuleCache warm modules.
    fsModuleCache: false,
    include: ["test-runtime/**/*.runtime.test.ts"],
    setupFiles: [path.resolve(import.meta.dirname, "../ws-do/test-runtime/apply-migrations.ts")],
    fileParallelism: false,
    isolate: false,
    maxWorkers: 1,
    sequence: { groupOrder: 14 },
  },
})
