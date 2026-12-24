import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { readCalendarEvents } from "@k2b/cloud/capabilities/server";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { accounts, toPgUuidArray } from "@k2b/cloud/services";
import { withAuthority } from "@/permissions.test-fixture";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import "../../../../../../scripts/fixtures/authorization-preload";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { spacesCapabilities } from "../capabilities";

// The all-Spaces calendar's server render reads its week through the platform's calendar read, which follows the
// source's 100-item pages until the page's 2.5 s deadline (#4637). When every page read the whole period again, a
// busy week ran out of time after its first days. Each page now reads only what follows its cursor, in one
// statement. Invented fixture: one reader with 100 Spaces, a full week in each, and a year of history before it.
// The dates are fixed and nothing here reads the clock except the read's own deadline.
const suite = databaseSuite();
setDefaultTimeout(240_000);
const SPACES = 100;
/** Monday 2 to Sunday 8 March 2026 in Europe/Berlin, the test installation's time zone. */
const WEEK = { from: "2026-03-01T23:00:00.000Z", to: "2026-03-08T23:00:00.000Z" };
/** The page's own budget (frontend/calendar/page.tsx SSR_BUDGET_MS). */
const SSR_BUDGET_MS = 2_500;
/** A fresh short ID per row; built on use, because `sql` exists only once the suite started the platform. */
const shortId = () => sql`substr(translate(encode(gen_random_bytes(6), 'base64'), '+/=', 'xyz'), 1, 6)`;

let reader = "";
const spaceIds: string[] = [];
const accessIds: string[] = [];
let context: CapabilityExecutionContext;
let calendarIds: string[] = [];
const oldOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;

/** Core's calendar read in this process: the catalog names Spaces, and each page runs Spaces' own capability. */
const read = async () => {
  const manifest = compileCapabilityManifest("spaces", spacesCapabilities);
  let pages = 0;
  const result = await readCalendarEvents({
    credentials: {
      cookie: "session=week",
      transport: async (request) => {
        if (new URL(request.url).pathname.endsWith("/catalog"))
          return Response.json({
            protocolVersion: 2,
            apps: [{ appId: "spaces", appName: "Spaces", appIcon: "ti ti-layout-kanban", appDescription: "Spaces", manifest }],
            page: { hasMore: false },
          });
        pages++;
        const { input } = await request.json();
        const answer = await spacesCapabilities.queries["calendar.events"].run(input, context);
        return answer.ok ? Response.json(answer.data) : Response.json(answer.error, { status: answer.error.status ?? 400 });
      },
    },
    calendars: calendarIds.map((calendarId) => ({ appId: "spaces", calendarId })),
    ...WEEK,
    deadline: Date.now() + SSR_BUDGET_MS,
  });
  return { ...result, pages };
};

