import { describe, expect, test } from "bun:test";
import type { Recurrence } from "@/contracts";
import {
  emptyRecurrenceState,
  type RecurrenceFormState,
  recurrenceFromFormState,
  recurrenceMessages,
  recurrenceToFormState,
  repeatSentence,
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

describe("an all-day series that ends on a plain day", () => {
  test("shows the day of its last event, and saving the form keeps that event", () => {
    // 7 June in Berlin starts on 6 June in UTC, and so does the plain day that ends the series.
    const dateConfig = { timeZone: "Europe/Berlin" };
    const stored = { rrule: "FREQ=DAILY;UNTIL=20270608", dtstart: "2027-06-06T22:00:00.000Z", exdate: [] };

    const form = recurrenceToFormState(stored, dateConfig);

    expect(form.until).toBe("2027-06-09");
    expect(recurrenceFromFormState(form, stored.dtstart, dateConfig)?.rrule).toBe("FREQ=DAILY;UNTIL=20270609T215959Z");
  });
});
