import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { dates } from "@k2b/stdlib";
import { createRoot } from "solid-js";
import type { SpaceItem, UpdateItem } from "@/contracts";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import spacesApi from "../api";
import { createItemDraft } from "../frontend/[id]/_components/shared/item-form/draft";
import { newShortId } from "../lib/short-id";
import * as items from "./items";

/**
 * Two people change one series. The first has its form open, or an old calendar page, while the second changes the
 * series; then the first saves. The form is the app's own draft, so a test sends what the browser sends.
 */
const suite = databaseSuite();
setDefaultTimeout(60_000);

const BERLIN = "Europe/Berlin";
const NOW = "2027-02-22T08:00:00Z";
/** Every request comes from an address of its own, so that the many of a test do not reach the request limit. */
let requests = 0;
const address = () => {
  requests += 1;
  return `10.${(requests >> 16) & 255}.${(requests >> 8) & 255}.${requests & 255}`;
};
const created = { spaces: [] as string[], accounts: [] as string[], users: [] as string[], invited: new Map<string, string>() };
afterEach(async () => {
  setSystemTime();
  created.invited.clear();
  for (const id of created.spaces.splice(0)) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
  for (const id of created.accounts.splice(0)) {
    await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  }
  for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
});

/** A moment on the clock of Berlin. */
const at = (day: string, time = "09:00") => dates.zonedDateTimeToInstant(`${day}T${time}:00`, BERLIN, { disambiguation: "compatible" });
const instant = (day: string, time?: string) => new Date(at(day, time)).toISOString();

type Answer = { status: number; body: SpaceItem & { code?: string } };

const twoPeople = async () => {
  setSystemTime(new Date(NOW));
  const [space] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Two people') RETURNING id, short_id
  `;
  created.spaces.push(space!.id);
  const [column] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024)
    RETURNING id, short_id
  `;
  const person = async () => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`Old form ${newShortId()}`}, 'agent') RETURNING id
    `;
    created.accounts.push(account!.id);
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id
    `;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const token = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: "old-form",
      scopes: ["read", "write"],
    });
    if (!token.ok) throw new Error(token.error.message);
    return async (method: string, path: string, body?: unknown, timeZone = BERLIN): Promise<Answer> => {
      const response = await spacesApi.request(`/${space!.short_id}/items${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token.data.token}`,
          "content-type": "application/json",
          "x-forwarded-for": address(),
          cookie: `cloud.timezone=${encodeURIComponent(timeZone)}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
  };
  const [first, second] = [await person(), await person()];

  /** A series, or with `rrule: null` a single event; 9 to 10 in Berlin unless it says otherwise. */
  const series = async (rrule: string | null, startsAt = instant("2027-03-01"), endsAt?: string, allDay = false) => {
    const answer = await first("POST", "", {
      columnId: column!.short_id,
      title: "Stand-up",
      startsAt,
      endsAt: endsAt ?? new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
      allDay,
      ...(rrule ? { recurrence: { rrule, dtstart: startsAt } } : {}),
    });
    expect(answer.status).toBe(200);
    return answer.body;
  };
  /** Changes one date of a series on its own, as the calendar does. */
  const change = async (id: string, recurrenceId: string, startsAt: string) => {
    const answer = await second("POST", "", {
      columnId: column!.short_id,
      title: "Changed",
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
      recurringEventId: id,
      recurrenceId,
    });
    expect(answer.status).toBe(200);
  };
  /** An invitation as its mail saves it: the first one adds the event, a later one with the item's ID replaces it. */
  const invitation = async (recurrenceRule: string | null, itemId: string | null = null, startsAt = instant("2027-03-01")) => {
    if (!created.users.length) {
      const [user] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile) VALUES (${`old-form-${newShortId()}`}, 'local', 'user') RETURNING id
      `;
      created.users.push(user!.id);
    }
    const shortId = newShortId();
    const saved = await sql.begin((db) =>
      items.persistCalendarEvent({
        db,
        spaceId: space!.id,
        itemId: itemId && created.invited.get(itemId)!,
        createdBy: created.users[0]!,
        completed: false,
        shortId,
        data: {
          title: "Invitation",
          description: null,
          location: null,
          url: null,
          startsAt,
          endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
          allDay: false,
          recurrenceRule,
        },
      }),
    );
    if (!saved.ok) throw new Error(saved.error);
    if (!itemId) created.invited.set(shortId, saved.data.id);
    return itemId ?? shortId;
  };
  /** The form as it opens now; `changes` is what a save of it sends. */
  const openForm = async (id: string, timeZone = BERLIN) => {
    const { body: item } = await first("GET", `/${id}`);
    return createRoot(() =>
      createItemDraft(
        {
          space: { id: space!.short_id, name: "Two people", color: "#3b82f6" },
          item,
          columns: [],
          onSubmit: () => undefined,
          onCancel: () => undefined,
        },
        { locale: "en", timeZone },
      ),
    );
  };
  const read = async (id: string) => (await second("GET", `/${id}`)).body;
  /** What everybody sees, as "title day time" on the clock of Berlin. */
  const calendar = async (to = "2027-05-01T00:00:00.000Z") =>
    (
      await items.listCalendar({
        subject: { type: "service_account", serviceAccountId: created.accounts.at(-1)! },
        spaceId: space!.id,
        from: "2027-02-01T00:00:00.000Z",
        to,
        dateConfig: { timeZone: BERLIN },
      })
    ).map((event) => `${event.title} ${dates.instantToZonedInput(event.startsAt!, BERLIN).slice(5).replace("T", " ")}`);
  return { first, second, series, change, invitation, openForm, read, calendar, spaceId: space!.id };
};
type Form = Awaited<ReturnType<Awaited<ReturnType<typeof twoPeople>>["openForm"]>>;

