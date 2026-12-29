import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as settings from "@k2b/cloud/services/settings";
import type { CalendarItem, UpdateItem } from "@/contracts";
import { testAuthority } from "@/permissions.test-fixture";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import {
  type KnownSeries,
  leftSeries,
  movedSeries,
  seriesAtDrop,
  seriesEntry,
  seriesOf,
  withOwnChange,
} from "../frontend/[id]/_components/calendar/series-move";
import type { OwnSeriesChange } from "../frontend/[id]/_components/workspace/workspace-events";
import { newShortId } from "../lib/short-id";
import * as items from "./items";

const suite = databaseSuite();
const ORDERS = Number(process.env.SPACES_DRAG_ORDERS ?? 60);
setDefaultTimeout(Math.max(110_000, ORDERS * 1500));
const [HOUR, DAY] = [3_600_000, 86_400_000];
const later = (at: string, by: number) => new Date(Date.parse(at) + by).toISOString();
/** Three weeks before the clocks change in Berlin. */
const START = "2027-10-13T07:00:00.000Z";
const CLOCKS = "2027-10-31T01:00:00.000Z";
const dateConfig = { timeZone: "Europe/Berlin" };

const readSetting = settings.get;
const zone = spyOn(settings, "get").mockImplementation(async <T>(key: string) =>
  key === "app.timezone" ? ("Europe/Berlin" as T) : readSetting<T>(key),
);
afterAll(() => {
  zone.mockRestore();
});
beforeEach(() => {
  setSystemTime(new Date("2027-10-01T08:00:00Z"));
});
afterEach(() => {
  setSystemTime();
});

/** Mulberry32: the same seed plays the same orders. */
const chance = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { next, pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
};

