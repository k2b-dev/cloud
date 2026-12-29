import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { dates } from "@k2b/stdlib";
import { createRoot } from "solid-js";
import type { SpaceItem, UpdatedSpaceItem, UpdateItem } from "@/contracts";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import spacesApi from "../api";
import { createItemDraft } from "../frontend/[id]/_components/shared/item-form/draft";
import type { RepeatDraft } from "../frontend/[id]/_components/shared/item-form/repeat";
import { newShortId } from "../lib/short-id";
import * as comments from "./comments";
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

type Answer = { status: number; body: UpdatedSpaceItem & { code?: string; message?: string } };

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
  const change = async (id: string, recurrenceId: string, startsAt: string, fields: { title?: string; description?: string } = {}) => {
    const answer = await second("POST", "", {
      columnId: column!.short_id,
      title: "Changed",
      ...fields,
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
      recurringEventId: id,
      recurrenceId,
    });
    expect(answer.status).toBe(200);
    return answer.body;
  };
  const internalId = async (id: string) => (await sql<{ id: string }[]>`SELECT id FROM spaces.items WHERE short_id = ${id}`)[0]!.id;
  const comment = async (id: string, content: string) => {
    const said = await comments.create({
      requestId: crypto.randomUUID(),
      itemId: await internalId(id),
      author: { kind: "service_account", id: created.accounts.at(-1)! },
      content,
    });
    if (!said.ok) throw new Error(said.error);
  };
  /** Marks that the event has an invitation, as sending one or adding one from Mail does. */
  const invited = async (id: string) =>
    sql`
      INSERT INTO spaces.calendar_invitation_sources (item_id, mailbox_id, calendar_uid, method)
      VALUES (${await internalId(id)}::uuid, 'Box001', ${`${id}@spaces.cloud`}, 'request')
    `;
  /** Every stored event, comment, invitation and line of the history of the Space. */
  const stored = async () => {
    const [row] = await sql`
      WITH item AS (SELECT * FROM spaces.items WHERE space_id = ${space!.id}::uuid)
      SELECT
        (SELECT jsonb_agg(to_jsonb(item) ORDER BY id) FROM item) AS items,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.id) FROM spaces.comments row JOIN item ON item.id = row.item_id) AS comments,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.item_id) FROM spaces.calendar_invitation_sources row JOIN item ON item.id = row.item_id) AS sources,
        (SELECT jsonb_agg(to_jsonb(row) ORDER BY row.id) FROM spaces.activity_events row WHERE row.space_id = ${space!.id}::uuid) AS activity
    `;
    return row;
  };
  /** The comments that open with an event. */
  const said = async (id: string) => (await comments.list({ itemId: await internalId(id) })).items.map((entry) => entry.content).sort();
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
  return { first, second, series, change, comment, said, invited, stored, invitation, openForm, read, calendar, spaceId: space!.id };
};
type Form = Awaited<ReturnType<Awaited<ReturnType<typeof twoPeople>>["openForm"]>>;

/** The whole series moved by dragging one of its events: the calendar reads it, and sends new times and that repetition. */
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

    old.load(await read(id));
    expect(old.changes()).toEqual({});
    old.time.setStart("2027-03-02T10:00");
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual(["Stand-up 03-02 10:00"]);
  });

  test("after the form shows the current repetition, one that the person sets there replaces it", async () => {
    const { first, second, series, openForm, read, calendar } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "2" });
    expect((await second("PATCH", `/${id}`, { recurrence: null })).status).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    old.load(await read(id));
    expect(old.changes()).toEqual({});
    old.setRepeat({ choice: "weekly", ends: "after", count: "2" });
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

