import { expect, setSystemTime } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { testFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { OverviewWorkSchema } from "../overview-contracts";
import { dashboardSnapshot } from "./items";
import { loadOverviewCounts, loadOverviewWork, loadSpaceOverviewStats, loadSpacesSidebar } from "./overview";
import { listReachableSpaceIds } from "./reach";

testFor("database")("selected overview views preserve counts, filters and access revocation", async () => {
  const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Overview test fixture') RETURNING id`;
  const spaceIds: string[] = [];
  let accessId: string | undefined;
  try {
    for (const name of ["Accessible overview fixture", "Private overview fixture"]) {
      const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
        VALUES (${newShortId()}, ${name}) RETURNING id`;
      spaceIds.push(space!.id);
      const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'Open') RETURNING id`;
      const rows = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Today fixture', CURRENT_TIMESTAMP),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Upcoming fixture', CURRENT_TIMESTAMP + INTERVAL '3 days'),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Overdue fixture', CURRENT_TIMESTAMP - INTERVAL '3 days') RETURNING id`;
      await sql`INSERT INTO spaces.item_assignees (item_id, user_id)
        VALUES (${rows[0]!.id}::uuid, ${user!.id}::uuid), (${rows[2]!.id}::uuid, ${user!.id}::uuid)`;
      // A task of the reader finished just now, and one nobody finished for them: the trend counts the first only.
      const done = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, completed_at)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Done fixture', CURRENT_TIMESTAMP),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Done by others fixture', CURRENT_TIMESTAMP) RETURNING id`;
      await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${done[0]!.id}::uuid, ${user!.id}::uuid)`;
    }
    const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${user!.id}::uuid, 'read') RETURNING id`;
    accessId = access!.id;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceIds[0]!}::uuid, ${accessId}::uuid)`;
    const params = { reader: { kind: "user" as const, id: user!.id, locale: "en" }, dateConfig: { locale: "en", timeZone: "UTC" } };
    const full = await dashboardSnapshot({ ...params, todoLimit: 30 });
    for (const view of ["mine", "today", "upcoming"] as const) {
      const selected = await loadOverviewWork({ ...params, view });
      expect(OverviewWorkSchema.safeParse(selected).success).toBe(true);
      // Each row says its status and who has it, read in the row's own statement (the meter below pins the count).
      for (const row of selected.items) {
        expect(row.status).toBe("Open");
        expect(row.assignedCount).toBe(row.assigned?.length);
      }
      if (view === "mine")
        expect(selected.items.every((row) => row.assigned?.some((person) => person.name === "Overview test fixture"))).toBe(true);
      expect(selected.items.filter((item) => item.spaceName === "Private overview fixture")).toEqual([]);
      expect(selected.counts).toEqual({ mine: full.assignedToMeCount, today: full.todayCount, upcoming: full.upcomingCount });
      if (view !== "mine")
        expect(selected.items.map((item) => item.shortId)).toEqual(
          (view === "today" ? full.events : full.todos).map((item) => item.shortId),
        );
      // Only a caller that asks for the day gets it (the PWA's "My work" does not); then every view carries the same day:
      // its moment and the overdue tasks of the reader, without the private Space.
      expect(selected.day).toBeUndefined();
      const withDay = await loadOverviewWork({ ...params, view, day: { now: new Date() } });
      expect(withDay.items).toEqual(selected.items);
      expect(withDay.day?.overdue).toBe(1);
      expect(OverviewWorkSchema.safeParse(JSON.parse(JSON.stringify(withDay))).success).toBe(true);
      expect(selected.items.some((item) => item.spaceName === "Accessible overview fixture")).toBe(true);
    }
    // The Cloud app's summary counts the same work without loading any list.
    expect(await loadOverviewCounts(params)).toEqual({
      mine: full.assignedToMeCount,
      today: full.todayCount,
      upcoming: full.upcomingCount,
    });
    const sidebar = await loadSpacesSidebar({
      ...params,
      cookieHeader: `settings-app-spaces=${encodeURIComponent(JSON.stringify({ version: 2, pinnedSpaceIds: ["Pin001"], spaces: {} }))}`,
      myWorkCount: 7,
    });
    const accessibleSidebar = sidebar.spaces.find((space) => space.name === "Accessible overview fixture");
    expect(accessibleSidebar).toBeDefined();
    expect(Object.keys(accessibleSidebar!).sort()).toEqual(["color", "id", "name", "openItemCount"]);
    expect(accessibleSidebar?.openItemCount).toBe(3); // today, upcoming and overdue
    expect(accessibleSidebar?.id).not.toBe(spaceIds[0]);
    expect(sidebar.spaces.some((space) => space.name === "Private overview fixture")).toBe(false);
    expect(sidebar.pinnedSpaceIds).toEqual(["Pin001"]);
    expect(sidebar.myWorkCount).toBe(7);
    expect((await loadSpacesSidebar(params)).myWorkCount).toBe(full.assignedToMeCount);
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    for (const view of ["mine", "today", "upcoming"] as const) {
      const selected = await loadOverviewWork({ ...params, view, day: { now: new Date() } });
      expect(selected.items.some((item) => item.spaceName.endsWith("overview fixture"))).toBe(false);
      // A revoked grant takes the day with it: nothing overdue.
      expect(selected.day).toEqual({ at: expect.any(String), overdue: 0 });
    }
  } finally {
    for (const id of spaceIds) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
  }
});

