import { and, asc, desc, eq, exists, isNotNull, isNull, lte, lt, sql } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import { nanoid } from "nanoid";
import type { Database } from "../..";
import { user } from "../../schema";
import { communityTodo } from "../../community-todo-schema";
import type { CommunityTodo, TodoCreateRequest, TodoUpdateRequest } from "../../../community/todo";
import { createMessage, getMessageByAuthorAndNonce } from "./message";

export type StoredTodo = typeof communityTodo.$inferSelect;
export function presentTodo(row: StoredTodo): CommunityTodo {
  return { id: row.id, title: row.title, dueAt: row.dueAtMs === null ? null : new Date(row.dueAtMs).toISOString(), doneAt: row.doneAtMs === null ? null : new Date(row.doneAtMs).toISOString(), createdAt: new Date(row.createdAtMs).toISOString(), updatedAt: new Date(row.updatedAtMs).toISOString(), remindedAt: row.alarmSentAtMs === null ? null : new Date(row.alarmSentAtMs).toISOString() };
}
export async function list(db: Database, ownerUserId: string, completed = false, cursor?: { at: number; id: string }) {
  return db.select().from(communityTodo).where(and(eq(communityTodo.ownerUserId, ownerUserId), completed ? isNotNull(communityTodo.doneAtMs) : isNull(communityTodo.doneAtMs), cursor ? lt(sql`(${communityTodo.createdAtMs}, ${communityTodo.id})`, sql`(${cursor.at}, ${cursor.id})`) : undefined)).orderBy(desc(communityTodo.createdAtMs), desc(communityTodo.id)).limit(201);
}
export async function add(db: Database, ownerUserId: string, botUserId: string, channelId: string, input: TodoCreateRequest, now = Date.now()) {
  const rows = await db.insert(communityTodo).values({ id: `todo_${nanoid()}`, ownerUserId, botUserId, channelId, title: input.title, dueAtMs: input.dueAt ? Date.parse(input.dueAt) : null, createdAtMs: now, updatedAtMs: now }).returning();
  return rows[0]!;
}
export async function update(db: Database, ownerUserId: string, id: string, input: TodoUpdateRequest, now = Date.now()) {
  const patch: SQLiteUpdateSetSource<typeof communityTodo> = { updatedAtMs: now };
  if (input.title !== undefined) patch.title = input.title;
  if (input.dueAt !== undefined) { patch.dueAtMs = input.dueAt === null ? null : Date.parse(input.dueAt); patch.alarmSentAtMs = sql`CASE WHEN ${communityTodo.dueAtMs} IS ${patch.dueAtMs} THEN ${communityTodo.alarmSentAtMs} ELSE NULL END`; }
  if (input.status === "open" && input.dueAt === undefined) { patch.dueAtMs = null; patch.alarmSentAtMs = null; }
  if (input.status !== undefined) patch.doneAtMs = input.status === "done" ? now : null;
  const rows = await db.update(communityTodo).set(patch).where(and(eq(communityTodo.ownerUserId, ownerUserId), eq(communityTodo.id, id))).returning();
  return rows[0] ?? null;
}
export async function remove(db: Database, ownerUserId: string, id: string) {
  const rows = await db.delete(communityTodo).where(and(eq(communityTodo.ownerUserId, ownerUserId), eq(communityTodo.id, id))).returning({ id: communityTodo.id });
  return rows.length > 0;
}
function pending(ownerUserId: string, now?: number) {
  return and(eq(communityTodo.ownerUserId, ownerUserId), isNull(communityTodo.doneAtMs), isNull(communityTodo.alarmSentAtMs), isNotNull(communityTodo.dueAtMs), now === undefined ? undefined : lte(communityTodo.dueAtMs, now));
}
export async function earliest(db: Database, ownerUserId: string): Promise<number | null> {
  const rows = await db.select({ due: communityTodo.dueAtMs }).from(communityTodo).where(pending(ownerUserId)).orderBy(asc(communityTodo.dueAtMs)).limit(1);
  return rows[0]?.due ?? null;
}
export async function due(db: Database, ownerUserId: string, now: number) {
  return db.select().from(communityTodo).where(pending(ownerUserId, now)).orderBy(asc(communityTodo.dueAtMs)).limit(25);
}
export async function deliver(db: Database, ownerUserId: string, todo: StoredTodo, now: number) {
  const condition = and(pending(ownerUserId, now), eq(communityTodo.id, todo.id), eq(communityTodo.dueAtMs, todo.dueAtMs!), eq(communityTodo.botUserId, todo.botUserId), eq(communityTodo.channelId, todo.channelId), eq(communityTodo.title, todo.title), exists(db.select({ id: user.id }).from(user).where(and(eq(user.id, todo.botUserId), eq(user.ownerUserId, ownerUserId)))));
  const nonce = `todo-alarm:${todo.id}:${todo.dueAtMs}`;
  try {
    return await createMessage(db, {
      authorId: ownerUserId, authorKind: "human", channelId: todo.channelId,
      content: `[Alook 待办提醒] ${todo.title}\n到期时间：${new Date(todo.dueAtMs!).toISOString()}\n此提醒由本人设置，请处理该待办并将结果回复本人。`,
      clientNonce: nonce, skipAuthorWatermark: true,
      admissionGuard: exists(db.select({ id: communityTodo.id }).from(communityTodo).where(condition)),
      extraStatements: [db.update(communityTodo).set({ alarmSentAtMs: now }).where(condition)],
    });
  } catch (error) {
    const existing = await getMessageByAuthorAndNonce(db, ownerUserId, nonce);
    if (existing) {
      await db.update(communityTodo).set({ alarmSentAtMs: now }).where(condition);
      return existing;
    }
    const row = await db.select({ id: communityTodo.id }).from(communityTodo).where(condition).limit(1);
    if (row.length === 0) return null;
    throw error;
  }
}

export async function get(db: Database, ownerUserId: string, id: string) {
  const rows = await db.select().from(communityTodo).where(and(eq(communityTodo.ownerUserId, ownerUserId), eq(communityTodo.id, id))).limit(1);
  return rows[0] ?? null;
}
