import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import * as todo from "../../src/db/queries/community/todo";

let fixture: ReturnType<typeof createMigratedDb>;
const queries: Array<{ query: string; params: unknown[] }> = [];
beforeEach(() => {
  queries.length = 0;
  fixture = createMigratedDb({ logQuery: (query, params) => queries.push({ query, params }) });
  fixture.sqlite.exec(`INSERT INTO user(id,name,email,isBot,ownerUserId) VALUES
    ('owner','Owner','owner@todo.test',0,NULL),('other','Other','other@todo.test',0,NULL),('bot','Bot','bot@todo.test',1,'owner');
    INSERT INTO community_channel(id,type,created_at) VALUES('dm','dm','2026-01-01T00:00:00.000Z');
    INSERT INTO community_channel_member(id,channel_id,user_id,added_at) VALUES('member1','dm','owner','2026-01-01T00:00:00.000Z'),('member2','dm','bot','2026-01-01T00:00:00.000Z');`);
});
afterEach(() => fixture.sqlite.close());
const create = (dueAt: string | null = new Date(1000).toISOString()) => todo.add(fixture.db, "owner", "bot", "dm", { title: "Finish report", dueAt }, 100);
const messageCount = () => fixture.sqlite.prepare("SELECT count(*) AS n FROM community_message WHERE channel_id='dm'").get() as { n: number };

