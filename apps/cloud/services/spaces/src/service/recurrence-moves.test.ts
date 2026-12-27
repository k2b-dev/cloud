import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import { expandRecurringEvents, movedSeriesDates, type RecurringEvent } from "./recurrence";

const DAY = 86_400_000;
type Zone = { timeZone: string };

const instant = (zone: string, day: string, time: string) =>
  new Date(dates.zonedDateTimeToInstant(`${day}T${time}:00`, zone, { disambiguation: "compatible" })).toISOString();
const later = (date: string, milliseconds: number) => new Date(Date.parse(date) + milliseconds).toISOString();
const dayAfter = (day: string, days: number) => later(`${day}T00:00:00Z`, days * DAY).slice(0, 10);

const series = (start: string, rrule: string): RecurringEvent => ({
  id: "series",
  title: "Series",
  start,
  end: later(start, 1_800_000),
  allDay: false,
  recurrence: { rrule: `${rrule};COUNT=20`, dtstart: start },
});
const events = (event: RecurringEvent, dateConfig: Zone) =>
  expandRecurringEvents({ events: [event], rangeStart: event.start, rangeEnd: "2029-01-01T00:00:00Z", dateConfig }).map((occurrence) =>
    new Date(occurrence.start).toISOString(),
  );

/**
 * What a move did before the server calculated it: every date moved by the distance of the start. The table compares
 * with this rule, because nobody may lose what they could still open with it.
 */
const byDistance = (date: string, from: string, nextStart: string) => later(date, Date.parse(nextStart) - Date.parse(from));

const repetitions: Record<string, string[]> = {
  "FREQ=WEEKLY": ["FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=WEEKLY;BYDAY=TU,TH", "FREQ=DAILY"],
  "FREQ=DAILY": ["FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=WEEKLY"],
  "FREQ=WEEKLY;BYDAY=MO,WE": ["FREQ=WEEKLY"],
};
const shifts = [-21, -7, -1, 1, 2, 7, 21];

/** Moves a series as a person does in the form, with another start and another repetition in one save. */
const compare = (given: { installation: string; person: string; time: string; first: string; rrule: string }) => {
  const { rrule } = given;
  const zones: [Zone, Zone] = [{ timeZone: given.installation }, { timeZone: given.person }];
  const from = instant(given.person, given.first, given.time);
  const worse: string[] = [];
  let cases = 0;
  const event = series(from, rrule);
  const before = zones.map((zone) => events(event, zone));
  // Four events, two as each zone has them: a part of the year only one of them has an event at that time.
  const chosen = [before[1]![1]!, before[0]![3]!, before[1]![4]!, before[0]![8]!];
  for (const nextRrule of repetitions[rrule]!) {
    for (const shift of shifts) {
      const nextStart = instant(given.person, dayAfter(given.first, shift), given.time);
      const after = zones.map((zone) => events(series(nextStart, nextRrule), zone));
      const move = { event, nextRrule: `${nextRrule};COUNT=20`, from, nextStart, zones };
      const { exdate, moved: comments } = movedSeriesDates({ ...move, excluded: chosen, commented: chosen });
      const changed = movedSeriesDates({ ...move, excluded: [], changed: chosen });
      const away = { removed: new Set(exdate), changed: new Set([...changed.moved.values(), ...changed.exdate]) };

      for (const date of chosen) {
        const reference = byDistance(date, from, nextStart);
        const what = `${rrule} to ${nextRrule}, ${from} to ${nextStart}, ${date}`;
        cases += 1;

        // A comment opens from an event at exactly its date.
        const opens = (place: string) => after.some((list) => list.includes(place));
        if (opens(reference) && !opens(comments.get(date)!)) worse.push(`comment, ${what}`);

        // A removed or changed event must not show at its old place again, in no zone that had it.
        for (const [kind, hidden] of Object.entries(away)) {
          const returns = (list: string[], gone: (event: string) => boolean) =>
            list.some((event) => Math.abs(Date.parse(event) - Date.parse(reference)) < DAY / 2 && !gone(event));
          for (const [index, list] of after.entries()) {
            if (!before[index]!.includes(date)) continue;
            if (returns(list, (event) => hidden.has(event)) && !returns(list, (event) => event === reference))
              worse.push(`${kind} in ${zones[index]!.timeZone}, ${what}`);
          }
        }
      }
      // And no other event may go with them.
      const wanted = chosen.map((date) => Date.parse(byDistance(date, from, nextStart)));
      for (const [kind, hidden] of Object.entries(away))
        for (const event of new Set(after.flat()))
          if (hidden.has(event) && !wanted.some((time) => Math.abs(Date.parse(event) - time) < DAY / 2))
            worse.push(`${kind} takes ${event}, ${rrule} to ${nextRrule}, ${from} to ${nextStart}`);
    }
  }
  return { cases, worse };
};

// Evenings and early mornings lie on another day in the other zone, and the days go across both clock changes.
describe("a series that gets another start and another repetition in one save", () => {
  test.each(
    [
      { installation: "Europe/Berlin", person: "Europe/Berlin", time: "09:00" },
      { installation: "Europe/Berlin", person: "UTC", time: "09:00" },
      { installation: "Europe/Berlin", person: "UTC", time: "23:30" },
      { installation: "UTC", person: "Europe/Berlin", time: "00:30" },
      { installation: "Europe/Berlin", person: "America/New_York", time: "09:00" },
      { installation: "Europe/Berlin", person: "America/New_York", time: "19:00" },
      { installation: "Europe/Berlin", person: "Asia/Tokyo", time: "06:00" },
      { installation: "America/New_York", person: "Asia/Tokyo", time: "09:00" },
      { installation: "America/New_York", person: "Europe/Berlin", time: "03:00" },
    ].flatMap((zones) =>
      ["2027-03-08", "2027-04-05", "2027-10-11"].flatMap((first) => Object.keys(repetitions).map((rrule) => ({ ...zones, first, rrule }))),
    ),
  )("loses nothing: $rrule at $time from $first, the installation in $installation and a person in $person", (given) => {
    expect(compare(given)).toEqual({ cases: repetitions[given.rrule]!.length * 28, worse: [] });
  });
});
