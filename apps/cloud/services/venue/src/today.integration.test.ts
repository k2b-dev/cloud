import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { timingUser } from "../../../../../scripts/fixtures/widget-timing";
import { venueCapabilities } from "./capabilities";
import { newShortId } from "./lib/short-id";
import { withAuthority } from "./permissions.test-fixture";

// Wednesday 25 Nov 2026, 11:00 in Berlin
const NOW = new Date("2026-11-25T10:00:00.000Z");
const suite = databaseSuite();

suite("the venue tile", () => {
  const venueIds: string[] = [];
  let person: User;
  let stranger: User;
  const short = newShortId();

  beforeAll(async () => {
    person = await timingUser();
    stranger = await timingUser();
    const other = newShortId();
    const venues = await sql<{ id: string }[]>`
      INSERT INTO venue.venues (short_id, slug, name, open_mode, public_enabled)
      VALUES (${short}, ${`today-${crypto.randomUUID()}`}, 'Atelier', 'regular', true),
             (${other}, ${`today-${crypto.randomUUID()}`}, 'Zentrale', 'regular', true)
      RETURNING id`;
    venueIds.push(...venues.map(({ id }) => id));
    for (const { id } of venues) {
      const [grant] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${person.id}::uuid, 'read') RETURNING id`;
      await sql`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${id}::uuid, ${grant!.id}::uuid)`;
    }
    const venueId = venues[0]!.id;
    await sql`INSERT INTO venue.opening_rules (short_id, venue_id, weekday, start_time, end_time)
      VALUES (${newShortId()}, ${venueId}::uuid, 3, '09:00', '17:00')`;
    const [template] = await sql<{ id: string }[]>`
      INSERT INTO venue.shift_templates (short_id, venue_id, weekday, title, start_time, end_time, min_people)
      VALUES (${newShortId()}, ${venueId}::uuid, 3, 'Aufsicht', '10:00', '14:00', 2) RETURNING id`;
    for (const [userId, startsAt, endsAt] of [
      [person.id, "2026-11-25T09:00:00Z", "2026-11-25T13:00:00Z"],
      [person.id, "2026-12-02T09:00:00Z", "2026-12-02T13:00:00Z"],
    ] as const)
      await sql`INSERT INTO venue.shift_assignments (short_id, venue_id, template_id, user_id, starts_at, ends_at)
        VALUES (${newShortId()}, ${venueId}::uuid, ${template!.id}::uuid, ${userId}::uuid, ${startsAt}, ${endsAt})`;
  }, 30_000);
  beforeEach(() => setSystemTime(NOW));
  afterEach(() => setSystemTime());
  afterAll(async () => {
    // the venues take their rules, shifts, sign-ups and grants' links with them
    for (const id of venueIds) await sql`DELETE FROM venue.venues WHERE id = ${id}::uuid`;
    if (!person) return;
    await sql`DELETE FROM auth.access WHERE user_id = ${person.id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id IN (${person.id}::uuid, ${stranger.id}::uuid)`;
  });

  const read = async (size?: DashboardWidgetSize, reader = person) => {
    const context: CapabilityExecutionContext = withAuthority({
      actor: { kind: "user", user: reader },
      accessSubject: { type: "user", userId: reader.id },
      user: reader,
      locale: "de",
      requestId: "venue-today",
      origin: "http",
      signal: new AbortController().signal,
      ...(size ? { widget: { size } } : {}),
    });
    const result = await venueCapabilities.queries.today.run({}, context);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };

  test("it is the first venue the person can read: its hours, today's shifts, free spots and their own next shift", async () => {
    const { data, links, widget, view } = await read("large");
    expect(data).toEqual({
      venueId: short,
      name: "Atelier",
      open: true,
      hours: "09:00–17:00",
      shifts: [{ title: "Aufsicht", startsAt: "2026-11-25T09:00:00.000Z", endsAt: "2026-11-25T13:00:00.000Z", assigned: 1, needed: 2 }],
      // one person short this Wednesday and the next
      freeSpots: 2,
      nextShift: { startsAt: "2026-11-25T09:00:00.000Z", endsAt: "2026-11-25T13:00:00.000Z" },
    });
    expect(links).toEqual([{ rel: "open", href: `/app/venue/${short}` }]);
    expect(widget?.title).toBe("Atelier");
    expect(view?.blocks.map(({ kind }) => kind)).toEqual(["List", "List"]);
    expect((await read()).data).toEqual(data);
  });

  test("a person without a venue gets an empty tile, never one they may not read", async () => {
    expect(await read("medium", stranger)).toEqual({ data: null });
  });

  test("each size reads only what it shows, the same for every call", async () => {
    const meter = await meterSql();
    try {
      await read("large");
      const counts: Record<string, number> = {};
      for (const size of ["small", "medium", "large"] as const) counts[size] = (await meter.during(() => read(size))).length;
      // the venue, its short ID and the five reads of its status; medium adds shifts and sign-ups, large the person's own
      expect(counts).toEqual({ small: 6, medium: 8, large: 9 });
    } finally {
      await meter.close();
    }
  });

  test("with more than 100 configured shifts it names that instead of summing some of them (#5297)", async () => {
    for (let index = 1; index <= 101; index++)
      await sql`INSERT INTO venue.shift_templates (short_id, venue_id, weekday, title, start_time, end_time, min_people)
        VALUES (${testShortId()}, ${venueIds[0]!}::uuid, ${index % 7}, ${`Schicht ${index}`}, '08:00', '09:00', 1)`;
    const { data, view } = await read("medium");
    expect(data).toMatchObject({ venueId: short, shifts: [], freeSpots: null });
    expect(view?.blocks).toEqual([
      { kind: "Status", items: [{ tone: "ok", text: "Jetzt geöffnet" }] },
      { kind: "Text", text: "Zu viele Schichten eingerichtet, um sie hier zu zählen." },
    ]);
  });
});
