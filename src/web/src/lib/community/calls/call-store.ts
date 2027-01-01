import type { Msg } from "@/lib/community/models/message"
import type { DM } from "@/lib/community/models/people"

export type CallMode = "voice" | "video"
export type CallMessage = Pick<Msg, "id" | "authorId" | "content" | "seq"> & { replyTo?: Pick<NonNullable<Msg["replyTo"]>, "id"> }

export type OpenCall = { dm: DM; mode: CallMode }
/** The chat with another bot that got something to do in this call. */
export type SideChat = { bot: string; dmId: string }
type CallStoreState = { call: OpenCall | null; small: boolean; sideChats: readonly SideChat[] }

const empty: CallStoreState = { call: null, small: false, sideChats: [] }

/** The one call of this page, wherever the user goes in the app. */
class CallStore {
  private state = empty
  private readonly listeners = new Set<() => void>()
  /** Stands for the person who is signed in, and changes with them. */
  host: object | null = null

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  readonly read = () => this.state
  readonly readOnServer = () => empty

  /** For the one place that shows the call. Without it, for example after signing out, there is no call. */
  readonly attach = () => {
    const host = this.host = {}
    return () => {
      if (this.host === host) this.host = null
      this.end()
    }
  }

  /** With a call already going on, that one comes to the front instead. */
  start(call: OpenCall) {
    this.update({ ...this.state, call: this.state.call ?? call, small: false })
  }
  follow(chat: SideChat) {
    if (!this.state.call || this.state.sideChats.some(({ dmId }) => dmId === chat.dmId)) return
    this.update({ ...this.state, sideChats: [...this.state.sideChats, chat] })
  }
  readonly shrink = (small: boolean) => { this.update({ ...this.state, small }) }
  readonly end = () => { this.update(empty) }

  private update(state: CallStoreState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }
}

export const callStore = new CallStore()