// A tab's count is the number of rows its list holds once every page is loaded: For me counts the open tasks it lists
// (no events, nothing in a done column), Upcoming holds nothing that is past, and Today pages through all of the day.
testFor("database")("every view counts exactly the rows it pages through", async () => {
  const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Overview pages fixture') RETURNING id`;
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
    VALUES (${newShortId()}, 'Paged overview fixture') RETURNING id`;
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
    VALUES (${user!.id}::uuid, 'read') RETURNING id`;
  try {
    const [open, done] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name, is_done)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', false), (${newShortId()}, ${space!.id}::uuid, 'Done', true) RETURNING id`;
    const today = new Date("2026-11-30T00:00:00Z");
    setSystemTime(today);
    const at = (hours: number) => new Date(today.getTime() + hours * 3_600_000).toISOString();
    const assigned = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at)
      VALUES
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Mine fixture', NULL, NULL),
        (${newShortId()}, ${space!.id}::uuid, ${done!.id}::uuid, 'Mine in done column fixture', NULL, NULL),
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Assigned event fixture', ${at(20)}::timestamptz, ${at(21)}::timestamptz)
      RETURNING id`;
    for (const row of assigned) await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${row.id}::uuid, ${user!.id}::uuid)`;
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline, starts_at, ends_at)
      VALUES
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Overdue fixture', ${at(-60)}::timestamptz, NULL, NULL),
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Ended event fixture', NULL, ${at(-70)}::timestamptz, ${at(-69)}::timestamptz),
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Future task fixture', ${at(72)}::timestamptz, NULL, NULL),
        (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Future event fixture', NULL, ${at(50)}::timestamptz, ${at(51)}::timestamptz)`;
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at, all_day) VALUES
      (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Overnight', ${at(-2)}, ${at(2)}, false),
      (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Whole day', ${at(0)}, ${at(24)}, true),
      (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, 'Midnight', ${at(-3)}, ${at(0)}, false)`;
    // More entries today than one page holds, all at the same minute: the order still pages without gaps or repeats.
    for (let index = 0; index < 34; index++)
      await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${open!.id}::uuid, ${`Today fixture ${index}`}, ${at(9)}::timestamptz, ${at(10)}::timestamptz)`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const params = { reader: { kind: "user" as const, id: user!.id, locale: "en" }, dateConfig: { locale: "en", timeZone: "UTC" } };
    const paged = async (view: "mine" | "today" | "upcoming") => {
      const first = await loadOverviewWork({ ...params, view, day: { now: new Date(at(12)) } });
      if (view === "today") expect(first.items[0]).toMatchObject({ title: "Whole day", allDay: true });
      const rows = [...first.items];
      let offset = first.nextOffset;
      for (let guard = 0; typeof offset === "number" && guard < 10; guard++) {
        const page = await loadOverviewWork({ ...params, view, offset });
        expect(page.day).toBeUndefined();
        rows.push(...page.items);
        offset = page.nextOffset;
      }
      expect(offset).toBeNull();
      expect(new Set(rows.map((row) => row.shortId)).size).toBe(rows.length);
      return { count: first.counts[view], titles: rows.map((row) => row.title), firstPage: first.items.length };
    };
    const mine = await paged("mine");
    expect(mine).toEqual({ count: 1, titles: ["Mine fixture"], firstPage: 1 });
    const day = await paged("today");
    expect(day.count).toBe(37);
    expect(day.titles).toHaveLength(37);
    expect(day.firstPage).toBeLessThan(35);
    const upcoming = await paged("upcoming");
    expect(upcoming.count).toBe(upcoming.titles.length);
    expect(upcoming.titles.sort()).toEqual(["Future event fixture", "Future task fixture", "Mine fixture"]);
  } finally {
    setSystemTime();
    await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${access!.id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
  }
});

