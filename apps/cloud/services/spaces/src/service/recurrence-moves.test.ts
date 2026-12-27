import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import { endRecurrenceBefore, expandRecurringEvents, movedSeriesDates, type RecurringEvent } from "./recurrence";

const EVENTS = 12;
/** The event "this and the following ones" starts at. */
const CUT = 3;

const instant = (zone: string, day: string, time: string) =>
  new Date(dates.zonedDateTimeToInstant(`${day}T${time}:00`, zone, { disambiguation: "compatible" })).toISOString();
const later = (date: string, milliseconds: number) => new Date(Date.parse(date) + milliseconds).toISOString();
const dayAfter = (day: string, days: number) => later(`${day}T00:00:00Z`, days * 86_400_000).slice(0, 10);

const series = (start: string, rrule: string): RecurringEvent => ({
  id: "series",
  title: "Series",
  start,
  end: later(start, 1_800_000),
  allDay: false,
  recurrence: { rrule, dtstart: start },
});
const events = (event: RecurringEvent, timeZone: string) =>
  expandRecurringEvents({
    events: [event],
    rangeStart: event.start,
    rangeEnd: "2029-01-01T00:00:00Z",
    dateConfig: { timeZone },
  }).map((occurrence) => new Date(occurrence.start).toISOString());

// All start on a Monday, the weekend on the Saturday after it. The dates lie before, on and behind the clock changes.
const moves = [
  { from: ["2027-05-03", "09:00"], to: ["2027-05-03", "11:00"] },
  { from: ["2027-05-03", "06:30"], to: ["2027-05-04", "06:30"] },
  { from: ["2027-03-01", "23:30"], to: ["2027-03-29", "23:30"] },
  { from: ["2027-03-08", "09:00"], to: ["2027-03-15", "09:00"] },
  { from: ["2027-10-04", "19:00"], to: ["2027-10-25", "20:00"] },
  { from: ["2027-11-08", "07:30"], to: ["2027-09-27", "09:00"] },
] as const;
const weekdays = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const threeDays = "FREQ=WEEKLY;BYDAY=MO,WE,FR";
const weekend = "FREQ=WEEKLY;BYDAY=SA,SU";
const same = [weekdays, threeDays, weekend, "FREQ=WEEKLY"].map((rrule) => [rrule, rrule] as const);
const ways = {
  drag: same,
  split: same,
  // The form can change the repetition with the start.
  form: [
    [weekdays, threeDays],
    [threeDays, "FREQ=WEEKLY;BYDAY=TU,TH"],
    [weekend, "FREQ=WEEKLY;BYDAY=SA"],
    ["FREQ=WEEKLY", threeDays],
  ],
} as const;

/** Moves each series of one way and compares it with a move by the distance of the start, which is the rule before. */
const compare = (installation: string, person: string, way: keyof typeof ways) => {
  const zones = [installation, person];
  const worse: string[] = [];
  let agreed = 0;
  for (const [rrule, nextRrule] of ways[way])
    for (const move of moves) {
      const shift = rrule === weekend ? 5 : 0;
      const start = instant(person, dayAfter(move.from[0], shift), move.from[1]);
      const event = series(start, `${rrule};COUNT=${EVENTS}`);
      const all = zones.map((zone) => events(event, zone));
      const from = way === "split" ? all[1]![CUT]! : start;
      const days = Math.round((Date.parse(move.to[0]) - Date.parse(move.from[0])) / 86_400_000);
      const nextStart = instant(person, dayAfter(dates.formatDateKey(from, { timeZone: person }), days), move.to[1]);
      const next = `${nextRrule};COUNT=${way === "split" ? EVENTS - CUT : EVENTS}`;
      const before = all.map((list) => list.filter((date) => date >= from));
      const after = zones.map((zone) => events(series(nextStart, next), zone));
      const chosen = [...new Set([before[1]![1]!, before[0]![2]!, before[1]![4]!, before[1]![8]!])];

      const distance = Date.parse(nextStart) - Date.parse(from);
      const moved = (...names: [string, ...string[]]) => {
        const [first, ...others] = names.map((timeZone) => ({ timeZone }));
        return movedSeriesDates({ event, nextRrule: next, from, nextStart, distance, dates: chosen, zones: [first!, ...others] });
      };
      const alone = zones.map((zone) => JSON.stringify([...moved(zone)]));
      const byDistance = new Map(chosen.map((date) => [date, later(date, distance)]));
      const result = moved(installation, person);
      const what = `${rrule} to ${nextRrule}, ${start} from ${from} to ${nextStart}`;
      if (alone[0] === alone[1]) agreed += 1;
      expect(JSON.stringify([...result]), what).toBe(alone[0] === alone[1] ? alone[0]! : JSON.stringify([...byDistance]));

      // The part before the cut keeps its events. It ended at the time of the cut before, which is right in each zone.
      if (way === "split") {
        const { rrule: ended } = endRecurrenceBefore(
          event,
          from,
          zones.map((timeZone) => ({ timeZone })),
        );
        for (const [index, zone] of zones.entries())
          if (events(series(start, ended), zone).length !== all[index]!.length - before[index]!.length)
            worse.push(`end in ${zone}, ${what}`);
      }

      for (const date of chosen)
        for (const [index, list] of after.entries()) {
          // A removed or changed event takes one event out of the calendars that had it, and none out of the others.
          const wanted = before[index]!.length - Number(before[index]!.includes(date));
          const wrong = (places: Map<string, string>) => Math.abs(list.filter((time) => time !== places.get(date)).length - wanted);
          if (wrong(result) > wrong(byDistance)) worse.push(`event in ${zones[index]}, ${what}, ${date}`);
          // A comment opens from an event at exactly its date.
          if (list.includes(byDistance.get(date)!) && !list.includes(result.get(date)!))
            worse.push(`comment in ${zones[index]}, ${what}, ${date}`);
        }
    }
  return { agreed, worse };
};

