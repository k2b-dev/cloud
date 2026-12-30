import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { CalendarItem } from "@/contracts";
import { createHeld, movedAlong, movedWith } from "./held";

const BERLIN = { timeZone: "Europe/Berlin", locale: "en" };
const item = (fields: Partial<CalendarItem>): CalendarItem => ({
  id: "Item01",
  spaceId: "Space1",
  spaceName: "Planning",
  spaceColor: "#6366f1",
  title: "Kickoff",
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: "2026-10-12T07:00:00.000Z",
  endsAt: "2026-10-12T08:00:00.000Z",
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  columnId: "Colum1",
  assignees: [],
  activeBlockerCount: 0,
  ...fields,
});
const RULE = { rrule: "FREQ=DAILY;COUNT=5", dtstart: "2026-10-12T07:00:00.000Z" };
/** An event as the series has it. */
const event = (day: number, recurrence = RULE) => {
  const recurrenceId = `2026-10-${day}T07:00:00.000Z`;
  return item({
    id: `Series:${recurrenceId}`,
    startsAt: recurrenceId,
    endsAt: `2026-10-${day}T08:00:00.000Z`,
    recurringEventId: "Series",
    recurrenceId,
    recurrence: { ...recurrence, exdate: [] },
    isRecurringInstance: true,
  });
};
/** The events of a series at these dates, as the server gives them. */
const seriesOf = (id: string, dates: string[], rrule: string, exdate: string[] = [], start = dates[0]!) =>
  dates.map((date) =>
    item({
      id: `${id}:${date}`,
      startsAt: date,
      endsAt: new Date(Date.parse(date) + 3_600_000).toISOString(),
      recurringEventId: id,
      recurrenceId: date,
      recurrence: { rrule, dtstart: start, exdate },
      isRecurringInstance: true,
    }),
  );
/** Nine o'clock in Berlin, in summer and in winter time. */
const nine = (day: string) => `${day}T${day < "2026-03-29" || day >= "2026-10-25" ? "08" : "07"}:00:00.000Z`;
/** An event of the series that was changed on its own. */
const changed = item({
  id: "Own",
  startsAt: "2026-10-13T10:00:00.000Z",
  recurringEventId: "Series",
  recurrenceId: "2026-10-13T07:00:00.000Z",
});

describe("times that move along", () => {
  test("a week stays a week on the clock, also over a change of it", () => {
    const from = "2026-10-19T07:00:00.000Z"; // 9:00 in summer time
    const to = new Date("2026-10-26T08:00:00.000Z"); // 9:00 in winter time
    expect(movedAlong("2026-10-19T08:30:00.000Z", from, to, BERLIN)).toBe("2026-10-26T09:30:00.000Z");
    expect(movedAlong("2026-11-02T08:00:00.000Z", from, to, BERLIN)).toBe("2026-11-09T08:00:00.000Z");
  });

  test("an event changed on its own goes as far as its series, with its date", () => {
    const now = {
      itemId: "Own",
      seriesId: "Series",
      recurrenceId: changed.recurrenceId,
      startsAt: changed.startsAt,
      endsAt: null,
      follows: false,
    };
    expect(movedWith(now, "2026-10-12T07:00:00.000Z", new Date("2026-10-13T08:00:00.000Z"), BERLIN)).toEqual({
      ...now,
      recurrenceId: "2026-10-14T08:00:00.000Z",
      startsAt: "2026-10-14T11:00:00.000Z",
    });
  });
});

describe("what the person saw when they took hold of an entry", () => {
  const OTHER = { rrule: "FREQ=WEEKLY", dtstart: "2026-10-12T07:00:00.000Z" };

  test("a repetition that was read later is never sent as the one they saw", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    held.take();
    items = [event(12, OTHER), event(13, OTHER)];
    const entry = held.find(event(13).id)!;
    expect(held.repeats(entry, "Series")).toEqual(RULE);
    held.take();
    expect(held.repeats(held.find(event(13).id)!, "Series")).toEqual(OTHER);
  });

  test("a single event repeats as null, and a series that is not in view is not known", () => {
    const held = createHeld(() => [item({}), changed]);
    expect(held.repeats(held.find("Item01")!, "Item01")).toBeNull();
    expect(held.repeats(held.find(held.idOf(changed))!, "Series")).toBeUndefined();
    const inView = createHeld(() => [changed, event(14)]);
    expect(inView.find(inView.idOf(changed))!.repeats).toEqual(RULE);
    expect(held.find("Gone")).toBeUndefined();
  });

  test("their own save counts at once, for what they held before it and until the calendar has read it", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    held.take();
    const first = held.find(event(13).id)!;
    const later = { rrule: RULE.rrule, dtstart: "2026-10-12T08:00:00.000Z" };
    held.saved(new Map([["Series", later]]), (entry) =>
      movedWith(entry, "2026-10-12T07:00:00.000Z", new Date("2026-10-12T08:00:00.000Z"), BERLIN),
    );
    // Taken again while the calendar still holds the old entries.
    held.take();
    for (const entry of [first, held.find(event(13).id)!]) {
      expect(held.repeats(entry, "Series")).toEqual(later);
      expect(held.current(entry).recurrenceId).toBe("2026-10-13T08:00:00.000Z");
    }
    // The calendar has read again: what someone else changed since counts now.
    items = [event(12, OTHER), event(13, OTHER)];
    held.take();
    const read = held.find(event(13).id)!;
    expect(held.repeats(read, "Series")).toEqual(OTHER);
    expect(held.current(read).recurrenceId).toBe("2026-10-13T07:00:00.000Z");
  });
});

