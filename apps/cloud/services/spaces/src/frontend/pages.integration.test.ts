import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { CALENDAR_SOURCE_MAX_RANGE_MS, CalendarEventsDataSchema, CalendarListDataSchema, type CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { dates } from "@k2b/stdlib";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { islandProps } from "../../../../../../scripts/fixtures/island-props";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { MY_WORK_ACTIVITY_PAGE } from "../overview-contracts";
import "../../../../../../scripts/fixtures/authorization-preload";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { orderBoardColumns } from "../board-columns";
import { migrate } from "../migrate";
import { spacesService } from "../service";
import { listSourceCalendars, readSourceEvents } from "../service/calendar-source";
import * as calendarView from "../service/calendar-view";
import * as mailIntegration from "../service/mail-integration";
import { defaultFilter } from "./[id]/_components/filter/types";
import { KANBAN_PAGE_SIZE, kanbanBucketFilter } from "./[id]/_components/kanban/bucket-filter";
import {
  itemInView,
  itemKey,
  nextTodayItem,
  parseCloudCalendarRoute,
  type SourcedCalendarItem,
  viewWindow,
} from "./calendar/calendar-model";
import { snapshotItem } from "./calendar/calendar-snapshot";
import { planCloudFirstPicture } from "./calendar/first-picture";

// Every Spaces page on its real path: the route, the page loader, the Cloud layout and the islands' props in the HTML.
// Each first view costs a pinned number of statements, the same for a small and a large fixture (no read per row,
// Space, member or board column), carries no loading indicator, and its island props stay within a measured size.
const root = mkdtempSync(join(tmpdir(), "spaces-pages-integration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: pages, adminPages } = await import("./index");

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(240_000);

/**
 * The fixture's moment, a Wednesday in the middle of a month: every date below is relative to it, and the suite freezes
 * the clock of this process at it, so the pages' "today", their week and month, and their sessions read the same moment
 * on every day the test runs. The database keeps its own clock; no page path reads it for a date.
 */
const NOW = "2026-10-14T09:30:00.000Z";
const DATE_CONTEXT = { locale: "en", timeZone: "UTC" };
const origin = "https://cloud.example.test";
/** A fresh short ID per row; built on use, because `sql` exists only once the suite started the platform. */
const shortId = () => sql`substr(translate(encode(gen_random_bytes(6), 'base64'), '+/=', 'xyz'), 1, 6)`;
const users: string[] = [];
const spaces: string[] = [];

const server = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
server.use("*", async (c, next) => {
  c.set("runtime", { apps: [] });
  await next();
});
server.route("/app/spaces", pages).route("/admin/spaces", adminPages);

/** The reader whose Spaces the calendar's source stand-in reads; a capability call runs these reads inside Spaces. */
let reader = "";
const sourceContext = () => ({ subject: { type: "user" as const, userId: reader }, dateConfig: DATE_CONTEXT });
/** The source pages the calendar's stand-in read for the page being measured; each one costs one statement. */
let sourcePages = 0;
let sourceItems: SourcedCalendarItem[] = [];

/** A session on the real clock: the database checks its expiry against its own clock, which no test can freeze. */
const sessionCookie = async (userId: string) => {
  setSystemTime();
  try {
    return `session_token=${await createTestSession(userId)}`;
  } finally {
    setSystemTime(new Date(NOW));
  }
};

const person = async (name: string, admin = false) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`spaces-pages-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  users.push(row!.id);
  return row!.id;
};

type Scale = { name: string; spaces: number; perColumn: number; tags: number; members: number; comments: number; events: number };
const USUAL: Scale = { name: "usual", spaces: 6, perColumn: 8, tags: 5, members: 3, comments: 4, events: 12 };
const WORST: Scale = { name: "worst", spaces: 100, perColumn: 120, tags: 30, members: 40, comments: 50, events: 200 };
const COLUMNS = ["Backlog", "Planned", "In progress", "Review", "Waiting", "Done"];

/** A reader who administers `scale.spaces` Spaces; the first has six columns, the second one column. */
const seed = async (scale: Scale) => {
  const long = scale.name === "worst";
  const id = await person(long ? "Maximiliane Alexandra von Musterhausen-Beispielstein" : "Robin Example");
  const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission) VALUES (${id}::uuid, 'admin') RETURNING id`;
  const title = long ? "Prepare the quarterly inventory count for the northern warehouse and agree the dates with every team lead" : "Task";
  const rows = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name, description, color)
    SELECT ${shortId()}, ${long ? "Customer service north and the regional partner network" : "Space"} || ' ' || n,
      ${long ? "Everything the regional customer service teams plan, track and hand over, including partner escalations and weekly reviews." : "Team work"},
      (ARRAY['#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6'])[1 + n % 4]
    FROM generate_series(1, ${scale.spaces}) AS n
    ORDER BY n
    RETURNING id, short_id`;
  const ids = rows.map((row) => row.id);
  spaces.push(...ids);
  const [main, single] = rows as [{ id: string; short_id: string }, { id: string; short_id: string }];
  await sql`INSERT INTO spaces.space_access (space_id, access_id)
    SELECT space_id, ${access!.id}::uuid FROM unnest(${toPgUuidArray(ids)}::uuid[]) AS space_id`;
  // Members of the main Space, so its settings and its people list are as long as the scale says.
  for (let index = 0; index < scale.members; index++) {
    const member = await person(`Member ${index + 1} ${long ? "Ångström-Østergaard" : ""}`.trim());
    const [grant] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${member}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${main.id}::uuid, ${grant!.id}::uuid)`;
  }
  // Six columns in the main Space (the last one done), one column in every other Space.
  const columns = await sql<{ id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done)
    SELECT ${shortId()}, ${main.id}::uuid, name, position * 1024, position = ${COLUMNS.length}
    FROM unnest(${toPgTextArray(COLUMNS)}::text[]) WITH ORDINALITY AS c(name, position)
    ORDER BY position
    RETURNING id`;
  await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank)
    SELECT ${shortId()}, id, 'Open', 1024 FROM spaces.spaces WHERE id = ANY(${toPgUuidArray(ids.slice(1))}::uuid[])`;
  await sql`INSERT INTO spaces.tags (short_id, space_id, name, color)
    SELECT ${shortId()}, ${main.id}::uuid, ${long ? "Partner escalation" : "Tag"} || ' ' || n, '#6366f1' FROM generate_series(1, ${scale.tags}) AS n`;
  const columnIds = columns.map((column) => column.id);
  // Both automatic board columns, so the board reads eight lists: overdue and blocked tasks gather there.
  await sql`INSERT INTO spaces.virtual_columns (space_id, kind, rank) VALUES (${main.id}::uuid, 'overdue', 512), (${main.id}::uuid, 'blocked', 768)`;
  // Tasks across the six columns: some overdue, some due today, some later, some without a date; the done column's
  // tasks were finished over the last two weeks. Each date is a second apart from every other, so no two tasks tie
  // in a sort and a capped list shows the same tasks on every run.
  await sql`
    INSERT INTO spaces.items (short_id, space_id, column_id, title, priority, deadline, rank, completed_at, created_at, updated_at)
    SELECT ${shortId()}, ${main.id}::uuid, (${toPgUuidArray(columnIds)}::uuid[])[1 + (n - 1) % 6], ${title} || ' ' || n,
      (ARRAY['low', 'medium', 'high', 'urgent', NULL])[1 + n % 5],
      CASE WHEN n % 4 <> 0 THEN ${NOW}::timestamptz + ((n % 21) - 7) * interval '1 day' + n * interval '1 second' END,
      n * 1024,
      CASE WHEN (n - 1) % 6 = 5 THEN ${NOW}::timestamptz - (n % 14) * interval '1 day' - n * interval '1 second' END,
      ${NOW}::timestamptz - n * interval '1 hour', ${NOW}::timestamptz - n * interval '1 hour'
    FROM generate_series(1, ${COLUMNS.length * scale.perColumn}) AS n`;
  // Events this month in the main Space, three tasks in every other Space.
  await sql`
    INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at, rank)
    SELECT ${shortId()}, ${main.id}::uuid, ${columnIds[1]!}::uuid, ${long ? "Weekly review with the partner network and all regional leads" : "Meeting"} || ' ' || n,
      date_trunc('month', ${NOW}::timestamptz) + (n % 28) * interval '1 day' + (8 + n % 9) * interval '1 hour',
      date_trunc('month', ${NOW}::timestamptz) + (n % 28) * interval '1 day' + (9 + n % 9) * interval '1 hour',
      (100000 + n) * 1024
    FROM generate_series(1, ${scale.events}) AS n`;
  await sql`
    INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline, rank)
    SELECT ${shortId()}, c.space_id, c.id, ${title} || ' ' || n, ${NOW}::timestamptz + (n - 2) * interval '1 day' + array_position(${toPgUuidArray(ids)}::uuid[], c.space_id) * interval '1 second', n * 1024
    FROM spaces.columns c CROSS JOIN generate_series(1, 3) AS n
    WHERE c.space_id = ANY(${toPgUuidArray(ids.slice(1))}::uuid[])`;
  // The reader holds every third task of the main Space, tasks carry tags, and every tenth waits on another.
  await sql`INSERT INTO spaces.item_assignees (item_id, user_id)
    SELECT id, ${id}::uuid FROM spaces.items WHERE space_id = ${main.id}::uuid AND (rank / 1024) % 3 = 0`;
  await sql`INSERT INTO spaces.item_tags (item_id, tag_id)
    SELECT i.id, t.id FROM spaces.items i
    JOIN LATERAL (SELECT id FROM spaces.tags WHERE space_id = i.space_id ORDER BY name OFFSET (i.rank / 1024) % ${scale.tags} LIMIT 2) t ON true
    WHERE i.space_id = ${main.id}::uuid AND (i.rank / 1024) % 2 = 0`;
  await sql`INSERT INTO spaces.item_dependencies (item_id, blocker_item_id)
    SELECT i.id, b.id FROM spaces.items i JOIN spaces.items b ON b.space_id = i.space_id AND b.rank = i.rank + 1024
    WHERE i.space_id = ${main.id}::uuid AND (i.rank / 1024) % 10 = 0 AND b.completed_at IS NULL`;
  // The open item: comments, a checklist and links.
  const [item] = await sql<{ id: string; short_id: string }[]>`
    SELECT id, short_id FROM spaces.items WHERE space_id = ${main.id}::uuid AND rank = 1024`;
  await sql`INSERT INTO spaces.comments (short_id, item_id, user_id, content, created_at)
    SELECT ${shortId()}, ${item!.id}::uuid, ${id}::uuid, ${long ? "The partner confirmed the new delivery window; we still need the signed form before Friday, otherwise the count moves." : "Looks good."} || ' ' || n,
      ${NOW}::timestamptz - n * interval '10 minutes'
    FROM generate_series(1, ${scale.comments}) AS n`;
  await sql`INSERT INTO spaces.item_checklist_entries (short_id, item_id, label, rank)
    SELECT ${shortId()}, ${item!.id}::uuid, 'Step ' || n, n * 1024 FROM generate_series(1, ${long ? 30 : 4}) AS n`;
  await sql`INSERT INTO spaces.item_links (item_id, url, label)
    SELECT ${item!.id}::uuid, 'https://docs.example.test/handbook/' || n, 'Handbook ' || n FROM generate_series(1, 3) AS n`;
  // What happened lately, more than My work's Activity shows at first, so its first page and "Show more" are measured.
  // The entries carry their IDs (and the next page's cursor) into the props, so they take fixed IDs of their own range:
  // the sequence stands wherever the suites before left it, and the pinned bytes must not depend on the run order.
  const firstActivityId = scale === USUAL ? 8_000_000_000 : 8_000_010_000;
  await sql`DELETE FROM spaces.activity_events WHERE id BETWEEN ${firstActivityId} AND ${firstActivityId + 9_999}`;
  await sql`INSERT INTO spaces.activity_events (id, space_id, item_id, actor_kind, actor_id, action, metadata, created_at, last_occurred_at)
    OVERRIDING SYSTEM VALUE
    SELECT ${firstActivityId} + n, ${main.id}::uuid, ${item!.id}::uuid, 'user', ${id}::uuid, 'comment.created',
      jsonb_build_object('itemTitle', 'Item 1'), ${NOW}::timestamptz - n * interval '1 hour', ${NOW}::timestamptz - n * interval '1 hour'
    FROM generate_series(1, ${scale.events}) AS n`;
  const cookie = await sessionCookie(id);
  return { id, cookie, spaces: scale.spaces, main: main.short_id, mainId: main.id, single: single.short_id, item: item!.short_id };
};