// Each overview view costs a known number of statements: the PWA loads "My work" on every page and never asks for the
// day; the web overview's day rides the counts statement, so it costs nothing more.
testFor("database")("each overview view reads a pinned number of statements", async () => {
  const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Overview meter fixture') RETURNING id`;
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
    VALUES (${newShortId()}, 'Metered overview fixture') RETURNING id`;
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
    VALUES (${user!.id}::uuid, 'write') RETURNING id`;
  const meter = await meterSql();
  try {
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Open') RETURNING id`;
    const [item] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Metered fixture', CURRENT_TIMESTAMP) RETURNING id`;
    await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${item!.id}::uuid, ${user!.id}::uuid)`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const params = { reader: { kind: "user" as const, id: user!.id, locale: "en" }, dateConfig: { locale: "en", timeZone: "UTC" } };
    const cost: Record<string, number> = {};
    for (const view of ["mine", "today", "upcoming"] as const) {
      cost[view] = (await meter.during(() => loadOverviewWork({ ...params, view }))).length;
      const day = { now: new Date() };
      cost[`${view} with day`] = (await meter.during(() => loadOverviewWork({ ...params, view, day }))).length;
    }
    // The reachable Spaces' ids, the counts, the view's list and the writable Spaces. The day (its moment and the
    // overdue count) rides the counts statement (before 28.11. it read the next entry and today's agenda: 6, 5, 6).
    // A page that resolved the ids already passes them and saves the first statement. A later page of a view
    // reads what its first page reads without the day: its counts say whether another page follows.
    for (const view of ["mine", "today", "upcoming"] as const)
      cost[`${view} later page`] = (await meter.during(() => loadOverviewWork({ ...params, view, offset: 1 }))).length;
    expect(cost).toEqual({
      mine: 4,
      "mine with day": 4,
      "mine later page": 4,
      today: 4,
      "today with day": 4,
      "today later page": 4,
      upcoming: 4,
      "upcoming with day": 4,
      "upcoming later page": 4,
    });
    // The sidebar is one statement over the reachable ids: the shown Spaces with their open tasks and the count for
    // "+n more". Alone it resolves the ids first; "My work" adds its count unless the page read it already.
    const spaceIds = await listReachableSpaceIds({ type: "user", userId: user!.id });
    const sidebar = {
      resolved: (await meter.during(() => loadSpacesSidebar({ ...params, spaceIds, myWorkCount: 1, openSpaceId: "Open01" }))).length,
      given: (await meter.during(() => loadSpacesSidebar({ ...params, myWorkCount: 1, openSpaceId: "Open01" }))).length,
      counted: (await meter.during(() => loadSpacesSidebar(params))).length,
    };
    expect(sidebar).toEqual({ resolved: 1, given: 2, counted: 3 });
  } finally {
    await meter.close();
    await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${access!.id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
  }
});

// For me on the web is the reader's work: open tasks and the events assigned to them that have not ended before today.
// The PWA's "My tasks" stays tasks only. Each surface counts exactly what it lists, and the web's sidebar says the same.
testFor("database")("For me on the web lists and counts assigned events; the PWA's My tasks does not", async () => {
  const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Overview work fixture') RETURNING id`;
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
    VALUES (${newShortId()}, 'Work kinds fixture') RETURNING id`;
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
    VALUES (${user!.id}::uuid, 'write') RETURNING id`;
  try {
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Planned') RETURNING id`;
    const items = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline, starts_at, ends_at)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Kinds task', CURRENT_TIMESTAMP + INTERVAL '1 day', NULL, NULL),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Kinds event', NULL,
          CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP + INTERVAL '1 day 1 hour'),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Kinds past event', NULL,
          CURRENT_TIMESTAMP - INTERVAL '3 days', CURRENT_TIMESTAMP - INTERVAL '3 days' + INTERVAL '1 hour')
      RETURNING id`;
    for (const item of items) await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${item.id}::uuid, ${user!.id}::uuid)`;
    const params = { reader: { kind: "user" as const, id: user!.id, locale: "en" }, dateConfig: { locale: "en", timeZone: "UTC" } };
    const web = await loadOverviewWork({ ...params, view: "mine", kinds: "work" });
    expect(web.items.map((item) => item.title).sort()).toEqual(["Kinds event", "Kinds task"]);
    expect(web.counts.mine).toBe(2);
    expect(web.items.find((item) => item.title === "Kinds event")?.startsAt).not.toBeNull();
    const pwa = await loadOverviewWork({ ...params, view: "mine" });
    expect(pwa.items.map((item) => item.title)).toEqual(["Kinds task"]);
    expect(pwa.counts.mine).toBe(1);
    // The web's sidebar counts what For me lists; the Cloud app's Start still counts tasks.
    expect((await loadSpacesSidebar(params)).myWorkCount).toBe(2);
    expect((await loadOverviewCounts(params)).mine).toBe(1);
  } finally {
    await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${access!.id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
  }
});