suite("Two people at one series, one of them in the calendar", () => {
  let user = "";
  let account = "";
  beforeAll(async () => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${`drag-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id
    `;
    user = row!.id;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${user}::uuid, 'write') RETURNING id
    `;
    account = access!.id;
  });
  afterAll(async () => {
    await sql`DELETE FROM auth.users WHERE id = ${user}::uuid`;
  });

  const play = async (seed: number) => {
    const { next: roll, pick } = chance(seed);
    const said: string[] = [`seed ${seed}`];
    const [space] = await sql<{ id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Two people') RETURNING id
    `;
    const spaceId = space!.id;
    try {
      const [column] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${spaceId}::uuid, 'Open', 1024) RETURNING id
      `;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${account}::uuid)`;
      const rrule = pick(["FREQ=WEEKLY;COUNT=5", "FREQ=WEEKLY;BYDAY=WE;COUNT=5", "FREQ=DAILY;INTERVAL=2;COUNT=6"]);
      // A rule that names its weekday keeps it when the series moves to another day, as before, so these only move by weeks.
      const wholeDays = rrule.includes("BYDAY") ? [7 * DAY, -7 * DAY] : [DAY, -DAY, 2 * DAY, -2 * DAY];
      const make = async (title: string, startsAt: string, more: object) => {
        const made = await items.create({
          spaceId,
          createdBy: user,
          dateConfig,
          data: { columnId: column!.id, title, startsAt, endsAt: later(startsAt, HOUR), ...more },
        });
        return made.ok ? made.data.id : null;
      };
      const id = (await make("Series", START, { recurrence: { rrule, dtstart: START, exdate: [] } }))!;
      const read = async (from = "2027-07-01T00:00:00.000Z", to = "2028-05-01T00:00:00.000Z") =>
        items.listCalendar({ subject: { type: "user", userId: user }, spaceId, from, to, dateConfig });
      const get = (itemId: string) => items.get({ id: itemId });
      const update = async (itemId: string, data: UpdateItem) => (await items.update({ id: itemId, data, dateConfig })).ok;
      const generated = (list: CalendarItem[]) => list.filter((item) => item.recurrence && item.recurringEventId === id);
      const alone = (list: CalendarItem[]) => list.filter((item) => item.id !== id && !item.recurrence);
      const changeOne = async () => {
        const entry = pick(generated(await read()));
        if (!entry) return;
        const startsAt = later(entry.startsAt!, pick([DAY + 5 * HOUR, 2 * HOUR, -DAY]));
        await make(`Changed ${entry.recurrenceId}`, startsAt, { recurringEventId: id, recurrenceId: entry.recurrenceId! });
      };
      const times = Math.floor(roll() * 3);
      if (roll() < 0.5) await make("Changed first", later(START, DAY + 5 * HOUR), { recurringEventId: id, recurrenceId: START });
      for (let index = 0; index < times; index++) await changeOne();

      /** What the other person does, in the form or the calendar, always with the state of now in view. */
      const other = async () => {
        const series = (await get(id))!;
        const act = pick(["remove", "set again", "remove and set again", "move", "move", "change one", "delete one", "move one"]);
        said.push(`other: ${act}`);
        if (act.startsWith("remove") && series.recurrence) await update(id, { recurrence: null, expectedRecurrence: seriesOf(series) });
        const left = (await get(id))!;
        if (act.endsWith("set again") && !left.recurrence)
          await update(id, { recurrence: { rrule, dtstart: left.startsAt! }, expectedRecurrence: null });
        if (act === "move") {
          const by = pick([5 * HOUR, wholeDays[0]!, -7 * DAY]);
          await update(id, { startsAt: later(series.startsAt!, by), endsAt: later(series.endsAt!, by) });
        }
        if (act === "change one") await changeOne();
        const event = pick(alone(await read()));
        if (act === "delete one" && event)
          await items.remove({ id: event.id, expectedSpaceId: spaceId, access: testAuthority({ type: "user", userId: user }) });
        if (act === "move one" && event)
          await update(event.id, { startsAt: later(event.startsAt!, 3 * HOUR), endsAt: later(event.endsAt!, 3 * HOUR) });
      };

      let shown = await read();
      /** The events that were single ones when the first person's calendar was read: a series may land on their day. */
      let single = new Set<string>();
      const seeSingle = async () => {
        single = new Set((await read()).filter((item) => !item.recurringEventId).map((item) => item.id));
      };
      await seeSingle();
      let unread: OwnSeriesChange[] = [];
      let othersActed = false;
      const outcome = { saved: 0, refused: 0 };
      for (let step = 0; step < 5; step++) {
        // The calendar of the first person may be behind, and shows all of the series or only a week of it.
        if (unread.length === 0 || roll() < 0.4) {
          const from = roll() < 0.4 ? later(START, pick([0, 7, 14]) * DAY - 2 * DAY) : undefined;
          shown = await read(from, from && later(from, 7 * DAY));
          await seeSingle();
          unread = [];
          othersActed = false;
        }
        const know = (item: CalendarItem) =>
          unread.reduce<KnownSeries>((known, change) => withOwnChange(item, known, change, dateConfig), {
            drawn: item.recurrence,
            saved: item.recurrence,
          });
        const entry = pick(shown.filter((item) => item.recurringEventId === id));
        if (!entry) continue;
        const act = async (likely: number) => {
          while (roll() < likely) {
            othersActed = true;
            await other();
          }
        };
        await act(0.15);
        let known = know(seriesEntry(entry, shown) ?? entry);
        if (known.saved ? !known.saved.dtstart : !known.drawn) {
          const drawn = seriesAtDrop(known.drawn, (await get(id))!, dateConfig);
          known = { drawn, saved: drawn };
        }
        await act(0.45);

        const own = unread.reduce((sum, { was, now }) => sum + Date.parse(now!.dtstart!) - Date.parse(was!.dtstart!), 0);
        const [seenStart, seenEnd] = [later(entry.startsAt!, own), later(entry.endsAt!, own)];
        const change = pick(["move", "move", "resize"] as const);
        const by = pick([...wholeDays, 45 * 60_000, HOUR]);
        const next = {
          start: new Date(later(seenStart, change === "move" ? by : 0)),
          end: new Date(later(seenEnd, change === "move" ? by : 2 * HOUR)),
          allDay: false,
        };
        said.push(`${change} ${entry.title} ${seenStart} to ${next.start.toISOString()}`);
        const before = await read();
        const series = (await get(id))!;
        const moved = movedSeries({
          entry,
          known,
          series,
          shown: { start: new Date(seenStart), end: new Date(seenEnd) },
          next,
          change,
          dateConfig,
        });
        const repeats = async (date: string) => generated(before).some((item) => item.recurrenceId === date);
        const apart = known.saved && (await leftSeries({ entry, items: shown, known, series, read: get, repeats, dateConfig }));
        const saved = Boolean(moved && !apart) && (await update(id, moved!));
        const after = await read();
        const days = (list: CalendarItem[]) => {
          const all = list.filter((item) => !single.has(item.id)).map((item) => item.startsAt!.slice(0, 10));
          return all.filter((day, index) => all.indexOf(day) !== index).length;
        };
        const told = said.join("; ");
        if (saved) {
          outcome.saved += 1;
          const dropped = next.start.toISOString();
          const landed = after.find((item) =>
            entry.recurrence ? item.title === entry.title && item.startsAt === dropped : item.id === entry.id,
          )!;
          // The server moves a changed event as far as its date, which is an hour off when the clocks change between the two.
          const sides = [entry.recurrenceId!, landed?.recurrenceId ?? dropped, seenStart, dropped].map((at) => at < CLOCKS);
          const off = !entry.recurrence && new Set(sides).size > 1 ? HOUR : 0;
          const beside = Math.abs(Date.parse(landed?.startsAt ?? "") - Date.parse(dropped));
          expect({ told, landed: beside === 0 || beside === off }).toEqual({ told, landed: true });
          if (change === "resize" && entry.recurrence) expect({ told, end: landed.endsAt }).toEqual({ told, end: next.end.toISOString() });
          expect({ told, events: after.length }).toEqual({ told, events: before.length });
          // Whoever saw a changed event of the series never gets a second event on a day by moving the series.
          if (shown.some((item) => item.recurringEventId === id && !item.recurrence))
            expect({ told, more: days(after) > days(before) }).toEqual({ told, more: false });
          unread.push({ itemId: id, was: known.saved, now: seriesOf((await get(id))!) });
        } else {
          outcome.refused += 1;
          expect({ told, after }).toEqual({ told, after: before });
          expect({ told, othersActed }).toEqual({ told, othersActed: true });
          shown = after;
          await seeSingle();
          unread = [];
          othersActed = false;
        }
      }
      return outcome;
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
    }
  };

  test("a series moved in the calendar lands where it was dropped or stays as it is, whatever somebody else saves meanwhile", async () => {
    const first = Number(process.env.SPACES_DRAG_SEED ?? 1);
    const total = { saved: 0, refused: 0 };
    for (let seed = first; seed < first + ORDERS; seed++) {
      const { saved, refused } = await play(seed);
      total.saved += saved;
      total.refused += refused;
    }
    expect(total.saved).toBeGreaterThan(50);
    expect(total.refused).toBeGreaterThan(20);
  });
});
