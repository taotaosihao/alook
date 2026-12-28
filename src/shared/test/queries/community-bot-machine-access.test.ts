import { afterEach, beforeEach, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import { user } from "../../src/db/schema";
import { communityMachine } from "../../src/db/community-machine-schema";
import * as access from "../../src/db/queries/community/bot-remote";

let fixture: ReturnType<typeof createMigratedDb>;
beforeEach(async () => {
  fixture = createMigratedDb();
  const { db } = fixture;
  await db.insert(user).values([
    { id: "owner", name: "Owner", email: "owner@access.test" },
    { id: "other", name: "Other", email: "other@access.test" },
    { id: "bot", name: "Bot", email: "bot@access.test", isBot: true, ownerUserId: "owner" },
  ]);
  fixture.sqlite.exec("INSERT INTO user_product_plan (user_id, plan_id) VALUES ('owner', 'studio')");
  await db.insert(communityMachine).values([
    { id: "phone", userId: "owner", hostname: "phone", platform: "android" },
    { id: "laptop", userId: "owner", hostname: "laptop", platform: "darwin" },
    { id: "server", userId: "owner", hostname: "server", platform: "linux" },
    { id: "theirs", userId: "other", hostname: "theirs", platform: "android" },
  ]);
});
afterEach(() => fixture.sqlite.close());

it("grants only the owner's machines and offers the bot only phones and Macs", async () => {
  const { db } = fixture;
  expect(await access.findUnownedMachineId(db, "owner", [])).toBeNull();
  expect(await access.findUnownedMachineId(db, "owner", ["phone", "theirs"])).toBe("theirs");
  expect(await access.replaceAllowedMachineIdsForBot(db, "owner", "bot", ["phone", " phone ", "laptop", "server"]))
    .toEqual({ ok: true, allowedMachineIds: ["phone", "laptop", "server"] });
  expect((await access.listAllowedPhoneMachinesForBot(db, "owner", "bot")).map((row) => row.id).sort()).toEqual(["laptop", "phone"]);
  expect(await access.replaceAllowedMachineIdsForBot(db, "owner", "bot", ["theirs"]))
    .toEqual({ ok: false, invalidMachineId: "theirs" });
  expect(await access.hasBotMachineAccess(db, "owner", "bot", "phone")).toBe(true);
  await access.replaceAllowedMachineIdsForBot(db, "owner", "bot", []);
  expect(await access.hasBotMachineAccess(db, "owner", "bot", "phone")).toBe(false);
  expect(await access.listAllowedPhoneMachinesForBot(db, "owner", "bot")).toEqual([]);
});
