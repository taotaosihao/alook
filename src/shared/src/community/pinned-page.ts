import { z } from "zod";

export const PINNED_PAGE_LIMIT = 100;
export const PINNED_PAGE_TITLE_MAX = 100;
export const PINNED_PAGE_URL_MAX = 4096;

function normalizePinnedPageUrl(value: string): string | null {
  if (value.includes("\\") || !/^https:\/\/[^/?#\s]/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href.length <= PINNED_PAGE_URL_MAX ? url.href : null;
  } catch {
    return null;
  }
}

export const PinnedPageCreateRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(PINNED_PAGE_TITLE_MAX),
  url: z.string().trim().max(PINNED_PAGE_URL_MAX).transform((value, ctx) => {
    const url = normalizePinnedPageUrl(value);
    if (url) return url;
    ctx.addIssue({ code: "custom", message: "url must be an HTTPS link" });
    return z.NEVER;
  }),
});
export type PinnedPageCreateRequest = z.infer<typeof PinnedPageCreateRequestSchema>;
export interface CommunityPinnedPage {
  id: string;
  title: string;
  url: string;
  createdAt: string;
}
