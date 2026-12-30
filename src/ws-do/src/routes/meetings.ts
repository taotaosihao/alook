import type { MeetingSetup } from "@alook/shared/community-meeting"
import { abilitiesOf, readTranscribers } from "../meetings/transcribers"
import type { RouterContext } from "../router-context"

const MEETING_ID_RE = /^meet_[\w-]{10,64}$/

export function getMeeting(env: Env, id: string | null | undefined): DurableObjectStub | null {
  return id && MEETING_ID_RE.test(id) ? env.MEETING_DO.get(env.MEETING_DO.idFromName(id)) : null
}

/** The API has checked whose meeting it is. */
export async function handleMeetings({ request, env, url }: RouterContext): Promise<Response | null> {
  if (url.pathname === "/meetings/setup" && request.method === "GET") return Response.json(setup(env))
  const match = /^\/meetings\/([^/]+)\/(prepare|changed|ended|removed)$/.exec(url.pathname)
  if (!match || request.method !== "POST") return null
  const meeting = getMeeting(env, match[1])
  if (!meeting) return Response.json({ error: "invalid meeting" }, { status: 400 })
  return meeting.fetch(`http://internal/${match[2]}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: await request.text() })
}

/** Which services there are, without anything that opens them. */
function setup(env: Env): MeetingSetup {
  return {
    transcribers: readTranscribers(env as unknown as Record<string, unknown>).filter(({ key }) => key).map((config) => {
      const { live, speakers } = abilitiesOf(config)
      return { id: config.id, model: config.model, host: new URL(config.url).host, live, speakers }
    }),
  }
}
