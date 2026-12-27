import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import {
  endRecurrenceBefore,
  expandRecurringEvents,
  movedSeriesDates,
  parseRecurrenceRule,
  type RecurringEvent,
  resolveRecurringOccurrence,
  shiftRecurrenceRule,
  splitRecurringEvent,
} from "./recurrence";

const baseEvent = {
  id: "weekly",
  title: "Weekly planning",
  start: "2026-05-04T09:00:00.000Z",
  end: "2026-05-04T10:30:00.000Z",
};

describe("parseRecurrenceRule", () => {
  test("parses common RFC 5545 recurrence parts", () => {
    expect(parseRecurrenceRule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5")).toEqual({
      freq: "WEEKLY",
      interval: 2,
      count: 5,
      byDay: [1, 3],
      until: undefined,
    });
  });

  test("rejects unsupported or invalid rules", () => {
    expect(() => parseRecurrenceRule("FREQ=HOURLY")).toThrow("Recurrence rule requires");
    expect(() => parseRecurrenceRule("FREQ=DAILY;INTERVAL=0")).toThrow("INTERVAL");
    expect(() => parseRecurrenceRule("FREQ=DAILY;COUNT=0")).toThrow("COUNT");
    expect(() => parseRecurrenceRule("FREQ=WEEKLY;BYDAY=MO,NOPE")).toThrow("BYDAY");
    expect(() => parseRecurrenceRule("FREQ=DAILY;UNTIL=not-a-date")).toThrow("UNTIL");
    expect(() => parseRecurrenceRule("FREQ=DAILY;UNTIL=20260231T090000Z")).toThrow("UNTIL");
    expect(() => parseRecurrenceRule("FREQ=DAILY;BYDAY=MO")).toThrow("weekly");
    expect(() => parseRecurrenceRule("FREQ=DAILY;BYMONTHDAY=2")).toThrow("not supported");
    expect(() => parseRecurrenceRule("FREQ=DAILY;COUNT")).toThrow("invalid part");
  });
});

test("moved overrides disappear from the original window and appear exactly once in the destination window", () => {
  const events = [
    {
      id: "series",
      title: "Original",
      start: "2026-01-01T09:00:00Z",
      end: "2026-01-01T10:00:00Z",
      recurrence: { rrule: "FREQ=DAILY;COUNT=1" },
    },
  ];
  const overrides = [
    {
      id: "override",
      recurringEventId: "series",
      recurrenceId: "2026-01-01T09:00:00Z",
      title: "Moved",
      start: "2026-01-02T09:00:00Z",
      end: "2026-01-02T10:00:00Z",
    },
  ];
  expect(expandRecurringEvents({ events, overrides, rangeStart: "2026-01-01T00:00:00Z", rangeEnd: "2026-01-02T00:00:00Z" })).toEqual([]);
  expect(
    expandRecurringEvents({ events, overrides, rangeStart: "2026-01-02T00:00:00Z", rangeEnd: "2026-01-03T00:00:00Z" }).map(
      (item) => item.id,
    ),
  ).toEqual(["override"]);
  expect(
    expandRecurringEvents({ events, overrides, rangeStart: "2026-01-01T00:00:00Z", rangeEnd: "2026-01-03T00:00:00Z" }).map(
      (item) => item.id,
    ),
  ).toEqual(["override"]);
  expect(() =>
    expandRecurringEvents({
      events,
      overrides,
      rangeStart: "2026-01-02T00:00:00Z",
      rangeEnd: "2026-01-03T00:00:00Z",
      expansionLimit: 1,
      requireComplete: true,
    }),
  ).toThrow("Recurrence budget exceeded");
});

