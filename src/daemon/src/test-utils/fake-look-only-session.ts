import type { LookOnlyRuntime } from "../look-only/look-only-session.js";

/** A runtime that does what the test tells it to. */
export class FakeSession {
  said: string[] = [];
  steered: string[] = [];
  interrupts = 0;
  stopped = false;
  obeys = true;
  private queue: unknown[] = [];
  private wake: () => void = () => undefined;
  capabilities = { midTurnDelivery: "steer" };
  events = { [Symbol.asyncIterator]: () => this.read() };
  constructor(readonly input: Parameters<LookOnlyRuntime["open"]>[0], private readonly onTurn: (session: FakeSession, text: string) => void) {}
  private async *read() {
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift();
      await new Promise<void>((resolve) => { this.wake = resolve; });
    }
  }
  private emit(event: unknown) { this.queue.push(event); this.wake(); }
  private take(message: { text: string; delivery?: string }) {
    if (message.delivery === "steer_only") this.steered.push(message.text);
    else { this.said.push(message.text); this.onTurn(this, message.text); }
    return Promise.resolve({ status: "accepted" });
  }
  start = (message: { text: string }) => this.take(message);
  send = (message: { text: string; delivery?: string }) => this.take(message);
  interrupt = () => { this.interrupts += 1; if (this.obeys) this.end("interrupted"); return Promise.resolve({}); };
  stop = () => { this.stopped = true; return Promise.resolve({}); };
  write(text: string) { this.emit({ type: "assistant_message_completed", text }); }
  end(outcome = "success") { this.emit({ type: "turn_completed", result: outcome === "failed" ? { outcome, error: { message: "no credit" } } : { outcome } }); }
  answer(text: string) { this.write(text); this.end(); }
  crash() { this.emit({ type: "session_failed", error: { message: "crashed" } }); this.emit({ type: "session_closed" }); }
}
