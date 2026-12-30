import { afterAll, afterEach, beforeAll, expect, mock, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import type { CalendarItem } from "@/contracts";
import { newShortId } from "@/lib/short-id";
import { migrate } from "@/migrate";
import { expandRecurringEvents } from "@/service/recurrence";
import { spaceMessages } from "../../messages";
import { createHeld } from "../calendar/held";
import type { RecurringScope } from "../calendar/RecurringScope";
import { SPACE_DATES } from "./space-screen.fixture";
import { createStoredSpaces } from "./stored-space.test-fixture";
import { loadSpacesViewSnapshot } from "./view-query";

// Tasks and copies open windows, which need a browser. Nothing here does either.
mock.module("../shared/claim/claim", () => ({ resolveCompletionClaim: undefined }));
mock.module("../shared/completion", () => ({ confirmCompletion: undefined, setItemCompleted: undefined }));
mock.module("../shared/create-once", () => ({ createOnce: undefined }));
const { createCalendarWrites } = await import("../calendar/writes");

// A person moves random series before the real API and its database. Every event has a comment, which the server takes along
// with it, so the server itself says which event is which. The calendar has to call each of them what it called it before.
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

suite("the names of the events of a series, before the real server", () => {
  const spaces = createStoredSpaces();
  const { fetch } = globalThis;
  beforeAll(migrate);
  afterEach(spaces.clear);
  afterAll(() => {
    globalThis.fetch = fetch;
  });

  test("after a person's own moves every event has the name it had, and what they hold is what they save", async () => {
    let seed = 6966;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const { t } = spaceMessages.resolve(["en"]);
    const wrong: string[] = [];
    const faults = { rounds: 0, lost: 0, exchanged: 0, saved: 0 };
    const seen = { compared: 0, following: 0, whole: 0, alone: 0, onDeleted: 0, readFirst: 0, lost: 0 };
    for (let round = 0; round < ROUNDS; round++) {
      const space = await spaces.createSpace();
      const { ask } = await space.person();
      const [rrule, start] = SERIES[round % SERIES.length]!;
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
      const api = `/${space.shortId}/items/${await space.publicId(id)}`;
      const gone = random(4);
      for (const recurrenceId of [...(gone > 1 ? [all[0]] : []), ...(gone > 2 ? [all[1]] : [])]) {
        const removed = await ask(`${api}/recurrence/remove`, { method: "POST", body: JSON.stringify({ recurrenceId, scope: "this" }) });
        expect(removed.status).toBe(200);
      }

      let items: CalendarItem[] = [];
      let order: "answer first" | "read first" | "answer lost" = "answer first";
      const read = async () => {
        const href = `/app/spaces/${space.shortId}?view=calendar&cv=month&cd=2026-10-15`;
        const snapshot = await loadSpacesViewSnapshot(href, new AbortController().signal, "en", { ...LOADED, includeTray: "false" });
        if (snapshot.kind !== "calendar") throw new Error("No calendar");
        ({ items } = snapshot);
        // As the page does, which draws them at once.
        void items.map(held.idOf);
      };
      globalThis.fetch = Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : input, "http://spaces.local");
          const { method = "GET", body } = init ?? {};
          const response = await ask(`${url.pathname.slice("/api/spaces".length)}${url.search}`, { method, body: body as string });
          if (method === "GET" || order === "answer first") return response;
          const isLost = order === "answer lost";
          order = "answer first";
          if (isLost) return Response.json({ message: "The connection was lost" }, { status: 502 });
          await read();
          return response;
        },
        { preconnect: fetch.preconnect },
      );
      let scope: RecurringScope = "occurrence";
      const held = createHeld(() => items, SPACE_DATES);
      let reading: Promise<void> | undefined;
      const writes = createCalendarWrites({
        spaceId: space.shortId,
        currentUserId: "",
        dateConfig: SPACE_DATES,
        t,
        toast: Object.assign(() => "", { dismiss: () => {} }) as never,
        retryToast: () => {},
        held,
        askScope: async () => scope,
        settleRemovals: () => {},
        patch: (itemId, change) => {
          items = items.map((item) => (item.id === itemId ? { ...item, ...change } : item));
        },
        outdated: () => {},
        refresh: () => (reading = read()),
      });
      /** The number that the server has for each event in the picture. */
      const numbered = async () => {
        const rows = await sql<{ number: string; series: string; date: Date }[]>`
          SELECT comment.content AS number, item.short_id AS series, comment.recurrence_id AS date
          FROM spaces.comments comment JOIN spaces.items item ON item.id = comment.item_id WHERE item.space_id = ${space.id}::uuid`;
        const numbers = new Map(rows.map(({ number, series, date }) => [`${series} ${date.toISOString()}`, number]));
        return items.flatMap((item) => {
          const number = numbers.get(`${item.recurringEventId} ${item.recurrenceId}`);
          return number === undefined ? [] : [{ item, number }];
        });
      };

      await read();
      const names = new Map<string, string>();
      for (const { item, number } of await numbered()) names.set(number, held.idOf(item));
      const steps: string[] = [];
      for (let step = 0; step < 3; step++) {
        const before = (await numbered()).filter(({ item }) => item.isRecurringInstance);
        if (before.length === 0) break;
        const { item } = before[random(3) ? random(Math.min(3, before.length)) : random(before.length)]!;
        const inHand = before[random(before.length)]!;
        const { recurrence } = item;
        const own = before.filter(({ item: other }) => other.recurringEventId === item.recurringEventId);
        const isFirst = own[0]!.item === item && recurrence!.exdate.some((date) => date === recurrence!.dtstart);
        scope = isFirst || random(3) ? (random(8) ? "future" : "occurrence") : "series";
        order = (["answer first", "read first", "answer lost"] as const)[random(3)]!;
        const onDeleted = isFirst && scope === "future" && random(4) > 0;
        const by = onDeleted ? Date.parse(recurrence!.dtstart!) - Date.parse(item.startsAt!) : PLACES[random(PLACES.length)]! * HOUR;
        if (scope === "future") seen.following++;
        if (scope === "series") seen.whole++;
        if (own.length === 1) seen.alone++;
        if (onDeleted) seen.onDeleted++;
        if (order === "read first") seen.readFirst++;
        if (order === "answer lost") seen.lost++;
        steps.push(`${scope} ${item.startsAt} by ${by / HOUR} h, ${order}`);
        held.take();
        const holds = held.idOf(inHand.item);
        const next = { start: new Date(Date.parse(item.startsAt!) + by), end: new Date(Date.parse(item.endsAt!) + by), allDay: false };
        const isLost = order === "answer lost";
        const answer = await writes.change(held.idOf(item), next).catch((error: Error) => error.message);
        const chain = JSON.stringify({ round, rrule, start, gone, steps });
        expect([chain, answer]).toEqual([chain, isLost ? "The connection was lost" : true]);
        await reading;
        const after = await numbered();
        const known = { ...faults };
        for (const { item, number } of after) {
          const [name, known] = [held.idOf(item), names.get(number)];
          if (known === undefined) names.set(number, name);
          seen.compared++;
          if ([...names].some(([other, taken]) => other !== number && taken === name)) faults.exchanged++;
          else if (known !== undefined && known !== name) faults.lost++;
        }
        const now = after.find(({ number }) => number === inHand.number);
        const entry = held.find(holds);
        if (now && (!entry || held.current(entry).recurrenceId !== now.item.recurrenceId)) faults.saved++;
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
});