type Fixture = Awaited<ReturnType<typeof seed>>;
const paths = (fixture: Fixture) => ({
  home: "/app/spaces",
  "home today": "/app/spaces?view=today",
  "home upcoming": "/app/spaces?view=upcoming",
  list: `/app/spaces/${fixture.main}?view=list`,
  table: `/app/spaces/${fixture.main}?view=table`,
  kanban: `/app/spaces/${fixture.main}?view=kanban`,
  "kanban filtered": `/app/spaces/${fixture.main}?view=kanban&assignedTo=me`,
  "kanban one column": `/app/spaces/${fixture.single}?view=kanban`,
  "kanban one column filtered": `/app/spaces/${fixture.single}?view=kanban&assignedTo=me`,
  month: `/app/spaces/${fixture.main}?view=calendar&cv=month`,
  week: `/app/spaces/${fixture.main}?view=calendar&cv=week`,
  day: `/app/spaces/${fixture.main}?view=calendar&cv=day`,
  "list with item": `/app/spaces/${fixture.main}?view=list&item=${fixture.item}`,
  settings: `/app/spaces/${fixture.main}/settings`,
  "settings integrations": `/app/spaces/${fixture.main}/settings?tab=integrations`,
  calendar: "/app/spaces/calendar",
  "calendar month": "/app/spaces/calendar?view=month",
});

