import type { LookupCommand, LookupResult } from "@alook/shared";
import type { Logger } from "../logger.js";
import { LookOnlySession, type LookOnlyRuntime } from "../look-only/look-only-session.js";
import { LOOKUP_DUE, lookupInstructions, lookupPrompt } from "./lookup-prompt.js";

/** Together with the last call they stay below the time the server waits. */
const PREPARE_MS = 70_000;
const QUESTION_MS = 40_000;
const LAST_CALL_MS = 20_000;
const IDLE_MS = 10 * 60_000;
const MAX_CHARS = 4_000;
const FAILED: LookupResult = { state: "failed", text: "" };

export interface CallLookupsDeps {
  runtime: LookOnlyRuntime;
  /** Hides what the owner marked as private before it leaves this computer. */
  hidePrivate(botUserId: string, text: string): Promise<string>;
  log: Logger;
}

/** Looks things up for the owner's phone calls, with one separate session per call. */
export class CallLookups {
  private readonly calls = new Map<string, CallLookup>();
  private stopping = false;

  constructor(private readonly deps: CallLookupsDeps) {}

  async answer(command: LookupCommand): Promise<LookupResult> {
    if (this.stopping) return FAILED;
    if (this.deps.runtime.worksElsewhere(command.botUserId)) return { state: "unsupported", text: "" };
    const name = `${command.callId}:${command.botUserId}`;
    let call = this.calls.get(name);
    if (!call) {
      call = new CallLookup(this.deps, () => { this.calls.delete(name); });
      this.calls.set(name, call);
    }
    return call.answer(command);
  }

  async closeAll(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.calls.values()].map((call) => call.close()));
  }
}

class CallLookup {
  private session: LookOnlySession | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private newest = 0;
  private closed = false;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: CallLookupsDeps, private readonly onClosed: () => void) {}

  /** Only the newest question counts. An earlier one ends without an answer. */
  answer(command: LookupCommand): Promise<LookupResult> {
    const own = ++this.newest;
    clearTimeout(this.idle);
    this.session?.cut();
    const answer = this.last.then(() => own === this.newest && !this.closed ? this.look(command, own) : FAILED);
    this.last = answer;
    return answer;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    this.onClosed();
    await this.drop();
  }

  private async look(command: LookupCommand, own: number): Promise<LookupResult> {
    try {
      const fresh = this.session === null;
      const session = this.session ??= await this.open(command);
      let text = "";
      const keep = (written: string) => { text = written.trim(); };
      const { cut } = await session.turn(lookupPrompt(command, fresh), command.question ? QUESTION_MS : PREPARE_MS, keep);
      if (own !== this.newest) return FAILED;
      if (cut) {
        // What it wrote so far was on the way, not the answer.
        text = "";
        await session.turn(LOOKUP_DUE, LAST_CALL_MS, keep);
      }
      if (!text) return FAILED;
      return { state: "done", text: (await this.deps.hidePrivate(command.botUserId, text)).slice(0, MAX_CHARS) };
    } catch (error) {
      if (!this.closed) this.deps.log.warn("lookup for a call failed", { agentId: command.botUserId, error: String(error) });
      await this.drop();
      return FAILED;
    } finally {
      if (!this.closed && own === this.newest) this.idle = setTimeout(() => { void this.close(); }, IDLE_MS);
    }
  }

  private async open(command: LookupCommand): Promise<LookOnlySession> {
    const { runtimeConfig, ...bot } = await this.deps.runtime.bot(command.botUserId);
    const opened = await this.deps.runtime.open({ botUserId: command.botUserId, directory: bot.home, instructions: lookupInstructions(command, bot), runtimeConfig });
    const session = new LookOnlySession(opened, () => { if (this.session === session) this.session = null; });
    if (this.closed) {
      await session.close();
      throw new Error("the call is over");
    }
    return session;
  }

  private async drop(): Promise<void> {
    const { session } = this;
    this.session = null;
    await session?.close();
  }
}