/** The whole series moved by dragging one of its events: the calendar sends the new times and the repetition it showed. */
const dragSeries = (shown: SpaceItem, by: number): UpdateItem => ({
  startsAt: new Date(Date.parse(shown.startsAt!) + by).toISOString(),
  endsAt: new Date(Date.parse(shown.endsAt!) + by).toISOString(),
  allDay: shown.allDay,
  expectedRecurrence: shown.recurrence,
});
const HOUR = 3_600_000;
const refused = { status: 409, body: { code: "RECURRENCE_CONFLICT" } };

suite("saving from an old form of a series", () => {
  test("a new end does not bring a removed repetition back", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "8" });

    const other = await openForm(id);
    other.setRepeat({ choice: "never" });
    expect((await second("PATCH", `/${id}`, other.changes())).status).toBe(200);
    const before = await calendar();

    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    expect((await read(id)).recurrence).toBeNull();
    expect(await calendar()).toEqual(before);
  });

  test("a new title or place never touches the repetition, whatever happened to it", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    for (const recurrence of [null, { rrule: "FREQ=DAILY;COUNT=3", dtstart: instant("2027-03-01") }]) {
      const { id } = await series("FREQ=WEEKLY;COUNT=5");
      const old = await openForm(id);
      old.setFields({ title: "New title", place: "Hall 1" });
      expect((await second("PATCH", `/${id}`, { recurrence })).status).toBe(200);
      const before = await calendar();
      expect(old.changes()).toEqual({ title: "New title", location: "Hall 1" });
      expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
      expect(await read(id)).toMatchObject({ title: "New title", location: "Hall 1", recurrence });
      expect((await calendar()).map((line) => line.replace("New title", "Stand-up")).sort()).toEqual(
        before.map((line) => line.replace("New title", "Stand-up")).sort(),
      );
    }
  });

  test("dragging the entire series from an old calendar does not move the event that is left", async () => {
    const { first, second, series, read, calendar } = await twoPeople();
    const shown = await series("FREQ=WEEKLY;COUNT=5");
    expect((await second("PATCH", `/${shown.id}`, { recurrence: null })).status).toBe(200);
    const before = await calendar();
    expect(await first("PATCH", `/${shown.id}`, dragSeries(shown, HOUR))).toMatchObject(refused);
    expect(await calendar()).toEqual(before);
    expect((await read(shown.id)).startsAt).toBe(shown.startsAt);
  });

  test("dragging a single event does not move a series that somebody made of it meanwhile", async () => {
    const { first, second, series, calendar } = await twoPeople();
    const shown = await series(null);
    expect((await second("PATCH", `/${shown.id}`, { recurrence: { rrule: "FREQ=WEEKLY;COUNT=3", dtstart: shown.startsAt } })).status).toBe(
      200,
    );
    const before = await calendar();
    expect(await first("PATCH", `/${shown.id}`, dragSeries(shown, HOUR))).toMatchObject(refused);
    expect(await calendar()).toEqual(before);
  });

  test("of two removals at the same moment one is saved, and of a removal and a new end as well", async () => {
    const { first, second, series, openForm, read } = await twoPeople();
    for (const mine of [{ choice: "never" }, { ends: "after", count: "8" }] as const)
      for (let round = 0; round < 5; round++) {
        const { id } = await series("FREQ=WEEKLY;COUNT=5");
        const [one, two] = [await openForm(id), await openForm(id)];
        one.setRepeat(mine);
        two.setRepeat({ choice: "never" });
        const answers = await Promise.all([first("PATCH", `/${id}`, one.changes()), second("PATCH", `/${id}`, two.changes())]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
        expect(answers.find((answer) => answer.status === 409)).toMatchObject(refused);
        const saved = answers.find((answer) => answer.status === 200)!;
        expect((await read(id)).recurrence).toEqual(saved.body.recurrence);
      }
  });

  test("a series that was split, shortened, or got another interval keeps that", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    const start = instant("2027-03-01");
    const cut = instant("2027-03-15");
    for (const change of [
      (id: string) =>
        second("POST", `/${id}/recurrence/split`, {
          recurrenceId: cut,
          startsAt: instant("2027-03-15", "11:00"),
          endsAt: instant("2027-03-15", "12:00"),
          allDay: false,
        }),
      (id: string) => second("POST", `/${id}/recurrence/remove`, { recurrenceId: cut, scope: "following" }),
      (id: string) => second("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=DAILY;COUNT=5", dtstart: start } }),
      (id: string) => second("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=WEEKLY;COUNT=4", dtstart: start } }),
    ]) {
      const { id } = await series("FREQ=WEEKLY;COUNT=5");
      const old = await openForm(id);
      old.setRepeat({ ends: "never" });
      expect((await change(id)).status).toBe(200);
      const [before, rule] = [await calendar(), (await read(id)).recurrence];
      expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
      expect((await read(id)).recurrence).toEqual(rule);
      expect(await calendar()).toEqual(before);
    }
  });

  test("a new time from an old form moves no series that changed, and the current one after the person saw it", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    const old = await openForm(id);
    old.time.setStart("2027-03-02T10:00");
    expect((await second("PATCH", `/${id}`, { recurrence: null })).status).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    expect(await calendar()).toEqual(["Stand-up 03-01 09:00"]);

    old.readRepeat((await read(id)).recurrence);
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual(["Stand-up 03-02 10:00"]);
  });

  test("after the person saw the current repetition, theirs replaces it", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "2" });
    expect((await second("PATCH", `/${id}`, { recurrence: null })).status).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    old.readRepeat((await read(id)).recurrence);
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual(["Stand-up 03-01 09:00", "Stand-up 03-08 09:00"]);
  });

  test("an organizer's update by mail replaces the event as before, and an old form does not undo it", async () => {
    const { first, invitation, openForm, read, calendar } = await twoPeople();
    const id = await invitation("COUNT=4;BYDAY=MO;FREQ=WEEKLY");
    const old = await openForm(id);
    old.setRepeat({ ends: "never" });
    // Someone in the Space changes the series, and the organizer makes it one event again.
    expect((await first("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=DAILY;COUNT=3", dtstart: instant("2027-03-01") } })).status).toBe(
      200,
    );
    await invitation(null, id);
    expect((await read(id)).recurrence).toBeNull();
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    expect(await calendar()).toEqual(["Invitation 03-01 09:00"]);
    // The same invitation once more, at another time, leaves the repetition as somebody read it.
    const again = await invitation("FREQ=WEEKLY;UNTIL=20270315");
    const open = await openForm(again);
    open.setRepeat({ choice: "never" });
    await invitation("UNTIL=20270315;FREQ=WEEKLY;INTERVAL=1", again, instant("2027-03-01", "10:00"));
    expect((await first("PATCH", `/${again}`, open.changes())).status).toBe(200);
  });

  test("a program that names no repetition is served as before", async () => {
    const { first, second, series, read } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    expect((await second("PATCH", `/${id}`, { recurrence: null })).status).toBe(200);
    const recurrence = { rrule: "FREQ=WEEKLY;COUNT=2", dtstart: instant("2027-03-01") };
    expect((await first("PATCH", `/${id}`, { recurrence })).status).toBe(200);
    expect((await read(id)).recurrence).toMatchObject(recurrence);
  });
});

