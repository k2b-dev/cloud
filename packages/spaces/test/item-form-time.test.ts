import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { dayPresets } from "../src/frontend/[id]/_components/shared/item-form/date";
import { createEventTime, nextFullHour } from "../src/frontend/[id]/_components/shared/item-form/event-time";
import { itemFormMessages } from "../src/frontend/[id]/_components/shared/item-form/messages";
import { chosenDays, repeatDraft, repeatRule, savedRepeat } from "../src/frontend/[id]/_components/shared/item-form/repeat";
import { recurrenceFromFormState } from "../src/presentation/recurrence";

const berlin = { locale: "de", timeZone: "Europe/Berlin" };
const start = "2027-01-14T09:00:00.000Z";
const meeting = (dateConfig = berlin) =>
  createEventTime({ startsAt: start, endsAt: "2027-01-14T10:30:00.000Z", allDay: false }, dateConfig);
const shown = (time: ReturnType<typeof createEventTime>) => [time.start(), time.end()];

test("the words of the item dialogs exist in every language", () => {
  expect(itemFormMessages.check()).toEqual([]);
});

describe("the time of an event in the form", () => {
  test("a new event starts at the next full hour, also behind midnight", () => {
    expect(nextFullHour(new Date("2027-01-06T08:20:00.000Z"), berlin)).toEqual({
      startsAt: "2027-01-06T09:00:00.000Z",
      endsAt: "2027-01-06T10:00:00.000Z",
      allDay: false,
    });
    expect(nextFullHour(new Date("2027-01-06T22:40:00.000Z"), berlin).startsAt).toBe("2027-01-06T23:00:00.000Z");
  });

  test("the end moves with the start and keeps the last good length while it is wrong or missing", () => {
    const time = meeting();
    time.setStart("2027-01-15T16:00");
    expect(shown(time)).toEqual(["2027-01-15T16:00", "2027-01-15T17:30"]);
    time.setEnd("2027-01-15T15:00");
    expect(time.minutes()).toBe(0);
    time.setStart("2027-01-15T18:00");
    expect(shown(time)).toEqual(["2027-01-15T18:00", "2027-01-15T19:30"]);
    time.setStart("");
    expect(time.startsAt()).toBe("");
    time.setDay("2027-01-18");
    expect(shown(time)).toEqual(["2027-01-18T09:00", "2027-01-18T10:30"]);
    time.setMinutes(30);
    expect(shown(time)).toEqual(["2027-01-18T09:00", "2027-01-18T09:30"]);
  });

  test("whole days there and back give the hours back, also on another day", () => {
    const time = meeting();
    time.setAllDay(true);
    expect([time.firstDay(), time.lastDay(), time.days()]).toEqual(["2027-01-14", "2027-01-14", 1]);
    expect(time.span()).toEqual({ startsAt: "2027-01-13T23:00:00.000Z", endsAt: "2027-01-14T23:00:00.000Z", allDay: true });
    time.setFirstDay("2027-01-20");
    time.setAllDay(false);
    expect(shown(time)).toEqual(["2027-01-20T10:00", "2027-01-20T11:30"]);
  });

  test("several whole days move as one, across the change to summer time", () => {
    const time = meeting();
    time.setAllDay(true);
    time.setDays(3);
    time.setFirstDay("2027-03-27");
    expect([time.firstDay(), time.lastDay(), time.days()]).toEqual(["2027-03-27", "2027-03-29", 3]);
    expect(time.span()).toMatchObject({ startsAt: "2027-03-26T23:00:00.000Z", endsAt: "2027-03-29T22:00:00.000Z" });
    time.setAllDay(false);
    expect(shown(time)).toEqual(["2027-03-27T10:00", "2027-03-29T11:30"]);
  });

  test("an event that never had hours gets one, and its days are the ones of the person's zone", () => {
    const time = createEventTime(
      { startsAt: "2027-01-14T08:00:00.000Z", endsAt: "2027-01-15T08:00:00.000Z", allDay: true },
      { locale: "en", timeZone: "America/Los_Angeles" },
    );
    expect([time.firstDay(), time.lastDay()]).toEqual(["2027-01-14", "2027-01-14"]);
    time.setAllDay(false);
    expect(shown(time)).toEqual(["2027-01-14T09:00", "2027-01-14T10:00"]);
  });
});

