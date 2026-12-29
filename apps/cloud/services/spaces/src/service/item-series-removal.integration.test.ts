import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { coreSettings, serviceAccountCredentials } from "@k2b/cloud/services";
import * as settings from "@k2b/cloud/services/settings";
import { type DateContext, dates } from "@k2b/stdlib";
import ICAL from "ical.js";
import type { UpdateItem } from "@/contracts";
import { testAuthority, testRequest } from "@/permissions.test-fixture";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { bindTransactionPoolGuard, expectNoSecondPoolConnection } from "../../../../../../scripts/fixtures/transaction-pool-guard";
import "../../../../../../scripts/fixtures/authorization-preload";
import spacesApi from "../api";
import { spacesCapabilities } from "../capabilities";
import { type RepeatDraft, repeatDraft, savedRepeat } from "../frontend/[id]/_components/shared/item-form/repeat";
import { newShortId } from "../lib/short-id";
import { readEvents } from "./calendar-file.test-fixture";
import { createEventInvitationDraft, importCalendarInvitation, prepareEventInvitationAttachment } from "./calendar-invitations";
import * as comments from "./comments";
import { generate } from "./ical";
import * as links from "./item-links";
import * as items from "./items";
import * as mail from "./mail-integration";
import { spacesApiErrorMessage } from "./messages";
import { expandRecurringEvents } from "./recurrence";
import * as tags from "./tags";

const suite = databaseSuite();
setDefaultTimeout(30_000);

const created = { spaces: [] as string[], users: [] as string[], accounts: [] as string[] };

/** The zone of the installation, without writing the setting other test files read. */
let installationZone = "UTC";
const readSetting = settings.get;
const settingsSpy = spyOn(settings, "get").mockImplementation(async <T>(key: string) => {
  if (key === "app.timezone") {
    // Reads the real setting on a cold cache, so that the pool guard sees a read inside a transaction.
    await settings.invalidateSettingsCache([key]);
    await readSetting(key);
    return installationZone as T;
  }
  // One request a second per caller, so that a request that shares its caller fails on every machine, not only a fast one.
  if (key === "security.rate_limit_per_second") return 1 as T;
  return readSetting<T>(key);
});
// The feed reads the same zone through `coreSettings`.
const readCoreSetting = coreSettings.get;
const coreSettingsSpy = spyOn(coreSettings, "get").mockImplementation(
  async <T>(key: string, source?: Parameters<typeof coreSettings.get>[1]): Promise<T> =>
    key === "app.timezone" ? (installationZone as T) : readCoreSetting<T>(key, source),
);
afterAll(() => {
  settingsSpy.mockRestore();
  coreSettingsSpy.mockRestore();
});