// My work ticks a task off in its Space, which a claim guards: the row says which claim it saw, and whose when it is
// someone else's, so My work sends the reader's own claim or asks before taking another one over, as the list does.
testFor("database")("a work row names the claim it saw: the reader's own by its id, someone else's with their name", async () => {
  const users = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${crypto.randomUUID()}, 'local', 'user', 'Claim reader'), (${crypto.randomUUID()}, 'local', 'user', 'Claim holder')
    RETURNING id`;
  const reader = users[0]!;
  const holder = users[1]!;
  const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
    VALUES (${newShortId()}, 'Claim fixture') RETURNING id`;
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
    VALUES (${reader.id}::uuid, 'write') RETURNING id`;
  try {
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Doing') RETURNING id`;
    const items = await sql<{ id: string; title: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Mine', CURRENT_TIMESTAMP + INTERVAL '1 day'),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Theirs', CURRENT_TIMESTAMP + INTERVAL '1 day'),
        (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Nobody on it', CURRENT_TIMESTAMP + INTERVAL '1 day')
      RETURNING id, title`;
    for (const item of items) await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${item.id}::uuid, ${reader.id}::uuid)`;
    const own = crypto.randomUUID();
    const other = crypto.randomUUID();
    const claim = (id: string, actor: string) => ({ id, actor: { kind: "user", id: actor }, claimedAt: "2026-11-30T09:00:00.000Z" });
    const mine = items[0]!;
    const theirs = items[1]!;
    await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${mine.id}::uuid, ${claim(own, reader.id)}::jsonb),
      (${theirs.id}::uuid, ${claim(other, holder.id)}::jsonb)`;
    const work = await loadOverviewWork({
      reader: { kind: "user", id: reader.id, locale: "en" },
      view: "mine",
      kinds: "work",
      dateConfig: { locale: "en", timeZone: "UTC" },
    });
    const byTitle = Object.fromEntries(work.items.map((item) => [item.title, item.claimed]));
    expect(byTitle).toEqual({ Mine: { id: own }, Theirs: { id: other, by: "Claim holder" }, "Nobody on it": undefined });
  } finally {
    await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${access!.id}::uuid`;
    for (const user of [reader, holder]) await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  }
});

// The overview passes every listed Space at once; binding the ids as a
// comma-joined string would fail as soon as there are two Spaces.
testFor("database")("computes sidebar stats for several Spaces in one query", async () => {
  const spaceIds: string[] = [];
  try {
    for (const name of ["Busy stats fixture", "Quiet stats fixture"]) {
      const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name, updated_at)
        VALUES (${newShortId()}, ${name}, '2026-01-01T10:00:00Z') RETURNING id`;
      spaceIds.push(space!.id);
    }
    const [busy, quiet] = spaceIds as [string, string];
    const [open, done] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name, is_done)
      VALUES (${newShortId()}, ${busy}::uuid, 'Open', false), (${newShortId()}, ${busy}::uuid, 'Done', true) RETURNING id`;
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, completed_at)
      VALUES
        (${newShortId()}, ${busy}::uuid, ${open!.id}::uuid, 'Open one', NULL),
        (${newShortId()}, ${busy}::uuid, ${open!.id}::uuid, 'Open two', NULL),
        (${newShortId()}, ${busy}::uuid, ${open!.id}::uuid, 'Completed', CURRENT_TIMESTAMP),
        (${newShortId()}, ${busy}::uuid, ${done!.id}::uuid, 'In done column', NULL)`;

    const byId = new Map((await loadSpaceOverviewStats({ spaceIds })).map((stats) => [stats.spaceId, stats]));
    expect(byId.size).toBe(2);
    expect(byId.get(busy)).toEqual({ spaceId: busy, openItemCount: 2 });
    expect(byId.get(quiet)).toEqual({ spaceId: quiet, openItemCount: 0 });
    expect(await loadSpaceOverviewStats({ spaceIds: [] })).toEqual([]);
  } finally {
    for (const id of spaceIds) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
  }
});
