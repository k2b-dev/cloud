import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { repetitionOf, sameSeries } from "@/presentation/recurrence";
import { splitRecurringEvent } from "@/service/recurrence";
import { createHeld, movedAlong, movedWith } from "./held";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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
const nine = (day: string) => new Date(dates.zonedDateTimeToInstant(`${day}T09:00:00`, BERLIN.timeZone)).toISOString();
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
    expect(movedWith(now, "2026-10-12T07:00:00.000Z", new Date("2026-10-13T08:00:00.000Z"), "FREQ=DAILY", BERLIN)).toEqual({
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
    expect(held.repeats(entry, "Series")).toMatchObject(RULE);
    held.take();
    expect(held.repeats(held.find(event(13).id)!, "Series")).toMatchObject(OTHER);
  });

  test("a single event repeats as null, and a series that is not in view is not known", () => {
    const held = createHeld(() => [item({}), changed]);
    expect(held.repeats(held.find("Item01")!, "Item01")).toBeNull();
    expect(held.repeats(held.find(held.idOf(changed))!, "Series")).toBeUndefined();
    const inView = createHeld(() => [changed, event(14)]);
    expect(inView.find(inView.idOf(changed))!.repeats).toMatchObject(RULE);
    expect(held.find("Gone")).toBeUndefined();
  });

  test("their own save counts at once, for what they held before it and until the calendar has read it", () => {
    let items = [event(12), event(13)];
    const held = createHeld(() => items);
    held.take();
    const first = held.find(event(13).id)!;
    const later = { rrule: RULE.rrule, dtstart: "2026-10-12T08:00:00.000Z" };
    held.saved(new Map([["Series", later]]), (entry) =>
      movedWith(entry, "2026-10-12T07:00:00.000Z", new Date("2026-10-12T08:00:00.000Z"), RULE.rrule, BERLIN),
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
    expect(held.repeats(read, "Series")).toMatchObject(OTHER);
    expect(held.current(read).recurrenceId).toBe("2026-10-13T07:00:00.000Z");
  });
});

