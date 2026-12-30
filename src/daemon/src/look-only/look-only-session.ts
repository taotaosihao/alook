import { randomUUID } from "node:crypto";
import type { DaemonAgentSession } from "../manager/index.js";
import type { RuntimeConfig } from "../runtime-config.js";

const STOP_LIMIT_MS = 30_000;
const STOP = { reason: "shutdown", forceAfterMs: 5_000 } as const;

export type OpenedSession = Pick<DaemonAgentSession, "capabilities" | "events" | "start" | "send" | "interrupt" | "stop">;

/** What it takes to let a bot look something up on this computer. */
export interface LookOnlyRuntime {
  /** The bot works on another computer over SSH, where nothing holds it back. */
  worksElsewhere(botUserId: string): boolean;
  /** The bot as it is set up now. `home` is where its memory is. */
  bot(botUserId: string): Promise<{ name: string; home: string; runtimeConfig: RuntimeConfig }>;
  /** Opens a session that can look at everything and change nothing. */
  open(input: { botUserId: string; directory: string; instructions: string; runtimeConfig: RuntimeConfig }): Promise<OpenedSession>;
}

/** Talks with one such session, a turn at a time. */
export class LookOnlySession {
  private started = false;
  private ended = false;
  private onText: (text: string) => void = () => undefined;
  private onEnd: (failure: string | null) => void = () => undefined;
  private cutTurn: () => void = () => undefined;

  /** `onGone`: the session ended by itself. */
  constructor(private readonly session: OpenedSession, private readonly onGone: () => void) { void this.listen(); }

  /** Is stopped when nothing came of it for `limitMs`. `onText` may restart that time. */
  async turn(text: string, limitMs: number, onText: (text: string, restart: () => void) => void, reminder?: { afterMs: number; text: string }): Promise<{ cut: boolean }> {
    const { session } = this;
    if (this.ended) throw new Error("the session has ended");
    const timers: ReturnType<typeof setTimeout>[] = [];
    const stopTimers = () => { for (const timer of timers.splice(0)) clearTimeout(timer); };
    let cut = false;
    try {
      const failure = await new Promise<string | null>((resolve) => {
        this.cutTurn = () => {
          if (cut) return;
          cut = true;
          timers.push(setTimeout(() => { resolve("the runtime does not stop"); }, STOP_LIMIT_MS));
          void session.interrupt({ requestId: randomUUID(), reason: "the result is due" }).catch(() => undefined);
        };
        const watch = () => {
          stopTimers();
          if (reminder && session.capabilities.midTurnDelivery === "steer") {
            timers.push(setTimeout(() => { void session.send({ id: randomUUID(), kind: "user", text: reminder.text, delivery: "steer_only" }).catch(() => undefined); }, reminder.afterMs));
          }
          timers.push(setTimeout(this.cutTurn, limitMs));
        };
        this.onText = (written) => { onText(written, watch); };
        this.onEnd = resolve;
        watch();
        const message = { id: randomUUID(), kind: "user", text } as const;
        const sent = this.started ? session.send(message) : session.start(message);
        this.started = true;
        sent.then((receipt) => { if (receipt.status === "rejected") resolve(receipt.error?.message ?? receipt.reason); }, (error: unknown) => { resolve(String(error)); });
      });
      if (failure !== null) throw new Error(failure);
      return { cut };
    } finally {
      stopTimers();
      this.onText = () => undefined;
      this.onEnd = () => undefined;
      this.cutTurn = () => undefined;
    }
  }

  /** Stops the turn that is going on, if there is one. */
  cut(): void { this.cutTurn(); }

  async close(): Promise<void> {
    this.ended = true;
    this.onEnd("the session was closed");
    await this.session.stop(STOP).catch(() => undefined);
  }

  private async listen(): Promise<void> {
    let failure = "the session has ended";
    try {
      for await (const event of this.session.events) {
        if (event.type === "assistant_message_completed") this.onText(event.text);
        else if (event.type === "turn_completed") this.onEnd(event.result.outcome === "failed" ? event.result.error.message : null);
        else if (event.type === "session_failed") failure = event.error.message;
        else if (event.type === "session_closed") break;
      }
    } catch (error) {
      failure = String(error);
    }
    if (this.ended) return;
    this.ended = true;
    this.onGone();
    this.onEnd(failure);
  }
}
