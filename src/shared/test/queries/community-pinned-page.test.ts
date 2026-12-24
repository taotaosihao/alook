import { afterEach, beforeEach, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import { PINNED_PAGE_LIMIT, PinnedPageCreateRequestSchema } from "../../src/community/pinned-page";
import * as pins from "../../src/db/queries/community/pinned-page";

let fixture: ReturnType<typeof createMigratedDb>;
beforeEach(() => {
  fixture = createMigratedDb();
  fixture.sqlite.exec("INSERT INTO user(id,name,email,isBot) VALUES('owner','Owner','owner@pin.test',0),('other','Other','other@pin.test',0)");
});
afterEach(() => fixture.sqlite.close());

it("keeps one entry per link, renames it, and scopes every operation to the owner", async () => {
  const { db } = fixture;
  const first = await pins.savePinnedPage(db, "owner", { title: "Board", url: "https://page.test/a" }, 1);
  await pins.savePinnedPage(db, "owner", { title: "Notes", url: "https://page.test/b" }, 2);
  await pins.savePinnedPage(db, "other", { title: "Theirs", url: "https://page.test/a" }, 3);
  const renamed = await pins.savePinnedPage(db, "owner", { title: "Team board", url: "https://page.test/a" }, 4);
  expect(renamed).toEqual({ ...first, title: "Team board" });
  expect((await pins.listPinnedPages(db, "owner")).map(row => row.title)).toEqual(["Notes", "Team board"]);
  expect(await pins.deletePinnedPage(db, "other", first!.id)).toBe(false);
  expect(await pins.deletePinnedPage(db, "owner", first!.id)).toBe(true);
  expect(await pins.listPinnedPages(db, "owner")).toHaveLength(1);
  expect(await pins.listPinnedPages(db, "other")).toHaveLength(1);
});

it("refuses a new link at the limit but still renames an existing one", async () => {
  const { db } = fixture;
  for (let index = 0; index < PINNED_PAGE_LIMIT; index += 1) {
    await pins.savePinnedPage(db, "owner", { title: `Page ${index}`, url: `https://page.test/${index}` }, index);
  }
  expect(await pins.savePinnedPage(db, "owner", { title: "One more", url: "https://page.test/new" })).toBeNull();
  expect(await pins.savePinnedPage(db, "owner", { title: "Renamed", url: "https://page.test/0" })).toMatchObject({ title: "Renamed" });
});

it("accepts only plain HTTPS links and normalizes them", () => {
  const parse = (url: string) => PinnedPageCreateRequestSchema.safeParse({ title: " Board ", url });
  expect(parse("https://PAGE.test:443/a?x=1#y").data).toEqual({ title: "Board", url: "https://page.test/a?x=1#y" });
  for (const url of ["http://page.test", "javascript:alert(1)", "https://user:pass@page.test", "https:\\\\page.test", "//page.test", "https://"]) {
    expect(parse(url).success, url).toBe(false);
  }
});
