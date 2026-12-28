import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("spaces_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../../scripts/fixtures/access-plans");
const { listReachableSpaceIds } = await import("./reach");
const { checkOverlap, countCalendarOverdue, listCalendar, listCalendarSourcePage, readCalendarSourcePage, searchAcross } = await import(
  "./items"
);
const { list, listPage } = await import("./spaces");
setDefaultTimeout(120_000);
afterAll(() => database?.drop());

const range = { from: "2026-11-20T00:00:00.000Z", to: "2026-12-10T00:00:00.000Z" };
const dateConfig = { locale: "en", timeZone: "UTC" };

databaseSuite()("What the lists of Spaces read", () => {
  test("only the entries that lead to the reader, however many other people have", async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', 'user') RETURNING id`;
    const spaces = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) SELECT lpad(to_hex(n), 6, '0'), 'Space ' || n FROM generate_series(1, 1000) n RETURNING id, short_id`;
    await sql`INSERT INTO spaces.columns (short_id, space_id, name) SELECT short_id, id, 'Open' FROM spaces.spaces`;
    // Ten events and ten overdue tasks in every Space.
    await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at, deadline)
      SELECT lpad(to_hex(row_number() OVER ()), 6, '0'), board.space_id, board.id, CASE WHEN event THEN 'Event' ELSE 'Task' END,
        CASE WHEN event THEN day END, CASE WHEN event THEN day + interval '1 hour' END, CASE WHEN NOT event THEN day - interval '1 year' END
      FROM spaces.columns board CROSS JOIN unnest(ARRAY[true, false]) event
      CROSS JOIN generate_series('2026-11-25T09:00:00Z'::timestamptz, '2026-12-04T09:00:00Z', '1 day') day`;
    await sql`ANALYZE spaces.spaces, spaces.columns, spaces.items`;
    const own = spaces[7]!;
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person!.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${own.id}::uuid, ${entry!.id}::uuid)`;

    const subject = { type: "user" as const, userId: person!.id };
    const search = () => searchAcross({ subject, query: "Task", kinds: "task", limit: 50 });
    const others = await otherPeoplesEntries();
    try {
      await others.share({ table: "spaces.space_access", column: "space_id", ids: spaces.map((space) => space.id) });
      for (const [name, read] of Object.entries({
        list: () => list({ subject }),
        listPage: () => listPage({ subject }),
        listReachableSpaceIds: () => listReachableSpaceIds(subject),
        searchAcross: search,
        listCalendar: () => listCalendar({ subject, ...range, dateConfig }),
        readCalendarSourcePage: () => readCalendarSourcePage({ subject, dateConfig, spaceIds: [own.short_id], ...range, limit: 50 }),
        countCalendarOverdue: () => countCalendarOverdue({ subject, dateConfig }),
        listCalendarSourcePage: () => listCalendarSourcePage({ subject, ...range, dateConfig }),
        checkOverlap: () => checkOverlap({ subject, from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" }),
      }))
        expect({ name, whole: await others.wholeReads(read) }).toEqual({ name, whole: [] });

      expect((await list({ subject })).map((space) => space.id)).toEqual([own.id]);
      const found = await search();
      expect(found).toHaveLength(10);
      expect(new Set(found.map((result) => result.space.id))).toEqual(new Set([own.id]));
      expect(await countCalendarOverdue({ subject, dateConfig })).toMatchObject({ total: 10 });
    } finally {
      await others.close();
    }
  });
});