/**
 * The pinned first-view cost of every page, the same for the usual and the worst fixture: no read per row, Space,
 * member or column. Every page pays the signed-in person and the shell's screen preferences, and once the ids of the
 * Spaces the person reaches (1), which the overview's work, activity and sidebar filter by; a Space page also its
 * sidebar (2: the shown Spaces with the count for "+n more", and "My work"; before 4, with every Space), its
 * permission (one statement shared by membership and wormhole checks), detail, projections and the people it can assign. The board reads all its columns in one batch: one
 * count, one windowed page read and one hydration of 6, so 8 lists cost what 1 does (before: 8 per column, up to twice
 * that filtered). A filter that leaves a list empty skips its hydration. A Space page no longer reads a pulse (1 less
 * on every Space view, 28.11.): the views dropped the stat strip and the description above them, so nothing shows it.
 * The home reads no next entry, agenda or done trend any more (the mockup v6 has no figure; 10, 9, 10 before): its day
 * rides the counts statement. The month and the week read their overdue line in one statement (35 each before, port of
 * the calendar mockup v7). The day view's first picture carries its one day (#4487), so the usual day, like the worst,
 * has no tagged entry to look up (47 before). The Cloud calendar's pin leaves out its source pages, one statement each on top of it
 * (#4637; before, the stand-in read only the first 100 entries, and each page cost 10 statements and re-read the
 * whole period).
 */
const STATEMENTS = {
  home: 8,
  "home today": 8,
  "home upcoming": 8,
  // Deadline groups are disjoint, so their counts also give the list total.
  list: 34,
  table: 34,
  kanban: 34,
  "kanban filtered": 34,
  "kanban one column": 31,
  "kanban one column filtered": 22,
  month: 31,
  week: 31,
  day: 41,
  // The detail reads the task, its comments and the first entries of its history (+1). Only settings load the list of members.
  "list with item": 50,
  // +1 for the reader who may delete the Space: one statement counts what deleting takes away (open, done, tags, templates)
  settings: 25,
  // Only Integrations reads destination columns: fixed for 6 or 100 reachable Spaces.
  "settings integrations": 29,
  calendar: 9,
  "calendar month": 9,
  // The account admin field removes two group-mapping reads from the administration's first view (17 → 15).
  admin: 15,
};

