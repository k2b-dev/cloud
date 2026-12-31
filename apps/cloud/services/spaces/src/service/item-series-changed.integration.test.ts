import { afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { type DateContext, dates } from "@k2b/stdlib";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import spacesApi from "../api";
import type { SpaceItem } from "../contracts";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import * as items from "./items";
import { expandRecurringEvents } from "./recurrence";

// Two people and one series, on the real API. A request names an event by its time and says which series its sender saw.
// Every event has a comment with its number. The server takes it along with the event, so it says which event is which.
const suite = databaseSuite();
setDefaultTimeout(60_000);

const BERLIN: DateContext = { timeZone: "Europe/Berlin" };
const [HOUR, DAY] = [3_600_000, 86_400_000];
const later = (time: string, by: number) => new Date(Date.parse(time) + by).toISOString();
/** So many days later at the same time of the clock in Berlin. */
const daysLater = (time: string, days: number) =>
  new Date(dates.addZonedInstant(new Date(time), { timeZone: "Europe/Berlin", days, disambiguation: "compatible" })).toISOString();

type Answer = { status: number; body: { code?: string; message?: string; id?: string } };
const created = { spaces: [] as string[], accounts: [] as string[] };

const twoPeople = async () => {
  const [space] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Two people') RETURNING id, short_id`;
  created.spaces.push(space!.id);
  const [column] = await sql<{ short_id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING short_id`;
  const person = async () => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`Series ${newShortId()}`}, 'agent') RETURNING id`;
    created.accounts.push(account!.id);
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (service_account_id, permission) VALUES (${account!.id}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    const token = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: "series",
      scopes: ["read", "write"],
    });
    if (!token.ok) throw new Error(token.error.message);
    return async (method: string, path: string, body?: unknown, language = "en"): Promise<Answer> => {
      const response = await spacesApi.request(`/${space!.short_id}/items${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token.data.token}`,
          "content-type": "application/json",
          "accept-language": language,
          "x-forwarded-for": uniqueCallerAddress(),
          cookie: `cloud.timezone=${encodeURIComponent("Europe/Berlin")}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: (await response.json()) as Answer["body"] };
    };
  };
  const [robin, kim] = [await person(), await person()];
  const read = async (id: string) => (await robin("GET", `/${id}`)).body as SpaceItem;
  /** The events of the calendar: the number of each and when it starts, or "new" for one without a comment. */
  const numbered = async () => {
    const [events, comments] = await Promise.all([
      items.listCalendar({
        subject: { type: "service_account", serviceAccountId: created.accounts.at(-1)! },
        spaceId: space!.id,
        from: "2027-01-01T00:00:00.000Z",
        to: "2027-07-01T00:00:00.000Z",
        dateConfig: BERLIN,
      }),
      sql<{ number: string; series: string; date: Date }[]>`
        SELECT comment.content AS number, comment.item_id AS series, comment.recurrence_id AS date
        FROM spaces.comments comment JOIN spaces.items item ON item.id = comment.item_id WHERE item.space_id = ${space!.id}::uuid`,
    ]);
    const numbers = new Map(comments.map(({ number, series, date }) => [`${series} ${date.toISOString()}`, number]));
    return Object.fromEntries(
      events.map((event, index) => [
        numbers.get(`${event.recurringEventId} ${event.recurrenceId}`) ?? `new ${index}`,
        `${event.startsAt} ${event.endsAt}`,
      ]),
    );
  };
  const seriesOf = async (kind: Kind) => {
    const { startsAt, rrule, length = HOUR, allDay = false, alone } = kind;
    const answer = await robin("POST", "", {
      columnId: column!.short_id,
      title: "Stand-up",
      startsAt,
      endsAt: later(startsAt, length),
      allDay,
      recurrence: { rrule, dtstart: startsAt },
    });
    expect(answer.status).toBe(200);
    const id = answer.body.id!;
    const all = expandRecurringEvents({
      events: [{ id, title: "", start: startsAt, end: later(startsAt, length), recurrence: { rrule, dtstart: startsAt } }],
      rangeStart: startsAt,
      rangeEnd: "2027-12-31T00:00:00.000Z",
      dateConfig: BERLIN,
    }).map((event) => event.recurringInstance!.recurrenceId);
    // Event 1 is the one that the series starts with.
    expect(all[0]).toBe(startsAt);
    const comments = all.map((date, index) => ({ short_id: newShortId(), date, number: String(index + 1) }));
    await sql`
      INSERT INTO spaces.comments (short_id, item_id, recurrence_id, content)
      SELECT entry.short_id, item.id, entry.date, entry.number
      FROM jsonb_to_recordset(${JSON.stringify(comments)}::text::jsonb) AS entry(short_id text, date timestamptz, number text),
        spaces.items item WHERE item.short_id = ${id}`;
    if (alone !== undefined) expect((await change(kim, id, all[alone]!, later(all[alone]!, HOUR / 2))).status).toBe(200);
    return { id, all };
  };
  /** Only this event at another time: it gets an item of its own. */
  const change = (person: typeof robin, id: string, recurrenceId: string, startsAt: string, more: object = {}, language?: string) =>
    person(
      "POST",
      "",
      {
        columnId: column!.short_id,
        title: "Stand-up",
        startsAt,
        endsAt: later(startsAt, HOUR),
        recurringEventId: id,
        recurrenceId,
        ...more,
      },
      language,
    );
  return { robin, kim, read, numbered, seriesOf, change };
};
type Two = Awaited<ReturnType<typeof twoPeople>>;

type Kind = { startsAt: string; rrule: string; length?: number; allDay?: boolean; alone?: number };
/** Monday to Friday, March 1, 2027 is a Monday. The clocks change on March 28. */
const KINDS: Record<string, Kind> = {
  "every day": { startsAt: "2027-03-01T08:00:00.000Z", rrule: "FREQ=DAILY;COUNT=8" },
  "right before midnight": { startsAt: "2027-03-01T22:45:00.000Z", rrule: "FREQ=DAILY;COUNT=8" },
  "right after midnight, on weekdays": { startsAt: "2027-02-28T23:15:00.000Z", rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=9" },
  "over a change of the clocks": { startsAt: "2027-03-25T08:00:00.000Z", rrule: "FREQ=DAILY;UNTIL=20270402T215959Z" },
  "whole days": { startsAt: "2027-02-28T23:00:00.000Z", rrule: "FREQ=DAILY;COUNT=8", length: DAY, allDay: true },
  "with an event that was changed alone": { startsAt: "2027-03-01T08:00:00.000Z", rrule: "FREQ=DAILY;COUNT=8", alone: 4 },
};

/** What Kim does to the series between Robin's read and Robin's request. */
const OTHERS: Record<string, (two: Two, series: SpaceItem, cut: string) => Promise<Answer>> = {
  "changes the rule": ({ kim }, { id, startsAt }) =>
    kim("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=DAILY;INTERVAL=3;COUNT=8", dtstart: startsAt } }),
  "moves it by a day": ({ kim }, { id, startsAt, endsAt }) =>
    kim("PATCH", `/${id}`, { startsAt: daysLater(startsAt!, 1), endsAt: daysLater(endsAt!, 1) }),
  "moves it by an hour": ({ kim }, { id, startsAt, endsAt }) =>
    kim("PATCH", `/${id}`, { startsAt: later(startsAt!, HOUR), endsAt: later(endsAt!, HOUR) }),
  "moves it to another weekday": ({ kim }, { id, startsAt, endsAt }) =>
    kim("PATCH", `/${id}`, { startsAt: daysLater(startsAt!, -3), endsAt: daysLater(endsAt!, -3) }),
  "makes it shorter": ({ kim }, { id, startsAt }) =>
    kim("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=DAILY;COUNT=5", dtstart: startsAt } }),
  "moves this and the following ones": ({ kim }, { id, allDay }, cut) =>
    kim("POST", `/${id}/recurrence/split`, {
      recurrenceId: cut,
      startsAt: daysLater(cut, 1),
      endsAt: later(daysLater(cut, 1), HOUR),
      allDay,
    }),
  "ends the series before it": ({ kim }, { id, startsAt }) =>
    kim("PATCH", `/${id}`, { recurrence: { rrule: "FREQ=DAILY;COUNT=2", dtstart: startsAt } }),
  "stops it": ({ kim }, { id }) => kim("PATCH", `/${id}`, { recurrence: null }),
  "deletes it": ({ kim }, { id }) => kim("DELETE", `/${id}`),
};

/** What Robin does with the event that starts at `at`. */
const WAYS: Record<string, (two: Two, series: SpaceItem, at: string, seen: object, language?: string) => Promise<Answer>> = {
  "moves only this one": ({ robin, change }, { id }, at, seen, language) => change(robin, id, at, later(at, 2 * HOUR), seen, language),
  "moves this and the following ones": ({ robin }, { id, allDay }, at, seen, language) =>
    robin(
      "POST",
      `/${id}/recurrence/split`,
      { recurrenceId: at, startsAt: later(at, 2 * HOUR), endsAt: later(at, 3 * HOUR), allDay, ...seen },
      language,
    ),
  "deletes only this one": ({ robin }, { id }, at, seen, language) =>
    robin("POST", `/${id}/recurrence/remove`, { recurrenceId: at, scope: "this", ...seen }, language),
  "deletes this and the following ones": ({ robin }, { id }, at, seen, language) =>
    robin("POST", `/${id}/recurrence/remove`, { recurrenceId: at, scope: "following", ...seen }, language),
};
const SAID = {
  en: "Repetition changed; reload and review the current repetition",
  de: "Die Wiederholung wurde geändert. Lade den Termin neu und prüfe die aktuelle Wiederholung.",
};

suite("events of a series that somebody else changed", () => {
  beforeAll(migrate);
  afterEach(async () => {
    for (const id of created.spaces.splice(0)) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    for (const id of created.accounts.splice(0)) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.access WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
  });

  for (const [kind, shape] of Object.entries(KINDS))
    for (const [way, act] of Object.entries(WAYS))
      test(`${kind}: Robin ${way}, and nothing is saved when Kim changed the series after Robin's read`, async () => {
        const wrong: object[] = [];
        for (const [other, happen] of Object.entries(OTHERS)) {
          const two = await twoPeople();
          const { id, all } = await two.seriesOf(shape);
          const seen = await two.read(id);
          expect((await happen(two, seen, all[3]!)).status).toBe(200);
          const before = await two.numbered();
          const language = Object.keys(OTHERS).indexOf(other) % 2 ? "de" : "en";
          const { status, body } = await act(two, seen, all[3]!, { expectedRecurrence: seen.recurrence }, language);
          const after = await two.numbered();
          const answer = other === "deletes it" ? { status: 404 } : { status: 409, code: "RECURRENCE_CONFLICT", message: SAID[language] };
          const got = { status, ...(status === 409 && { code: body.code, message: body.message }) };
          // For who reads a red test: the number of the event that Robin chose is 4.
          const hit = Object.keys({ ...before, ...after }).filter((number) => before[number] !== after[number]);
          if (!Bun.deepEquals(got, answer) || hit.length > 0) wrong.push({ other, got, hit });
        }
        expect(wrong).toEqual([]);
      });

  const DAILY = KINDS["every day"]!;
  const only = (number: string) => ({ gone: [number], moved: [] as string[] });
  /** Which events are gone and which stand somewhere else. */
  const changes = (before: Record<string, string>, after: Record<string, string>) => ({
    gone: Object.keys(before).filter((number) => !(number in after)),
    moved: Object.keys(before).filter((number) => number in after && after[number] !== before[number]),
  });

  test("a request that is sent again because its answer was lost is not refused, and changes nothing more", async () => {
    for (const [kind, shape] of Object.entries(KINDS)) {
      for (const [way, change] of [
        ["deletes only this one", only("4")],
        ["deletes this and the following ones", undefined],
      ] as const) {
        const two = await twoPeople();
        const { id, all } = await two.seriesOf(shape);
        const [seen, before] = [await two.read(id), await two.numbered()];
        const expected = { expectedRecurrence: seen.recurrence };
        const first = await WAYS[way]!(two, seen, all[3]!, expected);
        const after = await two.numbered();
        const again = await WAYS[way]!(two, seen, all[3]!, expected);
        const answers: unknown = { kind, way, first, again };
        expect(answers).toEqual({
          kind,
          way,
          first: { status: 200, body: { removed: true, seriesDeleted: false } },
          again: { status: 200, body: { removed: false, seriesDeleted: false } },
        });
        const left = Object.keys(before).filter((number) => Number(number) >= 4);
        expect([kind, way, changes(before, after)]).toEqual([kind, way, change ?? { gone: left, moved: [] }]);
        expect([kind, way, await two.numbered()]).toEqual([kind, way, after]);
      }
      const two = await twoPeople();
      const { id, all } = await two.seriesOf(shape);
      const seen = await two.read(id);
      const own = { expectedRecurrence: seen.recurrence, requestKey: crypto.randomUUID() };
      const [first, again] = [
        await two.change(two.robin, id, all[3]!, later(all[3]!, HOUR), own),
        await two.change(two.robin, id, all[3]!, later(all[3]!, HOUR), own),
      ];
      expect([kind, first.status, again.status, again.body.id]).toEqual([kind, 200, 200, first.body.id!]);
    }
  });

  test("a deletion that somebody else cut the series for is refused, also when it ends at the same event", async () => {
    const two = await twoPeople();
    const { id, all } = await two.seriesOf(DAILY);
    const seen = await two.read(id);
    const expected = { expectedRecurrence: seen.recurrence };
    // Robin's deletion ended at a later event before, which says nothing about this one.
    expect((await WAYS["deletes this and the following ones"]!(two, seen, all[6]!, expected)).status).toBe(200);
    expect((await OTHERS["moves this and the following ones"]!(two, seen, all[3]!)).status).toBe(200);
    const before = await two.numbered();
    expect((await WAYS["deletes this and the following ones"]!(two, seen, all[3]!, expected)).status).toBe(409);
    expect(await two.numbered()).toEqual(before);
  });

  test("the first event is deleted and the others move up to its place: a time names another event, and nothing is saved", async () => {
    for (const [way, act] of Object.entries(WAYS)) {
      const two = await twoPeople();
      const { id, all } = await two.seriesOf({ ...DAILY, rrule: "FREQ=DAILY" });
      expect((await two.kim("POST", `/${id}/recurrence/remove`, { recurrenceId: all[0], scope: "this" })).status).toBe(200);
      const seen = await two.read(id);
      const back = { recurrenceId: all[1], startsAt: all[0], endsAt: later(all[0]!, HOUR), allDay: false };
      expect((await two.kim("POST", `/${id}/recurrence/split`, back)).status).toBe(200);
      // The rule and the start are the same as before, so only the deleted dates say that the events moved.
      const now = (await two.read(id)).recurrence!;
      expect([way, now.rrule, now.dtstart]).toEqual([way, seen.recurrence!.rrule, seen.recurrence!.dtstart!]);
      const before = await two.numbered();
      expect([way, before["5"]]).toEqual([way, `${all[3]} ${later(all[3]!, HOUR)}`]);
      const { status, body } = await act(two, seen, all[3]!, { expectedRecurrence: seen.recurrence });
      expect([way, status, body.code]).toEqual([way, 409, "RECURRENCE_CONFLICT"]);
      expect([way, await two.numbered()]).toEqual([way, before]);
    }
  });

  test("deleted dates do not count, and neither does another way to write the same rule", async () => {
    for (const [way, act] of Object.entries(WAYS)) {
      const two = await twoPeople();
      const { id, all } = await two.seriesOf(DAILY);
      const seen = await two.read(id);
      for (const recurrenceId of [all[0], all[5]])
        expect((await two.kim("POST", `/${id}/recurrence/remove`, { recurrenceId, scope: "this" })).status).toBe(200);
      const expectedRecurrence = { rrule: "COUNT=8;FREQ=DAILY;INTERVAL=1", dtstart: "2027-03-01T08:00:00Z" };
      expect([way, (await act(two, seen, all[3]!, { expectedRecurrence })).status]).toEqual([way, 200]);
    }
  });

  test("without the field a request does what it did: it goes by the time alone", async () => {
    for (const [way, act] of Object.entries(WAYS)) {
      const two = await twoPeople();
      const { id, all } = await two.seriesOf(DAILY);
      const seen = await two.read(id);
      expect((await OTHERS["moves it by a day"]!(two, seen, all[3]!)).status).toBe(200);
      const before = await two.numbered();
      expect([way, (await act(two, seen, all[3]!, {})).status]).toEqual([way, 200]);
      const { gone, moved } = changes(before, await two.numbered());
      // The third event stands there by now.
      expect([way, [...gone, ...moved].sort()[0]!]).toEqual([way, "3"]);
      // No event stands half an hour after the second one.
      expect([way, (await act(two, seen, "2027-03-03T08:30:00.000Z", {})).status]).toEqual([
        way,
        way === "moves only this one" ? 400 : 404,
      ]);
    }
  });

  test("a series that a program saved without its start is compared with the start of its first event", async () => {
    const two = await twoPeople();
    const { id, all } = await two.seriesOf(DAILY);
    await sql`UPDATE spaces.items SET recurrence_dtstart = NULL WHERE short_id = ${id}`;
    const seen = await two.read(id);
    expect(seen.recurrence?.dtstart).toBe(DAILY.startsAt);
    await sql`UPDATE spaces.items SET starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' WHERE short_id = ${id}`;
    for (const act of Object.values(WAYS))
      expect((await act(two, seen, all[3]!, { expectedRecurrence: seen.recurrence })).body.code).toBe("RECURRENCE_CONFLICT");
  });
});
