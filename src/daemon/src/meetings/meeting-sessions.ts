import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MeetingCommand } from "@alook/shared";
import { MeetingWorkSchema, type MeetingBotState, type MeetingReportRequest, type MeetingWork } from "@alook/shared/community-meeting";
import type { Logger } from "../logger.js";
import type { DaemonAgentSession } from "../manager/index.js";
import type { RuntimeConfig } from "../runtime-config.js";
import { ANSWER_NOW, formatReminder, GO_ON, helperInstructions, leadPrompt, meetingInstructions, PROGRESS_FIRST, PROGRESS_REMINDER, readReply, type MeetingBot } from "./meeting-prompt.js";

const REMIND_AFTER_MS = 4.5 * 60_000;
const CUT_AFTER_MS = 5.5 * 60_000;
const HELPER_CUT_MS = 10 * 60_000;
const STOP_LIMIT_MS = 30_000;
const IDLE_MS = 15 * 60_000;
const RETRY_FAILED_MS = 60_000;
const MOST_TRIES = 3;
/** Older pictures are not fetched again for a bot that takes over. */
const MOST_PICTURES = 12;
const STOP = { reason: "shutdown", forceAfterMs: 5_000 } as const;

type Work = Exclude<MeetingWork, { role: "none" }>;
type Answer = { status: number; body: unknown };
type OpenedSession = Pick<DaemonAgentSession, "capabilities" | "events" | "start" | "send" | "interrupt" | "stop">;

export interface MeetingSessionsDeps {
  /** The bot works on another computer over SSH, where nothing holds it back. */
  worksElsewhere(botUserId: string): boolean;
  /** The bot as it is set up now. */
  bot(botUserId: string): Promise<MeetingBot & { runtimeConfig: RuntimeConfig }>;
  /** Opens a session that can look at everything and change nothing. */
  open(input: { botUserId: string; directory: string; instructions: string; runtimeConfig: RuntimeConfig }): Promise<OpenedSession>;
  /** Asks the server in the name of this bot. */
  request(botUserId: string, path: string, body: unknown): Promise<Answer>;
  /** One picture of the meeting, or null when it is gone. */
  picture(botUserId: string, path: string): Promise<Uint8Array | null>;
  /** Only for the pictures of the meetings going on. Nothing else is kept there. */
  picturesDirectory: string;
  log: Logger;
}

/** This bot has nothing more to do here, because another one took over or the meeting is gone. */
class Released extends Error {}

/** Keeps one separate session per bot and meeting, from the first words to the last note. */
export class MeetingSessions {
  private readonly parts = new Map<string, MeetingPart>();
  private stopping = false;

  constructor(private readonly deps: MeetingSessionsDeps) {
    // Whatever is there was left behind when this program was killed.
    removeFolder(deps.picturesDirectory, deps.log);
  }

  /** The server says that there is news. It asks again until the news has been dealt with, so nothing is lost here. */
  wake({ meetingId, botUserId, projectPath }: Pick<MeetingCommand, "meetingId" | "botUserId" | "projectPath">): MeetingBotState {
    if (this.stopping) return "away";
    if (this.deps.worksElsewhere(botUserId)) return "unsupported";
    if (projectPath && !isDirectory(projectPath)) return "no_project";
    const name = `${meetingId}:${botUserId}`;
    let part = this.parts.get(name);
    if (!part) {
      part = new MeetingPart(this.deps, meetingId, botUserId, () => { this.parts.delete(name); });
      this.parts.set(name, part);
    }
    return part.wake();
  }

  async closeAll(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.parts.values()].map((part) => part.close()));
  }
}

class MeetingPart {
  private session: OpenedSession | null = null;
  private started = false;
  private running = false;
  private again = false;
  private closed = false;
  private failedAt = 0;
  /** Where the bot finds the pictures of the meeting, until it is over. */
  private album: string | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private onText: (text: string) => void = () => undefined;
  private onEnd: (failure: string | null) => void = () => undefined;