suite("the repetition of a series with changed dates, removed by one of two people", () => {
  /** Mondays from 1 to 29 March at 09:00, with 8 and 22 March changed on their own; one has a note and a comment. */
  const withChanges = async (rrule = "FREQ=WEEKLY;COUNT=5") => {
    const people = await twoPeople();
    const shown = await people.series(rrule);
    const noted = await people.change(shown.id, instant("2027-03-08"), instant("2027-03-08", "11:00"), { description: "Bring the plan" });
    await people.comment(noted.id, "I will be late");
    const other = await people.change(shown.id, instant("2027-03-22"), instant("2027-03-22", "11:00"));
    /** The second person removes the repetition in the form. */
    const stop = async () => {
      const form = await people.openForm(shown.id);
      form.setRepeat({ choice: "never" });
      return people.second("PATCH", `/${shown.id}`, form.changes());
    };
    return { ...people, shown, id: shown.id, noted, other, stop };
  };
  const SINGLES = ["Stand-up 03-01 09:00", "Changed 03-08 11:00", "Changed 03-22 11:00"];

  test("a new number of events from an old form is refused, and the event repeats again only once the person sets that on the current event", async () => {
    const { first, id, noted, stop, openForm, read, calendar, stored, said } = await withChanges();
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "4" });

    const removed = await stop();
    expect(await calendar()).toEqual(SINGLES);
    expect(removed).toMatchObject({ status: 200, body: { keptEvents: 2 } });
    const before = await stored();
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    expect(await stored()).toEqual(before);

    // The form now shows the event as it is, and saving it as it is sends nothing.
    old.load(await read(id));
    expect(old.changes()).toEqual({});
    old.setRepeat({ choice: "weekly", ends: "after", count: "4" });
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual([
      "Stand-up 03-01 09:00",
      "Stand-up 03-08 09:00",
      "Changed 03-08 11:00",
      "Stand-up 03-15 09:00",
      "Stand-up 03-22 09:00",
      "Changed 03-22 11:00",
    ]);
    expect(await read(noted.id)).toMatchObject({ description: "Bring the plan", recurringEventId: null });
    expect(await said(noted.id)).toEqual(["I will be late"]);
  });

  test("somebody who sees another repetition and sets their own gets it beside the single events: that is their decision", async () => {
    const { first, second, id, stop, openForm, read, calendar, stored } = await withChanges();
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "4" });
    await stop();
    const other = await openForm(id);
    other.setRepeat({ choice: "monthly", ends: "after", count: "2" });
    expect((await second("PATCH", `/${id}`, other.changes())).status).toBe(200);
    const before = [await calendar(), await stored()];

    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    old.load(await read(id));
    // The form shows the monthly event, and nothing of the old one is left to save.
    expect(old.repeat).toMatchObject({ choice: "monthly", count: "2" });
    expect(old.changes()).toEqual({});
    expect([await calendar(), await stored()]).toEqual(before);
    old.setRepeat({ choice: "weekly", ends: "after", count: "2" });
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual(["Stand-up 03-01 09:00", "Stand-up 03-08 09:00", "Changed 03-08 11:00", "Changed 03-22 11:00"]);
  });

  test("the changed first date stays as it is when the event repeats again from an old form", async () => {
    const { first, second, id, stop, change, openForm, read, calendar } = await withChanges();
    await change(id, instant("2027-03-01"), instant("2027-03-01", "14:00"), { title: "Kick-off", description: "Agenda" });
    const old = await openForm(id);
    old.setFields({ place: "Hall 1" });
    old.setRepeat({ ends: "after", count: "4" });
    await stop();
    expect((await second("PATCH", `/${id}`, { priority: "high" })).status).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    old.load(await read(id));
    expect(old.fields).toMatchObject({ title: "Kick-off", description: "Agenda", place: "Hall 1", priority: "high" });
    expect(old.time.start()).toBe("2027-03-01T14:00");
    expect(old.changes()).toEqual({ location: "Hall 1" });
    old.setRepeat({ choice: "weekly", ends: "after", count: "4" });
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual([
      "Kick-off 03-01 14:00",
      "Changed 03-08 11:00",
      "Kick-off 03-08 14:00",
      "Kick-off 03-15 14:00",
      "Changed 03-22 11:00",
      "Kick-off 03-22 14:00",
    ]);
    expect(await read(id)).toMatchObject({ description: "Agenda", location: "Hall 1", priority: "high" });
  });

  test("the same repetition from another start is no longer the series an old form shows: it saves nothing, and no day gets a second event", async () => {
    type People = Awaited<ReturnType<typeof withChanges>>;
    const again = async (people: People, repeat: Partial<RepeatDraft>) => {
      const form = await people.openForm(people.id);
      form.setRepeat(repeat);
      return people.second("PATCH", `/${people.id}`, form.changes());
    };
    const move = async ({ id, second }: People, start: string) => {
      const [startsAt, endsAt] = [instant("2027-03-02", start), instant("2027-03-02", "17:00")];
      return second("PATCH", `/${id}`, { startsAt, endsAt });
    };
    const elsewhere = ({ change, id }: People) => change(id, instant("2027-03-01"), instant("2027-03-02", "14:00"), { title: "Kick-off" });
    const rules: Record<string, Partial<RepeatDraft>> = {
      "FREQ=WEEKLY;COUNT=5": { choice: "weekly", ends: "after", count: "5" },
      "FREQ=WEEKLY": { choice: "weekly", ends: "never" },
      "FREQ=WEEKLY;UNTIL=20270329T215959Z": { choice: "weekly", ends: "on", until: "2027-03-29" },
    };
    /** What the other person does until the same rule is there again, from another start. */
    const ways: Record<string, (people: People, rule: string) => Promise<unknown>> = {
      "first date on another day": async (people, rule) => {
        await elsewhere(people);
        await people.stop();
        return again(people, rules[rule]!);
      },
      "first date at another time": async (people, rule) => {
        await people.change(people.id, instant("2027-03-01"), instant("2027-03-01", "14:00"), { title: "Kick-off" });
        await people.stop();
        return again(people, rules[rule]!);
      },
      "first date deleted": async (people, rule) => {
        await people.second("POST", `/${people.id}/recurrence/remove`, { recurrenceId: instant("2027-03-01"), scope: "this" });
        await people.stop();
        return again(people, rules[rule]!);
      },
      "removed, moved, set again": async (people, rule) => {
        await people.stop();
        await move(people, "15:00");
        return again(people, rules[rule]!);
      },
      "removed, set again, moved": async (people, rule) => {
        await people.stop();
        await again(people, rules[rule]!);
        return move(people, "15:00");
      },
      "written in other words": async (people, rule) => {
        await elsewhere(people);
        await people.stop();
        const recurrence = { rrule: `${rule};INTERVAL=1;BYDAY=TU`, dtstart: instant("2027-03-02", "14:00") };
        return people.second("PATCH", `/${people.id}`, { recurrence, expectedRecurrence: null });
      },
      "only moved": (people) => move(people, "15:00"),
    };
    const saves: Record<string, (form: Form) => void> = {
      "number of events": (form) => form.setRepeat({ ends: "after", count: "4" }),
      "last day": (form) => form.setRepeat({ ends: "on", until: "2027-04-12" }),
      time: (form) => form.time.setStart("2027-03-01T10:00"),
      day: (form) => form.time.setDay("2027-03-03"),
    };
    const wrong: string[] = [];
    for (const rule of Object.keys(rules))
      for (const [way, meanwhile] of Object.entries(ways)) {
        const people = await withChanges(rule);
        const old = await Promise.all(
          Object.entries(saves).map(async ([name, edit]) => {
            const form = await people.openForm(people.id);
            edit(form);
            return [name, form] as const;
          }),
        );
        expect(await meanwhile(people, rule)).toMatchObject({ status: 200 });
        const before = await people.stored();
        const current = await people.read(people.id);
        expect({ way, rule, repeats: current.recurrence !== null }).toEqual({ way, rule, repeats: true });
        const bodies = [
          ...old.map(([name, form]) => [name, form.changes()] as const),
          ["drag with the old start", dragSeries(people.shown, HOUR)] as const,
        ];
        for (const [name, body] of bodies) {
          const answer = await people.first("PATCH", `/${people.id}`, body);
          if (answer.status !== 409 || answer.body.code !== "RECURRENCE_CONFLICT") wrong.push(`${rule}, ${way}, ${name}: ${answer.status}`);
        }
        expect({ way, rule, stored: await people.stored() }).toEqual({ way, rule, stored: before });
        // The form then shows the current event, and what the person sets there is saved.
        const form = old[0]![1];
        form.load(current);
        expect(form.changes()).toEqual({});
        saves["number of events"]!(form);
        expect((await people.first("PATCH", `/${people.id}`, form.changes())).status).toBe(200);
        expect((await people.read(people.id)).startsAt).toBe(current.startsAt);
      }
    expect(wrong).toEqual([]);
  }, 120_000);

  // The known limit of #6790: with the same rule and the same start, the server cannot tell the two series apart.
  test.each(["form", "program"])(
    "the same repetition from the same start is the series an old %s knows: moving it makes no event and loses none",
    async (way) => {
      const { first, second, series, change, openForm, read, calendar } = await twoPeople();
      const { id } = await series("FREQ=WEEKLY;COUNT=5");
      await change(id, instant("2027-03-08"), instant("2027-03-09", "14:00"));
      const old = await openForm(id);
      old.time.setDay("2027-03-02");
      const shown = await read(id);

      const other = await openForm(id);
      other.setRepeat({ choice: "never" });
      expect((await second("PATCH", `/${id}`, other.changes())).status).toBe(200);
      const again = await openForm(id);
      again.setRepeat({ choice: "weekly", ends: "after", count: "5" });
      expect((await second("PATCH", `/${id}`, again.changes())).status).toBe(200);
      // Both events of that week are there before the old form saves.
      const single = "Changed 03-09 14:00";
      const days = (list: string[]) => list.map((day) => `Stand-up ${day} 09:00`);
      const before = await calendar();
      expect(before.toSorted()).toEqual([single, ...days(["03-01", "03-08", "03-15", "03-22", "03-29"])]);

      expect((await first("PATCH", `/${id}`, way === "form" ? old.changes() : dragSeries(shown, 24 * HOUR))).status).toBe(200);
      const after = await calendar();
      expect(after).toHaveLength(before.length);
      expect(after.toSorted()).toEqual([single, ...days(["03-02", "03-09", "03-16", "03-23", "03-30"])]);
      expect((await read(id)).startsAt).toBe(instant("2027-03-02"));
    },
  );

  test("a changed first date on another day keeps its day and time, and the day of the other changed event keeps one event", async () => {
    const people = await withChanges();
    const { first, second, id, change, stop, openForm, calendar } = people;
    await change(id, instant("2027-03-01"), instant("2027-03-02", "14:00"), { title: "Kick-off" });
    const old = await openForm(id);
    old.setRepeat({ ends: "after", count: "4" });
    await stop();
    expect(await calendar()).toEqual(["Kick-off 03-02 14:00", "Changed 03-08 11:00", "Changed 03-22 11:00"]);
    const other = await openForm(id);
    other.setRepeat({ choice: "weekly", ends: "after", count: "5" });
    expect((await second("PATCH", `/${id}`, other.changes())).status).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    expect(await calendar()).toEqual([
      "Kick-off 03-02 14:00",
      "Changed 03-08 11:00",
      "Kick-off 03-09 14:00",
      "Kick-off 03-16 14:00",
      "Changed 03-22 11:00",
      "Kick-off 03-23 14:00",
      "Kick-off 03-30 14:00",
    ]);
  });

  test("whatever else moves a whole series from an old page is refused, and nothing changes", async () => {
    const { first, id, shown, noted, stop, change, openForm, stored, calendar } = await withChanges();
    // The first date has a version of its own too, which goes into the item of the series.
    const own = await change(id, instant("2027-03-01"), instant("2027-03-01", "14:00"), { title: "Kick-off" });
    const times = await openForm(id);
    times.time.setStart("2027-03-02T10:00");
    const [startsAt, endsAt] = [instant("2027-03-02"), instant("2027-03-02", "10:00")];
    expect((await stop()).body.keptEvents).toBe(3);
    expect(await calendar()).toEqual(["Kick-off 03-01 14:00", "Changed 03-08 11:00", "Changed 03-22 11:00"]);
    const before = await stored();

    const saves: Record<string, UpdateItem> = {
      "dragging the entire series": dragSeries(shown, HOUR),
      "making the entire series longer": { ...dragSeries(shown, 0), endsAt: instant("2027-03-01", "11:00") },
      "a new day in the form": times.changes(),
      "cld with the repetition it read": { startsAt, endsAt, expectedRecurrence: shown.recurrence },
      "cld --expected-recurrence": { startsAt, endsAt, expectedRecurrence: { rrule: "FREQ=WEEKLY;COUNT=5" } },
      "a program that adds an end": {
        recurrence: { rrule: "FREQ=WEEKLY;COUNT=3", dtstart: shown.startsAt! },
        expectedRecurrence: shown.recurrence,
      },
    };
    for (const [name, body] of Object.entries(saves)) {
      expect({ name, answer: await first("PATCH", `/${id}`, body) }).toMatchObject({ name, answer: refused });
      expect({ name, stored: await stored() }).toEqual({ name, stored: before });
    }
    // A date of the series that an old page still shows cannot be changed any more, and the changed first date is gone.
    const occurrence = {
      columnId: shown.columnId,
      title: "Late",
      startsAt: instant("2027-03-15", "12:00"),
      endsAt: instant("2027-03-15", "13:00"),
    };
    expect((await first("POST", "", { ...occurrence, recurringEventId: id, recurrenceId: instant("2027-03-15") })).status).toBe(400);
    const split = { recurrenceId: instant("2027-03-15"), startsAt: occurrence.startsAt, endsAt: occurrence.endsAt, allDay: false };
    expect((await first("POST", `/${id}/recurrence/split`, split)).status).toBe(400);
    expect((await first("PATCH", `/${own.id}`, { title: "Late" })).status).toBe(404);
    expect(await stored()).toEqual(before);
    // The other changed events are still the same rows, so moving one from an old page moves it.
    expect((await first("PATCH", `/${noted.id}`, { startsAt: instant("2027-03-09"), endsAt: instant("2027-03-09", "10:00") })).status).toBe(
      200,
    );
    expect(await calendar()).toEqual(["Kick-off 03-01 14:00", "Changed 03-09 09:00", "Changed 03-22 11:00"]);
  });

  test("the other way round, a removal from an old form takes what the other person just did to the series", async () => {
    const third = instant("2027-03-15");
    type People = Awaited<ReturnType<typeof withChanges>>;
    const cases: Record<string, { meanwhile: (people: People) => Promise<unknown>; kept: number | undefined; after: string[] }> = {
      "changed one more date": {
        meanwhile: ({ change, id }) => change(id, third, instant("2027-03-15", "16:00")),
        kept: 3,
        after: ["Stand-up 03-01 09:00", "Changed 03-08 11:00", "Changed 03-15 16:00", "Changed 03-22 11:00"],
      },
      "changed the first date": {
        meanwhile: ({ change, id }) => change(id, instant("2027-03-01"), instant("2027-03-01", "14:00")),
        kept: 3,
        after: ["Changed 03-01 14:00", "Changed 03-08 11:00", "Changed 03-22 11:00"],
      },
      "deleted a changed date": {
        meanwhile: ({ second, id }) => second("POST", `/${id}/recurrence/remove`, { recurrenceId: instant("2027-03-22"), scope: "this" }),
        kept: 1,
        after: ["Stand-up 03-01 09:00", "Changed 03-08 11:00"],
      },
      "deleted the first date": {
        meanwhile: ({ second, id }) => second("POST", `/${id}/recurrence/remove`, { recurrenceId: instant("2027-03-01"), scope: "this" }),
        kept: 2,
        after: ["Changed 03-08 11:00", "Changed 03-22 11:00"],
      },
      "moved the whole series": {
        meanwhile: ({ second, id, shown }) => second("PATCH", `/${id}`, dragSeries(shown, 26 * HOUR)),
        kept: 2,
        after: ["Stand-up 03-02 11:00", "Changed 03-09 13:00", "Changed 03-23 13:00"],
      },
      "removed the repetition and set the same one again": {
        meanwhile: async ({ change, id, stop, second }) => {
          await change(id, instant("2027-03-01"), instant("2027-03-02", "14:00"));
          await stop();
          return second("PATCH", `/${id}`, {
            recurrence: { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: instant("2027-03-02", "14:00") },
            expectedRecurrence: null,
          });
        },
        // Both changed events are single ones since the first removal, so this one keeps none.
        kept: undefined,
        after: ["Changed 03-02 14:00", "Changed 03-08 11:00", "Changed 03-22 11:00"],
      },
    };
    for (const [name, { meanwhile, kept, after }] of Object.entries(cases)) {
      const people = await withChanges();
      const old = await people.openForm(people.id);
      old.setRepeat({ choice: "never" });
      await meanwhile(people);
      const answer = await people.first("PATCH", `/${people.id}`, old.changes());
      expect({ name, status: answer.status, kept: answer.body.keptEvents }).toEqual({ name, status: 200, kept });
      expect({ name, calendar: await people.calendar() }).toEqual({ name, calendar: after });
      // Without the first date, the next one goes into the item of the series with its comment.
      const at = name === "deleted the first date" ? people.id : people.noted.id;
      expect({ name, said: await people.said(at) }).toEqual({ name, said: ["I will be late"] });
    }
  });

  test("the notes somebody just gave the first date stay below a new description of the series, or without one", async () => {
    for (const [description, notes] of [
      ["Every Monday", "Every Monday\n\nAsk Mara"],
      ["", "Ask Mara"],
      ["Ask Mara", "Ask Mara"],
    ] as const) {
      const { first, second, id, change, openForm, read, calendar } = await withChanges();
      expect((await second("PATCH", `/${id}`, { description: "Weekly" })).status).toBe(200);
      const old = await openForm(id);
      old.setRepeat({ choice: "never" });
      old.setFields({ description });
      await change(id, instant("2027-03-01"), instant("2027-03-01", "14:00"), { description: "Ask Mara" });
      expect((await first("PATCH", `/${id}`, { ...old.changes(), expectedDescription: "Weekly" })).status).toBe(200);
      expect((await read(id)).description).toBe(notes);
      expect(await calendar()).toHaveLength(3);
    }
    // Together they can be longer than a description may be: nothing is saved, and a sentence says what to do.
    const { first, id, change, stored } = await withChanges();
    await change(id, instant("2027-03-01"), instant("2027-03-01", "14:00"), { description: "a".repeat(3000) });
    const before = await stored();
    expect(await first("PATCH", `/${id}`, { recurrence: null, description: "b".repeat(3000) })).toMatchObject({
      status: 400,
      body: { message: expect.stringContaining("Remove the repetition first") },
    });
    expect(await stored()).toEqual(before);
  });

  test("a removal and another change of the series at the same moment lose no event and leave one on a day", async () => {
    type People = Awaited<ReturnType<typeof withChanges>>;
    const others: Record<string, (people: People) => Promise<Answer>> = {
      "one more changed date": ({ second, shown, id }) =>
        second("POST", "", {
          columnId: shown.columnId,
          title: "Changed",
          startsAt: instant("2027-03-15", "16:00"),
          endsAt: instant("2027-03-15", "17:00"),
          recurringEventId: id,
          recurrenceId: instant("2027-03-15"),
        }),
      "a deleted date": ({ second, id }) =>
        second("POST", `/${id}/recurrence/remove`, { recurrenceId: instant("2027-03-22"), scope: "this" }),
      "a moved series": ({ second, shown, id }) => second("PATCH", `/${id}`, dragSeries(shown, HOUR)),
      "a second removal": ({ second, shown, id }) => second("PATCH", `/${id}`, { recurrence: null, expectedRecurrence: shown.recurrence }),
    };
    for (const [name, other] of Object.entries(others))
      for (let round = 0; round < 6; round++) {
        const people = await withChanges();
        const old = await people.openForm(people.id);
        old.setRepeat({ choice: "never" });
        const removal = () => people.first("PATCH", `/${people.id}`, old.changes());
        const [one, two] = await Promise.all(round % 2 ? [removal(), other(people)] : [other(people), removal()]);
        const [removed, changed] = round % 2 ? [one, two] : [two, one];
        const shown = await people.calendar();
        const days = shown.map((line) => line.split(" ").at(-2));
        expect({ name, round, days: new Set(days).size }).toEqual({ name, round, days: shown.length });
        expect({ name, saved: [removed!.status, changed!.status].includes(200) }).toEqual({ name, saved: true });
        const deleted = name === "a deleted date" && changed!.status === 200 ? 1 : 0;
        const added = name === "one more changed date" && changed!.status === 200 ? 1 : 0;
        expect({ name, round, shown }).toMatchObject({ shown: { length: 3 - deleted + added } });
        expect((await people.read(people.id)).recurrence).toBeNull();
        expect(await people.said(people.noted.id)).toEqual(["I will be late"]);
      }
  });

  test("with an invitation the changed repetition is named first, and saving again does not lead around the invitation", async () => {
    for (const at of ["series", "changed date"] as const) {
      const { first, second, id, noted, invited, openForm, read, stored, calendar } = await withChanges();
      await invited(at === "series" ? id : noted.id);
      const old = await openForm(id);
      old.setFields({ title: "Renamed" });
      old.setRepeat({ choice: "never" });
      const recurrence = { rrule: "FREQ=WEEKLY;COUNT=4", dtstart: instant("2027-03-01") };
      expect((await second("PATCH", `/${id}`, { recurrence })).status).toBe(200);
      const before = await stored();

      const changes = { ...old.changes(), expectedTitle: "Stand-up" };
      expect(await first("PATCH", `/${id}`, changes)).toMatchObject(refused);
      old.load(await read(id));
      // The new title is the person's and stays; the repetition is the current one until they remove it once more.
      expect(old.changes()).toEqual({ title: "Renamed" });
      old.setRepeat({ choice: "never" });
      for (let again = 0; again < 2; again++) {
        const answer = await first("PATCH", `/${id}`, { ...old.changes(), expectedTitle: "Stand-up" });
        expect(answer).toMatchObject({
          status: 409,
          body: { message: expect.stringContaining("has or had an invitation") },
        });
        expect(answer.body.code).not.toBe("RECURRENCE_CONFLICT");
        expect(await stored()).toEqual(before);
      }
      // What the sentence offers works from the same form.
      old.setRepeat({ choice: "weekly", ends: "after", count: "2" });
      expect((await first("PATCH", `/${id}`, { ...old.changes(), expectedTitle: "Stand-up" })).status).toBe(200);
      expect(await calendar()).toEqual(["Renamed 03-01 09:00", "Changed 03-08 11:00", "Changed 03-22 11:00"]);
    }
  });

  test("when an organizer's update removed the repetition, the form names that and not the invitation", async () => {
    const { first, change, invitation, invited, openForm, read, calendar } = await twoPeople();
    const id = await invitation("FREQ=WEEKLY;COUNT=4");
    await invited(id);
    await change(id, instant("2027-03-08"), instant("2027-03-08", "11:00"));
    const old = await openForm(id);
    old.setRepeat({ choice: "never" });
    await invitation(null, id);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
    old.load(await read(id));
    // It does not repeat by now, so there is nothing left to save.
    expect(old.changes()).toEqual({});
    expect(await calendar()).toEqual(["Invitation 03-01 09:00"]);
    // Such an update leaves the changed event with the series, so it is back once somebody makes the event repeat again.
    old.setRepeat({ choice: "weekly", ends: "after", count: "3" });
    expect((await first("PATCH", `/${id}`, old.changes())).status).toBe(200);
    expect(await calendar()).toEqual(["Invitation 03-01 09:00", "Changed 03-08 11:00", "Invitation 03-15 09:00"]);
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

  test("is not refused after a change that leaves the repetition and its start, and only a removal is after another time", async () => {
    const { first, second, series, change, openForm, read } = await twoPeople();
    const third = instant("2027-03-15");
    for (const rrule of ["FREQ=WEEKLY;COUNT=9", "FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;BYDAY=MO;UNTIL=20270425"])
      for (const meanwhile of [
        (item: SpaceItem) => second("PATCH", `/${item.id}`, { title: "Another title" }),
        (item: SpaceItem) => second("POST", `/${item.id}/recurrence/remove`, { recurrenceId: third, scope: "this" }),
        (item: SpaceItem) => change(item.id, third, instant("2027-03-15", "14:00")),
        // From here on the series starts at another time.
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
          const now = await read(item.id);
          const moved = edit !== edits.removal && String(meanwhile).match(/dragSeries|setStart/) !== null;
          expect({ rrule, meanwhile: String(meanwhile), answer }).toMatchObject({ answer: moved ? refused : { status: 200 } });
          // A title never depends on the start.
          const named = await openForm(item.id);
          await second("PATCH", `/${item.id}`, dragSeries(now, HOUR));
          named.setFields({ title: "Renamed" });
          expect((await first("PATCH", `/${item.id}`, named.changes())).status).toBe(200);
        }
  }, 120_000);

  test("a series stored without a start of its own counts from the start of its event", async () => {
    const { first, second, series, openForm, read } = await twoPeople();
    const { id } = await series("FREQ=WEEKLY;COUNT=5");
    await sql`UPDATE spaces.items SET recurrence_dtstart = NULL WHERE short_id = ${id}`;
    const [mine, old] = [await openForm(id), await openForm(id)];
    mine.setRepeat({ ends: "after", count: "4" });
    old.setRepeat({ ends: "after", count: "6" });
    expect((await first("PATCH", `/${id}`, mine.changes())).status).toBe(200);
    expect((await second("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=WEEKLY;COUNT=5" } })).status).toBe(200);
    expect(
      (await second("PATCH", `/${id}`, dragSeries({ ...(await read(id)), recurrence: { rrule: "FREQ=WEEKLY;COUNT=5", exdate: [] } }, HOUR)))
        .status,
    ).toBe(200);
    expect(await first("PATCH", `/${id}`, old.changes())).toMatchObject(refused);
  });

  test("moving a series twice from the same page works, also across a change of the clock and to another weekday", async () => {
    const { first, series, read } = await twoPeople();
    for (const rrule of RULES) {
      const shown = await series(rrule);
      for (const by of [24 * HOUR, 30 * HOUR, 28 * 24 * HOUR])
        expect({ rrule, by, status: (await first("PATCH", `/${shown.id}`, dragSeries(await read(shown.id), by))).status }).toEqual({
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