describe("how often an event repeats in the form", () => {
  const through = (rrule: string) =>
    recurrenceFromFormState(repeatRule(repeatDraft({ rrule, dtstart: start, exdate: [] }, berlin)), start, berlin)?.rrule;

  test("every interval opens as its own choice and is saved as it was", () => {
    const choices: [string, string][] = [
      ["FREQ=DAILY", "daily"],
      ["FREQ=WEEKLY", "weekly"],
      ["FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH", "biweekly"],
      ["FREQ=WEEKLY;INTERVAL=3;BYDAY=WE;COUNT=8", "custom"],
      ["FREQ=MONTHLY;INTERVAL=2", "custom"],
      ["FREQ=YEARLY", "yearly"],
      ["FREQ=WEEKLY;INTERVAL=2;UNTIL=20270325T225959Z", "biweekly"],
    ];
    for (const [rrule, choice] of choices) {
      expect([rrule, repeatDraft({ rrule, dtstart: start, exdate: [] }, berlin).choice]).toEqual([rrule, choice]);
      expect(through(rrule)).toBe(rrule);
    }
    expect(repeatDraft(null, berlin).choice).toBe("never");
  });

  test("weekdays belong to weeks only, and an empty interval counts as one", () => {
    const draft = repeatDraft({ rrule: "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU,TH", dtstart: start, exdate: [] }, berlin);
    expect(repeatRule({ ...draft, unit: "monthly" })).toMatchObject({ frequency: "monthly", interval: 3, byDay: [] });
    expect(repeatRule({ ...draft, every: "" }).interval).toBe(1);
  });

  test("the weekday of the start moves with it; another one was chosen and stays", () => {
    const opened = (rrule: string) => repeatDraft({ rrule, dtstart: start, exdate: [] }, berlin).days;
    expect(opened("FREQ=WEEKLY;BYDAY=TH")).toEqual([]);
    expect(opened("FREQ=WEEKLY;BYDAY=WE")).toEqual(["WE"]);
    expect(opened("FREQ=WEEKLY;BYDAY=TU,TH")).toEqual(["TU", "TH"]);
    expect(chosenDays(["TH"], "2027-01-14")).toEqual([]);
    expect(chosenDays(["TH"], "")).toEqual(["TH"]);
  });

  test("editing a series keeps the days taken out of it, moved along with its start", () => {
    const series = {
      recurrence: { rrule: "FREQ=WEEKLY;BYDAY=TU,TH", dtstart: start, exdate: ["2027-01-21T09:00:00.000Z"] },
      startsAt: start,
    };
    const draft = repeatDraft(series.recurrence, berlin);
    expect(savedRepeat(draft, start, berlin, series)).toEqual(series.recurrence);
    expect(savedRepeat({ ...draft, ends: "after", count: "8" }, "2027-01-14T11:00:00.000Z", berlin, series)).toEqual({
      rrule: "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=8",
      dtstart: "2027-01-14T11:00:00.000Z",
      exdate: ["2027-01-21T11:00:00.000Z"],
    });
    expect(savedRepeat({ ...draft, choice: "never" }, start, berlin, series)).toBeNull();
  });

  test("the last event stays the same one when the start moves within its day", () => {
    const last = (until: string, startsAt: string, dateConfig = berlin) => {
      const recurrence = { rrule: `FREQ=WEEKLY;UNTIL=${until}`, dtstart: start, exdate: [] };
      const draft = repeatDraft(recurrence, dateConfig);
      return [draft.until, savedRepeat(draft, startsAt, dateConfig, { recurrence, startsAt: start })?.rrule];
    };
    // an invitation ends its series with the start of the last event
    expect(last("20270325T090000Z", "2027-01-14T10:00:00.000Z")).toEqual(["2027-03-25", "FREQ=WEEKLY;UNTIL=20270325T225959Z"]);
    // a series that was split ends just before the event that begins the next one, which must not come back
    expect(last("20270311T085959Z", "2027-01-14T07:00:00.000Z")).toEqual(["2027-03-10", "FREQ=WEEKLY;UNTIL=20270310T225959Z"]);
    // west of UTC the evening of the last day is the next day there
    expect(last("20270326T035959Z", start, { locale: "en", timeZone: "America/New_York" })).toEqual([
      "2027-03-25",
      "FREQ=WEEKLY;UNTIL=20270326T035959Z",
    ]);
  });
});

describe("the days offered under a date", () => {
  beforeEach(() => {
    setSystemTime(new Date("2027-01-06T08:20:00.000Z"));
  });
  afterEach(() => {
    setSystemTime();
  });
  const offered = (now: string, timeZone = "Europe/Berlin") => {
    setSystemTime(new Date(now));
    return Object.values(dayPresets("de", timeZone)).flatMap((day) => (day ? [`${day.label} ${day.value}`] : []));
  };

  test("a name that falls on a day an earlier name has is left out", () => {
    expect(offered("2027-01-06T08:20:00.000Z")).toEqual([
      "Heute 2027-01-06",
      "Morgen 2027-01-07",
      "Freitag 2027-01-08",
      "Nächsten Montag 2027-01-11",
    ]);
    expect(offered("2027-01-07T08:20:00.000Z")).toEqual(["Heute 2027-01-07", "Morgen 2027-01-08", "Nächsten Montag 2027-01-11"]);
    expect(offered("2027-01-08T08:20:00.000Z")).toEqual(["Heute 2027-01-08", "Morgen 2027-01-09", "Nächsten Montag 2027-01-11"]);
    expect(offered("2027-01-10T08:20:00.000Z")).toEqual(["Heute 2027-01-10", "Morgen 2027-01-11", "Freitag 2027-01-15"]);
    expect(offered("2027-01-11T08:20:00.000Z")).toContain("Nächsten Montag 2027-01-18");
  });

  test("today is the person's day", () => {
    expect(offered("2027-01-06T23:30:00.000Z")[0]).toBe("Heute 2027-01-07");
    expect(offered("2027-01-06T23:30:00.000Z", "America/New_York")[0]).toBe("Heute 2027-01-06");
  });
});
