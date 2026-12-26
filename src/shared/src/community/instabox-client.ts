export const DEFAULT_INSTABOX_API_BASE_URL = "https://api.instabox.sh";

type InstaboxSandboxSummary = {
  id: string;
  name: string;
  state: string;
  autoSuspendedAt: string | null;
  cooldownUntil: string | null;
};

type InstaboxActionResult =
  | { ok: true; action: "noop" | "wake" | "start" | "suspend"; state: string; sandboxId: string }
  | { ok: false; code: string; message: string; status: number; retryAfterSeconds?: number };

export function normalizeInstaboxBaseUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  const candidate = trimmed || DEFAULT_INSTABOX_API_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Invalid Instabox API base URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Instabox API base URL must use https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Instabox API base URL must not contain credentials or query");
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function parseApiError(body: unknown, status: number): { code: string; message: string; retryAfterSeconds?: number } {
  if (body && typeof body === "object" && "error" in body) {
    const err = (body as { error?: unknown }).error;
    if (err && typeof err === "object") {
      const rec = err as Record<string, unknown>;
      return {
        code: typeof rec.code === "string" && rec.code ? rec.code : `http_${status}`,
        message: typeof rec.message === "string" && rec.message ? rec.message : `Instabox API returned ${status}`,
        ...(typeof rec.retryAfterSeconds === "number" ? { retryAfterSeconds: rec.retryAfterSeconds } : {}),
      };
    }
  }
  return { code: `http_${status}`, message: `Instabox API returned ${status}` };
}

async function readJsonSafe(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function getInstaboxSandbox(
  input: { apiKey: string; sandboxId: string; apiBaseUrl?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; sandbox: InstaboxSandboxSummary } | { ok: false; code: string; message: string; status: number }> {
  const baseUrl = normalizeInstaboxBaseUrl(input.apiBaseUrl);
  const res = await fetchImpl(`${baseUrl}/v1/machines/${encodeURIComponent(input.sandboxId)}`, {
    method: "GET",
    headers: { "X-API-Key": input.apiKey },
  });
  const body = await readJsonSafe(res);
  if (!res.ok) {
    const parsed = parseApiError(body, res.status);
    return { ok: false, ...parsed, status: res.status };
  }
  const rec = (body ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    sandbox: {
      id: typeof rec.id === "string" ? rec.id : input.sandboxId,
      name: typeof rec.name === "string" ? rec.name : "",
      state: typeof rec.state === "string" ? rec.state : "unknown",
      autoSuspendedAt: typeof rec.autoSuspendedAt === "string" ? rec.autoSuspendedAt : null,
      cooldownUntil: typeof rec.cooldownUntil === "string" ? rec.cooldownUntil : null,
    },
  };
}

export async function wakeOrStartInstaboxSandbox(
  input: { apiKey: string; sandboxId: string; apiBaseUrl?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<InstaboxActionResult> {
  const baseUrl = normalizeInstaboxBaseUrl(input.apiBaseUrl);
  const current = await getInstaboxSandbox(input, fetchImpl);
  if (!current.ok) {
    return current;
  }
  const { sandbox } = current;
  if (sandbox.state === "running" || sandbox.state === "starting" || sandbox.state === "resuming") {
    return { ok: true, action: "noop", state: sandbox.state, sandboxId: sandbox.id };
  }

  const endpoint = sandbox.state === "suspended" && sandbox.autoSuspendedAt ? "wake" : "start";
  const res = await fetchImpl(`${baseUrl}/v1/machines/${encodeURIComponent(sandbox.id)}/${endpoint}`, {
    method: "POST",
    headers: {
      "X-API-Key": input.apiKey,
      "Content-Type": "application/json",
      "Idempotency-Key": `alook-${endpoint}-${sandbox.id}-${crypto.randomUUID()}`,
    },
    body: "{}",
  });
  const body = await readJsonSafe(res);
  if (res.ok) {
    return { ok: true, action: endpoint, state: "starting", sandboxId: sandbox.id };
  }
  const parsed = parseApiError(body, res.status);
  if (res.status === 409 && parsed.code === "operation_conflict") {
    return { ok: true, action: "noop", state: "starting", sandboxId: sandbox.id };
  }
  return { ok: false, ...parsed, status: res.status };
}

export async function suspendInstaboxSandbox(
  input: { apiKey: string; sandboxId: string; apiBaseUrl?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<InstaboxActionResult> {
  const baseUrl = normalizeInstaboxBaseUrl(input.apiBaseUrl);
  const current = await getInstaboxSandbox(input, fetchImpl);
  if (!current.ok) {
    return current;
  }
  const { sandbox } = current;
  if (sandbox.state === "suspended" || sandbox.state === "suspending" || sandbox.state === "stopped") {
    return { ok: true, action: "noop", state: sandbox.state, sandboxId: sandbox.id };
  }
  const res = await fetchImpl(`${baseUrl}/v1/machines/${encodeURIComponent(sandbox.id)}/suspend`, {
    method: "POST",
    headers: {
      "X-API-Key": input.apiKey,
      "Content-Type": "application/json",
      "Idempotency-Key": `alook-suspend-${sandbox.id}-${crypto.randomUUID()}`,
    },
    body: "{}",
  });
  const body = await readJsonSafe(res);
  if (res.ok) {
    return { ok: true, action: "suspend", state: "suspending", sandboxId: sandbox.id };
  }
  const parsed = parseApiError(body, res.status);
  if (res.status === 409 && parsed.code === "operation_conflict") {
    return { ok: true, action: "noop", state: "suspending", sandboxId: sandbox.id };
  }
  return { ok: false, ...parsed, status: res.status };
}
