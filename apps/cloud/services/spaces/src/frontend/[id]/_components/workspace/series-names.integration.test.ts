import { afterAll, afterEach, beforeAll, expect, mock, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import type { CalendarItem } from "@/contracts";
import { newShortId } from "@/lib/short-id";
import { migrate } from "@/migrate";
import { expandRecurringEvents } from "@/service/recurrence";
import { spaceMessages } from "../../messages";
import { createAnswers } from "../calendar/answers";
import { createHeld, movedAlong } from "../calendar/held";
import type { RecurringScope } from "../calendar/RecurringScope";
import { SPACE_DATES } from "./space-screen.fixture";
import { createStoredSpaces } from "./stored-space.test-fixture";
import { loadSpacesViewSnapshot } from "./view-query";

// Tasks and copies open windows, which need a browser. Nothing here does either.
mock.module("../shared/claim/claim", () => ({ resolveCompletionClaim: undefined }));
mock.module("../shared/completion", () => ({ confirmCompletion: undefined, setItemCompleted: undefined }));
mock.module("../shared/create-once", () => ({ createOnce: undefined }));
const { createCalendarWrites } = await import("../calendar/writes");

// Random series are moved before the real API and its database. Every event has a comment, which the server takes along with
// it, so the server itself says which event is which. The calendar has to call none of them what it called another one.
const suite = databaseSuite();
setDefaultTimeout(120_000);
const ROUNDS = 60;

const HOUR = 3_600_000;
/** The days a calendar has loaded around the week of October 12, 2026. */
const LOADED = { from: "2026-09-06T22:00:00.000Z", to: "2026-12-27T23:00:00.000Z" };
const SERIES = [
  ["FREQ=DAILY;COUNT=5", "2026-10-21T07:00:00.000Z"],
  ["FREQ=DAILY;COUNT=8", "2026-10-12T07:00:00.000Z"],
  ["FREQ=DAILY;INTERVAL=2", "2026-10-19T07:00:00.000Z"],
  ["FREQ=DAILY;UNTIL=20261030T090000Z", "2026-10-20T07:00:00.000Z"],
  ["FREQ=WEEKLY;COUNT=20", "2026-08-05T07:00:00.000Z"],
  ["FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-10-12T07:00:00.000Z"],
  ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=15", "2026-10-13T07:00:00.000Z"],
  ["FREQ=MONTHLY;COUNT=9", "2026-06-14T07:00:00.000Z"],
  ["FREQ=MONTHLY", "2026-08-31T07:00:00.000Z"],
  ["FREQ=MONTHLY;INTERVAL=3;COUNT=4", "2026-07-14T07:00:00.000Z"],
  ["FREQ=YEARLY;COUNT=4", "2025-10-14T07:00:00.000Z"],
] as const;
const PLACES = [-48, -24, -2, -0.25, 0.25, 1, 4, 24, 48];
const { t } = spaceMessages.resolve(["en"]);
const later = (time: string, by: number) => new Date(Date.parse(time) + by).toISOString();
const randomFrom = (seed: number) => (below: number) => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed % below;
};

