import type { RouterContext } from "../router-context"

const CALL_ID_RE = /^[0-9a-f-]{36}$/

export function getCall(env: Env, id: string | null | undefined): DurableObjectStub | null {
  return id && CALL_ID_RE.test(id) ? env.CALL_DO.get(env.CALL_DO.idFromName(id)) : null
}

/** The API has checked who is calling. The unguessable id then opens this one call, once. */
export async function handleCallPrepare({ request, env, url }: RouterContext): Promise<Response | null> {
  const match = /^\/calls\/([^/]+)\/prepare$/.exec(url.pathname)
  if (!match || request.method !== "POST") return null
  const call = getCall(env, match[1])
  if (!call) return Response.json({ error: "invalid call" }, { status: 400 })
  return call.fetch("http://internal/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: await request.text() })
}