describe("expandRecurringEvents", () => {
  test("expands daily series and preserves duration", () => {
    const events = expandRecurringEvents({
      events: [{ ...baseEvent, recurrence: { rrule: "FREQ=DAILY;COUNT=3" } }],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-05-08T00:00:00.000Z",
    });

    expect(events.map((event) => event.start)).toEqual([
      "2026-05-04T09:00:00.000Z",
      "2026-05-05T09:00:00.000Z",
      "2026-05-06T09:00:00.000Z",
    ]);
    expect(events[0]?.end).toBe("2026-05-04T10:30:00.000Z");
  });

  test("expands weekly BYDAY series inside the requested range", () => {
    const events = expandRecurringEvents({
      events: [{ ...baseEvent, recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4" } }],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-05-14T00:00:00.000Z",
    });

    expect(events.map((event) => event.start)).toEqual([
      "2026-05-04T09:00:00.000Z",
      "2026-05-06T09:00:00.000Z",
      "2026-05-11T09:00:00.000Z",
      "2026-05-13T09:00:00.000Z",
    ]);
  });

  test("expands custom weekly interval with selected weekdays", () => {
    const events = expandRecurringEvents({
      events: [{ ...baseEvent, recurrence: { rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4" } }],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-06-01T00:00:00.000Z",
    });

    expect(events.map((event) => event.start)).toEqual([
      "2026-05-04T09:00:00.000Z",
      "2026-05-08T09:00:00.000Z",
      "2026-05-18T09:00:00.000Z",
      "2026-05-22T09:00:00.000Z",
    ]);
  });

  test("honors UNTIL, EXDATE, and overrides", () => {
    const events = expandRecurringEvents({
      events: [
        {
          ...baseEvent,
          recurrence: {
            rrule: "FREQ=DAILY;UNTIL=20260507T090000Z",
            exdate: ["2026-05-05T09:00:00.000Z"],
          },
        },
      ],
      overrides: [
        {
          ...baseEvent,
          id: "weekly-override",
          title: "Weekly planning moved",
          start: "2026-05-06T14:00:00.000Z",
          end: "2026-05-06T15:30:00.000Z",
          recurringEventId: "weekly",
          recurrenceId: "2026-05-06T09:00:00.000Z",
        },
      ],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-05-09T00:00:00.000Z",
    });

    expect(events.map((event) => [event.id, event.title, event.start])).toEqual([
      ["weekly:2026-05-04T09:00:00.000Z", "Weekly planning", "2026-05-04T09:00:00.000Z"],
      ["weekly-override", "Weekly planning moved", "2026-05-06T14:00:00.000Z"],
      ["weekly:2026-05-07T09:00:00.000Z", "Weekly planning", "2026-05-07T09:00:00.000Z"],
    ]);
  });

  test("caps unbounded recurrence expansion", () => {
    const events = expandRecurringEvents({
      events: [{ ...baseEvent, recurrence: { rrule: "FREQ=DAILY" } }],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-06-04T00:00:00.000Z",
      expansionLimit: 5,
    });

    expect(events).toHaveLength(5);
  });

  test("keeps expanding later series after one series ends", () => {
    const events = expandRecurringEvents({
      events: [
        { ...baseEvent, id: "short", recurrence: { rrule: "FREQ=DAILY;COUNT=1" } },
        {
          ...baseEvent,
          id: "later",
          start: "2026-05-06T12:00:00.000Z",
          end: "2026-05-06T13:00:00.000Z",
          recurrence: { rrule: "FREQ=DAILY;COUNT=2" },
        },
      ],
      rangeStart: "2026-05-04T00:00:00.000Z",
      rangeEnd: "2026-05-09T00:00:00.000Z",
    });

    expect(events.map((event) => event.id)).toEqual([
      "short:2026-05-04T09:00:00.000Z",
      "later:2026-05-06T12:00:00.000Z",
      "later:2026-05-07T12:00:00.000Z",
    ]);
  });
});

describe("resolveRecurringOccurrence", () => {
  test("resolves an included occurrence and rejects excluded or invented instants", () => {
    const event = {
      id: "daily",
      title: "Daily stand-up",
      start: "2026-07-01T09:00:00.000Z",
      end: "2026-07-01T09:30:00.000Z",
      recurrence: {
        rrule: "FREQ=DAILY;COUNT=4",
        dtstart: "2026-07-01T09:00:00.000Z",
        exdate: ["2026-07-03T09:00:00.000Z"],
      },
    };

    expect(resolveRecurringOccurrence({ event, recurrenceId: "2026-07-02T09:00:00.000Z" })).toEqual({
      recurrenceId: "2026-07-02T09:00:00.000Z",
      start: "2026-07-02T09:00:00.000Z",
      end: "2026-07-02T09:30:00.000Z",
      allDay: false,
    });
    expect(resolveRecurringOccurrence({ event, recurrenceId: "2026-07-03T09:00:00.000Z" })).toBeNull();
    expect(resolveRecurringOccurrence({ event, recurrenceId: "2026-07-02T10:00:00.000Z" })).toBeNull();
    expect(
      resolveRecurringOccurrence({
        event: { ...event, recurrence: { ...event.recurrence, rrule: "FREQ=DAILY;UNTIL=not-a-date" } },
        recurrenceId: "2026-07-02T09:00:00.000Z",
      }),
    ).toBeNull();
  });

  test("resolves established daily series beyond the calendar expansion page size", () => {
    const event = {
      id: "long-running",
      title: "Daily check",
      start: "2020-01-01T09:00:00.000Z",
      end: "2020-01-01T09:15:00.000Z",
      recurrence: { rrule: "FREQ=DAILY" },
    };

    expect(resolveRecurringOccurrence({ event, recurrenceId: "2027-01-01T09:00:00.000Z" })?.start).toBe("2027-01-01T09:00:00.000Z");
  });
});

describe("recurrence series changes", () => {
  test("moves an absolute UNTIL boundary with the series", () => {
    expect(shiftRecurrenceRule("FREQ=DAILY;COUNT=4;UNTIL=20260710T090000Z", 60 * 60 * 1000)).toBe(
      "FREQ=DAILY;COUNT=4;UNTIL=20260710T100000Z",
    );
    expect(shiftRecurrenceRule("FREQ=DAILY;COUNT=4", 60 * 60 * 1000)).toBe("FREQ=DAILY;COUNT=4");
  });

  test("splits COUNT, UNTIL, and exceptions around the selected occurrence", () => {
    const event = {
      id: "daily",
      title: "Daily stand-up",
      start: "2026-07-01T09:00:00.000Z",
      end: "2026-07-01T09:30:00.000Z",
      recurrence: {
        rrule: "FREQ=DAILY;COUNT=6;UNTIL=20260710T090000Z",
        dtstart: "2026-07-01T09:00:00.000Z",
        exdate: ["2026-07-02T09:00:00.000Z", "2026-07-05T09:00:00.000Z"],
      },
    };

    expect(
      splitRecurringEvent({
        event,
        recurrenceId: "2026-07-04T09:00:00.000Z",
        nextStart: "2026-07-04T10:00:00.000Z",
      }),
    ).toEqual({
      isFirstOccurrence: false,
      previousRrule: "FREQ=DAILY;COUNT=3",
      previousExdate: ["2026-07-02T09:00:00.000Z"],
      nextRrule: "FREQ=DAILY;UNTIL=20260710T100000Z;COUNT=3",
    });
  });

  test("rejects an excluded split occurrence", () => {
    expect(
      splitRecurringEvent({
        event: {
          ...baseEvent,
          recurrence: {
            rrule: "FREQ=DAILY",
            exdate: ["2026-05-05T09:00:00.000Z"],
          },
        },
        recurrenceId: "2026-05-05T09:00:00.000Z",
        nextStart: "2026-05-05T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  test("identifies a split at the first occurrence", () => {
    expect(
      splitRecurringEvent({
        event: {
          ...baseEvent,
          recurrence: { rrule: "FREQ=DAILY;COUNT=2" },
        },
        recurrenceId: baseEvent.start,
        nextStart: "2026-05-04T10:00:00.000Z",
      })?.isFirstOccurrence,
    ).toBe(true);
  });
});

describe("the end of a series before one of its events", () => {
  const daily = (rrule: string): RecurringEvent => ({
    ...baseEvent,
    start: "2027-01-04T09:00:00.000Z",
    end: "2027-01-04T09:30:00.000Z",
    recurrence: { rrule, exdate: ["2027-01-05T09:00:00.000Z", "2027-01-09T09:00:00.000Z"] },
  });

  test("is the number of events before it, excluded ones included", () => {
    expect(endRecurrenceBefore(daily("FREQ=DAILY;UNTIL=20270301T000000Z"), "2027-01-07T09:00:00.000Z")).toEqual({
      rrule: "FREQ=DAILY;COUNT=3",
      exdate: ["2027-01-05T09:00:00.000Z"],
    });
  });

  test("leaves the rule of a series that has no event from there on", () => {
    expect(endRecurrenceBefore(daily("FREQ=DAILY;COUNT=3"), "2027-01-20T09:00:00.000Z").rrule).toBe("FREQ=DAILY;COUNT=3");
  });

  test("is a time where no event comes before it", () => {
    expect(endRecurrenceBefore(daily("FREQ=DAILY"), "2027-01-04T09:00:00.000Z").rrule).toBe("FREQ=DAILY;UNTIL=20270103T210000Z");
  });
});

describe("a series that was cut and moves as a whole", () => {
  const zones = ["Europe/Berlin", "Europe/London", "Europe/Lisbon", "America/New_York", "UTC"];
  const rules = ["FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,WE,FR", "FREQ=MONTHLY", "FREQ=YEARLY"];
  const local = (zone: string, day: string, time: string) =>
    new Date(dates.zonedDateTimeToInstant(`${day}T${time}:00`, zone, { disambiguation: "compatible" })).toISOString();
  const series = (zone: string, day: string, time: string, rrule: string, exdate: string[] = []): RecurringEvent => {
    const start = local(zone, day, time);
    const end = new Date(Date.parse(start) + (time === "00:00" ? 86_400_000 : 1_800_000)).toISOString();
    return { ...baseEvent, start, end, allDay: time === "00:00", recurrence: { rrule, dtstart: start, exdate } };
  };
  const starts = (event: RecurringEvent, zone: string) =>
    expandRecurringEvents({
      events: [event],
      rangeStart: "2027-01-01T00:00:00Z",
      rangeEnd: "2045-01-01T00:00:00Z",
      dateConfig: { timeZone: zone },
    }).map((occurrence) => new Date(occurrence.start).toISOString());
  // By days, across each clock change, into a month of another length, and between all day and a time of day.
  const moves = [
    { day: "2027-03-02", time: "same" },
    { day: "2027-04-05", time: "same" },
    { day: "2027-11-08", time: "same" },
    { day: "2027-02-01", time: "same" },
    { day: "2027-03-01", time: "other" },
    { day: "2027-04-05", time: "other" },
  ];

  // The zones calculate the events an hour apart for a part of the year, before the move, after it, or both.
  test.each(
    [
      { installation: "UTC", person: "Europe/Berlin" },
      { installation: "Europe/Berlin", person: "UTC" },
      { installation: "Europe/Berlin", person: "America/New_York" },
    ].flatMap((pair) =>
      ["FREQ=WEEKLY", "FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=MONTHLY"].flatMap((rule) =>
        ["2027-03-01", "2027-10-11"].map((first) => ({ ...pair, rule, first })),
      ),
    ),
  )("$rule from $first: the installation in $installation and a person in $person both keep what they had", (given) => {
    const { installation, person, first } = given;
    // Only the events the test reads: calculating them for years made it slow, and a move does not look at the end.
    const rule = `${given.rule};COUNT=9`;
    const zones = [{ timeZone: installation }, { timeZone: person }] as [{ timeZone: string }, { timeZone: string }];
    const names = [installation, person];
    const old = series(person, first, "09:00", rule);
    const before = names.map((zone) => starts(old, zone));
    for (const day of ["2027-02-15", "2027-03-08", "2027-03-29", "2027-04-26", "2027-10-04", "2027-11-08"]) {
      const nextStart = local(person, day, "09:00");
      const after = names.map((zone) => starts(series(person, day, "09:00", rule), zone));
      for (let number = 1; number < 9; number += 1) {
        const what = `${rule} from ${first} to ${day}, event ${number}`;
        const dates = [...new Set(before.map((events) => events[number]!))];

        // Removed in one zone or in both: it stays away where it was away, and no other event goes.
        for (const [index, date] of dates.entries()) {
          const { exdate } = movedSeriesDates({ event: old, from: old.start, nextStart, excluded: [date], zones });
          const having = before.flatMap((events, zone) => (events[number] === date ? [zone] : []));
          for (const zone of having) expect(exdate, what).toContain(after[zone]![number]!);
          expect(exdate.length, `${what} (${index})`).toBe(new Set(having.map((zone) => after[zone]![number])).size);
        }

        // Changed on its own: neither zone shows it at its old time as well, also after moving back.
        if (dates.length > 1) continue;
        const there = movedSeriesDates({ event: old, from: old.start, nextStart, excluded: [], changed: dates, zones });
        const id = there.moved.get(dates[0]!)!;
        expect(there.exdate, what).not.toContain(id);
        for (const events of after) expect([id, ...there.exdate], what).toContain(events[number]!);
        const back = movedSeriesDates({
          event: series(person, day, "09:00", rule),
          from: nextStart,
          nextStart: old.start,
          excluded: there.exdate,
          changed: [id],
          zones,
        });
        expect([back.moved.get(id), back.exdate], what).toEqual([dates[0], []]);
      }
    }
  });

  test("a repetition that stays goes by number, also behind its end and when its weekday moves with the start", () => {
    const zone = "Europe/Berlin";
    const old = series(zone, "2027-03-22", "09:00", "FREQ=WEEKLY;BYDAY=MO");
    const third = (nextRrule: string) =>
      movedSeriesDates({
        event: old,
        nextRrule,
        from: old.start,
        nextStart: local(zone, "2027-03-23", "09:00"),
        excluded: [local(zone, "2027-04-05", "09:00")],
        zones: [{ timeZone: zone }],
      }).exdate;

    expect(third("FREQ=WEEKLY")).toEqual([local(zone, "2027-04-06", "09:00")]);
    expect(third("FREQ=WEEKLY;COUNT=2")).toEqual([local(zone, "2027-04-06", "09:00")]);
    // Dragged to a Tuesday, it stays on Mondays: the third one from then on.
    expect(third("FREQ=WEEKLY;BYDAY=MO")).toEqual([local(zone, "2027-04-12", "09:00")]);
  });

  test("where the repetition changes with the start, a date keeps its day, moved as far as the start", () => {
    const zone = "Europe/Berlin";
    const move = (rrule: string, nextRrule: string, from: string, to: string, date: string) => {
      const old = series(zone, from, "09:00", rrule);
      const nextStart = local(zone, to, "09:30");
      return movedSeriesDates({
        event: old,
        nextRrule,
        from: old.start,
        nextStart,
        excluded: [local(zone, date, "09:00")],
        zones: [{ timeZone: zone }],
      }).exdate;
    };
    const both = "FREQ=WEEKLY;BYDAY=MO,WE";
    for (const [rrule, nextRrule, from, to, date, place] of [
      ["FREQ=WEEKLY", "FREQ=DAILY", "2027-05-03", "2027-05-03", "2027-05-10", "2027-05-10"],
      ["FREQ=WEEKLY", both, "2027-05-03", "2027-05-03", "2027-05-17", "2027-05-17"],
      [both, "FREQ=WEEKLY", "2027-05-03", "2027-05-03", "2027-05-17", "2027-05-17"],
      ["FREQ=DAILY", "FREQ=WEEKLY", "2027-05-03", "2027-05-03", "2027-05-10", "2027-05-10"],
      [both, "FREQ=WEEKLY;BYDAY=TU,TH", "2027-03-15", "2027-03-16", "2027-03-31", "2027-04-01"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;INTERVAL=2", "2027-03-15", "2027-03-22", "2027-03-29", "2027-04-05"],
      // No event on that day: the date stays there and no Monday goes.
      ["FREQ=DAILY", "FREQ=WEEKLY", "2027-05-03", "2027-05-03", "2027-05-12", "2027-05-12"],
      [both, "FREQ=WEEKLY", "2027-03-15", "2027-03-22", "2027-03-24", "2027-03-31"],
    ] as const)
      expect(move(rrule, nextRrule, from, to, date), `${rrule} to ${nextRrule}, ${date}`).toEqual([local(zone, place, "09:30")]);
  });

  // Dates stored before they went by number can lie beside the events: an hour after a clock change, days in a month.
  test("a date beside the events stays beside them, and no two dates meet", () => {
    const zone = "Europe/Berlin";
    const dateConfig = { timeZone: zone };
    for (const rule of [...rules, "FREQ=WEEKLY;INTERVAL=2"]) {
      const old = series(zone, "2027-02-01", "09:00", `${rule};COUNT=20`);
      const events = starts(old, zone).slice(0, 12);
      const beside = events.flatMap((event) => [-2 * 86_400_000, -3_600_000, 3_600_000].map((by) => new Date(Date.parse(event) + by)));
      const dates = [...new Set([...events, ...beside.map((date) => date.toISOString())])].filter((date) => date >= events[0]!);
      for (const day of ["2027-01-30", "2027-02-03", "2027-03-29", "2027-09-20"]) {
        const nextStart = local(zone, day, "09:00");
        const { moved } = movedSeriesDates({ event: old, from: old.start, nextStart, excluded: [], changed: dates, zones: [dateConfig] });
        const next = starts(series(zone, day, "09:00", `${rule};COUNT=20`), zone);

        expect(new Set(moved.values()).size, `${rule} to ${day}`).toBe(dates.length);
        expect([...moved].filter(([, to]) => next.includes(to)).map(([from]) => from)).toEqual(events);
      }
    }
  });

  test.each(zones.flatMap((zone) => rules.flatMap((rule) => ["00:00", "09:00"].map((time) => ({ zone, rule, time })))))(
    "$rule at $time in $zone keeps its events and the dates left out of them",
    ({ zone, rule, time }) => {
      const dateConfig = { timeZone: zone };
      for (const first of ["2027-01-30", "2027-03-01", "2027-09-20"]) {
        const all = starts(series(zone, first, time, `${rule};COUNT=9`), zone);
        const cut = endRecurrenceBefore(series(zone, first, time, rule), all[6]!, dateConfig);
        const old = series(zone, first, time, cut.rrule, [all[1]!, all[4]!]);
        expect(starts(old, zone)).toHaveLength(4);

        for (const move of moves) {
          const moved = move.time === "same" ? time : time === "00:00" ? "09:00" : "00:00";
          const nextStart = local(zone, move.day, moved);
          const { exdate } = movedSeriesDates({
            event: old,
            from: old.start,
            nextStart,
            excluded: old.recurrence!.exdate as string[],
            zones: [dateConfig],
          });
          const rrule = shiftRecurrenceRule(cut.rrule, Date.parse(nextStart) - Date.parse(old.start as string));
          const next = starts(series(zone, move.day, moved, rrule), zone);
          const left = starts(series(zone, move.day, moved, rrule, exdate), zone);

          // The same six events of the pattern, without the second and the fifth.
          expect(next, `${first} to ${move.day} ${moved}`).toHaveLength(6);
          expect(left, `${first} to ${move.day} ${moved}`).toEqual([next[0]!, next[2]!, next[3]!, next[5]!]);
        }
      }
    },
  );
});