// How many of the 24 moves both zones calculate alike. The others go by the distance of the start.
const pairs: [installation: string, person: string, agreed: Record<keyof typeof ways, number>][] = [
  ["UTC", "UTC", { drag: 24, split: 24, form: 24 }],
  ["Europe/Berlin", "Europe/Berlin", { drag: 24, split: 24, form: 24 }],
  ["Australia/Sydney", "Australia/Sydney", { drag: 24, split: 24, form: 24 }],
  ["America/New_York", "America/New_York", { drag: 24, split: 24, form: 24 }],
  ["Europe/Berlin", "Europe/Vienna", { drag: 24, split: 24, form: 24 }],
  ["Europe/Berlin", "Europe/Zurich", { drag: 24, split: 24, form: 24 }],
  ["Europe/Berlin", "Europe/London", { drag: 24, split: 22, form: 24 }],
  ["UTC", "Australia/Sydney", { drag: 16, split: 17, form: 16 }],
  ["Europe/Berlin", "Asia/Tokyo", { drag: 14, split: 13, form: 14 }],
  ["Europe/Berlin", "America/New_York", { drag: 13, split: 13, form: 13 }],
];

describe("a series that moves", () => {
  test.each(
    pairs.flatMap(([installation, person, agreed]) =>
      (["drag", "split", "form"] as const).map((way) => ({ installation, person, way, agreed: agreed[way] })),
    ),
  )("$way by a person in $person, the installation in $installation: never worse than by the distance", (given) => {
    expect(compare(given.installation, given.person, given.way)).toEqual({ agreed: given.agreed, worse: [] });
  });
});

/**
 * Many made-up moves against the rule before, which moved each date by the distance of the start. What it shows and the
 * new places hide has to be exactly the event that belongs to a removed date: on its day, moved as far as the start.
 */
const againstDistance = (installation: string, person: string, seed: number) => {
  let state = seed;
  const random = (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return Math.floor((state / 2_147_483_647) * below);
  };
  random(1);
  const wrong: string[] = [];
  let hidden = 0;
  for (let round = 0; round < 200; round += 1) {
    const days = ["MO", "TU,TH", "MO,TH", "MO,WE,FR", "SA,SU", "MO,TU,WE,TH,FR", null][random(7)];
    const rule = `FREQ=WEEKLY${random(3) === 0 ? ";INTERVAL=2" : ""}${days ? `;BYDAY=${days}` : ""}`;
    const monday = ["2027-02-01", "2027-03-08", "2027-05-03", "2027-09-20", "2027-10-11"][random(5)]!;
    const names = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
    const time = ["06:30", "09:00", "19:00"][random(3)]!;
    const start = instant(person, dayAfter(monday, days ? names.indexOf(days.slice(0, 2)) : random(7)), time);
    const event = series(start, `${rule};COUNT=${EVENTS}`);
    const cut = random(EVENTS - 2);
    const dated = events(event, person);
    const from = dated[cut]!;
    const by = [0, 1, 2, 3, 4, 7, 14, -1, -2, -3, -7][random(11)]!;
    const nextStart = instant(
      person,
      dayAfter(dates.formatDateKey(from, { timeZone: person }), by),
      ["06:30", "09:00", "19:00"][random(3)]!,
    );
    const distance = Date.parse(nextStart) - Date.parse(from);
    const removed = dated.filter((date) => date > from && random(3) === 0);
    const zones = [{ timeZone: installation }, { timeZone: person }];
    const places = [...movedSeriesDates({ event, from, nextStart, distance, dates: removed, zones }).values()];
    const before = removed.map((date) => later(date, distance));
    for (const zone of new Set([installation, person])) {
      const all = events(series(nextStart, `${rule};COUNT=${EVENTS}`), zone);
      const gone = all.filter((date) => places.includes(date) && !before.includes(date));
      const back = all.filter((date) => before.includes(date) && !places.includes(date));
      const own = (date: string) => before.some((place) => Math.abs(Date.parse(place) - Date.parse(date)) < 43_200_000);
      hidden += gone.length;
      for (const date of [...gone.filter((date) => !own(date)), ...back])
        wrong.push(`${date} in ${zone}: ${rule} ${start}, ${from} to ${nextStart}, removed ${removed.join()}`);
    }
  }
  return { hidden, wrong };
};

test.each(pairs.map(([installation, person], index) => ({ installation, person, seed: index + 1 })))(
  "200 weekly series, $person in $installation: only the event of a removed date goes, and none returns that stayed away",
  (given) => {
    const { hidden, wrong } = againstDistance(given.installation, given.person, given.seed);
    expect(wrong).toEqual([]);
    // Across a clock change the distance misses the removed event, so a table without such moves would prove nothing.
    if (given.installation === given.person && given.person !== "UTC") expect(hidden).toBeGreaterThan(10);
  },
);
