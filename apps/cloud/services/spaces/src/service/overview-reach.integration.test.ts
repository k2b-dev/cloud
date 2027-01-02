import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

// A private database: the counts below are exact, with no Space of a parallel suite in reach.
const database = testInfra.database ? await useMigratedDatabase("spaces_reach") : undefined;
const { newShortId } = await import("../lib/short-id");
const activity = await import("./activity");
const { loadOverviewCounts, loadOverviewWork, loadSpacesSidebar } = await import("./overview");
const { listReachableSpaceIds } = await import("./reach");

const NOW = new Date("2026-11-27T12:00:00.000Z");
const dateConfig = { locale: "en", timeZone: "UTC" };
const views = ["mine", "today", "upcoming"] as const;

const insertUser = async (name: string) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', ${name}) RETURNING id`;
  return row!.id;
};

/** A Space with one grant, two open tasks for the reader (due today and in three days) and one activity row. */
const insertSpace = async (name: string, grant: { userId?: string; groupId?: string; permission: string }, readerId: string) => {
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, ${name}) RETURNING id`;
  const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
    VALUES (${newShortId()}, ${space!.id}::uuid, 'Open') RETURNING id`;
  const items = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline)
    VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, ${`${name} today`}, '2026-11-27T15:00:00Z'),
      (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, ${`${name} later`}, '2026-11-30T12:00:00Z') RETURNING id`;
  for (const item of items) await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${item.id}::uuid, ${readerId}::uuid)`;
  await sql`INSERT INTO spaces.activity_events (space_id, item_id, actor_kind, actor_id, action, created_at, last_occurred_at)
    VALUES (${space!.id}::uuid, ${items[0]!.id}::uuid, 'user', ${readerId}::uuid, 'item.created', '2026-11-27T09:00:00Z', '2026-11-27T09:00:00Z')`;
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, group_id, permission)
    VALUES (${grant.userId ?? null}::uuid, ${grant.groupId ?? null}::uuid, ${grant.permission}) RETURNING id`;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
  return { id: space!.id, accessId: access!.id };
};

let reader = "";
let nobody = "";
let direct = { id: "", accessId: "" };

beforeAll(async () => {
  if (!database) return;
  setSystemTime(NOW);
  reader = await insertUser("Reach reader");
  nobody = await insertUser("Reach nobody");
  const stranger = await insertUser("Reach stranger");
  const groupId = crypto.randomUUID();
  const parentGroupId = crypto.randomUUID();
  await sql`INSERT INTO auth.groups (id, provider, name, cn) VALUES (${groupId}::uuid, 'local', ${groupId}, ${groupId}), (${parentGroupId}::uuid, 'local', ${parentGroupId}, ${parentGroupId})`;
  await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parentGroupId}::uuid, ${groupId}::uuid)`;
  await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${reader}::uuid, ${groupId}::uuid)`;
  direct = await insertSpace("Direct", { userId: reader, permission: "read" }, reader);
  // The grant goes to the parent group: the reader reaches it through nested membership.
  await insertSpace("Group", { groupId: parentGroupId, permission: "write" }, reader);
  await insertSpace("Private", { userId: stranger, permission: "admin" }, reader);
  await insertSpace("Denied", { userId: reader, permission: "none" }, reader);
});

afterAll(async () => {
  setSystemTime();
  await database?.drop();
});

const suite = databaseSuite();

suite("overview reads across the reachable Spaces", () => {
  // With the grants checked per row, the reads spent 3 statements per view, 1 for the counts and 1 for the activity.
  // The resolution adds one statement to a read on its own and one to the page, whose reads all filter by it. The
  // sidebar is one bounded statement over the resolved ids, plus its "My work" count when the page has none.
  test("pin the statements per overview path", async () => {
    const self = { kind: "user" as const, id: reader, locale: "en" };
    const subject = { type: "user" as const, userId: reader };
    const meter = await meterSql();
    try {
      const count = async (run: () => Promise<unknown>) => {
        await run();
        return (await meter.during(run)).length;
      };
      for (const view of views) expect(await count(() => loadOverviewWork({ reader: self, view, dateConfig }))).toBe(4);
      expect(await count(() => loadOverviewCounts({ reader: self, dateConfig }))).toBe(2);
      expect(await count(() => loadSpacesSidebar({ reader: self, dateConfig }))).toBe(3);
      expect(await count(() => activity.list({ subject, locale: "en", limit: 30 }))).toBe(3);
      // The overview page as it runs: one resolution shared by work with its day, sidebar and activity.
      const page = async () => {
        const spaceIds = await listReachableSpaceIds(subject);
        const work = await loadOverviewWork({ reader: self, view: "mine", dateConfig, day: { now: NOW }, spaceIds });
        await Promise.all([
          loadSpacesSidebar({ reader: self, dateConfig, spaceIds, myWorkCount: work.counts.mine }),
          activity.list({ subject, locale: "en", limit: 30, spaceIds }),
        ]);
      };
      // The resolution 1, the work 3 (counts with the day, my work, writable Spaces: a row's status, people, claim, place
      // and tags ride its own statement; no agenda or next entry since #4636), the sidebar 1, the activity 2: its entries and the names in them.
      expect(await count(page)).toBe(7);
    } finally {
      await meter.close();
    }
  });

  test("keep to direct and nested group grants, skip private and `none` Spaces, and empty on revocation", async () => {
    const self = { kind: "user" as const, id: reader, locale: "en" };
    const subject = { type: "user" as const, userId: reader };
    expect(await listReachableSpaceIds(subject)).toHaveLength(2);
    expect(await listReachableSpaceIds(subject)).toContain(direct.id);
    expect(await loadOverviewCounts({ reader: self, dateConfig })).toEqual({ mine: 4, today: 2, upcoming: 4 });
    const lists = { mine: 4, today: 2, upcoming: 4 };
    for (const view of views) {
      const work = await loadOverviewWork({ reader: self, view, dateConfig });
      expect(work.counts).toEqual({ mine: 4, today: 2, upcoming: 4 });
      expect(work.items).toHaveLength(lists[view]);
      expect(new Set(work.items.map((item) => item.spaceName))).toEqual(new Set(["Direct", "Group"]));
      expect(work.items.every((item) => item.canWrite === (item.spaceName === "Group"))).toBe(true);
    }
    const sidebar = await loadSpacesSidebar({ reader: self, dateConfig });
    expect(sidebar.spaces.map((space) => [space.name, space.openItemCount])).toEqual([
      ["Direct", 2],
      ["Group", 2],
    ]);
    expect(sidebar.myWorkCount).toBe(4);
    expect((await activity.list({ subject, locale: "en" })).items.map((event) => event.space.name).sort()).toEqual(["Direct", "Group"]);

    await sql`DELETE FROM auth.access WHERE id = ${direct.accessId}::uuid`;
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${reader}::uuid`;
    expect(await listReachableSpaceIds(subject)).toHaveLength(0);
    expect(await loadOverviewCounts({ reader: self, dateConfig })).toEqual({ mine: 0, today: 0, upcoming: 0 });
    for (const view of views) expect((await loadOverviewWork({ reader: self, view, dateConfig })).items).toEqual([]);
    expect(await loadSpacesSidebar({ reader: self, dateConfig })).toMatchObject({ spaces: [], myWorkCount: 0 });
    expect((await activity.list({ subject, locale: "en" })).items).toEqual([]);
  });

  test("a person without Spaces reads zero and empty lists", async () => {
    expect(await loadOverviewCounts({ reader: { kind: "user", id: nobody, locale: "en" }, dateConfig })).toEqual({
      mine: 0,
      today: 0,
      upcoming: 0,
    });
    for (const view of views)
      expect((await loadOverviewWork({ reader: { kind: "user", id: nobody, locale: "en" }, view, dateConfig })).items).toEqual([]);
    expect(await loadSpacesSidebar({ reader: { kind: "user", id: nobody }, dateConfig })).toMatchObject({ spaces: [], myWorkCount: 0 });
    expect((await activity.list({ subject: { type: "user", userId: nobody }, locale: "en" })).items).toEqual([]);
  });

  test("the account of a Space reads activity where its entries say, and nowhere else", async () => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Reach key', 'resource_bound', 'spaces', 'space', (SELECT short_id FROM spaces.spaces WHERE id = ${direct.id}::uuid)) RETURNING id`;
    const subject = { type: "service_account" as const, serviceAccountId: account!.id };
    const others = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
      VALUES (${newShortId()}, 'Shared with the key'), (${newShortId()}, 'Not shared with the key') RETURNING id`;
    for (const other of others)
      await sql`INSERT INTO spaces.activity_events (space_id, actor_kind, actor_id, action, created_at, last_occurred_at)
        VALUES (${other.id}::uuid, 'user', ${reader}::uuid, 'space.updated', '2026-11-27T10:00:00Z', '2026-11-27T10:00:00Z')`;
    expect((await activity.list({ subject, locale: "en" })).items).toEqual([]);
    for (const spaceId of [direct.id, others[0]!.id]) {
      const [grant] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${account!.id}::uuid, 'read') RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${grant!.id}::uuid)`;
    }
    const seen = await activity.list({ subject, locale: "en" });
    expect(new Set(seen.items.map((entry) => entry.space.id))).toEqual(new Set([direct.id, others[0]!.id]));
  });
});