describe("owner todo durable behavior", () => {
  it("scopes CRUD, clear due, completed and reopened state to the owner", async () => {
    const row = await create();
    expect(await todo.list(fixture.db, "other")).toEqual([]);
    expect(await todo.update(fixture.db, "other", row.id, { title: "stolen" })).toBeNull();
    expect((await todo.update(fixture.db, "owner", row.id, { title: "Renamed", dueAt: null }))?.dueAtMs).toBeNull();
    await todo.update(fixture.db, "owner", row.id, { status: "done" }, 500);
    expect(await todo.list(fixture.db, "owner")).toEqual([]);
    expect(await todo.list(fixture.db, "owner", true)).toHaveLength(1);
    const reopened = await todo.update(fixture.db, "owner", row.id, { status: "open", dueAt: new Date(2000).toISOString() });
    expect(reopened).toMatchObject({ doneAtMs: null, alarmSentAtMs: null, dueAtMs: 2000 });
  });
  it("deletes only the owner's todo and reports when its reminder was sent", async () => {
    const row = await create();
    expect(todo.presentTodo(row).remindedAt).toBeNull();
    await todo.deliver(fixture.db, "owner", row, 1000);
    expect(todo.presentTodo((await todo.get(fixture.db, "owner", row.id))!).remindedAt).toBe(new Date(1000).toISOString());
    expect(await todo.remove(fixture.db, "other", row.id)).toBe(false);
    expect(await todo.remove(fixture.db, "owner", row.id)).toBe(true);
    expect(await todo.get(fixture.db, "owner", row.id)).toBeNull();
  });
  it("clears an unsent past reminder when reopening an early completed todo", async () => {
    const row = await create();
    await todo.update(fixture.db, "owner", row.id, { status: "done" }, 500);
    const reopened = await todo.update(fixture.db, "owner", row.id, { status: "open" }, 2000);
    expect(reopened).toMatchObject({ doneAtMs: null, dueAtMs: null, alarmSentAtMs: null });
    expect(await todo.due(fixture.db, "owner", 2000)).toEqual([]);
    expect(await todo.deliver(fixture.db, "owner", row, 2000)).toBeNull();
    expect(messageCount().n).toBe(0);
    const rescheduled = await todo.update(fixture.db, "owner", row.id, { status: "open", dueAt: new Date(3000).toISOString() }, 2000);
    expect(rescheduled?.dueAtMs).toBe(3000);
    expect(await todo.due(fixture.db, "owner", 3000)).toHaveLength(1);
  });
  it("commits a unique message and alarm marker together across duplicate calls", async () => {
    const row = await create();
    const [first, duplicate] = await Promise.all([todo.deliver(fixture.db, "owner", row, 1000), todo.deliver(fixture.db, "owner", row, 1000)]);
    expect(first?.id).toBe(duplicate?.id);
    expect(messageCount().n).toBe(1);
    expect((await todo.get(fixture.db, "owner", row.id))?.alarmSentAtMs).toBe(1000);
    expect(await todo.earliest(fixture.db, "owner")).toBeNull();
  });
  it.each(["done", "clear", "reschedule", "deleted", "changed-owner"])("rejects stale alarm after %s without reserving a seq", async (change) => {
    const row = await create();
    if (change === "done") await todo.update(fixture.db, "owner", row.id, { status: "done" });
    if (change === "clear") await todo.update(fixture.db, "owner", row.id, { dueAt: null });
    if (change === "reschedule") await todo.update(fixture.db, "owner", row.id, { dueAt: new Date(5000).toISOString() });
    if (change === "deleted") fixture.sqlite.prepare("DELETE FROM community_todos WHERE owner_user_id=? AND id=?").run("owner", row.id);
    if (change === "changed-owner") fixture.sqlite.prepare("UPDATE user SET ownerUserId='other' WHERE id='bot'").run();
    expect(await todo.deliver(fixture.db, "owner", row, 1000)).toBeNull();
    expect(messageCount().n).toBe(0);
    expect(fixture.sqlite.prepare("SELECT * FROM community_message_seq WHERE channel_id='dm'").all()).toEqual([]);
  });
  it("rolls back message and seq if marking the todo fails", async () => {
    const row = await create();
    fixture.sqlite.exec("CREATE TRIGGER fail_todo BEFORE UPDATE ON community_todos BEGIN SELECT RAISE(ABORT,'fixture mark failed'); END;");
    await expect(todo.deliver(fixture.db, "owner", row, 1000)).rejects.toThrow();
    expect(messageCount().n).toBe(0);
    expect((await todo.get(fixture.db, "owner", row.id))?.alarmSentAtMs).toBeNull();
    fixture.sqlite.exec("DROP TRIGGER fail_todo;");
    await todo.deliver(fixture.db, "owner", row, 1000);
    expect(messageCount().n).toBe(1);
  });
  it("keeps or repairs the marker when returning to an already reminded due time", async () => {
    const row = await create(); await todo.deliver(fixture.db, "owner", row, 1000);
    await todo.update(fixture.db, "owner", row.id, { dueAt: new Date(1000).toISOString(), status: "open" });
    expect(await todo.earliest(fixture.db, "owner")).toBeNull();
    await todo.update(fixture.db, "owner", row.id, { dueAt: new Date(3000).toISOString() });
    await todo.update(fixture.db, "owner", row.id, { dueAt: new Date(1000).toISOString() });
    await todo.deliver(fixture.db, "owner", (await todo.get(fixture.db, "owner", row.id))!, 2000);
    expect(messageCount().n).toBe(1);
    expect(await todo.earliest(fixture.db, "owner")).toBeNull();
  });
  it("pages past 200 rows and keeps owner-indexed plans as unrelated data grows", async () => {
    for (let i = 0; i < 205; i++) await todo.add(fixture.db, "owner", "bot", "dm", { title: String(i), dueAt: new Date(1000+i).toISOString() }, i+100);
    const page = (await todo.list(fixture.db, "owner")).slice(0,200);
    const last = page.at(-1)!;
    const next = await todo.list(fixture.db, "owner", false, { at: last.createdAtMs, id: last.id });
    expect(next).toHaveLength(5);
    const plans: string[][] = [];
    for (const total of [0, 100, 10000]) {
      fixture.sqlite.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<${Math.max(total,1)}) INSERT OR IGNORE INTO community_todos(id,owner_user_id,bot_user_id,channel_id,title,due_at_ms,created_at_ms,updated_at_ms) SELECT 'unrelated-'||i,'other','bot','dm','Other',1000,i,i FROM seq WHERE i<=${total};`);
      queries.length = 0; await todo.due(fixture.db, "owner", 3000);
      const actual = queries.at(-1)!;
      const rows = fixture.sqlite.prepare("EXPLAIN QUERY PLAN " + actual.query).all(...actual.params) as Array<{ detail: string }>;
      expect(rows.some(row => row.detail.includes("idx_community_todos_due") && row.detail.includes("owner_user_id=?"))).toBe(true);
      expect(rows.some(row => row.detail.startsWith("SCAN "))).toBe(false);
      plans.push(rows.map(row => row.detail));
    }
    expect(plans[0]).toEqual(plans[1]); expect(plans[1]).toEqual(plans[2]);
  });
});