suite("the names of the events of a series, before the real server", () => {
  const spaces = createStoredSpaces();
  const { fetch } = globalThis;
  beforeAll(migrate);
  afterEach(spaces.clear);
  afterAll(() => {
    globalThis.fetch = fetch;
  });

  /** A calendar with one series, and what the server says about it. */
  const openCalendar = async (rrule: string, start: string) => {
    const space = await spaces.createSpace();
    const { ask } = await space.person();
    const id = await space.add("Standup", start, 1, rrule);
    const all = expandRecurringEvents({
      events: [{ id, title: "", start, end: start, allDay: false, recurrence: { rrule, dtstart: start } }],
      rangeStart: "2025-01-01T00:00:00.000Z",
      rangeEnd: "2028-12-31T00:00:00.000Z",
      dateConfig: SPACE_DATES,
    }).map((event) => event.recurringInstance!.recurrenceId);
    const comments = all.map((date, index) => ({ short_id: newShortId(), date, number: String(index + 1) }));
    await sql`
      INSERT INTO spaces.comments (short_id, item_id, recurrence_id, content)
      SELECT short_id, ${id}::uuid, date, number
      FROM jsonb_to_recordset(${JSON.stringify(comments)}::text::jsonb) AS entry(short_id text, date timestamptz, number text)`;
    /** Sends a change of a series without the page. */
    const send = (series: string, path: string, method: string, json: object) =>
      ask(`/${space.shortId}/items/${series}${path}`, { method, body: JSON.stringify(json) });

    let items: CalendarItem[] = [];
    const answers = createAnswers();
    const reads = new Set<Promise<void>>();
    const read = () => {
      const href = `/app/spaces/${space.shortId}?view=calendar&cv=month&cd=2026-10-15`;
      const load = () => loadSpacesViewSnapshot(href, new AbortController().signal, "en", { ...LOADED, includeTray: "false" });
      const reading = answers.read(load).then((snapshot) => {
        if (snapshot.kind !== "calendar") throw new Error("No calendar");
        ({ items } = snapshot);
        // As the page does, which draws them at once.
        void items.map(held.idOf);
      });
      reads.add(reading);
      return reading;
    };
    /** What happens to the next change that the page sends. */
    let onChange: (forward: () => Promise<Response>) => Promise<Response> = (forward) => forward();
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input, "http://spaces.local");
        const { method = "GET", body } = init ?? {};
        const forward = async () => ask(`${url.pathname.slice("/api/spaces".length)}${url.search}`, { method, body: body as string });
        if (method === "GET") return forward();
        const handle = onChange;
        onChange = (forward) => forward();
        return handle(forward);
      },
      { preconnect: fetch.preconnect },
    );
    let scope: RecurringScope = "occurrence";
    const held = createHeld(() => items, SPACE_DATES);
    const writes = createCalendarWrites({
      spaceId: space.shortId,
      currentUserId: "",
      dateConfig: SPACE_DATES,
      t,
      toast: Object.assign(() => "", { dismiss: () => {} }) as never,
      retryToast: () => {},
      held,
      answers,
      askScope: async () => scope,
      settleRemovals: () => {},
      patch: (itemId, change) => {
        items = items.map((item) => (item.id === itemId ? { ...item, ...change } : item));
      },
      outdated: () => {},
      refresh: read,
    });
    return {
      series: await space.publicId(id),
      all,
      held,
      read,
      send,
      items: () => items,
      /** Moves an event as the calendar does, and waits until everything is read. Says why when it was refused. */
      move: async (event: string, item: CalendarItem, by: number, among: RecurringScope, handle?: typeof onChange) => {
        scope = among;
        if (handle) onChange = handle;
        const next = { start: new Date(later(item.startsAt!, by)), end: new Date(later(item.endsAt!, by)), allDay: false };
        const answer = await writes.change(event, next).catch((error: Error) => error.message);
        onChange = (forward) => forward();
        await Promise.all(reads);
        return answer;
      },
      remove: async (event: string, among: RecurringScope, handle?: typeof onChange) => {
        if (handle) onChange = handle;
        const answer = await writes.remove(held.find(event)!, among).catch((error: Error) => error.message);
        await Promise.all(reads);
        return answer;
      },
      /** How the server repeats a series, and the number of the event that a date of it names there now. */
      stored: async (series: string, date: string) => {
        const [row] = await sql<{ repeats: string; number: string | null }[]>`
          SELECT concat_ws(' ', starts_at, recurrence_rrule, recurrence_dtstart, recurrence_exdate) AS repeats,
            (SELECT content FROM spaces.comments WHERE item_id = item.id AND recurrence_id = ${date}::timestamptz) AS number
          FROM spaces.items item WHERE short_id = ${series}`;
        return row;
      },
      /** The number that the server has for each event in the picture. */
      numbered: async () => {
        const rows = await sql<{ number: string; series: string; date: Date }[]>`
          SELECT comment.content AS number, item.short_id AS series, comment.recurrence_id AS date
          FROM spaces.comments comment JOIN spaces.items item ON item.id = comment.item_id WHERE item.space_id = ${space.id}::uuid`;
        const numbers = new Map(rows.map(({ number, series, date }) => [`${series} ${date.toISOString()}`, number]));
        return items.flatMap((item) => {
          const place = `${item.recurringEventId} ${item.recurrenceId}`;
          const number = numbers.get(place);
          return number === undefined ? [] : [{ item, number, place }];
        });
      },
    };
  };
  type Calendar = Awaited<ReturnType<typeof openCalendar>>;

  /** Watches that no id goes from one event to another. */
  const watchNames = (calendar: Calendar) => {
    const owners = new Map<string, string>();
    return async () => {
      let exchanged = 0;
      const now = await calendar.numbered();
      for (const { item, number } of now) {
        const name = calendar.held.idOf(item);
        if ((owners.get(name) ?? number) !== number) exchanged++;
        else owners.set(name, number);
      }
      return { exchanged, compared: now.length };
    };
  };
  /** Moves the event `id` by an hour, and says which events that moved. */
  const movedBy = async (calendar: Calendar, id: string, item: CalendarItem, take: boolean) => {
    if (take) calendar.held.take();
    await calendar.read();
    const before = new Map((await calendar.numbered()).map(({ number, item }) => [number, item.startsAt]));
    const answer = await calendar.move(id, item, HOUR, "occurrence");
    await calendar.read();
    const moved = (await calendar.numbered()).filter(({ number, item }) => before.get(number) !== item.startsAt);
    return { answer, moved: moved.map(({ number }) => number) };
  };

  test("after a person's own moves every event has the name it had, and what they hold is what they save", async () => {
    const random = randomFrom(6966);
    const wrong: string[] = [];
    const faults = { rounds: 0, lost: 0, exchanged: 0, saved: 0 };
    const seen = { compared: 0, following: 0, whole: 0, alone: 0, onDeleted: 0, readFirst: 0, lost: 0, renamed: 0 };
    for (let round = 0; round < ROUNDS; round++) {
      const [rrule, start] = SERIES[round % SERIES.length]!;
      const calendar = await openCalendar(rrule, start);
      const { all, held } = calendar;
      const gone = random(4);
      for (const recurrenceId of [...(gone > 1 ? [all[0]] : []), ...(gone > 2 ? [all[1]] : [])])
        expect((await calendar.send(calendar.series, "/recurrence/remove", "POST", { recurrenceId, scope: "this" })).status).toBe(200);

      await calendar.read();
      const owners = new Map<string, string>();
      const names = new Map<string, string>();
      for (const { item, number } of await calendar.numbered()) {
        names.set(number, held.idOf(item));
        owners.set(held.idOf(item), number);
      }
      const steps: string[] = [];
      for (let step = 0; step < 3; step++) {
        const shown = await calendar.numbered();
        const before = shown.filter(({ item }) => item.isRecurringInstance);
        if (before.length === 0) break;
        const { item } = before[random(3) ? random(Math.min(3, before.length)) : random(before.length)]!;
        const inHand = before[random(before.length)]!;
        const { recurrence } = item;
        const own = before.filter(({ item: other }) => other.recurringEventId === item.recurringEventId);
        const isFirst = own[0]!.item === item && recurrence!.exdate.some((date) => date === recurrence!.dtstart);
        const scope = isFirst || random(3) ? (random(8) ? "future" : "occurrence") : "series";
        const order = (["answer first", "read first", "answer lost"] as const)[random(3)]!;
        const isLost = order === "answer lost";
        const onDeleted = isFirst && scope === "future" && random(4) > 0;
        const by = onDeleted ? Date.parse(recurrence!.dtstart!) - Date.parse(item.startsAt!) : PLACES[random(PLACES.length)]! * HOUR;
        if (scope === "future") seen.following++;
        if (scope === "series") seen.whole++;
        if (own.length === 1) seen.alone++;
        if (onDeleted) seen.onDeleted++;
        if (order === "read first") seen.readFirst++;
        if (isLost) seen.lost++;
        steps.push(`${scope} ${item.startsAt} by ${by / HOUR} h, ${order}`);
        held.take();
        const holds = held.idOf(inHand.item);
        const answer = await calendar.move(held.idOf(item), item, by, scope, async (forward) => {
          const response = await forward();
          if (isLost) return Response.json({ message: "The connection was lost" }, { status: 502 });
          if (order === "read first") void calendar.read();
          return response;
        });
        const chain = JSON.stringify({ round, rrule, start, gone, steps });
        expect([chain, answer]).toEqual([chain, isLost ? "The connection was lost" : true]);
        const after = await calendar.numbered();
        const known = { ...faults };
        const places = new Map(shown.map(({ number, place }) => [number, place]));
        /** Without an answer the page cannot know which event is which once the series is somewhere else. */
        const isUnknown = (number: string, place: string) => {
          if (!isLost) return false;
          // Nothing of the series is in view any more once its only event there got an item of its own.
          const isGone = !after.some((event) => event.item.isRecurringInstance && event.item.recurringEventId === item.recurringEventId);
          return places.get(number) !== place || (scope === "occurrence" && own.length === 1 && own[0]!.number === number && isGone);
        };
        for (const { item, number, place } of after) {
          const [name, known] = [held.idOf(item), names.get(number)];
          seen.compared++;
          if ((owners.get(name) ?? number) !== number) faults.exchanged++;
          else if (known !== undefined && known !== name) {
            if (isUnknown(number, place)) seen.renamed++;
            else faults.lost++;
          }
          names.set(number, name);
          owners.set(name, number);
        }
        // One on a day that the series leaves out now can come back later, with the new name that nobody has seen yet.
        if (isLost) for (const { number } of before) if (!after.some((event) => event.number === number)) names.delete(number);
        const now = after.find(({ number }) => number === inHand.number);
        const entry = held.find(holds);
        if (now && !isUnknown(now.number, now.place) && (!entry || held.current(entry).recurrenceId !== now.item.recurrenceId))
          faults.saved++;
        if (faults.lost + faults.exchanged + faults.saved > known.lost + known.exchanged + known.saved) {
          // What comes after a fault only repeats it.
          faults.rounds++;
          wrong.push(`${chain}: ${JSON.stringify(faults)}`);
          break;
        }
      }
      await spaces.clear();
    }
    console.log(JSON.stringify({ rounds: ROUNDS, ...seen, faults }));
    expect(wrong).toEqual([]);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });

  const [EARLY, DAILY] = ["2026-08-05T07:00:00.000Z", "2026-10-12T07:00:00.000Z"];
  const DAYS = ["FREQ=DAILY", "FREQ=DAILY;COUNT=90", "FREQ=DAILY;UNTIL=20261120T090000Z"];
  // The rule, its first event, which of the loaded events is moved, and how someone else moves the series.
  const FAILED = [
    ...DAYS.map((rrule) => [rrule, DAILY, 2, "entire series"] as const),
    ...DAYS.map((rrule) => [rrule, DAILY, 2, "this and future from its first event"] as const),
    ...DAYS.map((rrule) => [rrule, EARLY, 2, "entire series"] as const),
    ["FREQ=WEEKLY", DAILY, 2, "entire series"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", DAILY, 2, "entire series"],
    ["FREQ=MONTHLY", "2026-09-14T07:00:00.000Z", 2, "entire series"],
    ["FREQ=MONTHLY;INTERVAL=3", "2026-09-14T07:00:00.000Z", 1, "entire series"],
    ["FREQ=YEARLY", "2025-10-14T07:00:00.000Z", 0, "entire series"],
    ["FREQ=DAILY;INTERVAL=2", DAILY, 2, "entire series"],
    // The first event that is loaded, of a series without end.
    ["FREQ=DAILY", EARLY, 0, "entire series"],
    ["FREQ=DAILY", EARLY, 0, "this and future from its first event"],
    ["FREQ=MONTHLY;INTERVAL=3", "2026-07-14T07:00:00.000Z", 0, "entire series"],
    ["FREQ=YEARLY", "2024-10-14T07:00:00.000Z", 0, "entire series"],
  ] as const;
  for (const failure of ["never reaches the server", "is refused"] as const)
    test(`a move ${failure}, and someone else moves the series to that very place: the next key moves that event or nothing`, async () => {
      const wrong: string[] = [];
      for (const [rrule, start, index, how] of FAILED) {
        const calendar = await openCalendar(rrule, start);
        await calendar.read();
        const check = watchNames(calendar);
        await check();
        const { item, number } = (await calendar.numbered())[index]!;
        const id = calendar.held.idOf(item);
        const [startsAt, endsAt] = [later(item.startsAt!, HOUR), later(item.endsAt!, HOUR)];
        const answer = await calendar.move(id, item, HOUR, "future", async (forward) => {
          const { status } =
            how === "entire series"
              ? await calendar.send(calendar.series, "", "PATCH", { startsAt, endsAt })
              : await calendar.send(calendar.series, "/recurrence/split", "POST", { recurrenceId: start, startsAt, endsAt, allDay: false });
          expect(status).toBe(200);
          return failure === "is refused" ? forward() : Response.json({ message: "The connection was lost" }, { status: 502 });
        });
        const { exchanged } = await check();
        const next = await movedBy(calendar, id, item, true);
        const name = `${rrule} from ${start}, event ${index}, ${how}`;
        expect([name, answer]).toEqual([name, failure === "is refused" ? t.repetitionChangedNotMoved : "The connection was lost"]);
        if (exchanged > 0 || next.moved.some((moved) => moved !== number)) wrong.push(`${name}: ${JSON.stringify({ exchanged, next })}`);
        await spaces.clear();
      }
      expect(wrong).toEqual([]);
    });

  test("someone else moves the earlier part of a series before the answer to its cut: the next key moves the event in the hand or nothing", async () => {
    const wrong: string[] = [];
    for (const [rrule] of [...DAYS.map((rule) => [rule]), ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=15"]] as const)
      for (const way of ["moved", "deleted"] as const) {
        const calendar = await openCalendar(rrule!, DAILY);
        await calendar.read();
        const check = watchNames(calendar);
        await check();
        const shown = await calendar.numbered();
        const [cut, probe] = [shown[3]!, shown[1]!];
        calendar.held.take();
        const [id, holds] = [calendar.held.idOf(cut.item), calendar.held.idOf(probe.item)];
        const handle = async (forward: () => Promise<Response>) => {
          const response = await forward();
          const startsAt = later(DAILY, 24 * HOUR);
          expect((await calendar.send(calendar.series, "", "PATCH", { startsAt, endsAt: later(startsAt, HOUR) })).status).toBe(200);
          return response;
        };
        const answer = await (way === "moved"
          ? calendar.move(id, cut.item, HOUR, "future", handle)
          : calendar.remove(id, "future", handle));
        expect([rrule, way, answer]).toEqual([rrule, way, way === "moved" ? true : undefined]);
        const next = await movedBy(calendar, holds, probe.item, false);
        const { exchanged } = await check();
        if (exchanged > 0 || next.moved.some((moved) => moved !== probe.number))
          wrong.push(JSON.stringify({ rrule, way, exchanged, probe: probe.number, next }));
        await spaces.clear();
      }
    expect(wrong).toEqual([]);
  });

  test("two people move the same series at random: no name goes to another event, and the next key moves the chosen one or nothing", async () => {
    const random = randomFrom(29);
    const wrong: string[] = [];
    const seen = {
      compared: 0,
      failed: 0,
      refused: 0,
      lost: 0,
      saved: 0,
      before: 0,
      during: 0,
      after: 0,
      whole: 0,
      cuts: 0,
      moved: 0,
      nothing: 0,
      held: 0,
    };
    let onTop = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const [rrule, start] = SERIES[round % SERIES.length]!;
      const calendar = await openCalendar(rrule, start);
      await calendar.read();
      const check = watchNames(calendar);
      await check();
      const steps: string[] = [];
      for (let step = 0; step < 3; step++) {
        const before = (await calendar.numbered()).filter(({ item }) => item.isRecurringInstance);
        if (before.length === 0) break;
        const { item, number } = before[random(Math.min(4, before.length))]!;
        const probe = before[random(Math.min(5, before.length))]!;
        const series = item.recurringEventId!;
        const read = await calendar.stored(series, item.recurrenceId!);
        const by = PLACES[random(PLACES.length)]! * HOUR;
        const scope = (["future", "future", "series", "occurrence"] as const)[random(4)]!;
        const fate = (["is saved", "is saved", "loses its answer", "never arrives"] as const)[random(4)]!;
        const when = (["before", "during", "after"] as const)[random(3)]!;
        // Someone else takes the whole series, to the very place this person wants or to another one, or cuts it.
        const how = random(4);
        const from = how === 3 ? before[random(Math.min(4, before.length))]!.item : item;
        const target = how < 2 ? later(item.startsAt!, by) : later(from.startsAt!, PLACES[random(PLACES.length)]! * HOUR);
        const other = async () => {
          const times = { startsAt: target, endsAt: later(target, HOUR), allDay: false };
          const { status } =
            how === 3
              ? await calendar.send(series, "/recurrence/split", "POST", { recurrenceId: from.recurrenceId, ...times })
              : await calendar.send(series, "", "PATCH", times);
          if (status === 200) seen[how === 3 ? "cuts" : "whole"]++;
          if (status === 200) seen[when]++;
          return status;
        };
        steps.push(
          `${scope} ${item.startsAt} by ${by / HOUR} h ${fate}, ${when} someone else ${how === 3 ? `cuts ${from.startsAt}` : "moves all"} to ${target}`,
        );
        calendar.held.take();
        const [id, holds] = [calendar.held.idOf(item), calendar.held.idOf(probe.item)];
        if (when === "before") await other();
        const answer = await calendar.move(id, item, by, scope, async (forward) => {
          if (when === "during") await other();
          const now = await calendar.stored(series, item.recurrenceId!);
          const response = fate === "never arrives" ? undefined : await forward();
          // The whole series goes to where this person put it, whoever moved it before. Everything else names one event by its
          // date, so the server takes it only while the series is as this person read it, and the date is that event's.
          if (response?.ok && scope === "series" && now?.repeats !== read?.repeats) onTop++;
          if (response?.ok && scope !== "series" && (now?.repeats !== read?.repeats || now?.number !== number))
            wrong.push(JSON.stringify({ round, rrule, start, steps, number, read, now }));
          if (when === "after") await other();
          return fate === "is saved" ? response! : Response.json({ message: "The connection was lost" }, { status: 502 });
        });
        if (answer === true) seen.saved++;
        else if (answer !== "The connection was lost") seen.refused++;
        else if (fate === "never arrives") seen.failed++;
        else seen.lost++;
        const { exchanged, compared } = await check();
        seen.compared += compared;
        // Either a key on what has the focus, or something that the person holds since before the move.
        const isHeld = random(2) === 0;
        if (isHeld) seen.held++;
        const next = await movedBy(calendar, holds, probe.item, !isHeld);
        seen[next.moved.length > 0 ? "moved" : "nothing"]++;
        const last = await check();
        if (exchanged + last.exchanged > 0 || next.moved.some((moved) => moved !== probe.number)) {
          wrong.push(JSON.stringify({ round, rrule, start, steps, answer, exchanged, last, isHeld, probe: probe.number, next }));
          break;
        }
      }
      await spaces.clear();
    }
    console.log(JSON.stringify({ rounds: ROUNDS, ...seen, onTop }));
    expect(wrong).toEqual([]);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });

  test("an answer takes longer than a read waits: its events get new names, and what waits in line for one is not sent", async () => {
    for (const [scope, hasIt] of [
      ["future", true],
      ["series", false],
    ] as const) {
      const calendar = await openCalendar("FREQ=DAILY;COUNT=20", DAILY);
      await calendar.read();
      const check = watchNames(calendar);
      await check();
      const shown = await calendar.numbered();
      const { item } = shown[2]!;
      const [id, nextId] = [calendar.held.idOf(item), calendar.held.idOf(shown[3]!.item)];
      const sent = Promise.withResolvers<void>();
      const first = calendar.move(id, item, 24 * HOUR, scope, async (forward) => {
        sent.resolve();
        if (!hasIt) await calendar.read();
        const response = await forward();
        if (hasIt) await calendar.read();
        return response;
      });
      await sent.promise;
      const moved = await Promise.all([first, calendar.move(id, item, 2 * HOUR, "occurrence"), calendar.remove(nextId, "occurrence")]);
      expect(moved).toEqual([true, t.repetitionChangedNotMoved, t.repetitionChangedNotMoved]);
      await calendar.read();
      const after = await calendar.numbered();
      expect(await check()).toEqual({ exchanged: 0, compared: 20 });
      expect(after.map(({ item }) => item.startsAt)).toEqual(
        calendar.all.map((date, index) =>
          scope === "series" || index >= 2 ? movedAlong(date, DAILY, new Date(later(DAILY, 24 * HOUR)), SPACE_DATES) : date,
        ),
      );
      expect(calendar.held.find(id)?.item.recurrenceId).toBe(undefined);
      await spaces.clear();
    }
  });
});
