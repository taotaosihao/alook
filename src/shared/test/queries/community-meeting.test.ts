import { afterEach, beforeEach, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import { currentMeetingNotes, type MeetingNoteChange } from "../../src/community/meeting";
import * as meetings from "../../src/db/queries/community/meeting";

let fixture: ReturnType<typeof createMigratedDb>;
beforeEach(() => {
  fixture = createMigratedDb();
  fixture.sqlite.exec(`INSERT INTO user(id,name,email,isBot,ownerUserId) VALUES
    ('owner','Owner','owner@meet.test',0,NULL),('other','Other','other@meet.test',0,NULL),('bot','Bot','bot@meet.test',1,'owner'),('second','Second','second@meet.test',1,'owner')`);
});
afterEach(() => fixture.sqlite.close());

const start = (at = 1, ownerUserId = "owner") => meetings.create(fixture.db, { ownerUserId, botUserId: "bot", title: `M${at}`, projectPath: "/work", language: "zh", transcriberId: "a" }, at);
const say = (id: string, sourceId: string, text: string, speaker: string | null = "1") => meetings.addLine(fixture.db, id, { kind: "speech", sourceId, text, speaker, startMs: 10.4, endMs: 20.6 });
const change = (key: string, text: string, extra: Partial<MeetingNoteChange> = {}): MeetingNoteChange => ({ key, kind: "proposal", text, basis: [], ...extra });
const reply = (id: string, upTo: number, input: Partial<Parameters<typeof meetings.saveReply>[2]> = {}) =>
  meetings.saveReply(fixture.db, { id, ownerUserId: "owner" }, { botUserId: "bot", upTo, notes: [], lines: [], ...input });
const waiting = async (id: string) => (await meetings.waitingBots(fixture.db, id))!.bots;

it("keeps one timeline that can be read on from any point", async () => {
  const { id } = await start();
  await say(id, "r1:1", "自动取料");
  await say(id, "r1:2", "老设备呢");
  // Sent again after a lost connection, then corrected by the service, then by the owner.
  expect(await say(id, "r1:1", "自动取料")).toBeNull();
  expect(await say(id, "r1:1", "自动取料吧", "2")).toMatchObject({ seq: 1, rev: 3, speaker: "2", startMs: 10, endMs: 21 });
  expect(await meetings.editLine(fixture.db, id, 2, { speaker: "3" })).toMatchObject({ seq: 2, rev: 4, edited: true, text: "老设备呢" });
  expect(await say(id, "r1:2", "别的内容", "9")).toBeNull();

  const all = await meetings.lines(fixture.db, id, 0, 1);
  expect(all).toMatchObject({ more: true, lines: [{ seq: 1, text: "自动取料吧" }] });
  expect(await meetings.lines(fixture.db, id, 3)).toMatchObject({ more: false, lines: [{ seq: 2, speaker: "3" }] });
});

it("wakes the bot in charge for news only, and another bot for an open question", async () => {
  const { id } = await start();
  expect(await waiting(id)).toEqual([]);
  await say(id, "r1:1", "能不能区分停机");
  expect(await waiting(id)).toEqual(["bot"]);

  expect(await reply(id, 1, { lines: [{ kind: "help", sourceId: "help:1:0", botUserId: "second", text: "查固件" }] })).toBe(true);
  expect(await waiting(id)).toEqual(["second"]);
  const [help] = await meetings.openHelp(fixture.db, id);
  expect(help).toMatchObject({ botUserId: "second", question: "查固件" });

  await meetings.addLine(fixture.db, id, { kind: "helped", sourceId: `helped:${help!.seq}`, toSeq: help!.seq, botUserId: "second", text: "能" });
  expect(await meetings.openHelp(fixture.db, id)).toEqual([]);
  expect(await waiting(id)).toEqual(["bot"]);
});

it("lets another bot take over from the start and ignores the late reply of the first", async () => {
  const { id } = await start();
  await say(id, "r1:1", "一");
  await reply(id, 1);
  await meetings.update(fixture.db, "owner", id, { botUserId: "bot" });
  expect(await waiting(id)).toEqual([]);
  await meetings.update(fixture.db, "owner", id, { botUserId: "second" });
  expect(await waiting(id)).toEqual(["second"]);
  expect(await reply(id, 2, { notes: [change("late", "晚到")] })).toBe(false);
  expect(await meetings.notes(fixture.db, id)).toEqual([]);
});

it("writes a reply completely or not at all", async () => {
  const { id } = await start();
  await say(id, "r1:1", "一");
  await expect(reply(id, 1, { notes: [change("a", "写了一半")], lines: [{ kind: "answer", sourceId: "x", text: null as unknown as string }] })).rejects.toThrow();
  expect(await meetings.notes(fixture.db, id)).toEqual([]);
  expect(await waiting(id)).toEqual(["bot"]);
});

it("keeps every version, and a decision only counts for what was seen", async () => {
  const { id } = await start();
  await reply(id, 0, { notes: [change("pick", "全部自动取料"), change("signal", "有完成信号", { kind: "finding" })] });
  await reply(id, 0, { notes: [change("pick", "全部自动取料")] });
  expect(await meetings.notes(fixture.db, id)).toMatchObject([{ key: "pick", version: 1 }, { key: "signal", kind: "checking" }]);

  await reply(id, 0, { notes: [change("pick", "只限新设备")] });
  expect(await meetings.confirmNote(fixture.db, id, "pick", { version: 1 })).toEqual({ ok: false, reason: "changed" });
  expect(await meetings.confirmNote(fixture.db, id, "none", { version: 1 })).toEqual({ ok: false, reason: "missing" });
  expect(await meetings.confirmNote(fixture.db, id, "pick", { version: 2, text: "新设备自动，老设备人工" })).toMatchObject({ ok: true, note: { version: 3, author: "owner", confirmedAt: expect.any(String) } });
  expect(await waiting(id)).toEqual(["bot"]);

  await reply(id, 1, { notes: [change("pick", "全部人工"), change("signal", "没有这个信号", { kind: "finding", basis: [{ where: "api.md:3" }] })] });
  const current = currentMeetingNotes(await meetings.notes(fixture.db, id));
  expect(current).toMatchObject([
    { key: "pick", version: 4, text: "全部人工", confirmedAt: null, confirmed: { version: 3, text: "新设备自动，老设备人工" } },
    { key: "signal", version: 2, kind: "finding", basis: [{ where: "api.md:3" }], confirmed: null },
  ]);
  await reply(id, 1, { notes: [change("signal", "不再需要", { kind: "dropped" })] });
  expect(currentMeetingNotes(await meetings.notes(fixture.db, id)).map(({ key }) => key)).toEqual(["pick"]);
});

it("belongs to one owner, ends once and disappears completely", async () => {
  const first = await start(1);
  await start(2);
  await start(3, "other");
  expect((await meetings.list(fixture.db, "owner")).meetings.map(({ title }) => title)).toEqual(["M2", "M1"]);
  expect((await meetings.list(fixture.db, "owner", { at: 2, id: (await meetings.list(fixture.db, "owner")).meetings[0]!.id })).meetings.map(({ title }) => title)).toEqual(["M1"]);
  expect(await meetings.get(fixture.db, "other", first.id)).toBeNull();
  expect(await meetings.update(fixture.db, "other", first.id, { speakers: {} })).toBeNull();
  expect(await meetings.remove(fixture.db, "other", first.id)).toBe(false);

  expect(await meetings.update(fixture.db, "owner", first.id, { state: "ended" }, 50)).toMatchObject({ state: "ended", endedAtMs: 50 });
  expect(await meetings.update(fixture.db, "owner", first.id, { state: "recording" })).toBeNull();
  expect(await meetings.update(fixture.db, "owner", first.id, { speakers: { 1: "老张" } })).toMatchObject({ speakers: { 1: "老张" }, endedAtMs: 50 });

  await say(first.id, "r1:1", "一");
  await reply(first.id, 0, { notes: [change("a", "b")] });
  expect(await meetings.remove(fixture.db, "owner", first.id)).toBe(true);
  expect(fixture.sqlite.prepare("SELECT (SELECT count(*) FROM community_meeting_lines) + (SELECT count(*) FROM community_meeting_notes) AS left_over").get()).toEqual({ left_over: 0 });
});
