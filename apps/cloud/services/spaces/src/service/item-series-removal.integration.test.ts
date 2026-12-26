import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import type { DateContext } from "@k2b/stdlib";
import { testAuthority } from "@/permissions.test-fixture";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import spacesApi from "../api";
import { newShortId } from "../lib/short-id";
import * as comments from "./comments";
import { generate } from "./ical";
import * as items from "./items";

const suite = databaseSuite();
setDefaultTimeout(30_000);

const created = { spaces: [] as string[], users: [] as string[] };

beforeEach(() => setSystemTime(new Date("2027-03-01T08:00:00Z")));
afterEach(async () => {
  setSystemTime();
  for (const id of created.spaces.splice(0)) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
  for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
});

const person = async (spaceId: string, permission: "read" | "write") => {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile) VALUES (${`series-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id
  `;
  created.users.push(user!.id);
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${user!.id}::uuid, ${permission}) RETURNING id
  `;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
  return { id: user!.id, authority: testAuthority({ type: "user", userId: user!.id }) };
};

const board = async () => {
  const [space] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Series removal') RETURNING id, short_id
  `;
  created.spaces.push(space!.id);
  const [column] = await sql<{ id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id
  `;
  return { ...space!, columnId: column!.id, user: await person(space!.id, "write") };
};
type Board = Awaited<ReturnType<typeof board>>;

/** A weekly series from 2027-03-02 09:00 UTC; `week(1)` is its first date. */
const week = (number: number, hour = 9) => new Date(Date.UTC(2027, 2, 2 + (number - 1) * 7, hour)).toISOString();

const series = async (
  space: Board,
  options: { rrule?: string; startsAt?: string; endsAt?: string; dtstart?: string; allDay?: boolean; dateConfig?: DateContext } = {},
) => {
  const startsAt = options.startsAt ?? week(1);
  const result = await items.create({
    spaceId: space.id,
    createdBy: space.user.id,
    dateConfig: options.dateConfig,
    data: {
      columnId: space.columnId,
      title: "Standup",
      startsAt,
      endsAt: options.endsAt ?? new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
      allDay: options.allDay,
      recurrence: { rrule: options.rrule ?? "FREQ=WEEKLY;COUNT=5", dtstart: options.dtstart ?? startsAt, exdate: [] },
    },
  });
  if (!result.ok) throw new Error(result.error);
  return result.data.id;
};

/** An event of the series changed on its own: it has a row with its original time. */
const change = async (space: Board, seriesId: string, recurrenceId: string, startsAt: string, dateConfig?: DateContext) => {
  const result = await items.create({
    spaceId: space.id,
    createdBy: space.user.id,
    dateConfig,
    data: {
      columnId: space.columnId,
      title: "Changed",
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
      recurringEventId: seriesId,
      recurrenceId,
    },
  });
  if (!result.ok) throw new Error(result.error);
  return result.data.id;
};

/** What the calendar shows of the Space, as "title start". */
const calendar = async (space: Board, dateConfig?: DateContext) =>
  (
    await items.listCalendar({
      subject: { type: "user", userId: space.user.id },
      spaceId: space.id,
      from: "2027-01-01T00:00:00.000Z",
      to: "2027-12-01T00:00:00.000Z",
      dateConfig,
    })
  ).map((event) => `${event.title} ${event.startsAt}`);

const rows = async (space: Board) =>
  (await sql<{ title: string }[]>`SELECT title FROM spaces.items WHERE space_id = ${space.id}::uuid ORDER BY title`).map(
    (row) => row.title,
  );
const exclusions = async (seriesId: string) => (await items.get({ id: seriesId }))?.recurrence?.exdate;

const remove = (space: Board, seriesId: string, recurrenceId: string, scope: "this" | "following", dateConfig?: DateContext) =>
  items.removeRecurrence({
    id: seriesId,
    data: { recurrenceId, scope },
    expectedSpaceId: space.id,
    access: space.user.authority,
    dateConfig,
  });
const deleteItem = (space: Board, id: string, dateConfig?: DateContext) =>
  items.remove({ id, expectedSpaceId: space.id, access: space.user.authority, dateConfig });
const done = (removed = true, seriesDeleted = false) => ({ ok: true as const, data: { removed, seriesDeleted } });

/** Five weeks with week 2 and week 4 changed on their own, and a comment on weeks 2, 3 and 4. */
const prepared = async () => {
  const space = await board();
  const id = await series(space);
  const before = await change(space, id, week(2), week(2, 11));
  const after = await change(space, id, week(4), week(4, 11));
  for (const number of [2, 3, 4]) {
    const comment = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: id,
      recurrenceId: week(number),
      author: { kind: "user", id: space.user.id },
      content: `Week ${number}`,
    });
    if (!comment.ok) throw new Error(comment.error);
  }
  return { space, id, before, after };
};
const commented = async (seriesId: string) =>
  (await sql<{ content: string }[]>`SELECT content FROM spaces.comments WHERE item_id = ${seriesId}::uuid ORDER BY content`).map(
    (row) => row.content,
  );

suite("Spaces series removal", () => {
  test("only this one: the date leaves the series and the other events stay", async () => {
    const { space, id } = await prepared();

    expect(await remove(space, id, week(3), "this")).toEqual(done());

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`, `Standup ${week(5)}`]);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Standup"]);
    expect(await exclusions(id)).toEqual([week(3)]);
    expect(await commented(id)).toEqual(["Week 2", "Week 4"]);
  });

  test("only this one, changed on its own: its row goes and it does not return at its old time", async () => {
    const { space, id } = await prepared();

    expect(await remove(space, id, week(4), "this")).toEqual(done());

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Changed ${week(2, 11)}`, `Standup ${week(3)}`, `Standup ${week(5)}`]);
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
    expect(await exclusions(id)).toEqual([week(4)]);
    expect(await commented(id)).toEqual(["Week 2", "Week 3"]);
  });

  test("deleting a changed event, as every client does, removes only that date", async () => {
    const { space, id, before } = await prepared();

    expect((await deleteItem(space, before)).ok).toBe(true);

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Standup ${week(3)}`, `Changed ${week(4, 11)}`, `Standup ${week(5)}`]);
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
    expect(await exclusions(id)).toEqual([week(2)]);
    expect(await commented(id)).toEqual(["Week 3", "Week 4"]);
    const [log] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM spaces.activity_events WHERE space_id = ${space.id}::uuid AND action = 'event.deleted'
    `;
    expect(log?.count).toBe(1);
  });

  test("this and following: the series ends before the event and later changed events go", async () => {
    const { space, id } = await prepared();
    // Moved before the chosen event, but its place in the series is after it.
    await change(space, id, week(5), week(1, 15));

    expect(await remove(space, id, week(3), "following")).toEqual(done());

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Changed ${week(2, 11)}`]);
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
    expect(await commented(id)).toEqual(["Week 2"]);
  });

  test("this and following keeps an earlier event that was moved behind the cut, and ends an open series", async () => {
    const space = await board();
    const id = await series(space, { rrule: "FREQ=WEEKLY" });
    await change(space, id, week(1), week(6));
    await remove(space, id, week(2), "this");

    expect(await remove(space, id, week(3), "following")).toEqual(done());

    expect(await calendar(space)).toEqual([`Changed ${week(6)}`]);
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
    expect(await exclusions(id)).toEqual([week(2)]);
  });

  test("the whole series stays the ordinary delete", async () => {
    const { space, id } = await prepared();

    expect((await deleteItem(space, id)).ok).toBe(true);

    expect(await rows(space)).toEqual([]);
    expect(await calendar(space)).toEqual([]);
    expect(await commented(id)).toEqual([]);
  });

  test("a series with no event left is deleted", async () => {
    const space = await board();
    const fromFirst = await series(space, { rrule: "FREQ=WEEKLY" });
    await change(space, fromFirst, week(2), week(2, 11));
    expect(await remove(space, fromFirst, week(1), "following")).toEqual(done(true, true));
    expect(await rows(space)).toEqual([]);

    const oneByOne = await series(space, { rrule: "FREQ=WEEKLY;COUNT=2" });
    const own = await change(space, oneByOne, week(2), week(2, 11));
    expect(await remove(space, oneByOne, week(1), "this")).toEqual(done());
    expect((await deleteItem(space, own)).ok).toBe(true);
    expect(await rows(space)).toEqual([]);

    const restOfRest = await series(space, { rrule: `FREQ=WEEKLY;UNTIL=20270316T090000Z` });
    expect(await remove(space, restOfRest, week(1), "this")).toEqual(done());
    expect(await remove(space, restOfRest, week(2), "following")).toEqual(done(true, true));
    expect(await rows(space)).toEqual([]);
  });

  test("the same request again changes nothing; a date that is not in the series is refused", async () => {
    const { space, id } = await prepared();
    expect(await remove(space, id, week(2), "this")).toEqual(done());
    expect(await remove(space, id, week(4), "following")).toEqual(done());
    const left = await calendar(space);
    const [stamp] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM spaces.items WHERE id = ${id}::uuid`;

    expect(await remove(space, id, week(2), "this")).toEqual(done(false));
    expect(await remove(space, id, week(4), "following")).toEqual(done(false));
    expect(await remove(space, id, week(5), "this")).toEqual(done(false));
    for (const scope of ["this", "following"] as const) {
      expect(await remove(space, id, week(1, 10), scope)).toMatchObject({ ok: false, status: 404 });
      expect(await remove(space, id, "2027-01-05T09:00:00.000Z", scope)).toMatchObject({ ok: false, status: 404 });
    }

    expect(await calendar(space)).toEqual(left);
    expect((await sql<{ updated_at: Date }[]>`SELECT updated_at FROM spaces.items WHERE id = ${id}::uuid`)[0]).toEqual(stamp!);
  });

  test("two removals at the same moment both count", async () => {
    const { space, id, before, after } = await prepared();

    const results = await Promise.all([remove(space, id, week(3), "this"), deleteItem(space, before), deleteItem(space, after)]);

    expect(results.map((result) => result.ok)).toEqual([true, true, true]);
    expect((await exclusions(id))?.toSorted()).toEqual([week(2), week(3), week(4)]);
    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Standup ${week(5)}`]);
  });

  test("a date of the series as it was before it moved excludes nothing", async () => {
    const space = await board();
    const id = await series(space);
    const moved = await items.update({ id, data: { startsAt: week(1, 10), endsAt: week(1, 11) } });
    expect(moved.ok).toBe(true);

    expect(await remove(space, id, week(3), "this")).toMatchObject({ ok: false, status: 404 });
    expect(await remove(space, id, week(3), "following")).toMatchObject({ ok: false, status: 404 });

    expect(await exclusions(id)).toEqual([]);
    expect(await calendar(space)).toHaveLength(5);
  });

  test("keeps the wall time across summer time, in the zone of the request", async () => {
    const space = await board();
    const dateConfig: DateContext = { timeZone: "Europe/Berlin" };
    // 09:00 in Berlin is 08:00 UTC before 28 March and 07:00 UTC after it.
    const id = await series(space, { startsAt: "2027-03-16T08:00:00.000Z", rrule: "FREQ=WEEKLY;COUNT=5", dateConfig });
    await change(space, id, "2027-04-06T07:00:00.000Z", "2027-04-06T12:00:00.000Z", dateConfig);

    expect(await remove(space, id, "2027-03-30T08:00:00.000Z", "this", dateConfig)).toMatchObject({ ok: false, status: 404 });
    expect(await remove(space, id, "2027-03-30T07:00:00.000Z", "this", dateConfig)).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual([
      "Standup 2027-03-16T08:00:00.000Z",
      "Standup 2027-03-23T08:00:00.000Z",
      "Changed 2027-04-06T12:00:00.000Z",
      "Standup 2027-04-13T07:00:00.000Z",
    ]);
    expect(await remove(space, id, "2027-04-06T07:00:00.000Z", "following", dateConfig)).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual(["Standup 2027-03-16T08:00:00.000Z", "Standup 2027-03-23T08:00:00.000Z"]);
  });

  test("handles all-day series and series whose anchor differs from their first event", async () => {
    const space = await board();
    const dateConfig: DateContext = { timeZone: "America/New_York" };
    const allDay = await series(space, {
      startsAt: "2027-03-12T05:00:00.000Z",
      endsAt: "2027-03-13T05:00:00.000Z",
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=4",
      dateConfig,
    });
    // Midnight in New York, across the change on 14 March.
    expect(await remove(space, allDay, "2027-03-14T05:00:00.000Z", "this", dateConfig)).toEqual(done());
    expect(await remove(space, allDay, "2027-03-15T04:00:00.000Z", "following", dateConfig)).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual(["Standup 2027-03-12T05:00:00.000Z", "Standup 2027-03-13T05:00:00.000Z"]);
    expect((await deleteItem(space, allDay)).ok).toBe(true);

    const anchored = await series(space, { startsAt: week(3), dtstart: week(1), rrule: "FREQ=WEEKLY;COUNT=4" });
    expect(await remove(space, anchored, week(2), "this")).toEqual(done());
    expect(await remove(space, anchored, week(4), "following")).toEqual(done());
    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Standup ${week(3)}`]);
  });

  test("an event that leaves its series by an update does not return there", async () => {
    const { space, id, before } = await prepared();

    const detached = await items.update({ id: before, data: { recurringEventId: null, recurrenceId: null } });

    expect(detached.ok).toBe(true);
    expect(await exclusions(id)).toEqual([week(2)]);
    expect((await calendar(space)).filter((event) => event.includes("2027-03-09"))).toEqual([`Changed ${week(2, 11)}`]);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Standup"]);
  });

  test("a full list of excluded dates refuses another one and changes nothing", async () => {
    const space = await board();
    const id = await series(space, { rrule: "FREQ=WEEKLY" });
    const own = await change(space, id, week(2), week(2, 11));
    const full = Array.from({ length: 1000 }, (_, index) => new Date(Date.UTC(2020, 0, 1 + index)).toISOString());
    await sql`UPDATE spaces.items SET recurrence_exdate = ${`{${full.join(",")}}`}::timestamptz[] WHERE id = ${id}::uuid`;

    expect(await remove(space, id, week(3), "this")).toMatchObject({ ok: false, status: 400 });
    expect(await deleteItem(space, own)).toMatchObject({ ok: false, status: 400 });
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
    expect(await exclusions(id)).toHaveLength(1000);
    expect(await remove(space, id, week(3), "following")).toEqual(done());
  });

  test("an excluded date takes no changed event again", async () => {
    const space = await board();
    const id = await series(space);
    await remove(space, id, week(2), "this");

    await expect(change(space, id, week(2), week(2, 11))).rejects.toThrow("Recurring occurrence not found");
  });

  test("the iCal feed names the excluded dates and no removed event", async () => {
    const { space, id } = await prepared();
    await remove(space, id, week(4), "this");

    const feed = await generate({ spaceId: space.id, baseUrl: "https://cloud.example.test", dateConfig: { timeZone: "UTC" } });

    expect(feed).toContain("EXDATE:20270323T090000Z");
    expect(feed).not.toContain("20270323T110000");
    expect(feed.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  test("a reader cannot remove events, and nothing changes", async () => {
    const { space, id, before } = await prepared();
    const reader = await person(space.id, "read");
    const access = { expectedSpaceId: space.id, access: reader.authority };

    expect(await items.removeRecurrence({ id, data: { recurrenceId: week(3), scope: "this" }, ...access })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await items.remove({ id: before, ...access })).toMatchObject({ ok: false, status: 403 });
    expect(await rows(space)).toEqual(["Changed", "Changed", "Standup"]);
    expect(await exclusions(id)).toEqual([]);
  });

  test("the route takes the public ids of the series and answers what was deleted", async () => {
    const { space, id } = await prepared();
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE id = ${id}::uuid`;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`Series ${newShortId()}`}, 'agent') RETURNING id
    `;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id
    `;
    try {
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space.id}::uuid, ${access!.id}::uuid)`;
      const token = await serviceAccountCredentials.createApiToken({
        serviceAccountId: account!.id,
        name: "series",
        scopes: ["read", "write"],
      });
      if (!token.ok) throw new Error(token.error.message);
      const post = (body: unknown) =>
        spacesApi.request(`/${space.short_id}/items/${row!.short_id}/recurrence/remove`, {
          method: "POST",
          headers: { authorization: `Bearer ${token.data.token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const response = await post({ recurrenceId: week(3), scope: "following" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ removed: true, seriesDeleted: false });
      expect((await post({ recurrenceId: week(1, 10), scope: "this" })).status).toBe(404);
      expect((await post({ recurrenceId: week(1), scope: "all" })).status).toBe(400);
      expect(await rows(space)).toEqual(["Changed", "Standup"]);
    } finally {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${account!.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE service_account_id = ${account!.id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account!.id}::uuid`;
    }
  });
});
