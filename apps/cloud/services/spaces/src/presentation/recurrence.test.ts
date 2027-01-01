import { describe, expect, test } from "bun:test";
import type { Recurrence } from "@/contracts";
import {
  emptyRecurrenceState,
  type RecurrenceFormState,
  recurrenceMessages,
  repeatSentence,
  sameRecurrence,
  sameSeries,
  seenSeries,
  summarizeRecurrence,
} from "./recurrence";

const recurrence = (rrule: string): Recurrence => ({
  rrule,
  dtstart: "2026-08-14T09:00:00.000Z",
  exdate: [],
});

describe("Spaces recurrence summaries", () => {
  test("keeps translations complete and falls back from regional German locales", () => {
    expect(recurrenceMessages.check()).toEqual([]);
    expect(
      summarizeRecurrence(recurrence("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=2"), {
        startsAt: "2026-08-14T09:00:00.000Z",
        dateConfig: { timeZone: "UTC", locale: "de-CH" },
      }),
    ).toBe("Wiederholt sich jeden Montag und Mittwoch um 09:00 Uhr für 2 Termine");
  });

  test("describes selected weekly days, time, and end date", () => {
    expect(
      summarizeRecurrence(recurrence("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260815T235959Z"), {
        startsAt: "2026-08-14T09:00:00.000Z",
        dateConfig: { timeZone: "UTC", locale: "en" },
      }),
    ).toBe("Repeats every Monday and Wednesday at 09:00 until Sat, Aug 15, 2026");
    expect(
      summarizeRecurrence(recurrence("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260815T235959Z"), {
        startsAt: "2026-08-14T09:00:00.000Z",
        dateConfig: { timeZone: "UTC", locale: "de" },
      }),
    ).toBe("Wiederholt sich jeden Montag und Mittwoch um 09:00 Uhr bis Sa., 15. Aug. 2026");
  });

  test("uses the start weekday when no weekly days are selected", () => {
    expect(
      summarizeRecurrence(recurrence("FREQ=WEEKLY;COUNT=6"), {
        startsAt: "2026-08-14T09:00:00.000Z",
        dateConfig: { timeZone: "UTC", locale: "en" },
      }),
    ).toBe("Repeats every Friday at 09:00 for 6 occurrences");
  });

  test("omits the time for all-day events", () => {
    expect(
      summarizeRecurrence(recurrence("FREQ=MONTHLY;INTERVAL=2"), {
        startsAt: "2026-08-14T00:00:00.000Z",
        allDay: true,
        dateConfig: { timeZone: "UTC", locale: "en" },
      }),
    ).toBe("Repeats every 2 months on day 14");
  });
});

describe("the sentence under the repeat fields", () => {
  const rule = (state: Partial<RecurrenceFormState>): RecurrenceFormState => ({ ...emptyRecurrenceState(), preset: "custom", ...state });
  const say = (state: Partial<RecurrenceFormState>, locale = "de") => repeatSentence(rule(state), "2027-01-14", locale);

  test("names the interval, the day it falls on, and the end", () => {
    expect(say({})).toBe("Jeden Donnerstag");
    expect(say({ interval: 2, endMode: "on", until: "2027-03-25" })).toBe("Alle zwei Wochen am Donnerstag, zuletzt am 25. März 2027");
    expect(say({ interval: 3, byDay: ["TH", "TU"], endMode: "after", count: 8 })).toBe(
      "Alle 3 Wochen am Dienstag und Donnerstag, 8 Termine",
    );
    expect(say({ interval: 2, endMode: "on", until: "2027-03-25" }, "en")).toBe("Every two weeks on Thursday, last on March 25, 2027");
  });

  test("says nothing without a series, a start, or an end that is still open", () => {
    expect(repeatSentence(emptyRecurrenceState(), "2027-01-14", "de")).toBe("");
    expect(repeatSentence(rule({}), "", "de")).toBe("");
    expect(say({ endMode: "on" })).toBe("Jeden Donnerstag");
    expect(say({ endMode: "after" })).toBe("Jeden Donnerstag");
  });
});