describe("the ids of the events of a series in the calendar", () => {
  const days = (...list: number[]) => list.map((day) => nine(`2026-10-${day}`));
  const DAILY = "FREQ=DAILY;COUNT=4";
  /** A series as the server gives it to who changes it. */
  const seriesItem = (id: string, start: string, rrule: string, exdate: string[] = []): SpaceItem =>
    ({
      ...item({ id, startsAt: start, endsAt: new Date(Date.parse(start) + HOUR).toISOString() }),
      recurrence: { rrule, dtstart: start, exdate },
    }) as unknown as SpaceItem;
  /** A calendar, and what this person and others do to its series. */
  const calendar = (first: readonly CalendarItem[]) => {
    let items = first;
    const held = createHeld(() => items, BERLIN);
    return {
      held,
      ids: () => items.map(held.idOf),
      read: (next: readonly CalendarItem[]) => {
        items = next;
        return items.map(held.idOf);
      },
      /** This person moves a series, and the calendar reads it after the answer, or the answer is lost. */
      move: (sent: { series: SpaceItem; from: string; saved: SpaceItem; next: CalendarItem[] }, order: Order) => {
        if (order === "answered") {
          held.moved(sent.series, sent.from, sent.saved);
          held.saved(new Map(), (entry) =>
            entry.seriesId === sent.series.id && Date.parse(entry.recurrenceId!) >= Date.parse(sent.from)
              ? {
                  ...movedWith(entry, sent.from, new Date(sent.saved.startsAt!), sent.series.recurrence!.rrule, BERLIN),
                  seriesId: sent.saved.id,
                }
              : entry,
          );
        }
        items = sent.next;
        return items.map(held.idOf);
      },
    };
  };
  const ORDERS = ["answered", "answer lost"] as const;
  type Order = (typeof ORDERS)[number];

  for (const order of ORDERS) {
    test(`the first event was deleted, and the next one goes to its place: every event keeps its id only when the server has confirmed it (${order})`, () => {
      const [monday, sunday] = days(12, 11);
      const page = calendar(seriesOf("Series", days(13, 14, 15, 16), "FREQ=DAILY;COUNT=5", [monday!], monday));
      const before = page.ids();
      const after = page.move(
        {
          series: seriesItem("Series", monday!, "FREQ=DAILY;COUNT=5", [monday!]),
          from: nine("2026-10-13"),
          saved: seriesItem("Series", monday!, DAILY, [sunday!]),
          next: seriesOf("Series", days(12, 13, 14, 15), DAILY, [sunday!]),
        },
        order,
      );
      if (order === "answered") expect(after).toEqual(before);
      else expect(after.filter((id) => before.includes(id))).toEqual([]);
      // The next read has the same names.
      expect(page.read(seriesOf("Series", days(12, 13, 14, 15), DAILY, [sunday!]))).toEqual(after);
    });

    for (const [rrule, start] of [
      ["FREQ=MONTHLY;INTERVAL=3;COUNT=4", "2026-07-14"],
      ["FREQ=YEARLY;COUNT=4", "2025-10-14"],
      ["FREQ=WEEKLY", "2026-08-05"],
      ["FREQ=WEEKLY;BYDAY=MO,WE,FR", "2026-08-05"],
    ] as const)
      for (const to of ["2026-10-14T06:45:00.000Z", "2026-10-14T07:15:00.000Z", "2026-10-12T07:00:00.000Z"])
        test(`${rrule}: the one event that is loaded goes to ${to} with the following ones and keeps its id only when the server has confirmed it (${order})`, () => {
          const from = nine("2026-10-14");
          const page = calendar(seriesOf("Series", [from], rrule, [], nine(start)));
          const { startsAt, endsAt, recurrence } = seriesItem("Series", nine(start), rrule);
          const event = { id: "Series", title: "", start: startsAt!, end: endsAt!, recurrence: { rrule, dtstart: recurrence!.dtstart! } };
          const later = splitRecurringEvent({ event, recurrenceId: from, nextStart: to, dateConfig: BERLIN })!.nextRrule;
          const before = page.ids();
          const after = page.move(
            {
              series: seriesItem("Series", nine(start), rrule),
              from,
              saved: seriesItem("Later", to, later),
              next: seriesOf("Later", [to], later),
            },
            order,
          );
          if (order === "answered") expect(after).toEqual(before);
          else expect(before).not.toContain(after[0]!);
        });
  }

  test("a monthly series from the last day of January keeps its ids, whole and from one event on", () => {
    const rrule = "FREQ=MONTHLY;COUNT=5";
    const on = (...list: string[]) =>
      list.map((day) => new Date(dates.zonedDateTimeToInstant(`${day}T09:00:00`, BERLIN.timeZone)).toISOString());
    const january = on("2027-01-31", "2027-02-28", "2027-03-28", "2027-04-28", "2027-05-28");
    const page = calendar(seriesOf("Series", january, rrule));
    const before = page.ids();
    const february = on("2027-02-03", "2027-03-03", "2027-04-03", "2027-05-03", "2027-06-03");
    const whole = { series: seriesItem("Series", january[0]!, rrule), from: january[0]!, saved: seriesItem("Series", february[0]!, rrule) };
    expect(page.move({ ...whole, next: seriesOf("Series", february, rrule) }, "answered")).toEqual(before);
    const later = on("2027-04-01", "2027-05-01", "2027-06-01");
    const cut = [...seriesOf("Series", february.slice(0, 2), "FREQ=MONTHLY;COUNT=2"), ...seriesOf("Later", later, "FREQ=MONTHLY;COUNT=3")];
    const sent = { series: whole.saved, from: february[2]!, saved: seriesItem("Later", later[0]!, "FREQ=MONTHLY;COUNT=3") };
    expect(page.move({ ...sent, next: cut }, "answered")).toEqual(before);
  });

  test("a series with named weekdays keeps them: the event that was moved keeps its id, and the others go as many days", () => {
    const rrule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    const page = calendar(seriesOf("Series", days(12, 13, 14, 15, 16), rrule));
    const [monday, , wednesday, thursday, friday] = page.ids();
    const after = page.move(
      {
        series: seriesItem("Series", nine("2026-10-12"), rrule),
        from: nine("2026-10-14"),
        saved: seriesItem("Later", nine("2026-10-13"), rrule),
        next: [
          ...seriesOf("Series", days(12), "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=1"),
          ...seriesOf("Later", days(13, 14, 15, 16), rrule),
        ],
      },
      "answered",
    );
    expect(after.slice(0, 4)).toEqual([monday!, wednesday!, thursday!, friday!]);
    expect(new Set(after).size).toBe(5);
  });

  test("someone else moves the series: none of its events has an id that another one had", () => {
    const [monday, sunday] = days(12, 11);
    for (const [first, next] of [
      // By a day, so the server gives most of the old dates again
      [seriesOf("Series", days(12, 13, 14, 15), DAILY), seriesOf("Series", days(13, 14, 15, 16), DAILY)],
      [
        seriesOf("Series", days(12, 13, 14, 15), DAILY),
        [...seriesOf("Series", days(12, 13), "FREQ=DAILY;COUNT=2"), ...seriesOf("Later", days(15, 16), "FREQ=DAILY;COUNT=2")],
      ],
      // Its first event was deleted, and the next one went there, so it begins as before.
      [
        seriesOf("Series", days(13, 14, 15), "FREQ=DAILY", [monday!], monday),
        seriesOf("Series", days(12, 13, 14, 15), "FREQ=DAILY", [sunday!], monday),
      ],
    ] as const) {
      const page = calendar(first);
      const { held } = page;
      const before = page.ids();
      const inHand = first.at(-1)!;
      held.take();
      const after = page.read(next);
      const stay = next.filter((entry) => entry.recurringEventId === "Series" && next.some((other) => other.recurringEventId === "Later"));
      expect(after.filter((id) => before.includes(id))).toEqual(stay.map(held.idOf));
      // What this person holds is what they saw. The server refuses it, because the series is another one now.
      const entry = held.find(before.at(-1)!)!;
      expect(entry.item).toBe(inHand);
      const now = { recurrence: next.at(-1)!.recurrence, startsAt: null };
      const known = held.repeats(entry, "Series")!;
      if (stay.length === 0) expect([sameSeries(known, repetitionOf(now), BERLIN), held.isMoved(entry)]).toEqual([false, true]);
    }
  });

  test("the answer is lost, and someone else moved the series to the very same place, but from another event: no event gets the id of another one", () => {
    const [monday, wednesday] = days(12, 14);
    const first = nine("2026-08-05");
    const weekly = (...list: string[]) => list.map(nine);
    type Case = { shown: CalendarItem[]; series: SpaceItem; from: string; to: string; next: CalendarItem[]; stay: number };
    const cut = (rrule: string, earlier: string[], end: string, later: string[], rest: string): Case => ({
      shown: seriesOf("Series", days(12, 13, 14, 15, 16), rrule),
      series: seriesItem("Series", monday!, rrule),
      from: wednesday!,
      to: later[0]!,
      next: [...seriesOf("Series", earlier, end), ...seriesOf("Other", later, rest)],
      stay: earlier.length,
    });
    const cases: Record<string, Case> = {
      "a day later, without an end": cut("FREQ=DAILY", days(12, 13, 14), "FREQ=DAILY;COUNT=3", days(16, 17, 18), "FREQ=DAILY"),
      "a day later, with a number": cut("FREQ=DAILY;COUNT=5", days(12, 13, 14), "FREQ=DAILY;COUNT=3", days(16, 17), "FREQ=DAILY;COUNT=2"),
      "a day later, with a time as the end": cut(
        "FREQ=DAILY",
        days(12, 13, 14),
        "FREQ=DAILY;UNTIL=20261015T065959Z",
        days(16, 17),
        "FREQ=DAILY",
      ),
      "a day earlier, without an end": cut("FREQ=DAILY", days(12), "FREQ=DAILY;COUNT=1", days(16, 17, 18, 19), "FREQ=DAILY"),
      "as a whole, so that its first event stands there": {
        shown: seriesOf("Series", days(12, 13, 14, 15, 16), "FREQ=DAILY"),
        series: seriesItem("Series", monday!, "FREQ=DAILY"),
        from: wednesday!,
        to: nine("2026-10-15"),
        next: seriesOf("Series", days(15, 16, 17), "FREQ=DAILY"),
        stay: 0,
      },
      "from an earlier event that is not loaded": {
        shown: seriesOf("Series", weekly("2026-10-14", "2026-10-21"), "FREQ=WEEKLY", [], first),
        series: seriesItem("Series", first, "FREQ=WEEKLY"),
        from: wednesday!,
        to: nine("2026-10-16"),
        next: seriesOf("Other", weekly("2026-10-16", "2026-10-23"), "FREQ=WEEKLY"),
        stay: 0,
      },
      "a week earlier, and what stays is not loaded": {
        shown: seriesOf("Series", weekly("2026-10-07", "2026-10-14", "2026-10-21"), "FREQ=WEEKLY", [], first),
        series: seriesItem("Series", first, "FREQ=WEEKLY"),
        from: wednesday!,
        to: nine("2026-10-16"),
        next: seriesOf("Other", weekly("2026-10-16", "2026-10-23", "2026-10-30"), "FREQ=WEEKLY"),
        stay: 0,
      },
      "whole, while its first event is deleted": {
        shown: seriesOf("Series", days(13, 14, 15), "FREQ=DAILY", [monday!], monday),
        series: seriesItem("Series", monday!, "FREQ=DAILY", [monday!]),
        from: nine("2026-10-13"),
        to: wednesday!,
        next: seriesOf("Series", days(15, 16, 17), "FREQ=DAILY", [wednesday!], wednesday),
        stay: 0,
      },
      "from its first event that is left, instead of whole": {
        shown: seriesOf("Series", days(13, 14, 15), "FREQ=DAILY", [monday!], monday),
        series: seriesItem("Series", monday!, "FREQ=DAILY", [monday!]),
        from: monday!,
        to: wednesday!,
        next: seriesOf("Series", days(14, 15, 16), "FREQ=DAILY", [nine("2026-10-13")], wednesday),
        stay: 0,
      },
    };
    const wrong = Object.entries(cases).flatMap(([name, { shown, series, from, to, next, stay }]) => {
      const page = calendar(shown);
      const before = page.ids();
      const inHand = shown.find((entry) => entry.recurrenceId === from) ?? shown[0]!;
      const id = page.held.idOf(inHand);
      page.held.take();
      const { recurrence } = series;
      const after = page.move({ series, from, saved: seriesItem("Lost", to, recurrence!.rrule), next }, "answer lost");
      const taken = after.slice(stay).filter((other) => before.includes(other));
      const holds = page.held.find(id)?.item === inHand || next.slice(0, stay).some((entry) => entry.recurrenceId === from);
      return after.slice(0, stay).join() === before.slice(0, stay).join() && taken.length === 0 && holds ? [] : [{ name, taken, holds }];
    });
    expect(wrong).toEqual([]);
  });

  test("someone deletes the first event and moves the next one to its place between two reads: no event gets the id of another one", () => {
    for (const rrule of ["FREQ=DAILY", "FREQ=DAILY;COUNT=4", "FREQ=DAILY;UNTIL=20261015T070000Z"]) {
      const first = seriesOf("Series", days(12, 13, 14, 15), rrule);
      const page = calendar(first);
      const before = page.ids();
      page.held.take();
      const next = seriesOf("Series", days(12, 13, 14), rrule, days(11));
      expect(page.read(next).filter((id) => before.includes(id))).toEqual([]);
      const entry = page.held.find(before[1]!)!;
      expect(entry.item).toBe(first[1]!);
      const now = repetitionOf({ recurrence: next[0]!.recurrence, startsAt: null });
      expect([page.held.isMoved(entry), sameSeries(page.held.repeats(entry, "Series")!, now, BERLIN)]).toEqual([true, false]);
    }
  });

  test("someone moves a rare series and changes the one event that is loaded: it does not get the id of the event that was there", () => {
    const rrule = "FREQ=MONTHLY;INTERVAL=3";
    const page = calendar(seriesOf("Series", days(14), rrule, [], nine("2026-07-14")));
    const [id] = page.ids();
    const date = nine("2026-10-14");
    const other = { ...changed, startsAt: date, recurrenceId: date };
    expect(page.read([other])).not.toContain(id!);
    // An event that this person changed on its own stays the one it was.
    const mine = calendar(seriesOf("Series", days(14), rrule, [], nine("2026-07-14")));
    const [own] = mine.ids();
    mine.held.alone("Own", own!);
    expect(mine.read([other])).toEqual([own!]);
  });

  test("someone else deletes events or gives the series another title or end: every event keeps its id", () => {
    const page = calendar(seriesOf("Series", days(12, 13, 14, 15), DAILY));
    const before = page.ids();
    const deleted = seriesOf("Series", days(13, 14), "FREQ=DAILY;COUNT=3", days(12), nine("2026-10-12"));
    expect(page.read(deleted.map((entry) => ({ ...entry, title: "Daily" })))).toEqual(before.slice(1, 3));
  });

  test("an event that was changed on its own keeps its id when its series moves, also when nothing else of it is loaded", () => {
    for (const others of [seriesOf("Series", days(12, 14), DAILY), []]) {
      const page = calendar([changed, item({}), ...others]);
      const before = page.ids();
      const moved = { ...changed, startsAt: "2026-10-14T10:00:00.000Z", recurrenceId: "2026-10-14T07:00:00.000Z" };
      expect(page.read([moved, item({})])).toEqual(before.slice(0, 2));
      expect(before[1]).toBe("Item01");
    }
  });

  test("an event that gets an item of its own stays the same event", () => {
    const page = calendar(seriesOf("Series", days(12, 13, 14), DAILY));
    const before = page.ids();
    const after = page.read([
      ...seriesOf("Series", days(12, 14), DAILY, [nine("2026-10-13")]),
      { ...changed, startsAt: "2026-10-13T12:00:00.000Z" },
    ]);
    expect([after[0], after[2], after[1]]).toEqual(before);
  });

  test("a series that someone creates meanwhile never takes the ids of another one", () => {
    const page = calendar(seriesOf("Series", days(12, 13), DAILY));
    const before = page.ids();
    const after = page.read([...seriesOf("Series", days(12, 13), DAILY), ...seriesOf("Other", days(12, 13), DAILY)]);
    expect(after.slice(0, 2)).toEqual(before);
    expect(new Set(after).size).toBe(4);
  });

  test("the earlier part of a series that someone makes longer never takes the ids of the later part", () => {
    const page = calendar(seriesOf("Series", days(12, 13, 14, 15), DAILY));
    const before = page.ids();
    const later = seriesOf("Later", days(15, 16), "FREQ=DAILY;COUNT=2");
    const cut = {
      series: seriesItem("Series", nine("2026-10-12"), DAILY),
      from: nine("2026-10-14"),
      saved: seriesItem("Later", nine("2026-10-15"), "FREQ=DAILY;COUNT=2"),
      next: [...seriesOf("Series", days(12, 13), "FREQ=DAILY;COUNT=2"), ...later],
    };
    expect(page.move(cut, "answered")).toEqual(before);
    const after = page.read([...seriesOf("Series", days(12, 13, 14, 15), DAILY), ...later]);
    expect([...after.slice(0, 2), ...after.slice(4)]).toEqual(before);
    expect(new Set(after).size).toBe(6);
  });

  test("every event keeps its id through this person's moves, there and back, over a change of the clock and with deleted events", () => {
    let seed = 6940;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    /** A time as the clock in Berlin shows it, as an instant. */
    const instant = (clock: number) =>
      new Date(dates.zonedDateTimeToInstant(new Date(clock).toISOString().slice(0, 19), BERLIN.timeZone)).toISOString();
    const months = (start: number, step: number) => (index: number) => {
      const date = new Date(start);
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + step * index, date.getUTCDate(), date.getUTCHours());
    };
    const nth: Record<string, (start: number) => (index: number) => number> = {
      "FREQ=DAILY": (start) => (index) => start + index * DAY,
      "FREQ=DAILY;INTERVAL=2": (start) => (index) => start + index * 2 * DAY,
      "FREQ=WEEKLY": (start) => (index) => start + index * 7 * DAY,
      "FREQ=MONTHLY": (start) => months(start, 1),
      "FREQ=MONTHLY;INTERVAL=3": (start) => months(start, 3),
      "FREQ=YEARLY": (start) => months(start, 12),
    };
    const rules = Object.keys(nth);
    const places = [-48, -24, -2, 0, 0, 0, 1, 4, 24, 25, 48];
    const seen = { returns: 0, cuts: 0, onDeleted: 0, alone: 0, lost: 0 };
    for (let round = 0; round < 200; round++) {
      const rule = rules[random(rules.length)]!;
      const at = nth[rule]!;
      /** The series, the number of the event that each begins with, where that is on the clock, and what was deleted. */
      type Part = { id: string; from: number; count: number; start: number };
      let parts: Part[] = [{ id: "Series", from: 0, count: 5 + random(4), start: Date.UTC(2026, 9, 20, 9) }];
      const deleted = new Set(random(2) ? [0] : random(2) ? [0, 1] : [1 + random(3)]);
      /** The first event the calendar has loaded: of a rare series often only some later ones. */
      const loaded = random(3);
      const numbers = () => parts.flatMap(({ from, count }) => Array.from({ length: count }, (_, index) => from + index));
      const timeOf = (part: Part, number: number) => at(part.start)(number - part.from);
      const partOf = (number: number) => parts.find(({ from, count }) => number >= from && number < from + count)!;
      const ruleOf = ({ count }: Part) => `${rule};COUNT=${count}`;
      const excluded = (part: Part) =>
        [...deleted].filter((number) => partOf(number) === part).map((number) => instant(timeOf(part, number)));
      const read = (): [number, CalendarItem][] =>
        numbers()
          .filter((number) => number >= loaded && !deleted.has(number))
          .map((number) => {
            const part = partOf(number);
            const time = instant(timeOf(part, number));
            return [number, seriesOf(part.id, [time], ruleOf(part), excluded(part), instant(part.start))[0]!];
          });
      const page = calendar(read().map(([, entry]) => entry));
      const names = new Map(read().map(([number], index) => [number, page.ids()[index]!]));
      expect(new Set(names.values()).size).toBe(names.size);
      for (let step = 0, steps = 2 + random(5); step < steps; step++) {
        const shown = [...names.keys()];
        const [index, inHand] = [shown[random(shown.length)]!, shown[random(shown.length)]!];
        const part = partOf(index);
        const from = timeOf(part, index);
        const first = Array.from({ length: part.count }, (_, number) => part.from + number).find((number) => !deleted.has(number))!;
        // Mostly to one of the places around the old one, and an event after a deleted one also to the place of that.
        const onto = random(3) === 0 && deleted.has(index - 1) && partOf(index - 1) === part;
        const to = onto ? timeOf(part, index - 1) : from + places[random(places.length)]! * HOUR;
        if (to === from) continue;
        if (index !== first && random(2)) {
          // The whole series goes as far as this event does.
          const old = seriesItem(part.id, instant(part.start), ruleOf(part), excluded(part));
          const start = part.start;
          part.start += to - from;
          const saved = seriesItem(part.id, instant(part.start), ruleOf(part), excluded(part));
          page.held.take();
          send({ series: old, from: instant(start), saved }, part);
          continue;
        }
        const old = seriesItem(part.id, instant(part.start), ruleOf(part), excluded(part));
        page.held.take();
        let saved: SpaceItem;
        if (index === first) {
          // Nothing stays before it, so the series goes on as the same one. Its deleted events before go along.
          if (onto) seen.onDeleted++;
          const gone = Array.from({ length: index - part.from }, (_, number) => instant(timeOf(part, part.from + number) + to - from));
          for (let number = part.from; number < index; number++) deleted.delete(number);
          part.count -= index - part.from;
          part.from = index;
          part.start = to;
          saved = seriesItem(part.id, instant(to), ruleOf(part), [...gone, ...excluded(part)]);
        } else {
          seen.cuts++;
          if (index === loaded) seen.alone++;
          const later: Part = { id: `Later${step}`, from: index, count: part.from + part.count - index, start: to };
          part.count = index - part.from;
          parts = [...parts, later].sort((one, other) => one.from - other.from);
          saved = seriesItem(later.id, instant(to), ruleOf(later), excluded(later));
        }
        if (to < from) seen.returns++;
        send({ series: old, from: instant(from), saved }, partOf(index));

        function send(sent: { series: SpaceItem; from: string; saved: SpaceItem }, moved: Part) {
          const isLost = random(4) === 0;
          const ids = page.move({ ...sent, next: read().map(([, entry]) => entry) }, isLost ? "answer lost" : "answered");
          if (isLost) {
            seen.lost++;
            const known = [...names.values()];
            for (const [at, [number]] of read().entries()) {
              if (partOf(number) !== moved) continue;
              expect(known).not.toContain(ids[at]!);
              names.set(number, ids[at]!);
            }
          }
          const chain = JSON.stringify({ round, step, rule, parts, deleted: [...deleted] });
          expect([chain, ids]).toEqual([chain, read().map(([number]) => names.get(number)!)]);
          if (isLost && partOf(inHand) === moved) return;
          const entry = page.held.find(names.get(inHand)!);
          const now = read().find(([number]) => number === inHand)![1];
          expect([chain, entry && page.held.current(entry).recurrenceId]).toEqual([chain, now.recurrenceId]);
        }
      }
    }
    expect(Object.entries(seen).filter(([, count]) => count < 10)).toEqual([]);
  });

  test("an event that is held is the same one after this person moved its series, and the save starts from where it is now", () => {
    const page = calendar(seriesOf("Series", days(12, 13, 14), DAILY));
    const [, id] = page.ids();
    page.held.take();
    const saved = seriesItem("Series", nine("2026-10-13"), DAILY);
    const next = seriesOf("Series", days(13, 14, 15), DAILY);
    page.move({ series: seriesItem("Series", nine("2026-10-12"), DAILY), from: nine("2026-10-12"), saved, next }, "answered");
    const entry = page.held.find(id!)!;
    expect(page.held.current(entry).recurrenceId).toBe(nine("2026-10-14"));
    expect(page.held.repeats(entry, "Series")).toMatchObject({ rrule: DAILY, dtstart: nine("2026-10-13") });
  });

  test("a change that is shown before the calendar reads again leaves the event the one that it was", () => {
    let items: CalendarItem[] = seriesOf("Series", days(12, 13), DAILY);
    const held = createHeld(() => items, BERLIN);
    const [one, id] = items.map(held.idOf);
    // The whole series went a day further, and only the event in the hand shows it already.
    held.moved(seriesItem("Series", nine("2026-10-12"), DAILY), nine("2026-10-12"), seriesItem("Series", nine("2026-10-13"), DAILY));
    held.saved(new Map());
    held.show(id!, (itemId) => {
      items = items.map((entry) => (entry.id === itemId ? { ...entry, startsAt: "2026-10-13T12:00:00.000Z" } : entry));
    });
    expect(items.map(held.idOf)).toEqual([one!, id!]);
    expect(held.find(id!)!.item.startsAt).toBe("2026-10-13T12:00:00.000Z");
    items = seriesOf("Series", days(13, 14), DAILY);
    expect(items.map(held.idOf)).toEqual([one!, id!]);
  });
});