  constructor(private readonly deps: MeetingSessionsDeps, private readonly meetingId: string, private readonly botUserId: string, private readonly onClosed: () => void) {}

  wake(): MeetingBotState {
    if (this.running) this.again = true;
    else if (Date.now() - this.failedAt >= RETRY_FAILED_MS) void this.run();
    return this.failedAt ? "failed" : "listening";
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    this.onClosed();
    // Before the session, because the program may not live until that has stopped.
    if (this.album) removeFolder(this.album, this.deps.log);
    await this.drop();
  }

  private async run(): Promise<void> {
    this.running = true;
    clearTimeout(this.idle);
    try {
      do {
        this.again = false;
        await this.catchUp();
        this.failedAt = 0;
      } while (this.again && !this.closed);
    } catch (error) {
      if (error instanceof Released) { await this.close(); return; }
      if (!this.closed) this.deps.log.warn("meeting session failed", { meetingId: this.meetingId, agentId: this.botUserId, error: String(error) });
      this.failedAt = Date.now();
      // What was not reported comes again, to a new session.
      await this.drop();
    } finally {
      this.running = false;
      if (!this.closed) this.idle = setTimeout(() => { void this.close(); }, IDLE_MS);
    }
  }

  private async catchUp(): Promise<void> {
    let last: Work | null = null;
    for (let goOn = 0; !this.closed;) {
      const work = MeetingWorkSchema.parse(await this.ask("work", { fresh: this.session === null }));
      if (work.role === "none") {
        if (!goOn || !last) return;
      } else last = work;
      this.session ??= await this.open(last);
      const news = work.role === "lead" ? leadPrompt(work, await this.pictures(work)) : work.role === "helper" ? work.question : "";
      const cut = await this.answer(last, [news, goOn ? GO_ON : ""].filter(Boolean).join("\n\n"));
      goOn = cut && last.role === "lead" && goOn < MOST_TRIES ? goOn + 1 : 0;
    }
  }

  /** Saves the pictures as files, because every runtime can open those. */
  private async pictures(work: Extract<Work, { role: "lead" }>): Promise<ReadonlyMap<number, string>> {
    const shown = work.lines.filter(({ kind }) => kind === "picture").slice(-MOST_PICTURES);
    const files = new Map<number, string>();
    await Promise.all(shown.map(async ({ seq }) => {
      const picture = await this.deps.picture(this.botUserId, `${this.path}/pictures/${seq}`).catch(() => null);
      if (!picture || this.closed) return;
      if (!this.album) {
        mkdirSync(this.deps.picturesDirectory, { recursive: true, mode: 0o700 });
        this.album = mkdtempSync(join(this.deps.picturesDirectory, "meeting-"));
      }
      const file = join(this.album, `${seq}.jpg`);
      writeFileSync(file, picture, { mode: 0o600 });
      files.set(seq, file);
    }));
    return files;
  }

  private async open(work: Work): Promise<OpenedSession> {
    const { runtimeConfig, ...bot } = await this.deps.bot(this.botUserId);
    const instructions = (work.role === "lead" ? meetingInstructions : helperInstructions)(work, bot);
    const session = await this.deps.open({ botUserId: this.botUserId, directory: work.meeting.projectPath || bot.home, instructions, runtimeConfig });
    this.started = false;
    void this.listen(session);
    return session;
  }

  /** Does not end before something usable was reported. True when it had to be cut short. */
  private async answer(work: Work, text: string): Promise<boolean> {
    let cut = false;
    let say = text;
    for (let tries = 0; tries < MOST_TRIES; tries += 1) {
      const turn = work.role === "lead" ? await this.leadTurn(work, say) : await this.helperTurn(work, say);
      cut ||= turn.cut;
      if (!turn.say) return cut;
      say = turn.say;
    }
    throw new Error("no usable reply");
  }