beforeEach(() => {
  installationZone = "UTC";
  setSystemTime(new Date("2027-03-01T08:00:00Z"));
});
afterEach(async () => {
  setSystemTime();
  for (const id of created.spaces.splice(0)) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
  for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  for (const id of created.accounts.splice(0)) {
    await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  }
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
const calendar = async (space: Board, dateConfig?: DateContext, to = "2027-12-01T00:00:00.000Z") =>
  (
    await items.listCalendar({
      subject: { type: "user", userId: space.user.id },
      spaceId: space.id,
      from: "2027-01-01T00:00:00.000Z",
      to,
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
    dateConfig,
    id: seriesId,
    data: { recurrenceId, scope },
    expectedSpaceId: space.id,
    access: space.user.authority,
  });
const deleteItem = (space: Board, id: string) => items.remove({ id, expectedSpaceId: space.id, access: space.user.authority });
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

const shortId = async (id: string) =>
  (await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE id = ${id}::uuid`)[0]!.short_id;

/** Every request of a test comes from an address of its own: the route limits how often one caller may ask. */
let callers = 0;
const caller = () => {
  callers += 1;
  return { "x-forwarded-for": `198.51.100.${callers}` };
};

/** An API token of an agent that may write in the Space; the Space's deletion and the afterEach leave nothing of it. */
const apiToken = async (space: Board) => {
  const [account] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind) VALUES (${`Series ${newShortId()}`}, 'agent') RETURNING id
  `;
  created.accounts.push(account!.id);
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id
  `;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space.id}::uuid, ${access!.id}::uuid)`;
  const token = await serviceAccountCredentials.createApiToken({
    serviceAccountId: account!.id,
    name: "series",
    scopes: ["read", "write"],
  });
  if (!token.ok) throw new Error(token.error.message);
  return token.data.token;
};

/** A call of the Assistant for the person of the board. */
const capabilityContext = async (space: Board) => {
  const user: User = {
    id: space.user.id,
    uid: "series-user",
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Series",
    sn: "User",
    displayName: "Series User",
    mail: "series@example.test",
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  return {
    actor: { kind: "user" as const, user },
    accessSubject: { type: "user" as const, userId: user.id },
    user,
    authority: space.user.authority,
    locale: "en",
    requestId: "spaces-series-test",
    origin: "assistant" as const,
    target: { type: "spaces.space", id: space.short_id },
    signal: new AbortController().signal,
  };
};

suite("Spaces series removal", () => {
  // Every test fails on a query that would wait for a second connection inside a transaction.
  beforeAll(() => {
    bindTransactionPoolGuard();
  });
  afterEach(expectNoSecondPoolConnection);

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

  test("keeps the wall time across summer time, in the zone of the installation", async () => {
    const space = await board();
    installationZone = "Europe/Berlin";
    const dateConfig: DateContext = { timeZone: installationZone };
    // 09:00 in Berlin is 08:00 UTC before 28 March and 07:00 UTC after it.
    const id = await series(space, { startsAt: "2027-03-16T08:00:00.000Z", rrule: "FREQ=WEEKLY;COUNT=5", dateConfig });
    await change(space, id, "2027-04-06T07:00:00.000Z", "2027-04-06T12:00:00.000Z", dateConfig);

    expect(await remove(space, id, "2027-03-30T08:00:00.000Z", "this")).toMatchObject({ ok: false, status: 404 });
    expect(await remove(space, id, "2027-03-30T07:00:00.000Z", "this")).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual([
      "Standup 2027-03-16T08:00:00.000Z",
      "Standup 2027-03-23T08:00:00.000Z",
      "Changed 2027-04-06T12:00:00.000Z",
      "Standup 2027-04-13T07:00:00.000Z",
    ]);
    expect(await remove(space, id, "2027-04-06T07:00:00.000Z", "following")).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual(["Standup 2027-03-16T08:00:00.000Z", "Standup 2027-03-23T08:00:00.000Z"]);
  });

  test("handles all-day series and series whose anchor differs from their first event", async () => {
    const space = await board();
    installationZone = "America/New_York";
    const dateConfig: DateContext = { timeZone: installationZone };
    const allDay = await series(space, {
      startsAt: "2027-03-12T05:00:00.000Z",
      endsAt: "2027-03-13T05:00:00.000Z",
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=4",
      dateConfig,
    });
    // Midnight in New York, across the change on 14 March.
    expect(await remove(space, allDay, "2027-03-14T05:00:00.000Z", "this")).toEqual(done());
    expect(await remove(space, allDay, "2027-03-15T04:00:00.000Z", "following")).toEqual(done());
    expect(await calendar(space, dateConfig)).toEqual(["Standup 2027-03-12T05:00:00.000Z", "Standup 2027-03-13T05:00:00.000Z"]);
    expect((await deleteItem(space, allDay)).ok).toBe(true);

    installationZone = "UTC";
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

    const refused = await remove(space, id, week(3), "this");
    expect(refused).toMatchObject({ ok: false, status: 400 });
    if (!refused.ok) expect(spacesApiErrorMessage(400, "de", refused.error)).toContain("höchstens 1000 Termine");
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

    const feed = await generate({ spaceId: space.id, baseUrl: "https://cloud.example.test" });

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
    const token = await apiToken(space);
    const post = (body: unknown) =>
      spacesApi.request(`/${space.short_id}/items/${row!.short_id}/recurrence/remove`, {
        method: "POST",
        headers: { ...caller(), authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const response = await post({ recurrenceId: week(3), scope: "following" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ removed: true, seriesDeleted: false });
    expect((await post({ recurrenceId: week(1, 10), scope: "this" })).status).toBe(404);
    expect((await post({ recurrenceId: week(1), scope: "all" })).status).toBe(400);
    expect(await rows(space)).toEqual(["Changed", "Standup"]);
  });

  test("a request from any time zone removes the same events", async () => {
    installationZone = "Europe/Berlin";
    const berlin: DateContext = { timeZone: installationZone };
    const zones = ["Europe/Berlin", "UTC", "Asia/Tokyo", "America/New_York"];
    // 09:00 in Berlin, weekly and five times: once with the change of the clocks on 28 March inside, once after it.
    const starts = [
      { dates: ["03-16T08", "03-23T08", "03-30T07", "04-06T07", "04-13T07"], calendars: [installationZone] },
      { dates: ["04-06T07", "04-13T07", "04-20T07", "04-27T07", "05-04T07"], calendars: zones },
    ];
    for (const zone of zones)
      for (const { dates, calendars } of starts)
        for (const changed of [false, true])
          for (const action of ["this", "following", "delete"] as const) {
            const all = dates.map((date) => `2027-${date}:00:00.000Z`);
            const target = all[3]!;
            const moved = target.replace("T07", "T12");
            const space = await board();
            const id = await series(space, { startsAt: all[0], dateConfig: berlin });
            const own = changed ? await change(space, id, target, moved, berlin) : null;
            const token = await apiToken(space);
            const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE id = ${own ?? id}::uuid`;
            const headers = { ...caller(), authorization: `Bearer ${token}`, cookie: `cloud.timezone=${encodeURIComponent(zone)}` };
            const path = `/${space.short_id}/items/${row!.short_id}`;
            const response =
              action === "delete"
                ? await spacesApi.request(path, { method: "DELETE", headers })
                : await spacesApi.request(`${path.replace(row!.short_id, await shortId(id))}/recurrence/remove`, {
                    method: "POST",
                    headers: { ...headers, "content-type": "application/json" },
                    body: JSON.stringify({ recurrenceId: target, scope: action }),
                  });
            const name = `${zone}, from ${all[0]}, ${changed ? "changed" : "generated"}, ${action}`;
            expect(response.status, name).toBeLessThan(300);
            const without = all.filter((date) => date !== target);
            const left = action === "following" ? all.slice(0, 3) : action === "delete" && !changed ? [] : without;
            for (const timeZone of calendars)
              expect(await calendar(space, { timeZone }), `${name}, seen in ${timeZone}`).toEqual(left.map((date) => `Standup ${date}`));
          }
  }, 120_000);

  test("a changed event made in another zone keeps its original time out, and a second request changes nothing", async () => {
    const tokyo: DateContext = { timeZone: "Asia/Tokyo" };
    const space = await board();
    const id = await series(space, { startsAt: "2027-03-16T08:00:00.000Z", dateConfig: tokyo });
    const own = await change(space, id, "2027-04-06T08:00:00.000Z", "2027-04-06T12:00:00.000Z", tokyo);
    installationZone = "Europe/Berlin";

    expect((await deleteItem(space, own)).ok).toBe(true);
    expect(await exclusions(id)).toEqual(["2027-04-06T08:00:00.000Z"]);

    const later = await change(space, id, "2027-04-13T08:00:00.000Z", "2027-04-13T12:00:00.000Z", tokyo);
    expect((await items.get({ id: later }))?.recurrenceId).toBe("2027-04-13T08:00:00.000Z");
    expect(await remove(space, id, "2027-04-13T08:00:00.000Z", "following")).toEqual(done());
    expect(await remove(space, id, "2027-04-13T08:00:00.000Z", "following")).toEqual(done(false));
  });

  test("removing from an event that outlasts the end of its series does not make the series longer", async () => {
    const space = await board();
    const id = await series(space);
    await change(space, id, week(4), week(4, 11));
    await sql`UPDATE spaces.items SET recurrence_rrule = 'FREQ=WEEKLY;COUNT=2' WHERE id = ${id}::uuid`;

    expect(await remove(space, id, week(4), "following")).toEqual(done());
    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Standup ${week(2)}`]);
    expect(await rows(space)).toEqual(["Standup"]);
  });

  test("the capability removes the same events as the route", async () => {
    installationZone = "Europe/Berlin";
    const berlin: DateContext = { timeZone: installationZone };
    const space = await board();
    const id = await series(space, { startsAt: "2027-03-16T08:00:00.000Z", dateConfig: berlin });
    const own = await change(space, id, "2027-04-06T07:00:00.000Z", "2027-04-06T12:00:00.000Z", berlin);
    expect((await items.update({ id: own, data: { title: "Auditors" }, dateConfig: berlin })).ok).toBe(true);
    const context = await capabilityContext(space);
    const action = spacesCapabilities.actions["item.delete"];

    const changed = await action.run(action.input.parse({ itemId: await shortId(own) }), context);
    const generated = await action.run(
      action.input.parse({ itemId: await shortId(id), occurrence: { recurrenceId: "2027-03-30T07:00:00.000Z", scope: "this" } }),
      context,
    );

    expect([changed.ok, generated.ok]).toEqual([true, true]);
    if (changed.ok) expect(changed.data.summary).toContain("Deleted the event “Auditors” from its series");
    expect(await calendar(space, berlin)).toEqual([
      "Standup 2027-03-16T08:00:00.000Z",
      "Standup 2027-03-23T08:00:00.000Z",
      "Standup 2027-04-13T07:00:00.000Z",
    ]);
  });

  test("whatever way an event leaves its series, its date stays away and an emptied series goes", async () => {
    installationZone = "Europe/Berlin";
    const berlin: DateContext = { timeZone: installationZone };
    const april = ["04-06T07", "04-13T07", "04-20T07"];
    const requests = [
      { name: "from the same zone", zone: "Europe/Berlin", dates: april },
      { name: "from another zone", zone: "Asia/Tokyo", dates: april },
      { name: "across the clock change", zone: "Asia/Tokyo", dates: ["03-23T08", "03-30T07", "04-06T07"] },
    ];
    for (const request of requests)
      for (const position of ["first", "middle", "last remaining"] as const)
        for (const way of ["delete the changed event", "scope this", "scope following", "update it out of the series"] as const) {
          const all = request.dates.map((date) => `2027-${date}:00:00.000Z`);
          const index = position === "first" ? 0 : position === "middle" ? 1 : 2;
          const target = all[index]!;
          const moved = target.replace("T0", "T1");
          const space = await board();
          const id = await series(space, { startsAt: all[0], rrule: "FREQ=WEEKLY;COUNT=3", dateConfig: berlin });
          if (position === "last remaining") for (const date of all.slice(0, 2)) await remove(space, id, date, "this");
          const own = way.startsWith("scope") ? null : await change(space, id, target, moved, berlin);
          const headers = {
            ...caller(),
            authorization: `Bearer ${await apiToken(space)}`,
            cookie: `cloud.timezone=${encodeURIComponent(request.zone)}`,
            "content-type": "application/json",
          };
          const path = async (item: string) => `/${space.short_id}/items/${await shortId(item)}`;
          const response =
            way === "delete the changed event"
              ? await spacesApi.request(await path(own!), { method: "DELETE", headers })
              : way === "update it out of the series"
                ? await spacesApi.request(await path(own!), {
                    method: "PATCH",
                    headers,
                    body: JSON.stringify({ recurringEventId: null, recurrenceId: null }),
                  })
                : await spacesApi.request(`${await path(id)}/recurrence/remove`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ recurrenceId: target, scope: way === "scope this" ? "this" : "following" }),
                  });
          const name = `${way}, ${position}, ${request.name}`;
          expect(response.status, name).toBeLessThan(300);

          const before = position === "last remaining" ? [target] : all;
          const left = way === "scope following" ? before.filter((date) => date < target) : before.filter((date) => date !== target);
          const seen = left.map((date) => `Standup ${date}`);
          if (way === "update it out of the series") seen.push(`Changed ${moved}`);
          expect((await calendar(space, berlin)).sort(), name).toEqual(seen.sort());
          expect((await items.get({ id })) !== null, `${name}: the series`).toBe(left.length > 0);
        }
  }, 120_000);

  test("an update cannot give a changed event another date of its series", async () => {
    const space = await board();
    const id = await series(space);
    const own = await change(space, id, week(2), week(2, 11));

    const refused = await items.update({ id: own, data: { recurrenceId: week(3) } });

    expect(refused).toMatchObject({ ok: false, status: 400 });
    if (!refused.ok) expect(spacesApiErrorMessage(400, "de", refused.error)).toContain("behält sein Datum");
    expect((await items.update({ id: own, data: { recurrenceId: week(2), title: "Kept" } })).ok).toBe(true);
    expect(await calendar(space)).toContain(`Kept ${week(2, 11)}`);
    expect(await calendar(space)).not.toContain(`Standup ${week(2)}`);
  });

  test("the activity names what went away: the event, the later events, or the series", async () => {
    const space = await board();
    const id = await series(space);
    const own = await change(space, id, week(2), week(2, 11));
    await items.update({ id: own, data: { title: "Visit of the auditors" } });
    const deleted = async () =>
      (
        await sql<{ title: string; removed: string | null }[]>`
          SELECT metadata->>'itemTitle' AS title, metadata->>'removed' AS removed FROM spaces.activity_events
          WHERE space_id = ${space.id}::uuid AND action = 'event.deleted' ORDER BY id
        `
      ).map((entry) => [entry.title, entry.removed]);

    await deleteItem(space, own);
    expect(await deleted()).toEqual([["Visit of the auditors", null]]);
    await remove(space, id, week(4), "following");
    expect(await deleted()).toContainEqual(["Standup", "following"]);
    await deleteItem(space, id);
    expect(await deleted()).toContainEqual(["Standup", "series"]);
    expect(await deleted()).toHaveLength(3);
  });

  test("the feed of an ended all-day series has the days the calendar has", async () => {
    for (const zone of ["Europe/Berlin", "Europe/London", "America/New_York", "Asia/Tokyo", "UTC"]) {
      installationZone = zone;
      const dateConfig: DateContext = { timeZone: zone };
      const day = (number: number) => new Date(dates.zonedDateTimeToInstant(`2027-06-${number}T00:00:00`, zone)).toISOString();
      const options = { startsAt: day(10), endsAt: day(11), allDay: true, rrule: "FREQ=DAILY;COUNT=5", dateConfig };

      const removed = await board();
      const id = await series(removed, options);
      await remove(removed, id, day(13), "following");
      const split = await board();
      const source = await series(split, options);
      const tail = await items.splitRecurring({
        id: source,
        data: { recurrenceId: day(13), startsAt: day(13), endsAt: day(14), allDay: true },
        createdBy: split.user.id,
        dateConfig,
      });
      expect(tail.ok, zone).toBe(true);

      for (const [space, count] of [
        [removed, 3],
        [split, 5],
      ] as const) {
        expect(await calendar(space, dateConfig), zone).toHaveLength(count);
        const feed = await generate({ spaceId: space.id, baseUrl: "https://cloud.example.test" });
        const events = new ICAL.Component(ICAL.parse(feed)).getAllSubcomponents("vevent").map((entry) => new ICAL.Event(entry));
        let days = 0;
        for (const event of events) {
          const iterator = event.iterator();
          while (iterator.next()) days += 1;
        }
        expect(days, `${zone}: days in the feed`).toBe(count);
      }
    }
  });

  // A calendar program shows a removed event again when its left-out date has another form or zone than the start.
  test.each(["Europe/Berlin", "UTC"].flatMap((zone) => [false, true].map((allDay) => ({ zone, allDay }))))(
    "the feed leaves out removed events across the clock change in $zone, all day: $allDay",
    async ({ zone, allDay }) => {
      installationZone = zone;
      const dateConfig: DateContext = { timeZone: zone };
      const at = (day: string, time = allDay ? "00:00" : "09:00") =>
        new Date(dates.zonedDateTimeToInstant(`${day}T${time}:00`, zone)).toISOString();
      const space = await board();
      const id = await series(space, {
        startsAt: at("2027-03-15"),
        endsAt: allDay ? at("2027-03-16") : at("2027-03-15", "09:30"),
        allDay,
        rrule: "FREQ=WEEKLY;COUNT=6",
        dateConfig,
      });
      await change(space, id, at("2027-03-22"), at("2027-03-23", "11:00"), dateConfig);
      const own = await change(space, id, at("2027-04-05"), at("2027-04-06", "11:00"), dateConfig);
      const sameAsCalendar = async (expected: string[]) => {
        const feed = await generate({ spaceId: space.id, baseUrl: "https://cloud.example.test" });
        const events = new ICAL.Component(ICAL.parse(feed)).getAllSubcomponents("vevent");
        const start = events.find((event) => event.hasProperty("rrule"))!.getFirstProperty("dtstart")!;
        const form = (property: ICAL.Property) => [property.type, property.getFirstParameter("tzid") ?? null];
        const named = events.flatMap((event) => [...event.getAllProperties("exdate"), ...event.getAllProperties("recurrence-id")]);
        expect(named.length).toBeGreaterThan(0);
        for (const property of named) expect(form(property)).toEqual(form(start));
        const shown = await items.listCalendar({
          subject: { type: "user", userId: space.user.id },
          spaceId: space.id,
          from: "2027-01-01T00:00:00.000Z",
          to: "2027-12-01T00:00:00.000Z",
          dateConfig,
        });
        const inCalendar = shown.map((event) => (event.allDay ? dates.formatDateKey(event.startsAt!, dateConfig) : event.startsAt!)).sort();
        expect(inCalendar).toEqual(expected);
        expect(readEvents(feed, "2027", "2028").map((event) => event.split("/")[0]!)).toEqual(expected);
      };
      const day = (key: string) => (allDay ? key : at(key));

      await remove(space, id, at("2027-03-29"), "this");
      await deleteItem(space, own);
      await sameAsCalendar([day("2027-03-15"), at("2027-03-23", "11:00"), day("2027-04-12"), day("2027-04-19")]);

      await remove(space, id, at("2027-04-19"), "following");
      await sameAsCalendar([day("2027-03-15"), at("2027-03-23", "11:00"), day("2027-04-12")]);

      // 15 days later, so that every date before the clock change lies behind it. The changed event goes along.
      const moved = await items.update({
        id,
        data: { startsAt: at("2027-03-30"), endsAt: allDay ? at("2027-03-31") : at("2027-03-30", "09:30") },
        dateConfig,
        expectedSpaceId: space.id,
        access: space.user.authority,
      });
      expect(moved.ok).toBe(true);
      await sameAsCalendar([day("2027-03-30"), at("2027-04-07", "11:00"), day("2027-04-27")]);
    },
  );

  const movedTo = [
    ["Europe/Berlin", "+02:00"],
    ["America/New_York", "-04:00"],
    ["UTC", "+00:00"],
  ].flatMap(([zone, offset]) => ["09:00", "14:00"].map((time) => ({ zone: zone!, offset: offset!, time })));

  test.each(movedTo)("an ended all-day series moved to $time keeps its events in $zone", async ({ zone, offset, time }) => {
    installationZone = zone;
    const dateConfig = { timeZone: zone };
    const space = await board();
    const at = (day: number, clock: string) => new Date(`2027-06-${day}T${clock}:00${offset}`).toISOString();
    const id = await series(space, {
      startsAt: at(10, "00:00"),
      endsAt: at(11, "00:00"),
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=5",
      dateConfig,
    });
    await remove(space, id, at(13, "00:00"), "following");

    const moved = await items.update({
      id,
      data: { startsAt: at(10, time), endsAt: at(10, "15:00"), allDay: false },
      dateConfig,
      expectedSpaceId: space.id,
      access: space.user.authority,
    });

    expect(moved.ok).toBe(true);
    expect(await calendar(space, dateConfig)).toEqual([10, 11, 12].map((day) => `Standup ${at(day, time)}`));
  });

  test("an ended series that becomes all day keeps its events", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const id = await series(space, { rrule: "FREQ=DAILY;COUNT=5", dateConfig });
    await remove(space, id, "2027-03-05T09:00:00.000Z", "following");

    await items.update({
      id,
      data: { startsAt: "2027-03-01T23:00:00.000Z", endsAt: "2027-03-02T23:00:00.000Z", allDay: true },
      dateConfig,
      expectedSpaceId: space.id,
      access: space.user.authority,
    });

    expect(await calendar(space, dateConfig)).toEqual([1, 2, 3].map((day) => `Standup 2027-03-0${day}T23:00:00.000Z`));
  });

  test("splitting an ended all-day series to a time of day keeps its events", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: number, clock: string) => new Date(`2027-06-${day}T${clock}:00+02:00`).toISOString();
    const id = await series(space, {
      startsAt: at(10, "00:00"),
      endsAt: at(11, "00:00"),
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=9",
      dateConfig,
    });
    await remove(space, id, at(16, "00:00"), "following");

    await items.splitRecurring({
      id,
      data: { recurrenceId: at(13, "00:00"), startsAt: at(13, "09:00"), endsAt: at(13, "10:00"), allDay: false },
      createdBy: space.user.id,
      dateConfig,
    });

    expect(await calendar(space, dateConfig)).toEqual([
      ...[10, 11, 12].map((day) => `Standup ${at(day, "00:00")}`),
      ...[13, 14, 15].map((day) => `Standup ${at(day, "09:00")}`),
    ]);
  });

  /** The installation is in Europe/Berlin throughout; the person who moves a series is somewhere else. */
  const moveSeries = async (space: Board, id: string, startsAt: Date, allDay: boolean, dateConfig: DateContext) => {
    const moved = await items.update({
      id,
      data: {
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + (allDay ? 86_400_000 : 30 * 60_000)).toISOString(),
        allDay,
      },
      dateConfig,
      expectedSpaceId: space.id,
      access: space.user.authority,
    });
    expect(moved.ok).toBe(true);
  };
  /** The events of the Space in the person's calendar, over the years the yearly series need. */
  const count = async (space: Board, dateConfig: DateContext) =>
    (
      await items.listCalendar({
        subject: { type: "user", userId: space.user.id },
        spaceId: space.id,
        from: "2027-01-01T00:00:00.000Z",
        to: "2032-01-01T00:00:00.000Z",
        dateConfig,
      })
    ).length;
  const local = (zone: string, day: string, time: string) =>
    new Date(dates.zonedDateTimeToInstant(`${day}T${time}:00`, zone, { disambiguation: "compatible" }));

  // The same moves through the route, with the person's zone in the cookie: series with an end date from the edit form.
  test.each([
    { zone: "America/New_York", rule: "FREQ=DAILY", first: "2027-03-01", last: "2027-03-20", allDay: true, events: 20 },
    { zone: "UTC", rule: "FREQ=WEEKLY", first: "2027-09-20", last: "2027-11-08", allDay: true, events: 8 },
    { zone: "Asia/Tokyo", rule: "FREQ=WEEKLY", first: "2027-09-20", last: "2027-11-08", allDay: true, events: 8 },
    { zone: "UTC", rule: "FREQ=WEEKLY", first: "2027-02-01", last: "2027-07-12", allDay: false, events: 24 },
  ])("$events events stay $events when a person in $zone changes all day from $allDay", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: given.zone };
    const space = await board();
    const time = given.allDay ? "00:00" : "09:00";
    const startsAt = local(given.zone, given.first, time).toISOString();
    const id = await series(space, {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + (given.allDay ? 86_400_000 : 30 * 60_000)).toISOString(),
      allDay: given.allDay,
      // The edit form ends a series with the last second of its end date in the person's zone.
      rrule: `${given.rule};UNTIL=${local(given.zone, given.last, "23:59")
        .toISOString()
        .replace(/[-:]|\.\d{3}/g, "")}`,
      dateConfig,
    });
    expect(await count(space, dateConfig)).toBe(given.events);

    const next = local(given.zone, given.first, given.allDay ? "09:00" : "00:00");
    const response = await spacesApi.request(`/${space.short_id}/items/${await shortId(id)}`, {
      method: "PATCH",
      headers: {
        ...caller(),
        authorization: `Bearer ${await apiToken(space)}`,
        cookie: `cloud.timezone=${encodeURIComponent(given.zone)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        startsAt: next.toISOString(),
        endsAt: new Date(next.getTime() + (given.allDay ? 30 * 60_000 : 86_400_000)).toISOString(),
        allDay: !given.allDay,
      }),
    });

    expect(response.status).toBe(200);
    expect(await count(space, dateConfig)).toBe(given.events);
  });

  // A moved series keeps its events although they move by different numbers of days: months differ in length, and
  // where midnight is on another UTC day in summer than in winter, a move across the clock change does too.
  test.each([
    { zone: "Europe/Berlin", rule: "FREQ=MONTHLY", events: 7, from: "2027-01-30", to: "2027-02-01" },
    { zone: "Europe/Berlin", rule: "FREQ=MONTHLY", events: 7, from: "2027-04-29", to: "2027-05-02" },
    { zone: "Europe/London", rule: "FREQ=DAILY", events: 5, from: "2027-03-01", to: "2027-04-05" },
    { zone: "Europe/London", rule: "FREQ=WEEKLY", events: 5, from: "2027-09-20", to: "2027-11-08" },
  ])("an ended all-day $rule series moved from $from to $to in $zone keeps its events", async (given) => {
    installationZone = given.zone;
    const dateConfig = { timeZone: given.zone };
    const space = await board();
    const startsAt = local(given.zone, given.from, "00:00").toISOString();
    const id = await series(space, {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 86_400_000).toISOString(),
      allDay: true,
      rrule: `${given.rule};COUNT=${given.events + 2}`,
      dateConfig,
    });
    const all = await items.listCalendar({
      subject: { type: "user", userId: space.user.id },
      spaceId: space.id,
      from: "2027-01-01T00:00:00.000Z",
      to: "2032-01-01T00:00:00.000Z",
      dateConfig,
    });
    expect((await remove(space, id, all[given.events]!.startsAt!, "following")).ok).toBe(true);
    expect(await count(space, dateConfig)).toBe(given.events);

    await moveSeries(space, id, local(given.zone, given.to, "00:00"), true, dateConfig);

    expect(await count(space, dateConfig)).toBe(given.events);
  });

  test("an all-day series ended in the installation's zone keeps the events before the cut for a person in another", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: "UTC" };
    const space = await board();
    const id = await series(space, {
      startsAt: "2027-03-01T00:00:00.000Z",
      endsAt: "2027-03-02T00:00:00.000Z",
      allDay: true,
      rrule: "FREQ=WEEKLY;COUNT=11",
      dateConfig,
    });
    const installed = await items.listCalendar({
      subject: { type: "user", userId: space.user.id },
      spaceId: space.id,
      from: "2027-01-01T00:00:00.000Z",
      to: "2027-12-01T00:00:00.000Z",
      dateConfig: { timeZone: installationZone },
    });

    expect((await remove(space, id, installed[8]!.startsAt!, "following")).ok).toBe(true);

    expect(await count(space, { timeZone: installationZone })).toBe(8);
    expect(await count(space, dateConfig)).toBe(8);
  });

  // Excluded dates, changed events and comments go by their number in the series: a move across a clock change would
  // otherwise miss them by an hour, and a removed event would return beside them.
  test("a series that moves across a clock change, twice, keeps its removed events away", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, day, time).toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    const changed = await change(space, id, at("2027-03-15"), at("2027-03-15", "11:00"), dateConfig);
    await remove(space, id, at("2027-03-08"), "this");
    await remove(space, id, at("2027-04-05"), "this");
    await remove(space, id, at("2027-04-19"), "following");
    const comment = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: id,
      recurrenceId: at("2027-04-12"),
      author: { kind: "user", id: space.user.id },
      content: "Week 7",
      dateConfig,
    });
    expect(comment.ok).toBe(true);
    const shown = (days: string[], time: string) => days.map((day) => `Standup ${at(day, time)}`);

    // The series starts four weeks later, so its second date is on the other side of the clock change.
    await moveSeries(space, id, local(installationZone, "2027-03-29", "09:00"), false, dateConfig);
    expect((await calendar(space, dateConfig)).filter((event) => event.startsWith("Standup"))).toEqual(
      shown(["2027-03-29", "2027-04-19", "2027-04-26", "2027-05-10"], "09:00"),
    );
    expect((await items.get({ id: changed }))?.recurrenceId).toBe(at("2027-04-12"));
    expect(await commented(id)).toEqual(["Week 7"]);
    expect(
      (
        await sql<{ recurrence_id: Date }[]>`SELECT recurrence_id FROM spaces.comments WHERE item_id = ${id}::uuid`
      )[0]?.recurrence_id.toISOString(),
    ).toBe(at("2027-05-10"));

    await moveSeries(space, id, local(installationZone, "2027-03-01", "09:00"), false, dateConfig);
    expect((await calendar(space, dateConfig)).filter((event) => event.startsWith("Standup"))).toEqual(
      shown(["2027-03-01", "2027-03-22", "2027-03-29", "2027-04-12"], "09:00"),
    );
    expect((await items.get({ id: changed }))?.recurrenceId).toBe(at("2027-03-15"));
  });

  // A series that moved across a clock change before its dates went by number has a changed event an hour beside its
  // event, and the event beside it. Whatever became of that one, neither may take the place of the other.
  test.each(["changed", "removed"])("a changed event an hour beside a %s one of its series keeps its own place", async (other) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, day, time).toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    const beside = await change(space, id, at("2027-04-05"), at("2027-04-05", "14:00"), dateConfig);
    await sql`UPDATE spaces.items SET recurrence_id = ${at("2027-04-05", "08:00")}::timestamptz WHERE id = ${beside}::uuid`;
    if (other === "changed") await change(space, id, at("2027-04-05"), at("2027-04-05", "11:00"), dateConfig);
    else await remove(space, id, at("2027-04-05"), "this");
    const before = await count(space, dateConfig);

    for (const day of ["2027-03-02", "2027-03-29", "2027-03-01"]) {
      await moveSeries(space, id, local(installationZone, day, "09:00"), false, dateConfig);
      expect(await count(space, dateConfig), day).toBe(before);
    }
  });

  test("a date removed in the installation's zone stays removed when a person in another zone moves the series", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: "UTC" };
    const space = await board();
    const at = (day: string) => local(installationZone, day, "09:00").toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    await remove(space, id, at("2027-04-05"), "this");
    const counts = async () => [await count(space, { timeZone: installationZone }), await count(space, dateConfig)];
    const before = await counts();

    await moveSeries(space, id, local(installationZone, "2027-03-02", "09:00"), false, dateConfig);

    expect(await counts()).toEqual(before);
    expect(await exclusions(id)).toEqual([at("2027-04-06")]);
  });

  /** The request a client sends to change an item, with the zone of the person in the cookie as a browser has it. */
  const patch = async (space: Board, id: string, zone: string, data: object) => {
    const response = await spacesApi.request(`/${space.short_id}/items/${await shortId(id)}`, {
      method: "PATCH",
      headers: {
        ...caller(),
        authorization: `Bearer ${await apiToken(space)}`,
        cookie: `cloud.timezone=${encodeURIComponent(zone)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
    });
    expect(response.status).toBe(200);
  };
  /** Moves a whole series: dragged, only its times are sent, and the edit form sends the repetition with them. */
  const moveBy = async (way: "form" | "drag", space: Board, id: string, zone: string, startsAt: Date, days?: readonly string[]) => {
    const item = (await items.get({ id }))!;
    const context = { locale: "en", timeZone: zone };
    const draft = repeatDraft(item.recurrence, context);
    await patch(space, id, zone, {
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
      allDay: false,
      ...(way === "form"
        ? { recurrence: savedRepeat({ ...draft, days: [...(days ?? draft.days)] }, startsAt.toISOString(), context) }
        : {}),
    });
  };
  const commentOn = async (space: Board, id: string, recurrenceId: string, dateConfig: DateContext) => {
    const comment = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: id,
      recurrenceId,
      author: { kind: "user", id: space.user.id },
      content: "Note",
      dateConfig,
    });
    expect(comment.ok).toBe(true);
  };
  const commentDates = async (id: string) =>
    (await sql<{ recurrence_id: Date }[]>`SELECT recurrence_id FROM spaces.comments WHERE item_id = ${id}::uuid`).map((row) =>
      row.recurrence_id.toISOString(),
    );

  // Monday becomes Tuesday: what belongs to the second Monday belongs to the second Tuesday.
  test.each([
    {
      rule: "BYDAY=MO;COUNT=8",
      cut: "2027-05-10",
      to: "2027-04-06",
      days: undefined,
      events: 5,
      changed: "2027-04-13",
      noted: "2027-04-20",
    },
    { rule: "BYDAY=MO,WE", cut: "2027-04-26", to: "2027-04-06", days: ["TU", "TH"], events: 6, changed: "2027-04-13", noted: "2027-04-20" },
    { rule: "BYDAY=MO;COUNT=5", cut: null, to: "2027-04-06", days: undefined, events: 5, changed: "2027-04-13", noted: "2027-04-20" },
  ])("a series on $rule moved to other weekdays in the form takes its changed event and its comment along", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, day, time).toISOString();
    const id = await series(space, { startsAt: at("2027-04-05"), rrule: `FREQ=WEEKLY;${given.rule}`, dateConfig });
    const changed = await change(space, id, at("2027-04-12"), at("2027-04-12", "14:00"), dateConfig);
    await commentOn(space, id, at("2027-04-19"), dateConfig);
    if (given.cut) expect(await remove(space, id, at(given.cut), "following")).toEqual(done());
    expect(await count(space, dateConfig)).toBe(given.events);

    await moveBy("form", space, id, installationZone, local(installationZone, given.to, "09:00"), given.days);

    const shown = await calendar(space, dateConfig);
    expect(shown).toHaveLength(given.events);
    expect(shown.filter((event) => event.endsWith(at(given.changed)))).toEqual([]);
    expect(shown).toContain(`Changed ${at("2027-04-13", "14:00")}`);
    expect((await items.get({ id: changed }))?.recurrenceId).toBe(at(given.changed));
    expect(await commentDates(id)).toEqual([at(given.noted)]);
  });

  // Monday evening in New York is Tuesday in Berlin, so Berlin has no event on the comment's day under the new weekdays.
  test("a comment stays with the event of the person who moves the series when the start and the weekdays change", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: "America/New_York" };
    const space = await board();
    const at = (day: string) => local(dateConfig.timeZone, day, "19:00").toISOString();
    const id = await series(space, { startsAt: at("2027-04-05"), rrule: "FREQ=WEEKLY;COUNT=20", dateConfig });
    await commentOn(space, id, at("2027-05-03"), dateConfig);

    await moveBy("form", space, id, dateConfig.timeZone, local(dateConfig.timeZone, "2027-03-15", "19:00"), ["MO", "WE"]);

    expect(await commentDates(id)).toEqual([at("2027-04-12")]);
    expect(await calendar(space, dateConfig)).toContain(`Standup ${at("2027-04-12")}`);
  });

  // The repetition changes together with the start. The second to fourth Monday stay what they are, at the new time.
  const repetitions: { rule: string; next: string; repeat: Partial<RepeatDraft>; days: number }[] = [
    { rule: "FREQ=WEEKLY", next: "FREQ=DAILY", repeat: { choice: "daily" }, days: 0 },
    { rule: "FREQ=WEEKLY", next: "FREQ=WEEKLY;BYDAY=MO,WE", repeat: { days: ["MO", "WE"] }, days: 0 },
    { rule: "FREQ=WEEKLY;BYDAY=MO,WE", next: "FREQ=WEEKLY", repeat: { days: [] }, days: 0 },
    { rule: "FREQ=DAILY", next: "FREQ=WEEKLY", repeat: { choice: "weekly" }, days: 0 },
    { rule: "FREQ=WEEKLY;BYDAY=MO,WE", next: "FREQ=WEEKLY;BYDAY=TU,TH", repeat: { days: ["TU", "TH"] }, days: 1 },
  ];
  test.each(
    repetitions.flatMap((change) => [
      { ...change, from: "2027-05-03", by: change.days },
      { ...change, from: "2027-03-15", by: change.days + 7 },
    ]),
  )("$rule from $from becomes $next $by days later: what belongs to a day stays with it", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const day = (days: number, time = "09:00") =>
      local(installationZone, new Date(Date.parse(given.from) + days * 86_400_000).toISOString().slice(0, 10), time).toISOString();
    for (const way of ["form", "patch"] as const) {
      const space = await board();
      const id = await series(space, { startsAt: day(0), rrule: `${given.rule};COUNT=30`, dateConfig });
      const changed = await change(space, id, day(14), day(14, "14:00"), dateConfig);
      expect(await remove(space, id, day(7), "this")).toEqual(done());
      await commentOn(space, id, day(21), dateConfig);

      const startsAt = day(given.by, "09:30");
      const context = { locale: "en", timeZone: installationZone };
      const { recurrence } = (await items.get({ id }))!;
      await patch(space, id, installationZone, {
        startsAt,
        endsAt: day(given.by, "10:00"),
        recurrence:
          way === "form"
            ? savedRepeat({ ...repeatDraft(recurrence, context), ...given.repeat }, startsAt, context)
            : { rrule: `${given.next};COUNT=30`, dtstart: startsAt, exdate: recurrence!.exdate },
      });

      expect((await items.get({ id }))?.recurrence?.rrule, way).toBe(`${given.next};COUNT=30`);
      expect(await exclusions(id), way).toEqual([day(7 + given.by, "09:30")]);
      const row = (await items.get({ id: changed }))!;
      expect([row.recurrenceId, row.startsAt], way).toEqual([day(14 + given.by, "09:30"), day(14 + given.by, "14:30")]);
      expect(await commentDates(id), way).toEqual([day(21 + given.by, "09:30")]);
      // Thirty events without the removed one, and the changed one in its place.
      expect(await count(space, dateConfig), way).toBe(29);
    }
  });

  // The form used to move the removed dates itself, by the distance of the start.
  test.each([
    { rule: "FREQ=WEEKLY", from: "2027-03-01", removed: ["2027-03-22"], cut: "2027-04-12", to: "2027-03-08", events: 5 },
    { rule: "FREQ=DAILY", from: "2027-03-20", removed: ["2027-03-22", "2027-03-23"], cut: "2027-03-30", to: "2027-03-26", events: 8 },
    { rule: "FREQ=MONTHLY", from: "2027-01-30", removed: ["2027-04-28"], cut: "2027-08-28", to: "2027-02-01", events: 6 },
  ])("a $rule series moved to $to in the form has the events it has when it is dragged there", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const at = (day: string) => local(installationZone, day, "09:00").toISOString();
    const shown: string[][] = [];
    for (const way of ["form", "drag"] as const) {
      const space = await board();
      const id = await series(space, { startsAt: at(given.from), rrule: given.rule, dateConfig });
      for (const day of given.removed) expect(await remove(space, id, at(day), "this")).toEqual(done());
      const cut = await remove(space, id, at(given.cut), "following");
      expect(cut.ok).toBe(true);
      expect(await count(space, dateConfig), way).toBe(given.events);
      await moveBy(way, space, id, installationZone, local(installationZone, given.to, "09:00"));
      shown.push(await calendar(space, dateConfig));
    }
    expect(shown[0]).toHaveLength(given.events);
    expect(shown[0]).toEqual(shown[1]!);
  });

  test("a changed event an hour beside a removed one stays when the series moves in the form", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, day, time).toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    const beside = await change(space, id, at("2027-04-05"), at("2027-04-05", "14:00"), dateConfig);
    await sql`UPDATE spaces.items SET recurrence_id = ${at("2027-04-05", "08:00")}::timestamptz WHERE id = ${beside}::uuid`;
    await remove(space, id, at("2027-04-05"), "this");
    const before = await count(space, dateConfig);

    await moveBy("form", space, id, installationZone, local(installationZone, "2027-03-29", "09:00"));

    expect(await count(space, dateConfig)).toBe(before);
    expect((await calendar(space, dateConfig)).filter((event) => event.startsWith("Changed"))).toHaveLength(1);
  });

  // One table for both requests: every event keeps its number, also for a person whose zone calculates the same events.
  const people = [
    { installation: "Europe/Berlin", person: "Europe/Berlin" },
    { installation: "Europe/Berlin", person: "Europe/London" },
  ];
  const weekly = [
    // By a day to another weekday, and across each clock change.
    { from: "2027-01-04", to: "2027-01-05" },
    { from: "2027-01-04", to: "2027-03-15" },
    { from: "2027-08-02", to: "2027-10-19" },
  ];
  const monthly = ["2027-05-29", "2027-05-30", "2027-05-31"].flatMap((from) => [
    { from, to: "2027-06-01" },
    { from, to: "2027-10-31" },
    { from, to: "2027-01-31" },
  ]);
  const movedSeries = [
    ...weekly.flatMap((move) => [
      { ...move, rule: "FREQ=WEEKLY", days: undefined },
      { ...move, rule: "FREQ=WEEKLY;BYDAY=MO", days: undefined },
      { ...move, rule: "FREQ=WEEKLY;BYDAY=MO,WE", days: move.to === "2027-03-15" ? undefined : ["TU", "TH"] },
    ]),
    ...monthly.map((move) => ({ ...move, rule: "FREQ=MONTHLY", days: undefined })),
  ];
  test.each(people.flatMap((zones) => movedSeries.map((move) => ({ ...zones, ...move }))))(
    "$rule from $from to $to by $person in $installation: form and drag keep every event",
    async (given) => {
      installationZone = given.installation;
      const zones = [{ timeZone: given.installation }, { timeZone: given.person }];
      const start = (day: string) => local(given.person, day, "09:00");
      /** The dates of a stored series without its exclusions, as a zone calculates them. */
      const pattern = async (id: string, dateConfig: DateContext) => {
        const item = (await items.get({ id }))!;
        return expandRecurringEvents({
          events: [
            {
              id,
              title: "",
              start: item.startsAt!,
              end: item.endsAt!,
              recurrence: { rrule: item.recurrence!.rrule, dtstart: item.recurrence!.dtstart! },
            },
          ],
          rangeStart: "2027-01-01T00:00:00Z",
          rangeEnd: "2029-01-01T00:00:00Z",
          dateConfig,
        }).map((event) => new Date(event.start).toISOString());
      };
      const shown: string[][] = [];
      // A dragged series keeps the weekdays it names. On another weekday its events have not moved with the start.
      const staysOnItsDays = given.rule.includes("BYDAY") && new Date(given.to).getUTCDay() !== 1;
      for (const way of staysOnItsDays ? (["form"] as const) : (["form", "drag"] as const)) {
        const space = await board();
        const id = await series(space, { startsAt: start(given.from).toISOString(), rrule: `${given.rule};COUNT=5`, dateConfig: zones[1] });
        const dates = await pattern(id, zones[1]!);
        expect(dates).toEqual(await pattern(id, zones[0]!));
        const changed = await change(space, id, dates[1]!, new Date(Date.parse(dates[1]!) + 5 * 3_600_000).toISOString(), zones[1]);
        expect(await remove(space, id, dates[2]!, "this")).toEqual(done());
        await commentOn(space, id, dates[3]!, zones[1]!);
        /** What each zone shows, by number, and whose the changed event and the comment are. */
        const numbers = async () => {
          const row = (await items.get({ id: changed }))!;
          const [noted] = await commentDates(id);
          const views = await Promise.all(
            zones.map(async (zone) => {
              const all = await pattern(id, zone);
              const events = await calendar(space, zone, "2029-01-01T00:00:00.000Z");
              const ordinary = events.flatMap((event) => (event.startsWith("Standup ") ? [all.indexOf(event.slice(8))] : []));
              return { events: events.length, ordinary, changed: all.indexOf(row.recurrenceId!), noted: all.indexOf(noted!) };
            }),
          );
          return {
            views: views.map(({ events, ordinary }) => ({ events, ordinary })),
            changed: Math.max(...views.map((view) => view.changed)),
            noted: Math.max(...views.map((view) => view.noted)),
            hoursLater: (Date.parse(row.startsAt!) - Date.parse(row.recurrenceId!)) / 3_600_000,
          };
        };
        const before = { views: zones.map(() => ({ events: 4, ordinary: [0, 3, 4] })), changed: 1, noted: 3, hoursLater: 5 };
        expect(await numbers(), way).toEqual(before);

        await moveBy(way, space, id, given.person, start(given.to), given.days);

        expect(await numbers(), way).toEqual(before);
        shown.push(await calendar(space, zones[1], "2029-01-01T00:00:00.000Z"));
      }
      if (!staysOnItsDays) expect(shown[0]).toEqual(shown[1]!);
    },
  );

  // The series stays on Mondays when its start goes to a Tuesday. The calendars are those of the version before events
  // went by number: the 15th is back, because no event is a day later, and no other Monday goes.
  const mondays = (...days: string[]) => days.map((day) => `Standup ${local("Europe/Berlin", day, "09:00").toISOString()}`);
  test.each([
    { way: "split", end: "UNTIL=20271122T225959Z", days: ["10-04", "10-11", "10-18", "11-01", "11-08", "11-15", "11-22"] },
    { way: "split", end: "COUNT=8", days: ["10-04", "10-11", "10-18", "11-01", "11-08", "11-15", "11-22", "11-29"] },
    { way: "drag", end: "UNTIL=20271122T225959Z", days: ["10-11", "10-18", "10-25", "11-01", "11-08", "11-15", "11-22"] },
    { way: "drag", end: "COUNT=8", days: ["10-11", "10-18", "10-25", "11-01", "11-08", "11-15", "11-22", "11-29"] },
  ] as const)("$way of Mondays with $end to a Tuesday takes no other Monday away", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const at = (day: string, time = "09:00") => local(installationZone, `2027-${day}`, time);
    for (const kind of ["removed", "changed", "commented"] as const) {
      const space = await board();
      const rrule = `FREQ=WEEKLY;BYDAY=MO;${given.end}`;
      const id = await series(space, { startsAt: at("10-04").toISOString(), rrule, dateConfig });
      const date = at("11-15").toISOString();
      if (kind === "changed") await change(space, id, date, at("11-15", "14:00").toISOString(), dateConfig);
      else if (kind === "commented") await commentOn(space, id, date, dateConfig);
      else expect(await remove(space, id, date, "this")).toEqual(done());

      if (given.way === "drag") await moveBy("drag", space, id, installationZone, at("10-05"));
      else {
        const data = {
          recurrenceId: at("10-25").toISOString(),
          startsAt: at("10-26").toISOString(),
          endsAt: at("10-26", "09:30").toISOString(),
          allDay: false,
        };
        expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig })).ok).toBe(true);
      }

      const events = await calendar(space, dateConfig);
      expect(
        events.filter((event) => event.startsWith("Standup")),
        kind,
      ).toEqual(mondays(...given.days.map((day) => `2027-${day}`)));
      const changed = kind === "changed" ? [`Changed ${at("11-16", "14:00").toISOString()}`] : [];
      expect(events.filter((event) => event.startsWith("Changed"))).toEqual(changed);
      if (kind !== "commented") continue;
      const noted = await sql<{ recurrence_id: Date }[]>`
        SELECT recurrence_id FROM spaces.comments WHERE item_id IN (SELECT id FROM spaces.items WHERE space_id = ${space.id}::uuid)
      `;
      expect(noted.map((row) => row.recurrence_id.toISOString())).toEqual([at("11-16").toISOString()]);
    }
  });

  // 09:00 in Sydney is the evening before in UTC, so the first event from Monday to Friday is another one there, and so
  // is every number. Both zones calculate another result, and the series moves by the distance of the start.
  const sydney = { installation: "UTC", person: "Australia/Sydney", monday: "2027-05-03", time: "09:00", to: "11:00", days: 0 };
  const berlinTokyo = { installation: "Europe/Berlin", person: "Asia/Tokyo", monday: "2027-05-03", time: "06:30", to: "09:00", days: 0 };
  test.each([
    { ...sydney, way: "drag" as const },
    { ...sydney, to: "09:00", days: 1, way: "drag" as const },
    { installation: "UTC", person: "Asia/Tokyo", monday: "2027-05-03", time: "08:30", to: "10:00", days: 0, way: "drag" as const },
    { ...berlinTokyo, monday: "2027-02-01", time: "07:30", way: "drag" as const },
    {
      installation: "Europe/Berlin",
      person: "Asia/Kolkata",
      monday: "2027-05-03",
      time: "03:00",
      to: "09:00",
      days: 0,
      way: "drag" as const,
    },
    ...(["form", "split"] as const).flatMap((way) => [
      { ...sydney, way },
      { ...berlinTokyo, way },
    ]),
  ])(
    "$way from Monday $monday $time to $to and $days days later by a person in $person, in $installation: only Wednesday is removed, changed or commented",
    async (given) => {
      installationZone = given.installation;
      const zones = [{ timeZone: given.installation }, { timeZone: given.person }] as const;
      const at = (days: number, time: string) =>
        local(given.person, new Date(Date.parse(given.monday) + days * 86_400_000).toISOString().slice(0, 10), time).toISOString();
      // The split starts at the third Monday, and its Wednesday is the one after it.
      const cut = given.way === "split" ? 14 : 0;
      const wednesday = at(cut + 2, given.time);
      for (const [kind, shown] of [
        ["removed", 14],
        ["changed", 15],
        ["commented", 15],
      ] as const) {
        const space = await board();
        const rrule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=15";
        const id = await series(space, { startsAt: at(0, given.time), rrule, dateConfig: zones[1] });
        if (kind === "changed") await change(space, id, wednesday, new Date(Date.parse(wednesday) + 3_600_000).toISOString(), zones[1]);
        else if (kind === "commented") await commentOn(space, id, wednesday, zones[1]);
        else expect(await remove(space, id, wednesday, "this")).toEqual(done());
        const counts = async () => [await count(space, zones[0]), await count(space, zones[1])];
        expect(await counts(), kind).toEqual([shown, shown]);

        const startsAt = at(cut + given.days, given.to);
        if (given.way !== "split") await moveBy(given.way, space, id, given.person, new Date(startsAt));
        else {
          const endsAt = new Date(Date.parse(startsAt) + 30 * 60_000).toISOString();
          const data = { recurrenceId: at(cut, given.time), startsAt, endsAt, allDay: false };
          expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig: zones[1] })).ok).toBe(true);
        }

        const place = at(cut + 2 + given.days, given.to);
        expect(await counts(), kind).toEqual([shown, shown]);
        const events = await calendar(space, zones[1]);
        expect(events, kind).toContain(`Standup ${at(cut + 1 + given.days, given.to)}`);
        expect(events.includes(`Standup ${place}`), kind).toBe(kind === "commented");
        if (kind === "changed") expect(events).toContain(`Changed ${new Date(Date.parse(place) + 3_600_000).toISOString()}`);
        if (kind !== "commented") continue;
        const noted = await sql<{ recurrence_id: Date }[]>`
          SELECT recurrence_id FROM spaces.comments WHERE item_id IN (SELECT id FROM spaces.items WHERE space_id = ${space.id}::uuid)
        `;
        expect(noted.map((row) => row.recurrence_id.toISOString())).toEqual([place]);
      }
    },
  );

  test.each([
    { installation: "UTC", person: "Australia/Sydney", time: "09:00", to: "11:00" },
    { installation: "Europe/Berlin", person: "Asia/Tokyo", time: "06:30", to: "09:00" },
  ])(
    "changing Thursday $time and the following ones to $to by a person in $person shows no event twice in $installation",
    async (given) => {
      installationZone = given.installation;
      const zones = [{ timeZone: given.installation }, { timeZone: given.person }] as const;
      const at = (day: string, time: string) => local(given.person, day, time).toISOString();
      const space = await board();
      const rrule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=15";
      const id = await series(space, { startsAt: at("2027-05-03", given.time), rrule, dateConfig: zones[1] });

      const data = {
        recurrenceId: at("2027-05-06", given.time),
        startsAt: at("2027-05-06", given.to),
        endsAt: at("2027-05-06", "12:00"),
        allDay: false,
      };
      expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig: zones[1] })).ok).toBe(true);

      for (const zone of zones) {
        const events = await calendar(space, zone);
        expect(events).toContain(`Standup ${data.startsAt}`);
        expect(events).not.toContain(`Standup ${data.recurrenceId}`);
      }
    },
  );

  // The installation has a Friday event that lies on the person's Saturday, so only the installation shows it.
  const sydneyZones = { installation: "UTC", person: "Australia/Sydney", time: "09:00", to: "11:00", cut: "2027-05-10" };
  test.each([
    { name: "Friday removed", ...sydneyZones, start: "2027-05-07", removed: ["2027-05-07"], kept: "2027-05-07T23:00:00.000Z" },
    {
      name: "Tuesday to Friday removed",
      ...sydneyZones,
      start: "2027-05-04",
      removed: ["2027-05-04", "2027-05-05", "2027-05-06", "2027-05-07"],
      kept: "2027-05-07T23:00:00.000Z",
    },
    {
      name: "Friday removed",
      installation: "Europe/Berlin",
      person: "Asia/Tokyo",
      time: "06:30",
      to: "09:00",
      cut: "2027-05-10",
      start: "2027-05-07",
      removed: ["2027-05-07"],
      kept: "2027-05-07T21:30:00.000Z",
    },
    // The cut is the first event the person sees.
    { name: "nothing removed", ...sydneyZones, start: "2027-05-08", removed: [], kept: "2027-05-07T23:00:00.000Z" },
    // Nothing is left before the cut in any zone, so the series moves whole.
    {
      name: "Friday removed",
      ...sydneyZones,
      installation: "Australia/Sydney",
      start: "2027-05-07",
      removed: ["2027-05-07"],
      kept: null,
    },
    { name: "Thursday removed", ...sydneyZones, start: "2027-05-06", removed: ["2027-05-06"], cut: "2027-05-07", kept: null },
  ])(
    "$name from $start by a person in $person, then the following ones changed: $installation keeps $kept before the cut",
    async (given) => {
      installationZone = given.installation;
      const zones = [{ timeZone: given.installation }, { timeZone: given.person }] as const;
      const at = (day: string, time: string) => local(given.person, day, time).toISOString();
      const space = await board();
      const rrule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=15";
      const id = await series(space, { startsAt: at(given.start, given.time), rrule, dateConfig: zones[1] });
      for (const day of given.removed) expect(await remove(space, id, at(day, given.time), "this")).toEqual(done());
      const recurrenceId = at(given.cut, given.time);
      const earlier = async (zone: DateContext) => (await calendar(space, zone)).filter((event) => event < `Standup ${recurrenceId}`);
      const kept = given.kept ? [`Standup ${given.kept}`] : [];
      expect(await earlier(zones[0])).toEqual(kept);
      expect(await earlier(zones[1])).toEqual([]);
      const shown = await count(space, zones[1]);

      const data = { recurrenceId, startsAt: at(given.cut, given.to), endsAt: at(given.cut, "12:00"), allDay: false };
      const split = await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig: zones[1] });

      expect(await earlier(zones[0])).toEqual(kept);
      expect(await earlier(zones[1])).toEqual([]);
      // The person sees as many events as before, and the installation the kept one beside them.
      expect(await count(space, zones[1])).toBe(shown);
      expect(await count(space, zones[0])).toBe(shown + kept.length);
      expect(await rows(space)).toHaveLength(given.kept ? 2 : 1);
      expect(split.ok && split.data.id === id).toBe(!given.kept);
    },
  );

  // The last events of these series are at the same time as their end or on the person's last day. The installation has
  // none there any more, because they lie on another weekday or behind the clock change of the person.
  const nearTheEnd = [
    // The end is the time of the last event, and the clocks change in Sydney on 3 October.
    { rule: "BYDAY=SA,SU;UNTIL=20271016T220000Z", start: "2027-09-18", removed: "2027-10-17", cut: "2027-10-16" },
    { rule: "BYDAY=MO,TU,WE,TH,FR;UNTIL=20271011T220000Z", start: "2027-09-20", removed: "2027-10-12", cut: "2027-10-11" },
    // The end of the last day, as the edit form writes it.
    { rule: "BYDAY=MO,TU,WE,TH,FR;UNTIL=20270524T135959Z", start: "2027-05-03", removed: null, cut: "2027-05-24" },
    // The cut is the first event and the only one.
    { rule: "BYDAY=MO;UNTIL=20270502T230000Z", start: "2027-05-03", removed: null, cut: "2027-05-03" },
  ];
  const nearEnd = async (given: (typeof nearTheEnd)[number]) => {
    installationZone = "UTC";
    const zones = [{ timeZone: "UTC" }, { timeZone: "Australia/Sydney" }] as const;
    const at = (day: string, time = "09:00") => local("Australia/Sydney", day, time).toISOString();
    const space = await board();
    const id = await series(space, { startsAt: at(given.start), rrule: `FREQ=WEEKLY;${given.rule}`, dateConfig: zones[1] });
    if (given.removed) {
      await change(space, id, at(given.removed), at(given.removed, "13:00"), zones[1]);
      expect(await remove(space, id, at(given.removed), "this")).toEqual(done());
    }
    const recurrenceId = at(given.cut);
    const earlier = async (zone: DateContext) => (await calendar(space, zone)).filter((event) => event < `Standup ${recurrenceId}`);
    const all = await calendar(space, zones[1]);
    const before = [await earlier(zones[0]), await earlier(zones[1])] as const;
    // The person has exactly one event from the cut on, the installation none.
    expect(all).toEqual([...before[1], `Standup ${recurrenceId}`]);
    expect(await calendar(space, zones[0])).toEqual(before[0]);
    return { space, id, zones, at, recurrenceId, earlier, before };
  };

  test.each(nearTheEnd)("$rule from $start: the last event from $cut on changes, and no old or removed one returns", async (given) => {
    const { space, id, zones, at, recurrenceId, earlier, before } = await nearEnd(given);
    const data = { recurrenceId, startsAt: at(given.cut, "11:00"), endsAt: at(given.cut, "12:00"), allDay: false };

    expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig: zones[1] })).ok).toBe(true);

    expect(await calendar(space, zones[1])).toEqual([...before[1], `Standup ${data.startsAt}`]);
    expect(await earlier(zones[0])).toEqual(before[0]);
    expect(await rows(space)).toHaveLength(before[1].length > 0 ? 2 : 1);
  });

  test.each(nearTheEnd.slice(0, 3))(
    "$rule from $start: the changed event of $cut and the following ones are deleted, and none returns",
    async (given) => {
      const { space, id, zones, at, recurrenceId, before } = await nearEnd(given);
      await change(space, id, recurrenceId, at(given.cut, "11:00"), zones[1]);

      expect(await remove(space, id, recurrenceId, "following")).toEqual(done());

      expect(await calendar(space, zones[1])).toEqual(before[1]);
      expect(await calendar(space, zones[0])).toEqual(before[0]);
    },
  );

  // 09:00 in Sydney is the evening before in UTC, so Monday is an event the installation does not have.
  test.each([
    { way: "scope this", end: "UNTIL=20270503T230000Z", target: "2027-05-04", left: ["2027-05-03"] },
    { way: "delete the changed event", end: "UNTIL=20270503T230000Z", target: "2027-05-04", left: ["2027-05-03"] },
    { way: "update it out of the series", end: "UNTIL=20270503T230000Z", target: "2027-05-04", left: ["2027-05-03"] },
    { way: "scope following", end: "UNTIL=20270503T230000Z", target: "2027-05-04", left: ["2027-05-03"] },
    { way: "scope following", end: "COUNT=15", target: "2027-05-05", left: ["2027-05-03", "2027-05-04"] },
  ])("$way of $target in a series with $end by a person in Sydney keeps the earlier events they see", async (given) => {
    installationZone = "UTC";
    const person = { timeZone: "Australia/Sydney" };
    const at = (day: string, time = "09:00") => local(person.timeZone, day, time).toISOString();
    const space = await board();
    const rrule = `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;${given.end}`;
    const id = await series(space, { startsAt: at("2027-05-03"), rrule, dateConfig: person });
    const own = given.way.startsWith("scope") ? null : await change(space, id, at(given.target), at(given.target, "13:00"), person);
    const headers = {
      ...caller(),
      authorization: `Bearer ${await apiToken(space)}`,
      cookie: `cloud.timezone=${encodeURIComponent(person.timeZone)}`,
      "content-type": "application/json",
    };
    const path = `/${space.short_id}/items/${await shortId(own ?? id)}`;
    const response =
      given.way === "delete the changed event"
        ? await spacesApi.request(path, { method: "DELETE", headers })
        : given.way === "update it out of the series"
          ? await spacesApi.request(path, {
              method: "PATCH",
              headers,
              body: JSON.stringify({ recurringEventId: null, recurrenceId: null }),
            })
          : await spacesApi.request(`${path}/recurrence/remove`, {
              method: "POST",
              headers,
              body: JSON.stringify({ recurrenceId: at(given.target), scope: given.way.replace("scope ", "") }),
            });
    expect(response.status).toBe(200);

    const seen = (await calendar(space, person)).filter((event) => event.startsWith("Standup"));
    expect(seen).toEqual(given.left.map((day) => `Standup ${at(day)}`));
  });

  // Many made-up series, each cut at every event the person sees, by changing and by deleting it and the following ones.
  // Two rules hold for each: no event before the cut disappears, and none that was removed or replaced comes back.
  const pairs = [
    ["UTC", "Australia/Sydney"],
    ["Europe/Berlin", "Asia/Tokyo"],
    ["Europe/Berlin", "America/New_York"],
    ["Australia/Sydney", "UTC"],
    ["Europe/Berlin", "Europe/Berlin"],
    ["Australia/Sydney", "Australia/Sydney"],
  ] as const;
  const ends = ["at the last event", "on the last day", "after a number", "never"] as const;
  test.each(
    pairs.flatMap(([installation, person], pair) => ends.map((end, kind) => ({ installation, person, end, seed: pair * 10 + kind + 1 }))),
  )(
    "a series that ends $end, cut at every event by a person in $person, in $installation: nothing disappears and nothing returns",
    async ({ installation, person, end, seed }) => {
      installationZone = installation;
      const zones = [{ timeZone: installation }, { timeZone: person }] as const;
      let state = seed;
      const random = (below: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return Math.floor((state / 2_147_483_647) * below);
      };
      random(1);
      const hours = (date: string, number: number) => new Date(Date.parse(date) + number * 3_600_000).toISOString();
      const space = await board();
      for (let round = 0; round < 2; round += 1) {
        const days = ["BYDAY=MO,TU,WE,TH,FR", "BYDAY=SA,SU", "BYDAY=MO,WE,FR"][(round + seed) % 3]!;
        // Before a clock change in one of the zones, on both sides of it, or away from all.
        const from = ["2027-03-06", "2027-03-22", "2027-05-01", "2027-09-25", "2027-10-23"][random(5)]!;
        const time = ["06:30", "09:00", "19:00", "20:00"][random(4)]!;
        const dates = Array.from({ length: 40 }, (_, index) => hours(`${from}T12:00:00Z`, index * 24).slice(0, 10))
          .filter((day) => days.includes(["SU", "MO", "TU", "WE", "TH", "FR", "SA"][new Date(`${day}T12:00:00Z`).getUTCDay()]!))
          .slice(0, 7);
        const all = dates.map((day) => local(person, day, time).toISOString());
        const compact = (date: Date) => date.toISOString().replace(/[-:]|\.\d+/g, "");
        const lastDay = local(person, dates.at(-1)!, "23:59");
        const bound = {
          "at the last event": `;UNTIL=${compact(new Date(all.at(-1)!))}`,
          "on the last day": `;UNTIL=${compact(lastDay)}`,
          "after a number": `;COUNT=${all.length}`,
          never: "",
        }[end];
        const kinds = all.map(() => ["kept", "kept", "removed", "changed"][random(4)]!);
        const show = async (zone: DateContext) => await calendar(space, zone, lastDay.toISOString());
        for (const cut of all.keys()) {
          if (kinds[cut] === "removed") continue;
          for (const way of ["change", "delete"] as const) {
            const id = await series(space, { startsAt: all[0], rrule: `FREQ=WEEKLY;${days}${bound}`, dateConfig: zones[1] });
            const removed = all.filter((_, index) => kinds[index] === "removed");
            await sql`UPDATE spaces.items SET recurrence_exdate = ${`{${removed.join()}}`}::timestamptz[] WHERE id = ${id}::uuid`;
            for (const [index, date] of all.entries())
              if (kinds[index] === "changed") await change(space, id, date, hours(date, 1), zones[1]);
            const recurrenceId = all[cut]!;
            const name = `${days}${bound} from ${all[0]}, ${kinds.join()}, ${way} at ${recurrenceId}`;
            const starts = (events: string[], keep: (start: string) => boolean) => events.filter((event) => keep(event.split(" ")[1]!));
            const before = [await show(zones[0]), await show(zones[1])] as const;
            const seen = all.flatMap((date, index) =>
              kinds[index] === "removed" ? [] : kinds[index] === "changed" ? [`Changed ${hours(date, 1)}`] : [`Standup ${date}`],
            );
            expect(before[1], name).toEqual(seen);

            // Hours before the cut is the same event, as the installation calculates it, and it goes with a deletion.
            const until = way === "delete" ? hours(recurrenceId, -12) : recurrenceId;
            const earlier = [starts(before[0], (start) => start < until), starts(before[1], (start) => start < recurrenceId)] as const;
            let later: string[] = [];
            if (way === "change") {
              const data = { recurrenceId, startsAt: hours(recurrenceId, 2), endsAt: hours(recurrenceId, 2.5), allDay: false };
              expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig: zones[1] })).ok, name).toBe(true);
              later = starts(before[1], (start) => start >= recurrenceId).map((event) => {
                const [title, start] = event.split(" ");
                return `${title} ${hours(start!, 2)}`;
              });
            } else {
              const result = await remove(space, id, recurrenceId, "following", zones[1]);
              // The installation's zone does not have this event, so the request changes nothing.
              if (!result.ok || !result.data.removed) later = starts(before[1], (start) => start >= recurrenceId);
            }

            const after = [await show(zones[0]), await show(zones[1])] as const;
            expect(after[1], name).toEqual([...earlier[1], ...later]);
            expect(
              starts(after[0], (start) => start < until),
              name,
            ).toEqual(earlier[0]);
            await sql`DELETE FROM spaces.items WHERE space_id = ${space.id}::uuid`;
          }
        }
      }
    },
  );

  test("a series that moves and gets shorter keeps its changed event and the comments in the database", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, day, time).toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=6", dateConfig });
    await change(space, id, at("2027-04-05"), at("2027-04-05", "14:00"), dateConfig);
    await commentOn(space, id, at("2027-03-29"), dateConfig);

    const shorter = (day: string, events: number) =>
      patch(space, id, installationZone, {
        startsAt: at(day),
        endsAt: new Date(Date.parse(at(day)) + 30 * 60_000).toISOString(),
        recurrence: { rrule: `FREQ=WEEKLY;COUNT=${events}`, dtstart: at(day) },
      });
    await shorter("2027-03-02", 2);
    expect(await calendar(space, dateConfig)).toEqual([
      `Standup ${at("2027-03-02")}`,
      `Standup ${at("2027-03-09")}`,
      `Changed ${at("2027-04-06", "14:00")}`,
    ]);
    expect(await commentDates(id)).toEqual([at("2027-03-30")]);

    await shorter("2027-03-01", 6);
    expect(await count(space, dateConfig)).toBe(6);
    expect(await commentDates(id)).toEqual([at("2027-03-29")]);
  });

  // An event that was changed and then taken out through the list of removed dates keeps its row.
  test.each(
    (["service", "route", "capability"] as const).flatMap((way) =>
      ["FREQ=WEEKLY;COUNT=5", "FREQ=WEEKLY"].flatMap((rrule) => [9, 10].map((hour) => ({ way, rrule, hour }))),
    ),
  )(
    "$rrule cut at its second event, moved to $hour:00: the first one, changed and then removed by the $way, stays away",
    async ({ way, rrule, hour }) => {
      const dateConfig = { timeZone: installationZone };
      const space = await board();
      const id = await series(space, { rrule, dateConfig });
      const own = await change(space, id, week(1), week(1, 11), dateConfig);
      const recurrence = { rrule, dtstart: week(1), exdate: [week(1)] };
      if (way === "service") expect((await items.update({ id, data: { recurrence }, dateConfig })).ok).toBe(true);
      else if (way === "route") await patch(space, id, installationZone, { recurrence });
      else {
        const action = spacesCapabilities.actions["event.update"];
        const input = action.input.parse({ itemId: await shortId(id), recurrence });
        expect((await action.run(input, await capabilityContext(space))).ok).toBe(true);
      }
      const shown = () => calendar(space, dateConfig, week(5, 12));
      const left = (at: number) => [2, 3, 4, 5].map((number) => `Standup ${week(number, at)}`);
      expect(await shown()).toEqual(left(9));

      const data = { recurrenceId: week(2), startsAt: week(2, hour), endsAt: week(2, hour + 1), allDay: false };
      expect((await items.splitRecurring({ id, data, createdBy: space.user.id, dateConfig })).ok).toBe(true);

      expect(await shown()).toEqual(left(hour));
      // The series moved whole, and the removed date went along with the row it hides.
      expect(await exclusions(id)).toEqual([(await items.get({ id: own }))!.recurrenceId!]);
    },
  );

  // A client moves the whole series by a week and with it, by the distance of the start, the removed dates it knows. The
  // one of 23 March then lies an hour beside its event, behind the clock change. The calendars are those of the version
  // before events went by number.
  const listed = [
    { rule: "FREQ=WEEKLY;COUNT=8", days: ["03-09", "03-23", "03-30", "04-06", "04-13", "04-20", "04-27"] },
    { rule: "FREQ=WEEKLY;COUNT=3", days: ["03-09", "03-23"] },
    { rule: "FREQ=WEEKLY;INTERVAL=2;COUNT=4", days: ["03-09", "03-23", "04-06", "04-20"] },
    { rule: "FREQ=WEEKLY;UNTIL=20270326T225959Z", days: ["03-09", "03-23"] },
  ];
  test.each(
    listed.flatMap((given) =>
      (["service", "route", "capability"] as const).flatMap((way) => [true, false].map((before) => ({ ...given, way, before }))),
    ),
  )("$rule with a list of its own through the $way: the changed event stays removed (removed before: $before)", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, `2027-${day}`, time).toISOString();
    const id = await series(space, { startsAt: at("03-02"), rrule: "FREQ=WEEKLY;COUNT=8", dateConfig });
    await change(space, id, at("03-23"), at("03-23", "11:00"), dateConfig);
    const send = async (day: string, rrule: string, exdate: string[]) => {
      const data = { startsAt: at(day), endsAt: at(day, "09:30"), recurrence: { rrule, dtstart: at(day), exdate } };
      if (given.way === "service") expect((await items.update({ id, data, dateConfig })).ok).toBe(true);
      else if (given.way === "route") await patch(space, id, installationZone, data);
      else {
        const action = spacesCapabilities.actions["event.update"];
        const input = action.input.parse({ itemId: await shortId(id), ...data });
        expect((await action.run(input, await capabilityContext(space))).ok).toBe(true);
      }
    };
    if (given.before) await send("03-02", "FREQ=WEEKLY;COUNT=8", [at("03-23")]);
    const weekLater = (date: string) => new Date(Date.parse(date) + 7 * 86_400_000).toISOString();

    await send("03-09", given.rule, [weekLater(at("03-23")), at("03-16")]);

    expect(await calendar(space, dateConfig)).toEqual(given.days.map((day) => `Standup ${at(day)}`));
    expect(await exclusions(id)).toEqual([weekLater(at("03-23")), at("03-16")]);
  });

  // Every list a client can make of the two removed dates, one of which hides a changed event. Before events went by
  // number, the event moved by the distance of the start, so a list with that date hid it. It has to stay away here too.
  test.each(
    [
      { from: "2027-03-02", days: 7, hidden: "2027-03-23" },
      { from: "2027-10-12", days: 7, hidden: "2027-10-26" },
    ].flatMap((move) => ["COUNT=6", "COUNT=2", "INTERVAL=2;COUNT=3"].map((rule) => ({ ...move, rule }))),
  )("$rule from $from and a week later: no list of removed dates brings a changed event back that it names", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const at = (day: string, days = 0, time = "09:00") =>
      local(installationZone, new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10), time).toISOString();
    const distance = Date.parse(at(given.from, given.days)) - Date.parse(at(given.from));
    const removed = [given.hidden, new Date(Date.parse(given.from) + 35 * 86_400_000).toISOString().slice(0, 10)];
    const extra = new Date(Date.parse(given.from) + 42 * 86_400_000).toISOString().slice(0, 10);
    const [one, other] = [removed[0]!, removed[1]!];
    const space = await board();
    for (const days of [[one, other], [other, one], [one, other, extra], [one], [other], []])
      for (const moved of ["by the distance", "by the calendar", "not at all"]) {
        const id = await series(space, { startsAt: at(given.from), rrule: "FREQ=WEEKLY;COUNT=6", dateConfig });
        await change(space, id, at(one), at(one, 0, "11:00"), dateConfig);
        const stored = `{${removed.map((day) => at(day)).join()}}`;
        await sql`UPDATE spaces.items SET recurrence_exdate = ${stored}::timestamptz[] WHERE id = ${id}::uuid`;
        const exdate = days.map((day) =>
          moved === "by the distance"
            ? new Date(Date.parse(at(day)) + distance).toISOString()
            : at(day, moved === "by the calendar" ? given.days : 0),
        );
        const startsAt = at(given.from, given.days);
        const data = {
          startsAt,
          endsAt: at(given.from, given.days, "09:30"),
          recurrence: { rrule: `FREQ=WEEKLY;${given.rule}`, dtstart: startsAt, exdate },
        };
        expect((await items.update({ id, data, dateConfig })).ok).toBe(true);
        const shown = (await calendar(space, dateConfig, "2028-06-01T00:00:00.000Z")).filter((event) => event.startsWith("Changed"));
        // Without its date in the list, the client took the event back on purpose, or named another one.
        const named = days.includes(one) && moved !== "not at all";
        const whole = days.length === 2;
        expect(shown.length, `${days.join()} moved ${moved}`).toBe(named || whole ? 0 : 1);
        await sql`DELETE FROM spaces.items WHERE space_id = ${space.id}::uuid`;
      }
  });

  test("a changed event goes by number beside a list with the right dates", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string, time = "09:00") => local(installationZone, `2027-${day}`, time).toISOString();
    const id = await series(space, { startsAt: at("03-02"), rrule: "FREQ=WEEKLY;COUNT=6", dateConfig });
    await remove(space, id, at("03-09"), "this");
    await change(space, id, at("03-23"), at("03-23", "11:00"), dateConfig);

    // The 16th is the removed date a week later, on the same side of the clock change, and the 6th of April is new.
    await patch(space, id, installationZone, {
      startsAt: at("03-09"),
      endsAt: at("03-09", "09:30"),
      recurrence: { rrule: "FREQ=WEEKLY;COUNT=6", dtstart: at("03-09"), exdate: [at("03-16"), at("04-06")] },
    });

    expect(await calendar(space, dateConfig)).toEqual([
      `Standup ${at("03-09")}`,
      `Standup ${at("03-23")}`,
      `Changed ${at("03-30", "11:00")}`,
      `Standup ${at("04-13")}`,
    ]);
  });

  test("a new repetition keeps the removed dates unless it names others", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string) => local(installationZone, day, "09:00").toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    await remove(space, id, at("2027-04-05"), "this");

    await patch(space, id, installationZone, { recurrence: { rrule: "FREQ=WEEKLY;COUNT=7", dtstart: at("2027-03-01") } });
    expect(await exclusions(id)).toEqual([at("2027-04-05")]);

    await patch(space, id, installationZone, {
      startsAt: at("2027-03-08"),
      endsAt: new Date(Date.parse(at("2027-03-08")) + 30 * 60_000).toISOString(),
      recurrence: { rrule: "FREQ=WEEKLY;COUNT=7", dtstart: at("2027-03-08") },
    });
    expect(await exclusions(id)).toEqual([at("2027-04-12")]);
    expect(await count(space, dateConfig)).toBe(6);

    // A client writes the dates back as it read them, a form that was open since before moves them by the distance of
    // the start (across the clock change it misses by an hour), and one names other dates.
    const move = (day: string, exdate: string[]) =>
      patch(space, id, installationZone, {
        startsAt: at(day),
        endsAt: new Date(Date.parse(at(day)) + 30 * 60_000).toISOString(),
        recurrence: { rrule: "FREQ=WEEKLY;COUNT=7", dtstart: at(day), exdate },
      });
    await move("2027-03-15", [at("2027-04-12")]);
    expect(await exclusions(id)).toEqual([at("2027-04-19")]);
    await move("2027-02-01", [
      new Date(Date.parse(at("2027-04-19")) + Date.parse(at("2027-02-01")) - Date.parse(at("2027-03-15"))).toISOString(),
    ]);
    expect(await exclusions(id)).toEqual([at("2027-03-08")]);
    await move("2027-03-08", [at("2027-03-22")]);
    expect(await exclusions(id)).toEqual([at("2027-03-22")]);

    await patch(space, id, installationZone, { recurrence: { rrule: "FREQ=WEEKLY;COUNT=7", dtstart: at("2027-03-08"), exdate: [] } });
    expect(await count(space, dateConfig)).toBe(7);
  });

  test("the capability moves the stored list of removed dates once, and without a list there are none", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string) => local(installationZone, day, "09:00").toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=9", dateConfig });
    await remove(space, id, at("2027-03-15"), "this");
    await remove(space, id, at("2027-04-05"), "this");
    const context = await capabilityContext(space);
    const action = spacesCapabilities.actions["event.update"];
    const update = async (day: string, exdate?: string[]) => {
      const result = await action.run(
        action.input.parse({
          itemId: await shortId(id),
          startsAt: at(day),
          endsAt: new Date(Date.parse(at(day)) + 30 * 60_000).toISOString(),
          recurrence: { rrule: "FREQ=WEEKLY;COUNT=9", dtstart: at(day), ...(exdate ? { exdate } : {}) },
        }),
        context,
      );
      expect(result.ok).toBe(true);
    };

    // Across the clock change, and back again.
    await update("2027-03-22", await exclusions(id));
    expect(await exclusions(id)).toEqual([at("2027-04-05"), at("2027-04-26")]);
    expect(await count(space, dateConfig)).toBe(7);
    await update("2027-03-01", await exclusions(id));
    expect(await exclusions(id)).toEqual([at("2027-03-15"), at("2027-04-05")]);
    expect(await count(space, dateConfig)).toBe(7);

    await update("2027-03-01");
    expect(await count(space, dateConfig)).toBe(9);
  });

  // Every second day moved by two days: each changed event takes the date the next one had.
  test("changed events that take each other's dates move together", async () => {
    const space = await board();
    const id = await series(space, { rrule: "FREQ=DAILY;COUNT=4" });
    const day = (number: number) => `2027-03-0${number}T09:00:00.000Z`;
    const first = await change(space, id, day(3), "2027-03-03T11:00:00.000Z");
    const second = await change(space, id, day(4), "2027-03-04T11:00:00.000Z");

    await moveSeries(space, id, new Date(day(3)), false, { timeZone: "UTC" });

    expect((await items.get({ id: first }))?.recurrenceId).toBe(day(4));
    expect((await items.get({ id: second }))?.recurrenceId).toBe(day(5));
  });

  test("splitting across a clock change keeps the removed events of both parts away, also after an earlier cut", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const at = (day: string) => local(installationZone, day, "09:00").toISOString();
    const id = await series(space, { startsAt: at("2027-03-01"), rrule: "FREQ=WEEKLY;COUNT=12", dateConfig });
    await remove(space, id, at("2027-03-08"), "this");
    await remove(space, id, at("2027-03-29"), "this");
    await remove(space, id, at("2027-04-26"), "following");

    const split = await items.splitRecurring({
      id,
      data: {
        recurrenceId: at("2027-03-15"),
        startsAt: at("2027-03-29"),
        endsAt: at("2027-03-29").replace(":00:00", ":30:00"),
        allDay: false,
      },
      createdBy: space.user.id,
      dateConfig,
    });
    expect(split.ok).toBe(true);

    // Before the cut: week 1. From the cut on, two weeks later: six events without the one that was week 5.
    expect((await calendar(space, dateConfig)).filter((event) => event.startsWith("Standup"))).toEqual(
      ["2027-03-01", "2027-03-29", "2027-04-05", "2027-04-19", "2027-04-26", "2027-05-03"].map((day) => `Standup ${at(day)}`),
    );
  });

  test("an ended series that goes from all day to a time and back has the events it had", async () => {
    installationZone = "Europe/London";
    const dateConfig = { timeZone: installationZone };
    const space = await board();
    const midnight = local(installationZone, "2027-03-22", "00:00");
    const id = await series(space, {
      startsAt: midnight.toISOString(),
      endsAt: local(installationZone, "2027-03-23", "00:00").toISOString(),
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=12",
      dateConfig,
    });
    await remove(space, id, local(installationZone, "2027-03-30", "00:00").toISOString(), "following");
    const before = await calendar(space, dateConfig);
    expect(before).toHaveLength(8);

    await moveSeries(space, id, local(installationZone, "2027-03-22", "09:00"), false, dateConfig);
    expect(await calendar(space, dateConfig)).toHaveLength(8);
    await moveSeries(space, id, midnight, true, dateConfig);

    expect(await calendar(space, dateConfig)).toEqual(before);
  });

  // West and east of the installation, half an hour with and without a clock change, and no clock change at all.
  const zones = ["America/New_York", "Asia/Tokyo", "Asia/Kolkata", "Australia/Adelaide", "UTC"];
  const rules = [
    { rule: "FREQ=DAILY", events: 24 },
    { rule: "FREQ=WEEKLY;BYDAY=MO,WE,FR", events: 24 },
    { rule: "FREQ=MONTHLY", events: 8 },
    { rule: "FREQ=YEARLY", events: 3 },
  ];
  const table = zones.flatMap((zone) =>
    rules.flatMap((rule) =>
      ["the edit form", "this and the following ones"].flatMap((ending) =>
        [true, false].map((allDay) => ({ zone, ...rule, ending, allDay })),
      ),
    ),
  );

  test.each(table)("$rule ended by $ending in $zone keeps its events when all day was $allDay", async (given) => {
    installationZone = "Europe/Berlin";
    const dateConfig = { timeZone: given.zone };
    const space = await board();
    const time = given.allDay ? "00:00" : "09:00";
    const startsAt = local(given.zone, "2027-03-01", time).toISOString();
    const id = await series(space, {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + (given.allDay ? 86_400_000 : 30 * 60_000)).toISOString(),
      allDay: given.allDay,
      rrule: `${given.rule};COUNT=${given.events + 3}`,
      dateConfig,
    });
    const all = await items.listCalendar({
      subject: { type: "user", userId: space.user.id },
      spaceId: space.id,
      from: "2027-01-01T00:00:00.000Z",
      to: "2032-01-01T00:00:00.000Z",
      dateConfig,
    });
    if (given.ending === "the edit form") {
      const last = dates.formatDateKey(new Date(all[given.events - 1]!.startsAt!), dateConfig);
      const until = local(given.zone, last, "23:59")
        .toISOString()
        .replace(/[-:]|\.\d{3}/g, "");
      await sql`UPDATE spaces.items SET recurrence_rrule = ${`${given.rule};UNTIL=${until}`} WHERE id = ${id}::uuid`;
    } else {
      // The date of an event as the installation calculates it, which is what deleting goes by.
      const installed = await items.listCalendar({
        subject: { type: "user", userId: space.user.id },
        spaceId: space.id,
        from: "2027-01-01T00:00:00.000Z",
        to: "2032-01-01T00:00:00.000Z",
        dateConfig: { timeZone: installationZone },
      });
      expect((await remove(space, id, installed[given.events]!.startsAt!, "following")).ok).toBe(true);
    }
    const before = await count(space, dateConfig);

    await moveSeries(space, id, local(given.zone, "2027-03-01", given.allDay ? "09:00" : "00:00"), !given.allDay, dateConfig);

    expect(await count(space, dateConfig)).toBe(before);
  });

  test("a series stored with an end at a time of day reads as before", async () => {
    installationZone = "Europe/Berlin";
    const space = await board();
    const id = await series(space, {
      startsAt: "2027-06-09T22:00:00.000Z",
      endsAt: "2027-06-10T22:00:00.000Z",
      allDay: true,
      rrule: "FREQ=DAILY",
    });
    await sql`UPDATE spaces.items SET recurrence_rrule = 'FREQ=DAILY;UNTIL=20270612T215959Z' WHERE id = ${id}::uuid`;

    expect(await calendar(space, { timeZone: installationZone })).toHaveLength(3);
  });

  test("splitting after every earlier event was deleted leaves no empty series", async () => {
    const space = await board();
    const id = await series(space);
    await remove(space, id, week(1), "this");

    const split = await items.splitRecurring({
      id,
      data: { recurrenceId: week(2), startsAt: week(2, 11), endsAt: week(2, 12), allDay: false },
      createdBy: space.user.id,
    });

    expect(split).toMatchObject({ ok: true, data: { id } });
    expect(await rows(space)).toEqual(["Standup"]);
  });

  test.each(["moved", "split"])("ten series that are %s at the same moment all get a database connection", async (kind) => {
    const space = await board();
    const ids = await Promise.all(Array.from({ length: 10 }, () => series(space)));

    const results = await Promise.all(
      ids.map((id) =>
        kind === "moved"
          ? items.update({ id, data: { startsAt: week(1, 11), endsAt: week(1, 12) } })
          : items.splitRecurring({
              id,
              data: { recurrenceId: week(3), startsAt: week(3, 11), endsAt: week(3, 12), allDay: false },
              createdBy: space.user.id,
            }),
      ),
    );

    expect(results.map((result) => result.ok)).toEqual(ids.map(() => true));
    const hours = kind === "moved" ? [11, 11, 11, 11, 11] : [9, 9, 11, 11, 11];
    expect(await calendar(space)).toEqual(hours.flatMap((hour, index) => ids.map(() => `Standup ${week(index + 1, hour)}`)));
  });

  /** What people read at an item: its stored row and the comments that open with it. */
  const stored = async (id: string) => {
    const item = (await items.get({ id }))!;
    const page = await comments.list({ itemId: id });
    return {
      title: item.title,
      description: item.description,
      startsAt: item.startsAt,
      recurringEventId: item.recurringEventId,
      recurrenceId: item.recurrenceId,
      recurrence: item.recurrence,
      assignees: item.assignees?.map((assignee) => assignee.id),
      tags: item.tags?.map((tag) => tag.name),
      comments: page.items.map((comment) => comment.content).toSorted(),
    };
  };

  /** A changed event as a person leaves it: notes, a person, a tag, a link and a comment written at the event itself. */
  const annotate = async (space: Board, id: string, name: string) => {
    const tag = await tags.create({ spaceId: space.id, data: { name, color: "#3b82f6" } });
    if (!tag.ok) throw new Error(tag.error);
    const updated = await items.update({
      id,
      data: { description: `Notes of ${name}`, assigneeIds: [space.user.id], tagIds: [tag.data.id] },
    });
    if (!updated.ok) throw new Error(updated.error);
    await links.add({ itemId: id, spaceId: space.id, link: { url: `https://example.test/${name}` } });
    const comment = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: id,
      author: { kind: "user", id: space.user.id },
      content: `At ${name}`,
    });
    if (!comment.ok) throw new Error(comment.error);
  };

  const stopRepeating = async (space: Board, id: string, data: Parameters<typeof items.update>[0]["data"] = {}) => {
    const result = await items.update({
      id,
      data: { ...data, recurrence: null },
      expectedSpaceId: space.id,
      dateConfig: { timeZone: installationZone },
    });
    if (!result.ok) throw new Error(result.error);
    return result.data.keptEvents;
  };

  test("removing the repetition keeps every changed date as a single event with its notes and comments", async () => {
    const { space, id, before, after } = await prepared();
    await annotate(space, before, "early");
    expect(await remove(space, id, week(3), "this")).toEqual(done());
    expect(await calendar(space)).toHaveLength(4);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Standup"]);

    expect(await stopRepeating(space, id)).toBe(2);

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`]);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Standup"]);
    const single = { recurringEventId: null, recurrenceId: null, recurrence: null, title: "Changed" };
    expect(await stored(before)).toEqual({
      ...single,
      description: "Notes of early",
      startsAt: week(2, 11),
      assignees: [space.user.id],
      tags: ["early"],
      comments: ["At early", "Week 2"],
    });
    expect(await stored(after)).toMatchObject({ ...single, startsAt: week(4, 11), comments: ["Week 4"] });
    expect(await links.list({ itemId: before })).toHaveLength(1);
    const feed = await generate({ spaceId: space.id, baseUrl: "https://cloud.example.test" });
    expect(feed.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(feed).not.toContain("RECURRENCE-ID");
  });

  test("a changed first date is the only event left on that day, with everything attached to it", async () => {
    const { space, id, before, after } = await prepared();
    const own = await change(space, id, week(1), week(1, 14));
    await annotate(space, own, "first");
    const comment = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: id,
      recurrenceId: week(1),
      author: { kind: "user", id: space.user.id },
      content: "Week 1",
    });
    expect(comment.ok).toBe(true);
    expect(await calendar(space)).toHaveLength(5);
    expect(await rows(space)).toHaveLength(4);

    expect(await stopRepeating(space, id)).toBe(3);

    expect(await calendar(space)).toEqual([`Changed ${week(1, 14)}`, `Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`]);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Changed"]);
    expect(await stored(id)).toEqual({
      title: "Changed",
      description: "Notes of first",
      startsAt: week(1, 14),
      recurringEventId: null,
      recurrenceId: null,
      recurrence: null,
      assignees: [space.user.id],
      tags: ["first"],
      // Week 3 had no change of its own: its comment stays with the series' item, out of sight as before.
      comments: ["At first", "Week 1"],
    });
    expect(await links.list({ itemId: id })).toHaveLength(1);
    expect(await items.get({ id: own })).toBeNull();
    expect((await stored(before)).comments).toEqual(["Week 2"]);
    expect((await stored(after)).comments).toEqual(["Week 4"]);
  });

  test("what the person changes while removing the repetition wins over the changed first date", async () => {
    const { space, id } = await prepared();
    await change(space, id, week(1), week(1, 14));

    await stopRepeating(space, id, { title: "Kickoff", startsAt: week(1, 16), endsAt: week(1, 17), allDay: false });

    expect((await calendar(space))[0]).toBe(`Kickoff ${week(1, 16)}`);
    expect(await calendar(space)).toHaveLength(3);
  });

  test("a deleted first date stays deleted when the repetition goes", async () => {
    const { space, id } = await prepared();
    expect(await remove(space, id, week(1), "this")).toEqual(done());

    await stopRepeating(space, id);

    // The next date was changed, so its changed version is the series' item now.
    expect(await calendar(space)).toEqual([`Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`]);
    expect(await rows(space)).toHaveLength(2);
    expect((await stored(id)).comments).toEqual(["Week 2"]);
  });

  test("an all-day series and a series across the change of the clocks keep their changed dates", async () => {
    installationZone = "Europe/Berlin";
    const dateConfig: DateContext = { timeZone: installationZone };
    const day = (date: string) => new Date(dates.zonedDateTimeToInstant(`${date}T00:00:00`, installationZone)).toISOString();
    const whole = await board();
    const id = await series(whole, {
      startsAt: day("2027-03-27"),
      endsAt: day("2027-03-28"),
      allDay: true,
      rrule: "FREQ=DAILY;COUNT=4",
      dateConfig,
    });
    await change(whole, id, day("2027-03-29"), day("2027-04-02"), dateConfig);
    await remove(whole, id, day("2027-03-28"), "this", dateConfig);
    expect(await calendar(whole, dateConfig)).toHaveLength(3);
    expect(await rows(whole)).toHaveLength(2);

    expect(await stopRepeating(whole, id)).toBe(1);

    expect(await calendar(whole, dateConfig)).toEqual([`Standup ${day("2027-03-27")}`, `Changed ${day("2027-04-02")}`]);
    expect(await rows(whole)).toEqual(["Changed", "Standup"]);

    // 09:00 in Berlin, before and after 28 March.
    const space = await board();
    const weekly = await series(space, { startsAt: "2027-03-23T08:00:00.000Z", dateConfig });
    await change(space, weekly, "2027-03-30T07:00:00.000Z", "2027-03-30T12:00:00.000Z", dateConfig);
    await remove(space, weekly, "2027-04-06T07:00:00.000Z", "this", dateConfig);
    await remove(space, weekly, "2027-03-23T08:00:00.000Z", "this", dateConfig);

    expect(await stopRepeating(space, weekly)).toBe(1);

    expect(await calendar(space, dateConfig)).toEqual(["Changed 2027-03-30T12:00:00.000Z"]);
    expect(await rows(space)).toEqual(["Changed"]);
  });

  test("the route and the Assistant say how many changed events stay", async () => {
    const route = await prepared();
    const token = await apiToken(route.space);
    const patch = async (body: unknown) => {
      const response = await spacesApi.request(`/${route.space.short_id}/items/${await shortId(route.id)}`, {
        method: "PATCH",
        headers: { ...caller(), authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as { keptEvents?: number };
    };
    expect((await patch({ title: "Renamed" })).keptEvents).toBeUndefined();
    expect((await patch({ recurrence: null })).keptEvents).toBe(2);

    const assistant = await prepared();
    const action = spacesCapabilities.actions["event.update"];
    const result = await action.run(
      action.input.parse({ itemId: await shortId(assistant.id), recurrence: null }),
      await capabilityContext(assistant.space),
    );
    expect(result.ok && result.data.summary).toContain("2 changed events stay as single events.");
  });

  test.each([
    { installation: "Europe/Berlin", zone: "Australia/Sydney", days: "MO,TU,WE,TH,FR", day: "2027-03-08", time: "09:00" },
    { installation: "UTC", zone: "Australia/Sydney", days: "MO,WE", day: "2027-03-08", time: "09:00" },
    { installation: "Europe/Berlin", zone: "America/New_York", days: "MO,WE", day: "2027-03-01", time: "19:00" },
  ])("$zone with $days in $installation: the first date stays on its day, changed or not", async (given) => {
    installationZone = given.installation;
    const dateConfig = { timeZone: given.zone };
    const start = local(given.zone, given.day, given.time).toISOString();
    for (const changed of [false, true]) {
      const space = await board();
      const id = await series(space, { startsAt: start, rrule: `FREQ=WEEKLY;BYDAY=${given.days};COUNT=10`, dateConfig });
      const moved = local(given.zone, given.day, "12:00").toISOString();
      if (changed) await change(space, id, start, moved, dateConfig);
      const last = (await calendar(space, dateConfig)).at(-1)!.slice("Standup ".length);
      await change(space, id, last, last, dateConfig);
      expect(await calendar(space, dateConfig)).toHaveLength(10);

      const result = await items.update({ id, data: { recurrence: null }, dateConfig });
      expect(result.ok).toBe(true);

      expect(await calendar(space, dateConfig)).toEqual([changed ? `Changed ${moved}` : `Standup ${start}`, `Changed ${last}`]);
      await sql`DELETE FROM spaces.items WHERE space_id = ${space.id}::uuid`;
    }
  });

  test("with only changed events left, the first of them is the item and no deleted date comes back", async () => {
    const space = await board();
    const id = await series(space);
    await change(space, id, week(4), week(4, 11));
    const shortened = await items.update({ id, data: { recurrence: { rrule: "FREQ=WEEKLY;COUNT=2", dtstart: week(1) } } });
    expect(shortened.ok).toBe(true);
    await remove(space, id, week(1), "this");
    await remove(space, id, week(2), "this");
    expect(await calendar(space)).toEqual([`Changed ${week(4, 11)}`]);

    await stopRepeating(space, id);

    expect(await calendar(space)).toEqual([`Changed ${week(4, 11)}`]);
    expect(await rows(space)).toEqual(["Changed"]);
  });

  test.each(["in a row", "at once"])("the same save twice %s changes nothing the second time", async (kind) => {
    for (const given of [
      { first: "moved", data: {}, expected: [`Changed ${week(1, 14)}`, `Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`] },
      { first: "deleted", data: {}, expected: [`Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`] },
      {
        first: "moved",
        data: { startsAt: week(1, 16), endsAt: week(1, 17), allDay: false },
        expected: [`Changed ${week(1, 16)}`, `Changed ${week(2, 11)}`, `Changed ${week(4, 11)}`],
      },
    ]) {
      const { space, id } = await prepared();
      if (given.first === "moved") await change(space, id, week(1), week(1, 14));
      else await remove(space, id, week(1), "this");
      expect(await calendar(space)).toHaveLength(given.first === "moved" ? 5 : 4);

      const save = () => stopRepeating(space, id, given.data);
      if (kind === "at once") await Promise.all([save(), save()]);
      else {
        await save();
        await save();
      }

      expect(await calendar(space)).toEqual(given.expected);
    }
  });

  test("each field sent as null while the repetition goes is cleared, and what is left out comes from the first date", async () => {
    for (const field of ["location", "url", "priority"] as const) {
      const { space, id } = await prepared();
      const own = await change(space, id, week(1), week(1, 14));
      const filled = await items.update({
        id: own,
        data: { description: "Notes", location: "Room 1", url: "https://example.test/room", priority: "high" },
      });
      expect(filled.ok).toBe(true);
      expect(await calendar(space)).toHaveLength(5);

      await stopRepeating(space, id, { [field]: null });

      expect(await calendar(space)).toHaveLength(3);
      const item = (await items.get({ id }))!;
      expect(item).toMatchObject({
        description: "Notes",
        location: "Room 1",
        url: "https://example.test/room",
        priority: "high",
        startsAt: week(1, 14),
        [field]: null,
      });
    }
  });

  // An event has both times or neither, which the database holds; one null alone is refused as before.
  test.each(["startsAt", "endsAt"] as const)("%s sent as null on its own is taken as sent and refused", async (field) => {
    const { space, id } = await prepared();
    await change(space, id, week(1), week(1, 14));
    const before = await calendar(space);

    await expect(items.update({ id, data: { recurrence: null, [field]: null } })).rejects.toThrow();

    expect(await calendar(space)).toEqual(before);
    expect(await rows(space)).toEqual(["Changed", "Changed", "Changed", "Standup"]);
  });

  test("a series turned into a task in one request keeps every changed event, also that of its first date", async () => {
    const { space, id } = await prepared();
    const own = await change(space, id, week(1), week(1, 14));
    expect(await calendar(space)).toHaveLength(5);

    expect(await stopRepeating(space, id, { startsAt: null, endsAt: null, deadline: "2027-03-05" })).toBe(3);

    expect(await items.get({ id })).toMatchObject({ title: "Standup", startsAt: null, endsAt: null, deadline: "2027-03-05" });
    const shown = await calendar(space);
    expect(shown.filter((event) => event.startsWith("Changed"))).toEqual([
      `Changed ${week(1, 14)}`,
      `Changed ${week(2, 11)}`,
      `Changed ${week(4, 11)}`,
    ]);
    expect(await items.get({ id: own })).toMatchObject({ recurringEventId: null });
  });

  test.each([{ allDay: false }, { allDay: true }])(
    "a start that is no day of the rule, all day $allDay: the first date the calendar shows stays",
    async ({ allDay }) => {
      // 2 March 2027 is a Tuesday, the rule has Mondays and Wednesdays.
      const at = (day: number, hour = allDay ? 0 : 9) => new Date(Date.UTC(2027, 2, day, hour)).toISOString();
      for (const given of [
        { first: "untouched", expected: `Standup ${at(3)}` },
        { first: "changed", expected: `Changed ${at(3, 12)}` },
        { first: "deleted", expected: `Standup ${at(8)}` },
      ]) {
        const space = await board();
        const id = await series(space, {
          startsAt: at(2),
          ...(allDay ? { endsAt: at(3), allDay } : {}),
          rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5",
        });
        await change(space, id, at(17), at(17, 12));
        if (given.first === "changed") await change(space, id, at(3), at(3, 12));
        if (given.first === "deleted") await remove(space, id, at(3), "this");
        expect(await calendar(space)).toHaveLength(given.first === "deleted" ? 4 : 5);

        await stopRepeating(space, id);

        expect(await calendar(space)).toEqual([given.expected, `Changed ${at(17, 12)}`]);
        await sql`DELETE FROM spaces.items WHERE space_id = ${space.id}::uuid`;
      }
    },
  );

  test("everything that refers to the changed first date goes along, or has a reason to go", async () => {
    // Every foreign key to an item. A new one has to say here what happens to it when two rows become one.
    const references = await sql<{ reference: string }[]>`
      SELECT key.conrelid::regclass::text || '.' || attribute.attname AS reference
      FROM pg_constraint key
      JOIN pg_attribute attribute ON attribute.attrelid = key.conrelid AND attribute.attnum = ANY(key.conkey)
      WHERE key.contype = 'f' AND key.confrelid = 'spaces.items'::regclass
      ORDER BY 1
    `;
    const goesAlong = [
      "spaces.activity_events.item_id",
      "spaces.comments.item_id",
      "spaces.item_assignees.item_id",
      "spaces.item_attachments.item_id",
      "spaces.item_checklist_entries.item_id",
      "spaces.item_links.item_id",
      "spaces.item_reactions.item_id",
      "spaces.item_resource_refs.item_id",
      "spaces.item_tags.item_id",
    ];
    // Claims, due times and dependencies belong to tasks; a create request only repeats the answer for the row it made;
    // the changed events leave the series.
    const stays = [
      "spaces.item_create_requests.item_id",
      "spaces.item_dependencies.blocker_item_id",
      "spaces.item_dependencies.item_id",
      "spaces.item_due_events.item_id",
      "spaces.items.recurring_event_id",
      "spaces.task_work.item_id",
    ];
    // With a row in one of these the repetition stays, so none can be there.
    const refuses = ["spaces.calendar_invitation_deliveries.item_id", "spaces.calendar_invitation_sources.item_id"];
    expect(references.map((row) => row.reference)).toEqual([...goesAlong, ...stays, ...refuses].toSorted());

    const { space, id } = await prepared();
    const own = await change(space, id, week(1), week(1, 14));
    await annotate(space, own, "all");
    await links.add({ itemId: own, spaceId: space.id, link: { url: "https://example.test/more" } });
    await sql`
      INSERT INTO spaces.item_resource_refs (item_id, resource_type, resource_id, label)
      VALUES (${own}::uuid, 'notebooks.note', 'Note01', 'Agenda')
    `;
    await sql`INSERT INTO spaces.item_reactions (item_id, emoji, user_id) VALUES (${own}::uuid, '👍', ${space.user.id}::uuid)`;
    await sql`
      INSERT INTO spaces.item_checklist_entries (short_id, item_id, label, rank) VALUES (${newShortId()}, ${own}::uuid, 'Room', 1024)
    `;
    await sql`
      INSERT INTO spaces.item_attachments (short_id, item_id, filename, mime_type, size_bytes, kind, content)
      VALUES (${newShortId()}, ${own}::uuid, 'plan.txt', 'text/plain', 4, 'file', ${Buffer.from("plan")})
    `;
    const counts = () =>
      Promise.all(
        goesAlong.map(async (reference) => {
          const table = reference.slice(0, reference.lastIndexOf("."));
          // Two activity entries of one person in one hour may be one.
          const [row] = await sql.unsafe<{ own: number; series: number }[]>(
            `SELECT COUNT(*) FILTER (WHERE item_id = $1)::int AS own, COUNT(*) FILTER (WHERE item_id = $2)::int AS series FROM ${table}`,
            [own, id],
          );
          return { reference, ...row! };
        }),
      );
    const before = await counts();
    for (const row of before) expect({ reference: row.reference, seeded: row.own > 0 }).toEqual({ reference: row.reference, seeded: true });
    expect(await calendar(space)).toHaveLength(5);

    await stopRepeating(space, id);

    expect(await calendar(space)).toHaveLength(3);
    for (const [index, after] of (await counts()).entries()) {
      const was = before[index]!;
      // The series' people and tags give way to those of the changed date, and its comments on other dates leave with
      // their events.
      const replaced = ["spaces.item_assignees", "spaces.item_tags", "spaces.comments"].includes(
        was.reference.slice(0, was.reference.lastIndexOf(".")),
      );
      expect({ reference: after.reference, own: after.own }).toEqual({ reference: was.reference, own: 0 });
      expect(after.series).toBeGreaterThanOrEqual(replaced ? was.own : was.own + was.series);
    }
  });

  test("a completed first date stays completed, at the time it was completed, with a done status and without", async () => {
    for (const withDone of [true, false]) {
      const { space, id } = await prepared();
      if (withDone)
        await sql`
          INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done) VALUES (${newShortId()}, ${space.id}::uuid, 'Done', 2048, true)
        `;
      const own = await change(space, id, week(1), week(1, 14));
      expect((await items.setCompleted({ id: own, completed: true })).ok).toBe(true);
      const before = (await items.get({ id: own }))!;
      setSystemTime(new Date("2027-03-05T08:00:00Z"));

      expect(await stopRepeating(space, id)).toBe(3);

      const { completedAt, columnId } = (await items.get({ id }))!;
      expect({ completedAt, columnId }).toEqual({ completedAt: before.completedAt, columnId: before.columnId });
      expect(await rows(space)).toEqual(["Changed", "Changed", "Changed"]);
    }
  });

  test("two people at the same time: nothing a second person writes at the series gets lost", async () => {
    const say = (space: Board, itemId: string, recurrenceId?: string) =>
      comments.create({
        requestId: crypto.randomUUID(),
        itemId,
        recurrenceId,
        author: { kind: "user", id: space.user.id },
        content: "Second person",
      });
    type Write = (space: Board, seriesId: string, firstId: string, otherId: string) => Promise<{ ok: boolean }>;
    const others: Record<string, Write> = {
      "a comment on the changed first date": (space, _id, own) => say(space, own),
      "a comment on a changed event": (space, _id, _own, other) => say(space, other),
      "a comment on the date of a changed event": (space, id) => say(space, id, week(2)),
      "a new title of the changed first date": (_space, _id, own) => items.update({ id: own, data: { title: "Second person" } }),
      "a new title of a changed event": (_space, _id, _own, other) => items.update({ id: other, data: { title: "Second person" } }),
      "one more changed event": (space, id) =>
        items.create({
          spaceId: space.id,
          createdBy: space.user.id,
          data: {
            columnId: space.columnId,
            title: "Second person",
            startsAt: week(3, 11),
            endsAt: week(3, 12),
            recurringEventId: id,
            recurrenceId: week(3),
          },
        }),
    };
    for (const [name, other] of Object.entries(others))
      for (const second of [false, true]) {
        const { space, id, before } = await prepared();
        const own = await change(space, id, week(1), week(1, 14));
        const removal = (): Promise<{ ok: boolean }> => items.update({ id, data: { recurrence: null } });
        const write = () => other(space, id, own, before);
        const results = await inLockOrder(
          (holder) => holder`SELECT id FROM spaces.items WHERE id = ANY(${`{${id},${own},${before}}`}::uuid[]) FOR UPDATE`,
          second ? [removal, write] : [write, removal],
        );

        const [removed, written] = second ? results : results.toReversed();
        expect({ name, second, removed: removed!.ok }).toEqual({ name, second, removed: true });
        // Whoever wrote is told that it failed, or it stands at an event that the calendar shows.
        const shown = await items.listCalendar({
          subject: { type: "user", userId: space.user.id },
          spaceId: space.id,
          from: "2027-01-01T00:00:00.000Z",
          to: "2027-12-01T00:00:00.000Z",
        });
        const said = await Promise.all(shown.map((event) => comments.list({ itemId: event.id })));
        const found =
          shown.filter((event) => event.title === "Second person").length +
          said.flatMap((page) => page.items).filter((comment) => comment.content === "Second person").length;
        expect({ name, second, found }).toEqual({ name, second, found: written!.ok ? 1 : 0 });
        expect(shown).toHaveLength((await rows(space)).length);
      }
  });

  // Invitations. The guests know an event by the calendar ID in the file.
  const mailboxId = "Box001";
  const identity = { id: "Sender", from: { name: "Organizer", address: "organizer@example.test" } };

  /** Sends an invitation as the event's details do, with Mail answering in place of the Mail app. */
  const invite = async (space: Board, itemId: string, method: "request" | "cancel" = "request") => {
    const listed = spyOn(mail, "listInvitationMailboxes").mockResolvedValue({
      ok: true,
      data: [{ id: mailboxId, name: "Post", identities: [identity] }],
    } as Awaited<ReturnType<typeof mail.listInvitationMailboxes>>);
    const calendars: string[] = [];
    const drafted = spyOn(mail, "createInvitationDraft").mockImplementation(async (input) => {
      calendars.push(input.calendar);
      return { ok: true, data: { mailboxId, draftId: newShortId() } };
    });
    try {
      const result = await createEventInvitationDraft({
        spaceId: space.id,
        itemId,
        requestAccess: testRequest(space.user.id),
        input: {
          idempotencyKey: crypto.randomUUID(),
          mailboxId,
          senderIdentityId: identity.id,
          method,
          attendees: [{ name: "Guest", address: "guest@example.test" }],
        },
        request: {},
      });
      if (!result.ok) throw new Error(result.error.message);
      return /\r\nUID:(.+)\r\n/u.exec(calendars[0]!)![1]!;
    } finally {
      listed.mockRestore();
      drafted.mockRestore();
    }
  };

  /** Attaches an invitation to a mail draft, the way Mail asks for it; answers the calendar ID in it. */
  const attach = async (space: Board, itemId: string) => {
    const result = await prepareEventInvitationAttachment({
      spaceId: space.id,
      itemId,
      requestAccess: testRequest(space.user.id),
      deliveryId: crypto.randomUUID(),
      mailboxId,
      draftId: newShortId(),
      senderIdentityId: identity.id,
      organizer: identity.from,
      attendees: [{ name: "Guest", address: "guest@example.test" }],
    });
    if (!result.ok) throw new Error(result.error.message);
    return /\r\nUID:(.+)\r\n/u.exec(result.data.calendar)![1]!;
  };

  /** Adds an invitation file from Mail, for a half hour. */
  const addFromMail = async (
    space: Board,
    file: { uid: string; method: "REQUEST" | "REPLY" | "CANCEL"; startsAt: string; sequence?: number; rrule?: string },
  ) => {
    const stamp = (moment: number) => new Date(moment).toISOString().replace(/[-:]|\.000/gu, "");
    const start = Date.parse(file.startsAt);
    const result = await importCalendarInvitation({
      input: {
        mailboxId,
        messageId: newShortId(),
        spaceId: space.id,
        calendar: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          `METHOD:${file.method}`,
          "BEGIN:VEVENT",
          `UID:${file.uid}`,
          `SEQUENCE:${file.sequence ?? 0}`,
          `DTSTART:${stamp(start)}`,
          `DTEND:${stamp(start + 30 * 60_000)}`,
          "SUMMARY:Organizer",
          ...(file.rrule ? [`RRULE:${file.rrule}`] : []),
          "ORGANIZER:mailto:organizer@example.test",
          "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@example.test",
          "END:VEVENT",
          "END:VCALENDAR",
          "",
        ].join("\r\n"),
        conversation: { ref: { type: "mail.conversation", id: "Conv01" }, label: "Planning" },
      },
      user: (await capabilityContext(space)).user,
      requestAccess: testRequest(space.user.id),
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };

  /** Every stored row of the Space that a removed repetition could touch, and what the calendar shows. */
  const everything = async (space: Board) => {
    const [stored] = await sql`
      WITH item AS (SELECT * FROM spaces.items WHERE space_id = ${space.id}::uuid)
      SELECT
        (SELECT jsonb_agg(to_jsonb(item) ORDER BY id) FROM item) AS items,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.id) FROM spaces.comments row JOIN item ON item.id = row.item_id) AS comments,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.item_id) FROM spaces.calendar_invitation_sources row JOIN item ON item.id = row.item_id) AS sources,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.idempotency_key) FROM spaces.calendar_invitation_deliveries row JOIN item ON item.id = row.item_id) AS deliveries,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.id) FROM spaces.activity_events row WHERE row.space_id = ${space.id}::uuid) AS activity
    `;
    return { stored, shown: await calendar(space) };
  };

  type Place = "series" | "first" | "other";
  type Involved = "live" | "cancelled" | "draft" | "answered" | "imported";
  /** A series with changed events and one invitation: at the series, at its changed first date, or at another changed event. */
  const involved = async (place: Place, state: Involved) => {
    if (state !== "imported") {
      const { space, id, before } = await prepared();
      const own = await change(space, id, week(1), week(1, 14));
      const itemId = { series: id, first: own, other: before }[place];
      if (state === "draft") await attach(space, itemId);
      else {
        const uid = await invite(space, itemId);
        if (state === "cancelled") await invite(space, itemId, "cancel");
        if (state === "answered") {
          // An answer without the rule would end the series by itself.
          const rrule = place === "series" ? "FREQ=WEEKLY;COUNT=5" : undefined;
          await addFromMail(space, { uid, method: "REPLY", startsAt: week(1), rrule });
        }
      }
      return { space, id };
    }
    if (place === "series") {
      const space = await board();
      const rrule = "FREQ=WEEKLY;COUNT=5";
      const { itemId: id } = await addFromMail(space, { uid: "Other1@example.test", method: "REQUEST", startsAt: week(1), rrule });
      for (const number of [1, 2, 4]) await change(space, id, week(number), week(number, 14));
      return { space, id };
    }
    const { space, id } = await prepared();
    const date = place === "first" ? week(1) : week(5);
    const { itemId } = await addFromMail(space, { uid: "Other1@example.test", method: "REQUEST", startsAt: date });
    const linked = await items.update({ id: itemId, data: { recurringEventId: id, recurrenceId: date } });
    if (!linked.ok) throw new Error(linked.error);
    return { space, id };
  };

  const states: Involved[] = ["live", "cancelled", "draft", "answered", "imported"];
  test.each((["series", "first", "other"] as const).flatMap((place) => states.map((state) => ({ place, state }))))(
    "$state invitation, $place: the repetition stays and nothing of the save is stored",
    async ({ place, state }) => {
      const { space, id } = await involved(place, state);
      const before = await everything(space);
      expect(before.stored.sources).toHaveLength(1);

      for (const data of [
        { title: "Renamed", startsAt: week(1, 16), endsAt: week(1, 17) },
        { title: "Renamed", startsAt: null, endsAt: null, deadline: "2027-03-05" },
      ]) {
        const refused = await items.update({ id, data: { ...data, recurrence: null } });
        expect(refused).toMatchObject({ ok: false, status: 409 });
        expect(await everything(space)).toEqual(before);
      }
    },
  );

  test("an invitation at a changed event that was deleted does not count", async () => {
    const { space, id, before } = await prepared();
    await invite(space, before);
    // The row of a date can stay when someone sends a list of deleted dates that names it.
    const rule = { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: week(1), exdate: [week(2)] };
    expect((await items.update({ id, data: { recurrence: rule } })).ok).toBe(true);
    const shown = ["Standup", "Standup", "Changed", "Standup"];
    expect((await calendar(space)).map((event) => event.split(" ")[0]!)).toEqual(shown);

    expect(await stopRepeating(space, id)).toBe(1);

    expect(await calendar(space)).toEqual([`Standup ${week(1)}`, `Changed ${week(4, 11)}`]);
  });

  /** Sends one request the way a person's browser or a program does, and the way the Assistant does. */
  const clients = async (space: Board) => {
    const token = await apiToken(space);
    const context = await capabilityContext(space);
    const http = async (locale: string, method: "PATCH" | "DELETE", itemId: string, body?: unknown) => {
      const response = await spacesApi.request(`/${space.short_id}/items/${await shortId(itemId)}`, {
        method,
        headers: { ...caller(), authorization: `Bearer ${token}`, "accept-language": locale, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, message: ((await response.json()) as { message?: string }).message };
    };
    const assistant = async (locale: string, itemId: string, body: object) => {
      const action = spacesCapabilities.actions["event.update"];
      const result = await action.run(action.input.parse({ itemId: await shortId(itemId), ...body }), { ...context, locale });
      return result.ok ? { status: 200, message: undefined } : { status: result.error.status, message: result.error.message };
    };
    const assistantDeletes = async (itemId: string) => {
      const action = spacesCapabilities.actions["item.delete"];
      const result = await action.run(action.input.parse({ itemId: await shortId(itemId) }), context);
      if (!result.ok) throw new Error(result.error.message);
    };
    return { http, assistant, assistantDeletes };
  };

  const stays = {
    en: (days: string) =>
      `The repetition was not removed and nothing was saved, because the series or an event changed on its own has or had an invitation. Give the series an end instead, or first delete the events changed on their own: ${days}. Everything in them is deleted too, also notes and comments.`,
    de: (days: string) =>
      `Die Wiederholung wurde nicht entfernt und nichts wurde gespeichert, weil es zur Serie oder zu einem einzeln geänderten Termin eine Einladung gibt oder gab. Gib der Serie stattdessen ein Ende oder lösche zuerst die einzeln geänderten Termine: ${days}. Alles darin wird mitgelöscht, auch Notizen und Kommentare.`,
  };

  test("HTTP and the Assistant say the same sentence, and both ways it names work", async () => {
    for (const way of ["http", "assistant"] as const) {
      const { space, id, before, after } = await prepared();
      const uid = await invite(space, id);
      const guest = await invite(space, before);
      expect(guest).not.toBe(uid);
      const send = await clients(space);
      const update = (locale: string, body: object) =>
        way === "http" ? send.http(locale, "PATCH", id, body) : send.assistant(locale, id, body);
      expect(await update("en", { title: "Renamed", recurrence: null })).toEqual({
        status: 409,
        message: stays.en("Mar 9, 2027 and Mar 23, 2027"),
      });
      expect(await update("de", { recurrence: null })).toEqual({ status: 409, message: stays.de("9. März 2027 und 23. März 2027") });

      // Give the series an end instead.
      expect((await update("en", { recurrence: { rrule: "FREQ=WEEKLY;UNTIL=20270318T000000Z", dtstart: week(1) } })).status).toBe(200);
      expect(await calendar(space)).toEqual([
        `Standup ${week(1)}`,
        `Changed ${week(2, 11)}`,
        `Standup ${week(3)}`,
        `Changed ${week(4, 11)}`,
      ]);

      // Or first delete the events changed on their own.
      for (const itemId of [before, after])
        if (way === "http") expect((await send.http("en", "DELETE", itemId)).status).toBe(200);
        else await send.assistantDeletes(itemId);
      expect((await update("en", { recurrence: null })).status).toBe(200);
      expect(await calendar(space)).toEqual([`Standup ${week(1)}`]);
      expect(await invite(space, id, "cancel")).toBe(uid);
    }
  });

  test("the Assistant and HTTP name a repetition or a start that is another one by now before the invitation, and change nothing", async () => {
    for (const change of ["shorter", "removed", "moved"] as const) {
      const { space, id } = await prepared();
      const send = await clients(space);
      const read = { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: week(1) };
      const later: Record<typeof change, UpdateItem> = {
        shorter: { recurrence: { rrule: "FREQ=WEEKLY;COUNT=4", dtstart: week(1) } },
        removed: { recurrence: null },
        moved: { startsAt: week(1, 14), endsAt: week(1, 15) },
      };
      expect((await items.update({ id, data: later[change] })).ok).toBe(true);
      await invite(space, id);
      const before = await everything(space);
      expect(before.shown).toHaveLength({ shorter: 4, removed: 3, moved: 5 }[change]);
      for (const body of [
        // Removing the repetition works from any start; the invitation is named then.
        ...(change === "moved" ? [] : [{ recurrence: null }]),
        { recurrence: { ...read, rrule: "FREQ=WEEKLY;COUNT=8" } },
        { startsAt: week(1, 10), endsAt: week(1, 11) },
      ]) {
        const old = { ...body, expectedRecurrence: read };
        const said = { status: 409, message: "Start or repetition changed; reload and review the current event" };
        for (const answer of [await send.assistant("en", id, old), await send.http("en", "PATCH", id, old)]) expect(answer).toEqual(said);
        expect(await everything(space)).toEqual(before);
      }
    }
  });

  test("the sentence names the days as the person sees them, five at most, and says when the whole series goes", async () => {
    installationZone = "Europe/Berlin";
    const space = await board();
    // 23:30 in Berlin is the next morning in Sydney.
    const at = (day: number) => new Date(Date.UTC(2027, 2, day, 22, 30)).toISOString();
    const id = await series(space, { startsAt: at(2), rrule: "FREQ=DAILY;COUNT=7" });
    for (let day = 2; day < 9; day++) await change(space, id, at(day), at(day));
    await invite(space, id);
    const refused = await items.update({ id, data: { recurrence: null }, dateConfig: { timeZone: "Australia/Sydney" } });
    if (refused.ok) throw new Error("The repetition was removed");
    expect(spacesApiErrorMessage(409, "en", refused.error)).toBe(
      `${stays.en("Mar 3, 2027, Mar 4, 2027, Mar 5, 2027, Mar 6, 2027, Mar 7, 2027, and 2 more")} The series has no other event left and is deleted with the last of them.`,
    );
    expect(spacesApiErrorMessage(409, "de", refused.error)).toBe(
      `${stays.de("3. März 2027, 4. März 2027, 5. März 2027, 6. März 2027, 7. März 2027 und 2 weitere")} Andere Termine hat die Serie nicht mehr, sie wird mit dem letzten gelöscht.`,
    );
    const rest = await sql<{ id: string }[]>`SELECT id FROM spaces.items WHERE recurring_event_id = ${id}::uuid`;
    for (const row of rest) expect((await deleteItem(space, row.id)).ok).toBe(true);
    expect(await rows(space)).toEqual([]);
  });

  test("without a changed event an invited series stops repeating, and its guests get the cancellation under the ID they know", async () => {
    for (const first of ["untouched", "deleted"]) {
      const space = await board();
      const id = await series(space);
      if (first === "deleted") await remove(space, id, week(1), "this");
      const uid = await invite(space, id);

      expect(await stopRepeating(space, id)).toBeUndefined();

      // The event stays at the start of the series.
      expect(await calendar(space)).toEqual([`Standup ${week(1)}`]);
      expect(await attach(space, id)).toBe(uid);
      expect(await invite(space, id, "cancel")).toBe(uid);
    }
  });

  test("an organizer's update that no longer repeats changes only the item of the series", async () => {
    const { space, id } = await involved("series", "imported");
    const { stored: before } = await everything(space);
    const changed = (row: { recurring_event_id: string | null }) => row.recurring_event_id !== null;

    const file = { uid: "Other1@example.test", method: "REQUEST" as const, startsAt: week(1, 8) };
    expect((await addFromMail(space, { ...file, sequence: 1 })).outcome).toBe("updated");

    // Keeping the changed events here is a point of its own in #6790.
    const { stored: after, shown } = await everything(space);
    expect(shown).toEqual([`Organizer ${week(1, 8)}`]);
    expect(after.items.filter(changed)).toEqual(before.items.filter(changed));
    expect(after.sources).toMatchObject([{ item_id: id, calendar_uid: file.uid, sequence: 1, method: "request" }]);
  });

  test.each((["series", "first", "other"] as const).flatMap((place) => [invite, attach].map((send) => ({ place, way: send.name, send }))))(
    "two connections, $way at $place: the invitation keeps the repetition, or belongs to an event that stays",
    async ({ place, send }) => {
      for (const removalFirst of [false, true]) {
        const { space, id, before } = await prepared();
        const own = await change(space, id, week(1), week(1, 14));
        const itemId = { series: id, first: own, other: before }[place];
        const known = `${await shortId(itemId)}@spaces.cloud`;
        const removal = async () => (await items.update({ id, data: { recurrence: null } })).ok;
        const sending = () =>
          send(space, itemId).then(
            (uid) => uid === known,
            () => false,
          );

        const results = await inLockOrder(
          (holder) => holder`SELECT id FROM spaces.items WHERE id = ${itemId}::uuid FOR UPDATE`,
          removalFirst ? [removal, sending] : [sending, removal],
        );
        const [removed, sent] = removalFirst ? results : results.toReversed();

        // The changed first date is gone once the repetition is: its invitation is refused, and no guest gets one.
        expect({ removalFirst, removed, sent }).toEqual({ removalFirst, removed: removalFirst, sent: !removalFirst || place !== "first" });
        expect(await calendar(space)).toHaveLength(removalFirst ? 3 : 5);
        const { stored } = await everything(space);
        expect(stored.sources?.map((row: { item_id: string }) => row.item_id) ?? []).toEqual(sent ? [itemId] : []);
        if (sent) expect(await invite(space, itemId, "cancel")).toBe(known);
      }
    },
  );
});
