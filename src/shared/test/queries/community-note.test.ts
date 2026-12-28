import { afterEach, beforeEach, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import * as note from "../../src/db/queries/community/note";

let fixture: ReturnType<typeof createMigratedDb>;
const statements: Array<{ query: string; params: unknown[] }> = [];
beforeEach(() => {
  statements.length = 0;
  fixture = createMigratedDb({ logQuery: (query, params) => statements.push({ query, params }) });
  fixture.sqlite.exec(`INSERT INTO user(id,name,email,isBot,ownerUserId) VALUES
    ('owner','Owner','owner@note.test',0,NULL),('other','Other','other@note.test',0,NULL),('bot','Bot','bot@note.test',1,'owner');
    INSERT INTO community_channel(id,type,created_at) VALUES('dm','dm','2026-01-01T00:00:00.000Z');`);
});
afterEach(() => fixture.sqlite.close());

const add = (title: string, at: number, extra: Partial<Parameters<typeof note.add>[1]> = {}) =>
  note.add(fixture.db, { ownerUserId: "owner", botUserId: "bot", kind: "note", state: "ready", title, ...extra }, at);
const titles = async (input: Parameters<typeof note.list>[2]) => (await note.list(fixture.db, "owner", input)).notes.map((row) => row.title);

it("searches, filters and archives within one owner", async () => {
  const tea = await add("Tea", 1, { tags: ["饮食", "茶"], content: "Green 100% leaf" });
  await add("Page", 2, { kind: "bookmark", sourceUrl: "https://example.com/Guide", tags: ["饮食习惯"] });
  await add("Theirs", 3, { ownerUserId: "other", tags: ["饮食"] });

  expect(await titles({ view: "all" })).toEqual(["Page", "Tea"]);
  expect(await titles({ view: "bookmark" })).toEqual(["Page"]);
  expect(await titles({ view: "all", tag: "饮食" })).toEqual(["Tea"]);
  expect(await titles({ view: "all", query: "GREEN 100%" })).toEqual(["Tea"]);
  expect(await titles({ view: "all", query: "guide" })).toEqual(["Page"]);
  expect(await titles({ view: "all", query: `${"很长的搜索".repeat(20)}` })).toEqual([]);
  expect(await note.tags(fixture.db, "owner")).toEqual(expect.arrayContaining([{ tag: "饮食", count: 1 }, { tag: "茶", count: 1 }, { tag: "饮食习惯", count: 1 }]));

  await note.update(fixture.db, "owner", tea.id, { archived: true });
  expect(await titles({ view: "all" })).toEqual(["Page"]);
  expect(await titles({ view: "archived" })).toEqual(["Tea"]);
  expect((await note.tags(fixture.db, "owner")).map((row) => row.tag)).toEqual(["饮食习惯"]);
});

it("turns a captured item into a note once text is written, not when it is only archived", async () => {
  const saved = await add("", 1, { state: "organizing", original: "原文" });
  expect(note.presentNote(saved)).toMatchObject({ state: "organizing", excerpt: "原文", message: null });
  expect((await note.update(fixture.db, "owner", saved.id, { archived: true }))!.state).toBe("organizing");
  await note.delivered(fixture.db, "owner", saved.id, { botUserId: "bot", channelId: "dm", messageSeq: 7 });
  const ready = await note.update(fixture.db, "owner", saved.id, { title: "整理好了", content: "要点", tags: ["a"], archived: false });
  expect(note.presentNote(ready!)).toMatchObject({ state: "ready", content: "要点", original: "原文", archived: false, message: { channelId: "dm", seq: 7 } });
  await note.reopen(fixture.db, "owner", saved.id);
  expect((await note.get(fixture.db, "owner", saved.id))!.state).toBe("organizing");
});

it("hides notes from other owners and keeps them when the bot or chat is removed", async () => {
  const saved = await add("Mine", 1, { channelId: "dm" });
  expect(await note.get(fixture.db, "other", saved.id)).toBeNull();
  expect(await note.update(fixture.db, "other", saved.id, { title: "x" })).toBeNull();
  expect(await note.remove(fixture.db, "other", saved.id)).toBe(false);
  fixture.sqlite.exec("PRAGMA foreign_keys=ON; DELETE FROM user WHERE id='bot'; DELETE FROM community_channel WHERE id='dm';");
  expect(await note.get(fixture.db, "owner", saved.id)).toMatchObject({ title: "Mine", botUserId: null, channelId: null });
  expect(await note.remove(fixture.db, "owner", saved.id)).toBe(true);
});

it("pages without gaps and reads only this owner's index range", async () => {
  for (let index = 0; index < 60; index++) await add(`n${index}`, 1 + Math.floor(index / 3));
  const first = await note.list(fixture.db, "owner", { view: "all" });
  const [at, id] = first.nextCursor!.split("|");
  const second = await note.list(fixture.db, "owner", { view: "all", cursor: { at: Number(at), id: id! } });
  expect(new Set([...first.notes, ...second.notes].map((row) => row.id)).size).toBe(60);
  expect(second.nextCursor).toBeNull();
  const { query, params } = statements.at(-1)!;
  const plan = fixture.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...(params as never[])) as Array<{ detail: string }>;
  expect(plan.map((row) => row.detail).join("\n")).toMatch(/SEARCH community_notes USING INDEX idx_community_notes_owner/);
});