describe("the ids of the events of a series in the calendar", () => {
  /** What the ids are after each of these reads. */
  const idsAfter = (...reads: CalendarItem[][]) => {
    let items = reads[0]!;
    const held = createHeld(() => items, BERLIN);
    return reads.map((read) => {
      items = read;
      return read.map(held.idOf);
    });
  };
  const days = (...list: number[]) => list.map((day) => nine(`2026-10-${day}`));
  const DAILY = "FREQ=DAILY;COUNT=4";

  test("each event keeps its own when the whole series moves, by days and by hours, there and back", () => {
    const series = (list: string[]) => seriesOf("Series", list, DAILY);
    const [before, ...after] = idsAfter(
      series(days(12, 13, 14, 15)),
      series(days(13, 14, 15, 16)),
      series(days(13, 14, 15, 16).map((date) => date.replace("T07", "T09"))),
      series(days(12, 13, 14, 15)),
      // Over the change of the clock
      series([24, 25, 26, 27].map((day) => nine(`2026-10-${day}`))),
    );
    expect(new Set(before).size).toBe(4);
    for (const ids of after) expect(ids).toEqual(before!);
  });

  test("what was changed on its own keeps its id too, and what is no series has the one of its item", () => {
    const [before, after] = idsAfter(
      [...seriesOf("Series", days(12, 14), DAILY), changed, item({})],
      [
        ...seriesOf("Series", days(13, 15), DAILY),
        { ...changed, startsAt: "2026-10-14T10:00:00.000Z", recurrenceId: "2026-10-14T07:00:00.000Z" },
        item({}),
      ],
    );
    expect(new Set(before).size).toBe(4);
    expect(after).toEqual(before!);
    expect(before![3]).toBe("Item01");
  });

  test("an event that gets an item of its own stays the same event", () => {
    const [before, after] = idsAfter(seriesOf("Series", days(12, 13, 14), DAILY), [
      ...seriesOf("Series", days(12, 14), DAILY, [nine("2026-10-13")]),
      { ...changed, startsAt: "2026-10-13T12:00:00.000Z" },
    ]);
    expect([after![0], after![2], after![1]]).toEqual(before!);
  });

  test("this and the following ones keep theirs in the new series, also when it moves on and is cut again", () => {
    const first = seriesOf("Series", days(12, 13, 14, 15), DAILY);
    const [before, cut, again] = idsAfter(
      first,
      [...seriesOf("Series", days(12, 13), "FREQ=DAILY;COUNT=2"), ...seriesOf("Later", days(15, 16), "FREQ=DAILY;COUNT=2")],
      [
        ...seriesOf("Series", days(12, 13), "FREQ=DAILY;COUNT=2"),
        ...seriesOf("Later", days(15), "FREQ=DAILY;COUNT=1"),
        ...seriesOf("Last", days(18), "FREQ=DAILY;COUNT=1"),
      ],
    );
    expect(cut).toEqual(before!);
    expect(again).toEqual(before!);
  });

  test("a series that someone creates meanwhile never takes the ids of another one", () => {
    const [before, after] = idsAfter(seriesOf("Series", days(12, 13), DAILY), [
      ...seriesOf("Series", days(12, 13), DAILY),
      ...seriesOf("Other", days(12, 13), DAILY),
    ]);
    expect(after!.slice(0, 2)).toEqual(before!);
    expect(new Set(after).size).toBe(4);
  });

  test("a series with named weekdays keeps them, so an event of the same day is the same one", () => {
    const rrule = "FREQ=WEEKLY;BYDAY=MO,WE,FR";
    const [before, after] = idsAfter(
      seriesOf("Series", days(12, 14, 16), rrule),
      seriesOf(
        "Series",
        days(14, 16).map((date) => date.replace("T07", "T09")),
        rrule,
      ),
    );
    expect(after).toEqual(before!.slice(1));
  });

  test("a monthly series counts in months, however long they are", () => {
    const months = (day: string) => ["01", "02", "03", "04"].map((month) => nine(`2026-${month}-${day}`));
    const [before, after] = idsAfter(seriesOf("Series", months("10"), "FREQ=MONTHLY"), seriesOf("Series", months("12"), "FREQ=MONTHLY"));
    expect(after).toEqual(before!);
  });

  test("every event keeps its own through moves that come back to earlier times, whoever makes them and over a change of the clock", () => {
    let seed = 6940;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const HOUR = 3_600_000;
    /** A time as the clock in Berlin shows it, as an instant. */
    const instant = (clock: number) =>
      new Date(dates.zonedDateTimeToInstant(new Date(clock).toISOString().slice(0, 19), BERLIN.timeZone)).toISOString();
    const nth = {
      "FREQ=DAILY": (index: number) => Date.UTC(2026, 9, 22 + index, 9),
      "FREQ=WEEKLY": (index: number) => Date.UTC(2026, 9, 12 + 7 * index, 9),
      "FREQ=MONTHLY": (index: number) => Date.UTC(2026, 7 + index, 12, 9),
    };
    const places = [-48, -24, -2, 0, 0, 0, 1, 4, 24, 25];
    let [returns, cuts] = [0, 0];
    for (let round = 0; round < 300; round++) {
      const rule = (["FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY"] as const)[random(3)]!;
      /** A series, which of the first events it has, and how many hours it stands beside where they were. */
      let parts = [{ id: "Series", from: 0, count: 4 + random(4), by: 0 }];
      const read = () =>
        parts.flatMap(({ id, from, count, by }) => {
          const times = Array.from({ length: count }, (_, index) => instant(nth[rule](from + index) + by * HOUR));
          return seriesOf(id, times, `${rule};COUNT=${count}`);
        });
      let items = read();
      const held = createHeld(() => items, BERLIN);
      const names = items.map(held.idOf);
      expect(new Set(names).size).toBe(names.length);
      const steps = 2 + random(5);
      for (let step = 0; step < steps; step++) {
        const before = items;
        const inHand = random(names.length);
        held.take();
        const index = random(names.length);
        const part = parts.find(({ from, count }) => index >= from && index < from + count)!;
        const others = places.filter((place) => place !== part.by);
        const by = others[random(others.length)]!;
        // From its first event on, a series stays the same one.
        const cut = random(2) === 0 && index > part.from;
        const moved = cut ? { id: `Later${step}`, from: index, count: part.from + part.count - index, by } : { ...part, by };
        parts = parts.flatMap((other) => (other !== part ? [other] : cut ? [{ ...part, count: index - part.from }, moved] : [moved]));
        if (cut) cuts++;
        if (by === 0) returns++;
        const after = read();
        if (random(2) === 0)
          // This person made the change, so it counts before the calendar has read it.
          held.saved(new Map(), (entry) =>
            entry.seriesId === part.id && Date.parse(entry.recurrenceId!) >= Date.parse(before[moved.from]!.recurrenceId!)
              ? {
                  ...movedWith(entry, before[index]!.recurrenceId!, new Date(after[index]!.recurrenceId!), BERLIN),
                  seriesId: moved.id,
                }
              : entry,
          );
        items = after;
        const chain = JSON.stringify({ round, step, rule, parts });
        expect([chain, items.map(held.idOf)]).toEqual([chain, names]);
        const entry = held.find(names[inHand]!);
        expect([chain, entry && held.current(entry).recurrenceId]).toEqual([chain, items[inHand]!.recurrenceId]);
      }
    }
    expect([returns > 100, cuts > 100]).toEqual([true, true]);
  });

  test("an event that is held is the same one after its series moved, and the save starts from where it is now", () => {
    let items = seriesOf("Series", days(12, 13, 14), DAILY);
    const held = createHeld(() => items, BERLIN);
    const id = held.idOf(items[1]!);
    held.take();
    items = seriesOf("Series", days(13, 14, 15), DAILY);
    const entry = held.find(id)!;
    expect(held.current(entry).recurrenceId).toBe(nine("2026-10-14"));
    expect(held.repeats(entry, "Series")).toEqual({ rrule: DAILY, dtstart: nine("2026-10-13") });
  });

  test("a change that is shown before the calendar reads again leaves the event the one that it was", () => {
    let items: CalendarItem[] = seriesOf("Series", days(12, 13), DAILY);
    const held = createHeld(() => items, BERLIN);
    const [one, id] = items.map(held.idOf);
    held.saved(new Map());
    held.show(id!, (itemId) => {
      items = items.map((entry) => (entry.id === itemId ? { ...entry, startsAt: "2026-10-13T12:00:00.000Z" } : entry));
    });
    expect(items.map(held.idOf)).toEqual([one!, id!]);
    expect(held.find(id!)!.item.startsAt).toBe("2026-10-13T12:00:00.000Z");
  });
});