/** The rules that the form writes, a split and a deletion leave, and an invitation brings. */
const RULES = [
  "FREQ=DAILY",
  "FREQ=WEEKLY;COUNT=5",
  "FREQ=WEEKLY;BYDAY=MO",
  "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH,MO;UNTIL=20270425T215959Z",
  "FREQ=WEEKLY;UNTIL=20270425",
  "BYDAY=MO,WE;INTERVAL=1;FREQ=WEEKLY;UNTIL=20270425T070000Z",
  "freq=weekly;byday=mo,fr",
  "FREQ=MONTHLY;UNTIL=20270801T220000Z",
  "FREQ=YEARLY;INTERVAL=1",
];

suite("saving from an old form of a series that repeats as it did", () => {
  const edits: Record<string, (form: Form) => void> = {
    end: (form) => form.setRepeat({ ends: "after", count: "3" }),
    removal: (form) => form.setRepeat({ choice: "never" }),
    time: (form) => form.time.setStart(`${form.time.firstDay()}T10:30`),
    day: (form) => form.time.setDay("2027-03-03"),
    "whole days": (form) => form.time.setAllDay(!form.time.allDay()),
  };

  test("is never refused, for any rule, from any time zone", async () => {
    const { first, series, openForm } = await twoPeople();
    const wrong: string[] = [];
    for (const rrule of RULES)
      for (const zone of [BERLIN, "America/New_York", "Pacific/Auckland"])
        for (const allDay of [false, true])
          for (const [name, edit] of Object.entries(edits)) {
            const { id } = allDay
              ? await series(rrule, instant("2027-03-01", "00:00"), instant("2027-03-02", "00:00"), true)
              : await series(rrule);
            const form = await openForm(id, zone);
            edit(form);
            const answer = await first("PATCH", `/${id}`, form.changes(), zone);
            if (answer.status !== 200)
              wrong.push(`${rrule} ${zone} ${allDay ? "all day " : ""}${name}: ${answer.status} ${answer.body.code}`);
          }
    expect(wrong).toEqual([]);
  }, 300_000);

  test("is not refused after a change that leaves the repetition: a title, a deleted date, a changed date, another time", async () => {
    const { first, second, series, change, openForm, read } = await twoPeople();
    const third = instant("2027-03-15");
    for (const rrule of ["FREQ=WEEKLY;COUNT=9", "FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;BYDAY=MO;UNTIL=20270425"])
      for (const meanwhile of [
        (item: SpaceItem) => second("PATCH", `/${item.id}`, { title: "Another title" }),
        (item: SpaceItem) => second("POST", `/${item.id}/recurrence/remove`, { recurrenceId: third, scope: "this" }),
        (item: SpaceItem) => change(item.id, third, instant("2027-03-15", "14:00")),
        (item: SpaceItem) => second("PATCH", `/${item.id}`, dragSeries(item, 2 * HOUR)),
        async (item: SpaceItem) => {
          const form = await openForm(item.id);
          form.time.setStart("2027-03-01T23:30");
          return second("PATCH", `/${item.id}`, form.changes());
        },
      ])
        for (const edit of [edits.end!, edits.removal!, edits.time!]) {
          const item = await series(rrule);
          const old = await openForm(item.id);
          edit(old);
          await meanwhile(item);
          const answer = await first("PATCH", `/${item.id}`, old.changes());
          expect({ rrule, meanwhile: String(meanwhile), status: answer.status }).toMatchObject({ status: 200 });
          expect(await read(item.id)).toMatchObject({ id: item.id });
        }
  }, 120_000);

  test("moving a series twice from the same page works, also across a change of the clock and to another weekday", async () => {
    const { first, series } = await twoPeople();
    for (const rrule of RULES) {
      const shown = await series(rrule);
      for (const by of [24 * HOUR, 30 * HOUR, 28 * 24 * HOUR])
        expect({ rrule, by, status: (await first("PATCH", `/${shown.id}`, dragSeries(shown, by))).status }).toEqual({
          rrule,
          by,
          status: 200,
        });
    }
  });

  test("a series across a change of the clock keeps its hour and its last day after a new time", async () => {
    const { first, series, openForm, calendar } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;UNTIL=20270404T215959Z", instant("2027-03-15"));
    const form = await openForm(id);
    form.time.setStart("2027-03-15T23:30");
    const changes = form.changes();
    // The person changed no repetition, so none is sent.
    expect(changes).not.toHaveProperty("recurrence");
    expect((await first("PATCH", `/${id}`, changes)).status).toBe(200);
    expect(await calendar()).toEqual(["Stand-up 03-15 23:30", "Stand-up 03-22 23:30", "Stand-up 03-29 23:30"]);
    const after = await openForm(id);
    expect(after.repeat).toMatchObject({ ends: "on", until: "2027-04-04" });
  });
});