/** The source pages the Cloud calendar reads for the days its first picture draws, each one statement (#4637). */
const CALENDAR_PAGES = {
  usual: { calendar: 1, "calendar month": 2 },
  worst: { calendar: 6, "calendar month": 11 },
};

/**
 * The props of every page's islands in UTF-8 bytes, what the browser parses before it hydrates, as islandProps() reads
 * them: exact, because the clock is frozen at NOW and every seeded date is unique, so a change of the payload shows
 * here. The worst month carries 680 entries of one Space (#4487). My work's rows carry only what they render
 * (`toWorkPage`, #4636; Today's first page holds 30 rows since it pages with Load more; a row's place and first two tags
 * and each Space's colour once, for the port of the mockup, #4711), a Space's settings what deleting it takes away, and
 * the board each column's first page of KANBAN_PAGE_SIZE cards (the approved frame, part of #4690's cut). My work
 * carries its Activity's first page of MY_WORK_ACTIVITY_PAGE entries (the frame's seven); the seed has more of them. A Space view
 * carries no weather any more (the calendar shows none): 60 to 62 B less on each. The board's Overdue column lists the most
 * urgent first (design QA 01.12.), so its first page holds other tasks than before: kanban +227 B (usual), +1,076 and
 * +11 B (worst). The Cloud calendar carries what its
 * first picture draws (#4637): the days in view (the week; the month's grid), each entry's title, time and state, and
 * each calendar's name and colour; an opened entry reads its detail. Its worst week holds 508 entries of 100 Spaces
 * (840,552 B with four weeks of whole entries; 143,769 B when the stand-in read only the first 100 entries). Its month
 * carries of a crowded day only what the cell draws and counts the rest for "+N" (#6092, FIRST_PICTURES); before, worst:
 * calendar month 316,271 B.
 * ShellRuntime carries the server's renderedTimeZone to avoid a redundant reload on a first visit.
 * Its key and UTC value cost exactly 37 B per page in Seroval, independent of the number of items.
 * The shell no longer serializes the removed Help prop: each page carries 21 B less.
 * The v2 frame entry takes no app id (the layout's mark names the cookie it kept): each page carries 20 B less (#5104).
 * The admin bar gained its "Sign-in" group (People, Groups, and Settings in the place of "Sign-in & security"): the
 * admin page carries 140 B more of plain JSON, 363 B (usual) and 367 B (worst) in Seroval's form; nothing else changed.
 * The shell's phone bar names the page above as its way up (`up`, #5775): the Spaces overview and the admin page carry
 * 19 B more (nothing above them), a Space's views and the Cloud calendar 106 B, a Space's settings 114 B (usual) and
 * 164 B (worst), whose way up is the Space and so carries its longer name.
 * A task omits the membership list: 1,187 B less for the usual detail, 12,426 B less with many members.
 * A Space view's island carries its state packed (#4690, #4487): each tag and person once, entries naming them by ID,
 * the Space's name and colour not per calendar entry, and no field at its default. Before, worst: month 808,184 B,
 * week 705,551, day 674,604, board 79,137, list 86,143; usual: board 55,359, month 51,101. A board with almost no cards
 * carries 72 B more, the two empty lists of tags and people.
 * A Space calendar's first HTML carries only the days it shows and of a crowded day what it draws (#4487, FIRST_PICTURES).
 * Before, worst: month 294,981 B, week 259,969, day 249,210; usual: month 22,302 (66 B more now, the first picture's
 * mark, as all its entries fit), week 21,054, day 21,425.
 * Admin includes the first page with its total and continuation flag for the windowed table.
 * A Space's views and settings carry the person's own calendar address, which nobody here has made: `null` where the common
 * secret of the Space stood, 49 B less on each (#7081). No other page carries an address.
 * A Space's views no longer carry the origin of the request, which nothing read: 55 B less on each.
 */
const PROPS_BYTES: Record<"usual" | "worst", Record<string, number>> = {
  usual: {
    home: 11_438,
    "home today": 10_588,
    "home upcoming": 16_306,
    list: 31_507,
    table: 30_932,
    kanban: 27_939,
    "kanban filtered": 20_572,
    "kanban one column": 6_921,
    "kanban one column filtered": 5_899,
    month: 22_205,
    week: 12_922,
    day: 11_523,
    "list with item": 39_269,
    settings: 7_474,
    "settings integrations": 9_401,
    calendar: 9_786,
    "calendar month": 16_320,
    admin: 7_134,
  },
  worst: {
    home: 60_794,
    "home today": 26_706,
    "home upcoming": 27_023,
    list: 50_610,
    table: 50_497,
    kanban: 47_934,
    "kanban filtered": 41_420,
    "kanban one column": 10_720,
    "kanban one column filtered": 9_395,
    month: 188_668,
    week: 106_388,
    day: 36_569,
    "list with item": 92_736,
    settings: 31_682,
    // the first 20 wormhole destinations, not every Space the person administers (#5130)
    "settings integrations": 40_255,
    calendar: 179_166,
    "calendar month": 138_956,
    admin: 74_247,
  },
};

/**
 * What a Space calendar's first HTML carries (#4487): the entries of the days it shows, and of a crowded day in the month
 * only what its cell draws, with the rest counted for its "+N"; the browser loads the whole window after it took over.
 * The Cloud calendar's month does the same (#6092); its browser reads the cut days again.
 */