describe("whether an event still repeats as somebody read it", () => {
  // Monday, 9 in the morning in Berlin; the clocks change on March 28.
  const start = "2027-03-01T08:00:00.000Z";
  const berlin = { timeZone: "Europe/Berlin", locale: "en" };
  const rule = (rrule: string, dtstart: string | null = start) => ({ rrule, dtstart });
  const same = (one: string, other: string, dateConfig = berlin) => {
    const there = sameRecurrence(rule(one), rule(other), dateConfig);
    expect(sameRecurrence(rule(other), rule(one), dateConfig)).toBe(there);
    return there;
  };

  test("the same rule written another way is no change", () => {
    for (const [one, other] of [
      // the form and an invitation order the parts differently, and an invitation names what the form leaves out
      ["FREQ=WEEKLY;INTERVAL=2;COUNT=5", "COUNT=5;INTERVAL=2;FREQ=WEEKLY"],
      ["FREQ=DAILY", "FREQ=DAILY;INTERVAL=1"],
      ["FREQ=WEEKLY;BYDAY=MO,WE", "freq=weekly;byday=we,mo"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;WKST=MO"],
      // the weekday of the start alone, which the form does not write
      ["FREQ=WEEKLY;COUNT=5", "FREQ=WEEKLY;BYDAY=MO;COUNT=5"],
      // the last day: as the form writes it, as an invitation does, and at the last event itself
      ["FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;UNTIL=20270425"],
      ["FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;UNTIL=20270425T070000Z"],
      // a split ends the series right before its next event, which is the day before for the person
      ["FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;UNTIL=20270426T065959Z"],
    ] as const)
      expect({ one, other, same: same(one, other) }).toEqual({ one, other, same: true });
  });

  test("another frequency, interval, weekday or end is a change", () => {
    for (const [one, other] of [
      ["FREQ=WEEKLY", "FREQ=DAILY"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;INTERVAL=2"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;BYDAY=TU"],
      ["FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=WEEKLY;BYDAY=MO"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;COUNT=5"],
      ["FREQ=WEEKLY;COUNT=5", "FREQ=WEEKLY;COUNT=4"],
      ["FREQ=WEEKLY", "FREQ=WEEKLY;UNTIL=20270425"],
      ["FREQ=WEEKLY;COUNT=8", "FREQ=WEEKLY;UNTIL=20270425"],
      ["FREQ=WEEKLY;UNTIL=20270425", "FREQ=WEEKLY;UNTIL=20270418"],
      ["FREQ=WEEKLY;UNTIL=20270425T215959Z", "FREQ=WEEKLY;UNTIL=20270424T215959Z"],
    ] as const)
      expect({ one, other, same: same(one, other) }).toEqual({ one, other, same: false });
  });

  test("the last day is the one of the person's zone", () => {
    // The end of April 25 as the form writes it in each zone, and the day alone as an invitation names it.
    for (const [timeZone, until] of [
      ["Europe/Berlin", "20270425T215959Z"],
      ["America/New_York", "20270426T035959Z"],
      ["Pacific/Auckland", "20270425T115959Z"],
    ] as const) {
      const zone = { timeZone, locale: "en" };
      expect({ timeZone, same: same("FREQ=DAILY;UNTIL=20270425", `FREQ=DAILY;UNTIL=${until}`, zone) }).toEqual({ timeZone, same: true });
      expect({ timeZone, same: same("FREQ=DAILY;UNTIL=20270424", `FREQ=DAILY;UNTIL=${until}`, zone) }).toEqual({ timeZone, same: false });
    }
  });

  test("a removed and a new repetition are a change, none and none is not", () => {
    expect(sameRecurrence(rule("FREQ=WEEKLY"), null, berlin)).toBe(false);
    expect(sameRecurrence(null, rule("FREQ=WEEKLY"), berlin)).toBe(false);
    expect(sameRecurrence(null, null, berlin)).toBe(true);
  });

  test("a rule that only moved along with its series is the same one, and the start may be left out", () => {
    const day = 86_400_000;
    const later = new Date(Date.parse(start) + day).toISOString();
    expect(sameRecurrence(rule("FREQ=WEEKLY;BYDAY=MO"), rule("FREQ=WEEKLY;BYDAY=TU", later), berlin)).toBe(true);
    expect(sameRecurrence(rule("FREQ=WEEKLY;UNTIL=20270425T215959Z"), rule("FREQ=WEEKLY;UNTIL=20270426T215959Z", later), berlin)).toBe(
      true,
    );
    expect(sameRecurrence(rule("FREQ=WEEKLY;UNTIL=20270425T215959Z"), rule("FREQ=WEEKLY;UNTIL=20270427T215959Z", later), berlin)).toBe(
      false,
    );
    expect(sameRecurrence({ rrule: "FREQ=WEEKLY;BYDAY=MO" }, rule("FREQ=WEEKLY"), berlin)).toBe(true);
  });
});

describe("the series that a time names an event of", () => {
  const berlin = { timeZone: "Europe/Berlin" };
  const [start, second, third] = ["2027-03-01T08:00:00.000Z", "2027-03-02T08:00:00.000Z", "2027-03-03T08:00:00.000Z"];
  const daily = (dtstart: string | undefined, exdate?: string[], rrule = "FREQ=DAILY;COUNT=8") => ({ rrule, dtstart, exdate });

  test("a series that only moved is another one, although it repeats the same way", () => {
    for (const moved of [second, "2027-03-01T09:00:00.000Z", "2027-02-26T08:00:00.000Z"]) {
      expect(sameRecurrence(daily(start), daily(moved), berlin)).toBe(true);
      expect(sameSeries(daily(start, []), daily(moved, []), berlin)).toBe(false);
    }
    // Weekly on the day it starts: the rule reads the same after a week.
    expect(sameSeries(daily(start, [], "FREQ=WEEKLY"), daily("2027-03-08T08:00:00.000Z", [], "FREQ=WEEKLY"), berlin)).toBe(false);
  });

  test("another rule is another series, another way to write it is not", () => {
    for (const rrule of ["FREQ=DAILY;COUNT=5", "FREQ=DAILY;INTERVAL=2;COUNT=8", "FREQ=WEEKLY;COUNT=8"])
      expect(sameSeries(daily(start, []), daily(start, [], rrule), berlin)).toBe(false);
    expect(sameSeries(daily(start, []), null, berlin)).toBe(false);
    expect(sameSeries(daily("2027-03-01T09:00:00+01:00", [], "COUNT=8;INTERVAL=1;FREQ=DAILY"), daily(start, []), berlin)).toBe(true);
  });

  test("dates that were deleted since do not count, and a start that nobody named is no other one", () => {
    expect(sameSeries(daily(start, [third]), daily(start, [start, second, third]), berlin)).toBe(true);
    expect(sameSeries(daily(undefined), daily(start, [second]), berlin)).toBe(true);
  });

  test("the first event was deleted and the next one went to its place: the start is the same, and the events are not", () => {
    const seen = daily(start, [start]);
    expect(sameSeries(seen, daily(start, ["2027-02-28T08:00:00.000Z"]), berlin)).toBe(false);
    // What a request sends is enough to see that.
    expect(seenSeries(daily(start, [start, third]))).toEqual({ rrule: seen.rrule, dtstart: start, exdate: [start] });
    expect(sameSeries(seenSeries(seen)!, daily(start, ["2027-02-28T08:00:00.000Z"]), berlin)).toBe(false);
    expect(seenSeries(null)).toBeUndefined();
  });
});