  private async leadTurn(work: Extract<Work, { role: "lead" }>, text: string): Promise<{ cut: boolean; say?: string }> {
    let problem = "没有内容";
    let reported = false;
    let reporting: Promise<void> = Promise.resolve();
    const { cut } = await this.turn(text, CUT_AFTER_MS, (written, restart) => {
      const read = readReply(written);
      if ("problem" in read) { problem = read.problem; return; }
      reported = true;
      restart();
      // Progress is shown at once, while the bot goes on looking.
      reporting = reporting.then(() => this.report({ role: "lead", upTo: work.upTo, reply: read.reply }));
      reporting.catch(() => undefined);
    });
    await reporting;
    return reported ? { cut } : { cut, say: cut ? PROGRESS_FIRST : formatReminder(problem) };
  }

  private async helperTurn(work: Extract<Work, { role: "helper" }>, text: string): Promise<{ cut: boolean; say?: string }> {
    let answer = "";
    const { cut } = await this.turn(text, HELPER_CUT_MS, (written) => { answer = written.trim(); });
    if (!answer || cut) return { cut, say: ANSWER_NOW };
    await this.report({ role: "helper", to: work.seq, text: answer.slice(0, 6_000) });
    return { cut: false };
  }

  /** One turn. It is stopped when nothing was reported for too long. */
  private async turn(text: string, limitMs: number, onText: (text: string, restart: () => void) => void): Promise<{ cut: boolean }> {
    const session = this.session!;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const stopTimers = () => { for (const timer of timers.splice(0)) clearTimeout(timer); };
    let cut = false;
    try {
      const failure = await new Promise<string | null>((resolve) => {
        const watch = () => {
          stopTimers();
          if (limitMs === CUT_AFTER_MS && session.capabilities.midTurnDelivery === "steer") {
            timers.push(setTimeout(() => { void session.send({ id: randomUUID(), kind: "user", text: PROGRESS_REMINDER, delivery: "steer_only" }).catch(() => undefined); }, REMIND_AFTER_MS));
          }
          timers.push(setTimeout(() => {
            cut = true;
            timers.push(setTimeout(() => { resolve("the runtime does not stop"); }, STOP_LIMIT_MS));
            void session.interrupt({ requestId: randomUUID(), reason: "meeting progress is due" }).catch(() => undefined);
          }, limitMs));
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
    }
  }

  private async listen(session: OpenedSession): Promise<void> {
    let failure = "the session has ended";
    try {
      for await (const event of session.events) {
        if (event.type === "assistant_message_completed") this.onText(event.text);
        else if (event.type === "turn_completed") this.onEnd(event.result.outcome === "failed" ? event.result.error.message : null);
        else if (event.type === "session_failed") failure = event.error.message;
        else if (event.type === "session_closed") break;
      }
    } catch (error) {
      failure = String(error);
    }
    if (this.session !== session) return;
    this.session = null;
    this.onEnd(failure);
  }

  private async drop(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.onEnd("the session was closed");
    await session?.stop(STOP).catch(() => undefined);
  }

  private async report(report: MeetingReportRequest): Promise<void> {
    await this.ask("report", report);
  }

  private get path(): string { return `/api/community/meetings/${encodeURIComponent(this.meetingId)}`; }

  private async ask(what: "work" | "report", body: unknown): Promise<unknown> {
    let problem = "";
    for (let tries = 0; tries < MOST_TRIES; tries += 1) {
      if (tries > 0) await new Promise((resolve) => { setTimeout(resolve, 1_000 * 3 ** (tries - 1)); });
      const answer = await this.deps.request(this.botUserId, `${this.path}/${what}`, body).catch((error: unknown) => { problem = String(error); return null; });
      if (!answer) continue;
      if (answer.status < 300) return answer.body;
      if (answer.status === 404 || answer.status === 409) throw new Released(`server answered ${answer.status}`);
      problem = `server answered ${answer.status}`;
      if (answer.status < 500 && answer.status !== 429) break;
    }
    throw new Error(problem);
  }
}

function removeFolder(path: string, log: Logger): void {
  try { rmSync(path, { recursive: true, force: true }); } catch (error) { log.warn("meeting pictures were not removed", { error: String(error) }); }
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