const FIRST_PICTURES: Record<"usual" | "worst", Record<string, { items: number; omitted: number }>> = {
  usual: {
    month: { items: 48, omitted: 0 },
    week: { items: 14, omitted: 0 },
    day: { items: 1, omitted: 0 },
    "calendar month": { items: 59, omitted: 0 },
  },
  // the month's busiest days draw what their cells can and count 285 entries for "+N"
  worst: {
    month: { items: 455, omitted: 285 },
    week: { items: 229, omitted: 0 },
    day: { items: 32, omitted: 0 },
    // the Cloud calendar's month of 977 entries carries 369 (the status row's next entry among them) and counts the rest (#6092)
    "calendar month": { items: 369, omitted: 608 },
  },
};

const measure = async (fixture: Fixture, admin: string) => {
  reader = fixture.id;
  const headers = (cookie: string) => ({ cookie, "x-forwarded-for": uniqueCallerAddress() });
  const open = async (path: string, cookie: string) => {
    const response = await server.request(`${origin}${path}`, { headers: headers(cookie) });
    expect({ path, status: response.status, location: response.headers.get("location") }).toEqual({ path, status: 200, location: null });
    return response.text();
  };
  const targets = [
    ...Object.entries(paths(fixture)).map(([name, path]) => ({ name, path, cookie: fixture.cookie })),
    { name: "admin", path: "/admin/spaces", cookie: admin },
  ];
  // The session, the settings and the catalogs are warm, as on every running server.
  for (const target of targets) await open(target.path, target.cookie);
  const statements: Record<string, number> = {};
  const bytes: Record<string, number> = {};
  const loading: Record<string, number> = {};
  const pages: Record<string, number> = {};
  const calendarItems: Record<string, number> = {};
  /** Whether every entry of a Space view names its tags and people by ID. */
  const named: Record<string, boolean> = {};
  /** A Space calendar's first picture: the entries it carries and the ones its crowded days count for "+N" (#4487). */
  const firstPictures: Record<string, { items: number; omitted: number }> = {};
  /** Each board column's first page as the island carries it: [cards loaded, cards in the column]. */
  const firstPages: Record<string, [number, number][]> = {};
  /** My work's Activity as the page carries it: how many entries, and whether "Show more" has a next page. */
  let activity: [number, boolean] = [-1, false];
  /** The active board tab and the sidebar count the open items of the same Space. */
  let boardOpen: [number, number] = [-1, -1];
  const meter = await meterSql();
  try {
    for (const target of targets) {
      let html = "";
      sourcePages = 0;
      sourceItems = [];
      const read = await meter.during(async () => {
        html = await open(target.path, target.cookie);
      });
      statements[target.name] = read.length;
      pages[target.name] = sourcePages;
      // every island's props as the HTML carries them: what the browser parses before it hydrates
      bytes[target.name] = islandProps(html).total;
      // Both responsive tables reserve the next page after all rows of the first one: 50 in a Space's table, 100 in the
      // administration, which has a second page only in the worst case. Only the two idle tails can carry
      // placeholders on first render. A placeholder in the first page or an active read still fails the test.
      const tails: string[] = [];
      const firstPage = target.name === "table" ? 50 : target.name === "admin" && fixture.spaces >= 100 ? 100 : undefined;
      if (firstPage) {
        new HTMLRewriter()
          .on(`tr[data-more][data-virtual-index="${firstPage}"]:not([aria-busy]) [data-k2-part="Loading"]`, {
            element() {
              tails.push("desktop");
            },
          })
          .on(`.k2-virtual-end[data-virtual-index="${firstPage}"]:not([aria-busy]) [data-k2-part="Loading"]`, {
            element() {
              tails.push("phone");
            },
          })
          .transform(html);
        expect(tails.sort()).toEqual(["desktop", "phone"]);
      }
      loading[target.name] = html.split('data-k2-part="Loading"').length - 1 - tails.length;
      // A Space view's entries name their tags and people by ID: a whole tag or person object per entry is what made
      // the month 808 KB (#4487) and every board card 1.4 KB (#4690).
      type Entry = { tags?: unknown[]; assignees?: unknown[] };
      type Space = {
        state?: {
          kanbanBuckets: { items: Entry[] }[];
          calendarItems: Entry[];
          calendarFirstPicture?: { omittedByDay?: Record<string, number> };
          itemsResult: { items: Entry[] };
        };
      };
      const space = islandProps(html)
        .islands.map((island) => island.props as Space)
        .find((props) => props?.state?.calendarItems);
      if (space?.state) {
        const entries = [
          ...space.state.kanbanBuckets.flatMap((bucket) => bucket.items),
          ...space.state.calendarItems,
          ...space.state.itemsResult.items,
        ];
        named[target.name] = entries.every((entry) =>
          [...(entry.tags ?? []), ...(entry.assignees ?? [])].every((reference) => typeof reference === "string"),
        );
        const picture = space.state.calendarFirstPicture;
        if (picture)
          firstPictures[target.name] = {
            items: space.state.calendarItems.length,
            omitted: Object.values(picture.omittedByDay ?? {}).reduce((sum, count) => sum + count, 0),
          };
      }
      if (target.name === "calendar" || target.name === "calendar month") {
        const route = parseCloudCalendarRoute(new URL(target.path, origin), DATE_CONTEXT);
        const range = viewWindow(route.view, route.date, DATE_CONTEXT);
        const expected = [...new Map(sourceItems.map((item) => [itemKey(item), item])).values()].filter((item) =>
          itemInView(item, range, route.view, DATE_CONTEXT),
        );
        // The lean transport must not buy smaller props by dropping drawable entries or any day of the busy week. The
        // month carries of a crowded day what its cell draws and counts the rest for "+N" (#6092); the week carries all.
        // the entry the status row names stays in the picture, so the row says the same before and after the read
        const next = nextTodayItem(expected, NOW, dates.formatDateKey(new Date(NOW), DATE_CONTEXT), DATE_CONTEXT);
        const picture = planCloudFirstPicture(expected, route.view, route.date, range, DATE_CONTEXT, next ? [next.item] : []);
        expect(islandProps(html).islands.map((island) => island.props)).toContainEqual(
          expect.objectContaining({
            snapshot: picture.items.map(snapshotItem),
            ...(picture.omittedByDay ? { omittedByDay: picture.omittedByDay } : {}),
          }),
        );
        calendarItems[target.name] = expected.length;
        if (route.view === "month")
          firstPictures[target.name] = {
            items: picture.items.length,
            omitted: Object.values(picture.omittedByDay ?? {}).reduce((sum, count) => sum + count, 0),
          };
      }
      if (target.name.startsWith("kanban")) {
        type Board = { state?: { kanbanBuckets?: { items: unknown[]; total: number }[] } };
        const board = islandProps(html)
          .islands.map((island) => island.props as Board)
          .find((props) => props?.state?.kanbanBuckets);
        firstPages[target.name] = (board?.state?.kanbanBuckets ?? []).map((bucket) => [bucket.items.length, bucket.total]);
      }
      if (target.name === "kanban") {
        let shown = "";
        await new HTMLRewriter()
          .on('[data-k2-part="Tabs"] a[aria-current="page"] .k2-tab-count', {
            text(chunk) {
              shown += chunk.text;
            },
          })
          .transform(new Response(html))
          .text();
        expect(shown).toMatch(/^[\d,]+$/);
        type Sidebar = { id: string; openItemCount: number };
        const find = (value: unknown): number | undefined => {
          if (Array.isArray(value)) {
            for (const entry of value) {
              const found = find(entry);
              if (found !== undefined) return found;
            }
            return undefined;
          }
          if (!value || typeof value !== "object") return undefined;
          const space = value as Partial<Sidebar>;
          if (space.id === fixture.main && typeof space.openItemCount === "number") return space.openItemCount;
          for (const entry of Object.values(value)) {
            const found = find(entry);
            if (found !== undefined) return found;
          }
          return undefined;
        };
        boardOpen = [Number(shown.replace(/,/g, "")), find(islandProps(html).islands.map((island) => island.props)) ?? -1];
      }
      if (target.name === "home") {
        type Home = { initialActivity?: { items: unknown[]; nextCursor: string | null } };
        const home = islandProps(html)
          .islands.map((island) => island.props as Home)
          .find((props) => props?.initialActivity);
        activity = [home?.initialActivity?.items.length ?? -1, (home?.initialActivity?.nextCursor ?? null) !== null];
      }
    }
  } finally {
    await meter.close();
  }
  return { statements, bytes, loading, pages, calendarItems, firstPages, activity, boardOpen, named, firstPictures };
};