suite("the all-Spaces week reads its visible period (integration)", () => {
  beforeAll(async () => {
    process.env.CLOUD_CORE_INTERNAL_ORIGIN = "http://calendar-week.test";
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`calendar-week-${crypto.randomUUID()}`}, 'local', 'user', 'Week reader') RETURNING id`;
    reader = user!.id;
    const rows = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name, color)
      SELECT ${shortId()}, 'Regional team ' || n, '#3b82f6' FROM generate_series(1, ${SPACES}) AS n
      RETURNING id, short_id`;
    spaceIds.push(...rows.map((row) => row.id));
    calendarIds = rows.map((row) => row.short_id);
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${reader}::uuid, 'read') RETURNING id`;
    accessIds.push(access!.id);
    const all = toPgUuidArray(spaceIds);
    await sql`INSERT INTO spaces.space_access (space_id, access_id) SELECT id, ${access!.id}::uuid FROM unnest(${all}::uuid[]) AS id`;
    await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank) SELECT ${shortId()}, id, 'Open', 1024 FROM unnest(${all}::uuid[]) AS id`;
    // The week: five meetings a day in every Space, Monday to Sunday, and a hand-in each weekday at 17:00.
    await sql`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at)
      SELECT ${shortId()}, c.space_id, c.id, 'Meeting ' || d || '-' || h, d * 10 + h,
        '2026-03-02T07:00:00Z'::timestamptz + d * interval '1 day' + h * interval '2 hours',
        '2026-03-02T08:00:00Z'::timestamptz + d * interval '1 day' + h * interval '2 hours'
      FROM spaces.columns c CROSS JOIN generate_series(0, 6) AS d CROSS JOIN generate_series(0, 4) AS h
      WHERE c.space_id = ANY(${all}::uuid[])`;
    await sql`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, deadline)
      SELECT ${shortId()}, c.space_id, c.id, 'Hand-in ' || d, 1000 + d, '2026-03-02T16:00:00Z'::timestamptz + d * interval '1 day'
      FROM spaces.columns c CROSS JOIN generate_series(0, 4) AS d
      WHERE c.space_id = ANY(${all}::uuid[])`;
    // A year before the week, finished and open, timed and with deadlines; a rare short ID clash drops one row.
    await sql`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at, deadline, completed_at)
      SELECT ${shortId()}, c.space_id, c.id, 'Earlier ' || n, 2000 + n,
        CASE WHEN n % 2 = 0 THEN '2025-03-01T09:00:00Z'::timestamptz + n * interval '1 day' END,
        CASE WHEN n % 2 = 0 THEN '2025-03-01T10:00:00Z'::timestamptz + n * interval '1 day' END,
        CASE WHEN n % 2 = 1 THEN '2025-03-01T16:00:00Z'::timestamptz + n * interval '1 day' END,
        CASE WHEN n % 3 = 0 THEN '2025-03-01T00:00:00Z'::timestamptz + n * interval '1 day' END
      FROM spaces.columns c CROSS JOIN generate_series(1, 300) AS n
      WHERE c.space_id = ANY(${all}::uuid[])
      ON CONFLICT DO NOTHING`;
    // The overlap edges, in the first Space: a trip that began the Friday before, a multi-day all-day fair with the
    // old 23:59:59.999 end, and a stand-up since January on Monday, Wednesday and Friday. Wednesday's stand-up moved
    // to Thursday; Friday's was replaced and that replacement is done, so its slot stays empty.
    const first = spaceIds[0]!;
    await sql`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at, all_day)
      SELECT ${shortId()}, c.space_id, c.id, v.title, 5000, v.starts_at::timestamptz, v.ends_at::timestamptz, v.all_day
      FROM spaces.columns c, (VALUES
        ('Trip to the partner', '2026-02-27T07:00:00Z', '2026-03-03T18:00:00Z', false),
        ('Trade fair', '2026-03-04T23:00:00Z', '2026-03-07T22:59:59.999Z', true)
      ) AS v(title, starts_at, ends_at, all_day)
      WHERE c.space_id = ${first}::uuid`;
    const [series] = await sql<{ id: string }[]>`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at, recurrence_rrule, recurrence_dtstart)
      SELECT ${shortId()}, c.space_id, c.id, 'Stand-up', 5001, '2026-01-05T07:30:00Z', '2026-01-05T07:45:00Z',
        'FREQ=WEEKLY;BYDAY=MO,WE,FR', '2026-01-05T07:30:00Z'
      FROM spaces.columns c WHERE c.space_id = ${first}::uuid RETURNING id`;
    await sql`
      INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at, recurring_event_id, recurrence_id, completed_at)
      SELECT ${shortId()}, c.space_id, c.id, v.title, 5002, v.starts_at::timestamptz, v.ends_at::timestamptz, ${series!.id}::uuid,
        v.original::timestamptz, v.done::timestamptz
      FROM spaces.columns c, (VALUES
        ('Stand-up, moved', '2026-03-05T09:00:00Z', '2026-03-05T09:15:00Z', '2026-03-04T07:30:00Z', NULL),
        ('Stand-up, replaced', '2026-03-06T07:30:00Z', '2026-03-06T07:45:00Z', '2026-03-06T07:30:00Z', '2026-03-06T08:00:00Z')
      ) AS v(title, starts_at, ends_at, original, done)
      WHERE c.space_id = ${first}::uuid`;
    // Statistics as autovacuum keeps them on a running installation, so the planner sees this many rows.
    await sql`ANALYZE spaces.items, spaces.spaces, spaces.space_access, auth.access`;
    const account = await accounts.users.get({ id: reader });
    if (!account) throw new Error("Missing reader");
    context = withAuthority({
      actor: { kind: "user", user: account },
      accessSubject: { type: "user", userId: reader },
      user: account,
      locale: "en",
      requestId: "calendar-week-test",
      origin: "app",
      signal: new AbortController().signal,
    });
  });

  afterAll(async () => {
    for (const id of spaceIds) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    for (const id of accessIds) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    if (reader) await sql`DELETE FROM auth.users WHERE id = ${reader}::uuid`;
    if (oldOrigin === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    else process.env.CLOUD_CORE_INTERNAL_ORIGIN = oldOrigin;
  });

  test("the server render's read returns every entry of every day of a full week across 100 Spaces", async () => {
    await read(); // warm: the settings and plan caches, as on a running server
    const meter = await meterSql();
    let result: Awaited<ReturnType<typeof read>> | undefined;
    let statements: string[] = [];
    const started = performance.now();
    try {
      statements = await meter.during(async () => {
        result = await read();
      });
    } finally {
      await meter.close();
    }
    if (!result) throw new Error("No read");
    const week = result;
    console.info(
      `calendar week: ${week.items.length} items, ${week.pages} pages, ${statements.length} statements, ${Math.round(performance.now() - started)} ms, ${Buffer.byteLength(JSON.stringify(week.items))} bytes`,
    );
    expect(week.sources).toEqual([{ appId: "spaces", state: "ok", error: null }]);
    const day = (item: (typeof week.items)[number]) =>
      item.type === "deadline" ? (item.due.kind === "date" ? item.due.date : item.due.at.slice(0, 10)) : item.time.start.slice(0, 10);
    const perDay: Record<string, number> = {};
    for (const item of week.items) perDay[day(item)] = (perDay[day(item)] ?? 0) + 1;
    // 100 Spaces × (5 meetings a day + a hand-in each weekday); the trip counts on its first day, the fair on Thursday.
    expect(perDay).toEqual({
      "2026-02-27": 1,
      "2026-03-02": 600 + 1,
      "2026-03-03": 600,
      "2026-03-04": 600,
      "2026-03-05": 600 + 2,
      "2026-03-06": 600,
      "2026-03-07": 500,
      "2026-03-08": 500,
    });
    const titled = (title: string) => week.items.filter((item) => item.title === title);
    expect(titled("Trip to the partner")).toMatchObject([
      { type: "event", time: { kind: "instant", start: "2026-02-27T07:00:00.000Z", end: "2026-03-03T18:00:00.000Z" } },
    ]);
    expect(titled("Trade fair")).toMatchObject([{ type: "event", time: { kind: "date", start: "2026-03-05", end: "2026-03-08" } }]);
    const standUps = week.items.filter((item) => item.type === "event" && item.occurrence?.rule === "FREQ=WEEKLY;BYDAY=MO,WE,FR");
    expect(standUps.map((item) => item.type === "event" && [item.title, item.occurrence?.originalStart, item.time.start])).toEqual([
      ["Stand-up", "2026-03-02T07:30:00.000Z", "2026-03-02T07:30:00.000Z"],
      ["Stand-up, moved", "2026-03-04T07:30:00.000Z", "2026-03-05T09:00:00.000Z"],
    ]);
    // One statement per page and nothing else: no lookup per row, Space or page.
    expect(statements).toHaveLength(week.pages);
    expect(statements.every((statement) => statement.startsWith("WITH accessible_spaces AS ( SELECT DISTINCT s.id, s.short_id"))).toBe(
      true,
    );
    expect(week.pages).toBe(Math.ceil(week.items.length / 100));
  });
});
