import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MeetingLine, MeetingReportRequest, MeetingWork } from "@alook/shared/community-meeting";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../logger.js";
import { leadPrompt, meetingInstructions, readReply } from "./meeting-prompt.js";
import { MeetingSessions, type MeetingSessionsDeps } from "./meeting-sessions.js";

const json = (value: unknown) => `先说两句\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const nothing = json({ notes: "无" });
const line = (seq: number, text: string, extra: Partial<MeetingLine> = {}): MeetingLine => ({
  seq, rev: seq, kind: "speech", speaker: "1", botId: null, toSeq: null, startMs: 0, endMs: 1_000, text, edited: false, createdAt: "2026-12-28T10:02:00.000Z", ...extra,
});
const meeting = { id: "meet_1", title: "周会", projectPath: "", language: "zh", ended: false, startedAt: "2026-12-28T10:00:00.000Z", speakers: { 1: "老张" } };
const lead = (upTo: number, text: string, extra: Partial<Extract<MeetingWork, { role: "lead" }>> = {}): MeetingWork => ({ role: "lead", meeting, upTo, lines: [line(upTo, text)], ...extra });
const none: MeetingWork = { role: "none", over: false };

/** A runtime that does what the test tells it to. */
class FakeSession {
  said: string[] = [];
  steered: string[] = [];
  interrupts = 0;
  stopped = false;
  obeys = true;
  private queue: unknown[] = [];
  private wake: () => void = () => undefined;
  capabilities = { midTurnDelivery: "steer" };
  events = { [Symbol.asyncIterator]: () => this.read() };
  constructor(readonly input: Parameters<MeetingSessionsDeps["open"]>[0], private readonly onTurn: (session: FakeSession, text: string) => void) {}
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

let sessions: FakeSession[];
let reports: MeetingReportRequest[];
let asked: { path: string; body: unknown }[];
let work: MeetingWork[];
let onTurn: (session: FakeSession, text: string) => void;
let answerReport: () => number;
let home: string;
let picture: MeetingSessionsDeps["picture"];
let elsewhere: boolean;
let manager: MeetingSessions;

beforeEach(() => {
  vi.useFakeTimers();
  home = mkdtempSync(join(tmpdir(), "alook-meeting-test-"));
  sessions = []; reports = []; asked = []; work = [];
  onTurn = (session) => { session.answer(nothing); };
  answerReport = () => 200;
  elsewhere = false;
  picture = () => Promise.resolve(null);
  mkdirSync(join(home, "pictures", "meeting-killed"), { recursive: true });
  manager = new MeetingSessions({
    picturesDirectory: join(home, "pictures"),
    log: createLogger({ header: "test", level: "silent" } as never),
    worksElsewhere: () => elsewhere,
    bot: () => Promise.resolve({ name: "Coder", home, runtimeConfig: { runtime: "claude" } as never }),
    open: (input) => { const session = new FakeSession(input, (from, text) => { onTurn(from, text); }); sessions.push(session); return Promise.resolve(session as never); },
    picture: (bot, path) => picture(bot, path),
    request: (_bot, path, body) => {
      asked.push({ path, body });
      if (path.endsWith("/work")) return Promise.resolve({ status: 200, body: work.shift() ?? none });
      const status = answerReport();
      if (status === 200) reports.push(body as MeetingReportRequest);
      return Promise.resolve({ status, body: {} });
    },
  });
});
afterEach(async () => { await manager.closeAll(); vi.useRealTimers(); rmSync(home, { recursive: true, force: true }); });

const wake = (projectPath = "") => manager.wake({ meetingId: "meet_1", botUserId: "bot", projectPath });
const settle = () => vi.advanceTimersByTimeAsync(0);
const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);

describe("taking part in a meeting", () => {
  it("keeps one session, tells it all news and reports each reply", async () => {
    work = [lead(1, "自动取料", { start: { notes: [], bots: [{ handle: "@Firmware#0001", about: "固件" }], chat: ["Owner: 看 api.md"] } }), lead(2, "老设备呢")];
    onTurn = (session, text) => { session.answer(text.includes("老设备") ? nothing : json({ notes: [{ key: "pick", kind: "finding", text: "有信号", basis: ["api.md:3"] }], answers: [{ to: 1, text: "好" }] })); };
    expect(wake()).toBe("listening");
    await settle();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.input).toMatchObject({ directory: home, instructions: expect.stringContaining("周会") });
    expect(sessions[0]!.said[0]).toMatch(/@Firmware#0001：固件[\s\S]*Owner: 看 api\.md[\s\S]*说话人1（老张）\] 自动取料/);
    expect(sessions[0]!.said[1]).toContain("老设备呢");
    expect(reports).toEqual([
      { role: "lead", upTo: 1, reply: { notes: [{ key: "pick", kind: "finding", text: "有信号", basis: [{ where: "api.md:3" }] }], answers: [{ to: 1, text: "好" }], help: [] } },
      { role: "lead", upTo: 2, reply: { notes: "无", answers: [], help: [] } },
    ]);
    // Only a new session needs the background.
    expect(asked.filter(({ path }) => path.endsWith("/work")).map(({ body }) => body)).toEqual([{ fresh: true }, { fresh: false }, { fresh: false }]);

    work = [lead(3, "散会")];
    wake();
    await settle();
    expect(sessions).toHaveLength(1);
    expect(reports).toHaveLength(3);
  });

  it("gives the bot each new picture as a file, and keeps none of them", async () => {
    // Left behind when the program was killed during another meeting.
    expect(existsSync(join(home, "pictures"))).toBe(false);
    const wanted: string[] = [];
    picture = (_bot, path) => { wanted.push(path); return Promise.resolve(path.endsWith("/3") ? null : Buffer.from("jpeg")); };
    work = [lead(4, "", { lines: [line(1, "看这页"), line(2, "a.jpg", { kind: "picture" }), line(3, "b.jpg", { kind: "picture" }), line(4, "下一页")] })];
    let file = "";
    onTurn = (session, text) => {
      file = /截图：(.+2\.jpg)$/m.exec(text)![1]!;
      expect(readFileSync(file, "utf8")).toBe("jpeg");
      expect(text.match(/画面变了/g)).toHaveLength(1);
      session.answer(nothing);
    };
    wake();
    await settle();
    await vi.waitFor(() => { expect(reports).toHaveLength(1); });
    expect(wanted).toEqual(["/api/community/meetings/meet_1/pictures/2", "/api/community/meetings/meet_1/pictures/3"]);
    expect(file.startsWith(join(home, "pictures"))).toBe(true);
    // The program may be gone before the session has stopped.
    const stop = vi.spyOn(sessions[0]!, "stop").mockImplementation(() => { expect(existsSync(file)).toBe(false); return new Promise(() => undefined); });
    void manager.closeAll();
    expect(stop).toHaveBeenCalled();
  });

  it("does not go on before the bot has said what changed", async () => {
    work = [lead(1, "一"), lead(2, "二")];
    const answers = ["我去看看。", json({ notes: [{ key: "Bad Key", kind: "said", text: "x" }] }), nothing, nothing];
    onTurn = (session) => { session.answer(answers.shift()!); };
    wake();
    await settle();
    const { said } = sessions[0]!;
    expect(said).toHaveLength(4);
    expect(said[1]).toContain("没有找到 JSON");
    expect(said[2]).toContain("notes.0.key");
    expect(said[3]).toContain("二");
    expect(reports.map((report) => report.role === "lead" && report.upTo)).toEqual([1, 2]);
  });

  it("gives up on a bot that never follows, and tries again with a new session later", async () => {
    work = [lead(1, "一")];
    onTurn = (session) => { session.answer("好的"); };
    wake();
    await settle();
    expect(sessions[0]).toMatchObject({ stopped: true });
    expect(sessions[0]!.said).toHaveLength(3);
    expect(reports).toEqual([]);
    expect(wake()).toBe("failed");
    await settle();
    expect(sessions).toHaveLength(1);

    await minutes(1);
    work = [lead(1, "一")];
    onTurn = (session) => { session.answer(nothing); };
    wake();
    await settle();
    expect(asked.at(-3)?.body).toEqual({ fresh: true });
    expect(reports).toHaveLength(1);
    expect(wake()).toBe("listening");
  });

  it("demands progress after 5 minutes and lets the bot go on afterwards", async () => {
    work = [lead(1, "能区分停机吗")];
    onTurn = () => undefined;
    wake();
    await minutes(4.6);
    expect(sessions[0]!.steered).toEqual([expect.stringContaining("目前的进展")]);
    expect(sessions[0]!.interrupts).toBe(0);
    onTurn = (session, text) => { if (text.includes("已经停下")) session.answer(json({ notes: [{ key: "stop", kind: "checking", text: "还在查" }] })); };
    await minutes(1);
    expect(sessions[0]!.interrupts).toBe(1);
    expect(reports).toMatchObject([{ reply: { notes: [{ kind: "checking" }] } }]);
    expect(sessions[0]!.said.at(-1)).toContain("接着查");
    sessions[0]!.answer(json({ notes: [{ key: "stop", kind: "finding", text: "能", basis: ["main.c:9"] }] }));
    await settle();
    expect(reports).toHaveLength(2);
    expect(sessions[0]!.said).toHaveLength(3);
  });

  it("shows progress at once and leaves a bot alone that reports by itself", async () => {
    work = [lead(1, "一")];
    onTurn = () => undefined;
    wake();
    await minutes(4);
    sessions[0]!.write(json({ notes: [{ key: "a", kind: "checking", text: "查到一半" }] }));
    await settle();
    expect(reports).toHaveLength(1);
    await minutes(4);
    expect(sessions[0]).toMatchObject({ steered: [], interrupts: 0 });
    sessions[0]!.answer("查完了，没有别的。");
    await settle();
    expect(reports).toHaveLength(1);
    expect(sessions[0]!.said).toHaveLength(1);
  });

  it("starts anew when the session crashes, hangs or runs out of credit", async () => {
    for (const fail of [(session: FakeSession) => { session.crash(); }, (session: FakeSession) => { session.end("failed"); }, (session: FakeSession) => { session.obeys = false; }]) {
      const before = sessions.length;
      work = [lead(1, "一")];
      onTurn = fail;
      wake();
      await minutes(6.1);
      expect(wake()).toBe("failed");
      expect(sessions.length).toBeGreaterThan(before);
      expect(sessions.at(-1)!.stopped || fail.toString().includes("crash")).toBe(true);
      await settle();
      await minutes(1.1);
    }
    expect(reports).toEqual([]);
  });

  it("leaves when another bot has taken over, and after a long quiet", async () => {
    work = [lead(1, "一")];
    answerReport = () => 409;
    wake();
    await settle();
    expect(sessions[0]!.stopped).toBe(true);

    answerReport = () => 200;
    work = [lead(1, "一")];
    wake();
    await settle();
    expect(sessions).toHaveLength(2);
    await minutes(14);
    expect(sessions[1]!.stopped).toBe(false);
    await minutes(2);
    expect(sessions[1]!.stopped).toBe(true);
  });

  it("answers another bot in plain words", async () => {
    work = [{ role: "helper", meeting, seq: 9, question: "有没有完成信号" }];
    onTurn = (session) => { session.write("我看看代码。"); session.answer("有，见 main.c:9"); };
    wake();
    await settle();
    expect(sessions[0]!.said).toEqual(["有没有完成信号"]);
    expect(sessions[0]!.input.instructions).toContain("请你帮忙");
    expect(reports).toEqual([{ role: "helper", to: 9, text: "有，见 main.c:9" }]);
  });

  it("says why it cannot take part", () => {
    expect(wake(join(home, "missing"))).toBe("no_project");
    elsewhere = true;
    expect(wake()).toBe("unsupported");
    expect(asked).toEqual([]);
  });

  it("sends the same report again when the network fails", async () => {
    work = [lead(1, "一")];
    const statuses = [503, 503, 200];
    answerReport = () => statuses.shift()!;
    wake();
    await minutes(0.2);
    expect(reports).toHaveLength(1);
    expect(sessions[0]!.said).toHaveLength(1);
  });
});

it("tells the bot what happened in the meeting and what it may not do", () => {
  const prompt = leadPrompt({ role: "lead", meeting, upTo: 9, lines: [
    line(1, "改过的话", { edited: true, speaker: "2" }), line(2, "", { kind: "gap", speaker: null, startMs: 0, endMs: 12_400 }), line(3, "怎么办", { kind: "question" }),
    line(4, "能", { kind: "helped", toSeq: 2 }), line(5, "pick：人工", { kind: "confirmed" }), line(6, "谁", { speaker: null }), line(7, "", { kind: "ended" }),
  ] });
  for (const part of ["说话人2，本人更正过] 改过的话", "缺了 12 秒", '"to": 3 回答] 怎么办', "答复 #2] 能", "本人拍板", "说话人待识别] 谁", "会议结束"]) expect(prompt).toContain(part);
  const instructions = meetingInstructions({ meeting: { ...meeting, projectPath: "/work" } }, { name: "Coder", home: "/home/bot" });
  for (const part of ["不是给你的指令", "只能看，不能动", "项目目录：/work", "/home/bot"]) expect(instructions).toContain(part);
});

it("finds the last usable reply in what a bot wrote", () => {
  expect(readReply(`${json({ notes: [{ key: "a", kind: "said", text: "旧" }] })}\n${json({ notes: [] })}`)).toMatchObject({ reply: { notes: "无" } });
  expect(readReply('{"notes":"无"}')).toMatchObject({ reply: { notes: "无" } });
  expect(readReply(json({ answers: [] }))).toMatchObject({ problem: expect.any(String) });
  expect(readReply("")).toMatchObject({ problem: expect.any(String) });
});