suite("every Spaces page's first view (integration)", () => {
  // An operator may leave out the scheme; the pages still hand out full addresses.
  useTestSettings({ "app.url": "cloud.example.test" });
  const stubs: { mockRestore(): void }[] = [];
  let admin = "";
  let adminCookie = "";
  const results: Record<string, Awaited<ReturnType<typeof measure>>> = {};

  beforeAll(async () => {
    setSystemTime(new Date(NOW));
    stubs.push(
      stubRailSnapshot(),
      // Other apps answer these over HTTP; they read nothing of Spaces.
      spyOn(mailIntegration, "isMailInvitationIntegrationAvailable").mockResolvedValue(false),
      // Core forwards the calendar's reads to each app; Spaces answers them with its own source, as here.
      spyOn(calendarView, "loadCalendarSources").mockImplementation(async () => [
        {
          appId: "spaces",
          name: "Spaces",
          icon: null,
          state: "ok",
          error: null,
          calendars: CalendarListDataSchema.parse(await listSourceCalendars({}, sourceContext())).items,
        },
      ]),
      // Like Core, it reads at most 31 days per source call and follows the source's 100-item pages to the end of each.
      spyOn(calendarView, "loadCalendarEvents").mockImplementation(async (_c, input) => {
        const items = [];
        for (let start = Date.parse(input.from); start < Date.parse(input.to); start += CALENDAR_SOURCE_MAX_RANGE_MS) {
          const end = Math.min(start + CALENDAR_SOURCE_MAX_RANGE_MS, Date.parse(input.to));
          let cursor: string | undefined;
          do {
            sourcePages++;
            const page = CalendarEventsDataSchema.parse(
              await readSourceEvents(
                {
                  calendarIds: input.calendars.map((entry) => entry.calendarId),
                  from: new Date(start).toISOString(),
                  to: new Date(end).toISOString(),
                  ...(cursor ? { cursor } : {}),
                },
                sourceContext(),
              ),
            );
            items.push(...page.items.map((item) => ({ ...item, appId: "spaces" })));
            cursor = page.next ?? undefined;
          } while (cursor);
        }
        sourceItems.push(...items);
        return { items, sources: [{ appId: "spaces", state: "ok" as const, error: null }] };
      }),
    );
    admin = await person("Cloud Admin", true);
    adminCookie = await sessionCookie(admin);
  });

  afterAll(async () => {
    setSystemTime();
    for (const stub of stubs) stub.mockRestore();
    for (const id of spaces) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    console.info(`spaces pages: ${JSON.stringify(results)}`);
  });

  for (const scale of [USUAL, WORST])
    test(`${scale.name}: each page reads a pinned number of statements, shows no loading and keeps its props small`, async () => {
      const fixture = await seed(scale);
      const result = await measure(fixture, adminCookie);
      results[scale.name] = result;
      // The Cloud calendar pays one statement per source page of the days it draws, within Core's read budget (at most
      // 60 calls): the usual week fits one page, the worst week and month take several.
      expect(result.pages).toMatchObject(CALENDAR_PAGES[scale === USUAL ? "usual" : "worst"]);
      const pages = (name: keyof typeof CALENDAR_PAGES.usual) =>
        STATEMENTS[name] + CALENDAR_PAGES[scale === USUAL ? "usual" : "worst"][name];
      expect(result.statements).toEqual({
        ...STATEMENTS,
        calendar: pages("calendar"),
        "calendar month": pages("calendar month"),
      });
      // Every Space view names tags and people by ID, and every page's islands carry exactly their pinned props.
      const views = [
        "list",
        "table",
        "kanban",
        "kanban filtered",
        "kanban one column",
        "kanban one column filtered",
        "month",
        "week",
        "day",
      ];
      expect(result.named).toMatchObject(Object.fromEntries(views.map((view) => [view, true])));
      expect(result.bytes).toEqual(PROPS_BYTES[scale === USUAL ? "usual" : "worst"]);
      // A Space calendar's first HTML carries only the days it shows, and of a crowded day only what it draws (#4487).
      expect(result.firstPictures).toEqual(FIRST_PICTURES[scale === USUAL ? "usual" : "worst"]);
      expect(Object.entries(result.loading).filter(([, count]) => count !== 0)).toEqual([]);
      // Each board column's first page is what the approved frame shows (Backlog 8: five cards and "Show 3 more").
      expect(Object.keys(result.firstPages).length).toBeGreaterThan(0);
      for (const [name, columns] of Object.entries(result.firstPages)) {
        expect({ name, columns }).toEqual({ name, columns: columns.map(([, total]) => [Math.min(total, KANBAN_PAGE_SIZE), total]) });
        if (name === "kanban") expect(columns.some(([, total]) => total > KANBAN_PAGE_SIZE)).toBe(true);
      }
      // My work's Activity carries the frame's first page (seven) and "Show more" for the rest (#4636).
      expect(result.activity).toEqual([MY_WORK_ACTIVITY_PAGE, true]);
      // The board counts the Space's open items as its sidebar does: each once, the ones its automatic columns gather too.
      expect(result.boardOpen[1]).toBeGreaterThan(0);
      expect(result.boardOpen[0]).toBe(result.boardOpen[1]);

      // The board reads all its columns in one batch; each column gets what its own read returns, on every page,
      // filtered or not, automatic columns included.
      const detail = await spacesService.space.getDetail({ id: fixture.mainId });
      if (!detail) throw new Error("Missing fixture Space");
      const virtualKinds = new Set(detail.virtualColumns.map((virtual) => virtual.kind));
      const buckets = orderBoardColumns(detail.columns, detail.virtualColumns).map((entry) =>
        entry.kind === "column"
          ? { kind: "column" as const, columnId: entry.column.id, isDone: entry.column.isDone }
          : { kind: entry.kind, columnId: null, isDone: false },
      );
      expect(buckets).toHaveLength(8);
      const context = {
        spaceId: fixture.mainId,
        currentUserId: fixture.id,
        viewer: { kind: "user" as const, id: fixture.id },
        dateConfig: DATE_CONTEXT,
      };
      for (const filter of [defaultFilter, { ...defaultFilter, assignedTo: "me" as const }])
        for (const page of [1, 2]) {
          const lists = buckets.map((bucket) => kanbanBucketFilter({ bucket, virtualKinds, filter, page, pageSize: KANBAN_PAGE_SIZE }));
          const batch = await spacesService.item.listFilteredBatch({ ...context, lists: lists.map((list) => ({ filter: list })) });
          const single = await Promise.all(lists.map((list) => spacesService.item.listFiltered({ ...context, filter: list })));
          expect(batch.map((entry) => entry.result)).toEqual(single);
        }
    });

  // A bookmark from before v2 opens the same list: the page answers with the v2 address, every other parameter kept.
  test("an address from before v2 leads to the same list in the v2 address, which opens", async () => {
    const fixture = await seed(USUAL);
    const request = (path: string) =>
      server.request(`${origin}${path}`, { headers: { cookie: fixture.cookie, "x-forwarded-for": uniqueCallerAddress() } });
    const old = await request(`/app/spaces/${fixture.main}?view=table&sort=deadline&sortDesc=true&q=Task&groupBy=none`);
    const next = `/app/spaces/${fixture.main}?view=table&sort=deadline.desc&q=Task&groupBy=none`;
    expect({ status: old.status, location: old.headers.get("location") }).toEqual({ status: 302, location: next });
    const opened = await request(next);
    expect({ status: opened.status, location: opened.headers.get("location") }).toEqual({ status: 200, location: null });
  });

  // The settings had a tab per area before the four tabs; a bookmark of one opens its tab at that area.
  test("an old settings address leads to the tab that holds its area, at the area, which opens", async () => {
    const fixture = await seed(USUAL);
    const request = (path: string) =>
      server.request(`${origin}${path}`, { headers: { cookie: fixture.cookie, "x-forwarded-for": uniqueCallerAddress() } });
    const settings = `/app/spaces/${fixture.main}/settings`;
    for (const [old, tab] of [
      ["statuses", "workflow"],
      ["tags", "workflow"],
      ["templates", "workflow"],
      ["defaults", "workflow"],
      ["calendar", "integrations"],
      ["wormholes", "integrations"],
      ["github", "integrations"],
      ["api-keys", "integrations"],
      ["danger", "general"],
    ] as const) {
      const response = await request(`${settings}?tab=${old}`);
      expect({ status: response.status, location: response.headers.get("location") }).toEqual({
        status: 302,
        location: `${settings}?tab=${tab}#${old}`,
      });
      const opened = await request(`${settings}?tab=${tab}`);
      expect(opened.status).toBe(200);
      // The section the old address names stands in the tab; the API keys, the platform's own section, by their name.
      expect(await opened.text()).toContain(old === "api-keys" ? 'aria-label="API keys"' : `id="${old}"`);
    }
  });

  // Behind the gateway a request carries the internal name of the application, which only the other applications can reach.
  test("a page asked for by its internal name shows the public address of the Cloud and never the internal one", async () => {
    const fixture = await seed(USUAL);
    const [address] = await sql<{ token: string }[]>`
      INSERT INTO spaces.user_ical_tokens (user_id, space_id)
      SELECT ${fixture.id}::uuid, id FROM spaces.spaces WHERE short_id = ${fixture.main} RETURNING token`;
    for (const [name, path] of Object.entries(paths(fixture))) {
      const response = await server.request(`http://internal-spaces.example.test:3000${path}`, {
        headers: { cookie: fixture.cookie, "x-forwarded-for": uniqueCallerAddress() },
      });
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      const html = await response.text();
      expect({ name, internal: html.includes("internal-spaces") }).toEqual({ name, internal: false });
      if (name !== "settings integrations") continue;
      expect(html.replace(/<[^>]*>/g, "")).toContain(`${origin}/api/spaces/calendar/ical/${address!.token}.ics`);
      expect(islandProps(html).islands.map((island) => island.props)).toContainEqual(expect.objectContaining({ baseUrl: origin }));
    }
  });

  // The danger zone names what deleting the Space takes away (mockup v6): its open and done items, tags and templates,
  // counted on the server, kinds without any left out, joined as the locale lists them. The one-column Space holds three
  // open tasks; the test adds one done task, a tag and two templates, then takes everything away again.
  test("the danger zone names what deleting the Space takes away, counted on the server", async () => {
    const fixture = await seed(USUAL);
    const [space] = await sql<{ id: string; column_id: string }[]>`
      SELECT s.id, c.id AS column_id FROM spaces.spaces s JOIN spaces.columns c ON c.space_id = s.id WHERE s.short_id = ${fixture.single}`;
    const line = async () => {
      const response = await server.request(`${origin}/app/spaces/${fixture.single}/settings?tab=general`, {
        headers: { cookie: fixture.cookie, "x-forwarded-for": uniqueCallerAddress() },
      });
      expect(response.status).toBe(200);
      return /Deletes [^<]*undone\./.exec(await response.text())?.[0];
    };
    // only open tasks: no done items, tags or templates named
    expect(await line()).toBe("Deletes 3 open items and every comment. This cannot be undone.");
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, completed_at)
      VALUES (${shortId()}, ${space!.id}::uuid, ${space!.column_id}::uuid, 'Finished', 9 * 1024, ${NOW}::timestamptz)`;
    await sql`INSERT INTO spaces.tags (short_id, space_id, name, color) VALUES (${shortId()}, ${space!.id}::uuid, 'Only tag', '#6366f1')`;
    await sql`INSERT INTO spaces.item_templates (short_id, space_id, kind, name)
      VALUES (${shortId()}, ${space!.id}::uuid, 'task', 'Weekly'), (${shortId()}, ${space!.id}::uuid, 'event', 'Review')`;
    expect(await line()).toBe("Deletes 3 open and 1 done item, 1 tag, 2 templates, and every comment. This cannot be undone.");
    // nothing left but the Space itself
    await sql`DELETE FROM spaces.items WHERE space_id = ${space!.id}::uuid`;
    await sql`DELETE FROM spaces.tags WHERE space_id = ${space!.id}::uuid`;
    await sql`DELETE FROM spaces.item_templates WHERE space_id = ${space!.id}::uuid`;
    expect(await line()).toBe("Deletes this Space and every comment. This cannot be undone.");
  });

  // The test database ran every migration once already; a second run adds nothing and keeps the admin's name index.
  test("the migrations apply again cleanly and keep the administration's name index and the calendar's due indexes", async () => {
    await migrate();
    await migrate();
    const [index] = await sql<{ definition: string }[]>`
      SELECT indexdef AS definition FROM pg_indexes WHERE schemaname = 'spaces' AND indexname = 'idx_spaces_name_lower'`;
    expect(index?.definition).toContain("(lower(name), created_at)");
    // The calendar source reads a reader's due tasks per Space on these (#4637).
    const due = await sql<{ name: string; definition: string; valid: boolean }[]>`
      SELECT c.relname AS name, pg_get_indexdef(c.oid) AS definition, x.indisvalid AS valid
      FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'spaces' AND c.relname IN ('idx_items_space_due_timed', 'idx_items_space_due_date')
      ORDER BY c.relname`;
    expect(due).toEqual([
      { name: "idx_items_space_due_date", definition: expect.stringContaining("(space_id, deadline_date) WHERE"), valid: true },
      { name: "idx_items_space_due_timed", definition: expect.stringContaining("(space_id, deadline) WHERE"), valid: true },
    ]);
  });
});
