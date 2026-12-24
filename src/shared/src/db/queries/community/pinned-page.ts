import { and, count, desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "../..";
import { communityPinnedPage } from "../../community-pinned-page-schema";
import { PINNED_PAGE_LIMIT, type CommunityPinnedPage, type PinnedPageCreateRequest } from "../../../community/pinned-page";

type StoredPinnedPage = typeof communityPinnedPage.$inferSelect;

export function presentPinnedPage(row: StoredPinnedPage): CommunityPinnedPage {
  return { id: row.id, title: row.title, url: row.url, createdAt: new Date(row.createdAtMs).toISOString() };
}

export function listPinnedPages(db: Database, ownerUserId: string) {
  return db.select().from(communityPinnedPage)
    .where(eq(communityPinnedPage.ownerUserId, ownerUserId))
    .orderBy(desc(communityPinnedPage.createdAtMs), desc(communityPinnedPage.id))
    .limit(PINNED_PAGE_LIMIT);
}

/** Pinning a URL again renames it. Returns null when the owner already has the maximum. */
export async function savePinnedPage(db: Database, ownerUserId: string, input: PinnedPageCreateRequest, now = Date.now()) {
  const [renamed] = await db.update(communityPinnedPage)
    .set({ title: input.title })
    .where(and(eq(communityPinnedPage.ownerUserId, ownerUserId), eq(communityPinnedPage.url, input.url)))
    .returning();
  if (renamed) return renamed;
  const [total] = await db.select({ value: count() }).from(communityPinnedPage).where(eq(communityPinnedPage.ownerUserId, ownerUserId));
  if ((total?.value ?? 0) >= PINNED_PAGE_LIMIT) return null;
  const [saved] = await db.insert(communityPinnedPage)
    .values({ id: `pin_${nanoid()}`, ownerUserId, title: input.title, url: input.url, createdAtMs: now })
    .onConflictDoUpdate({ target: [communityPinnedPage.ownerUserId, communityPinnedPage.url], set: { title: input.title } })
    .returning();
  return saved!;
}

export async function deletePinnedPage(db: Database, ownerUserId: string, id: string) {
  const rows = await db.delete(communityPinnedPage)
    .where(and(eq(communityPinnedPage.ownerUserId, ownerUserId), eq(communityPinnedPage.id, id)))
    .returning({ id: communityPinnedPage.id });
  return rows.length > 0;
}
