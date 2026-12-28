import { describe, expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, dayOfMinute, keyOfDay } from "./days";
import { type Entry, readEntry, timesOf } from "./entries";
import { type Aim, type Hold, halfHour, nudged, offsetIn, oneHour, sameTimes, type Times, targetOf } from "./target";
import type { TimeCalendarEvent } from "./types";
import { createZone } from "./zone";

const zone = createZone("Europe/Berlin");
const entryOf = (event: Partial<TimeCalendarEvent> & { start: string }): Entry => readEntry({ id: "a", title: "A", ...event }, zone)!;
const at = (key: string, minute?: number): Aim => ({ day: dayOfKey(key), ...(minute !== undefined && { minute }) });
const clock = (minute: number) => {
  const rest = minute - dayOfMinute(minute) * DAY_MINUTES;
  return `${keyOfDay(dayOfMinute(minute))} ${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
};
const said = ({ from, to, allDay }: Times) => `${clock(from)} – ${clock(to)}${allDay ? " all day" : ""}`;
const lengthOf = (entry: Entry) => entry.to - entry.from;
const move = (entry: Entry, by: "days" | "minutes", from: Aim, to: Aim) =>
  said(targetOf({ kind: "move", by, entry, length: lengthOf(entry), offset: offsetIn(entry, "move", by, from) }, to, zone));
const pull = (kind: "start" | "end", by: "days" | "minutes", entry: Entry, to: Aim, from?: Aim) =>
  said(targetOf({ kind, by, entry, length: lengthOf(entry), offset: from ? offsetIn(entry, kind, by, from) : 0 }, to, zone));

describe("moving by days", () => {
  test("holds an entry at the day where it was taken", () => {
    const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
    expect(move(fair, "days", at("2027-03-12"), at("2027-03-19"))).toBe("2027-03-17 00:00 – 2027-03-20 00:00 all day");
    expect(move(fair, "days", at("2027-03-01"), at("2027-03-19"))).toBe("2027-03-19 00:00 – 2027-03-22 00:00 all day");
  });
  test("keeps the time and the length, also across a change of the clocks", () => {
    const call = entryOf({ start: "2027-03-26T09:30", end: "2027-03-26T10:15" });
    expect(move(call, "days", at("2027-03-26"), at("2027-03-29"))).toBe("2027-03-29 09:30 – 2027-03-29 10:15");
    const night = entryOf({ start: "2027-03-26T22:00", end: "2027-03-27T06:00" });
    expect(move(night, "days", at("2027-03-26"), at("2027-03-27"))).toBe("2027-03-27 22:00 – 2027-03-28 06:00");
  });
  test("a start that the clock leaves out goes behind the gap", () => {
    const early = entryOf({ start: "2027-03-27T02:30", end: "2027-03-27T03:30" });
    expect(move(early, "days", at("2027-03-27"), at("2027-03-28"))).toBe("2027-03-28 03:00 – 2027-03-28 04:00");
  });
});

describe("moving by minutes", () => {
  const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
  test("goes in quarters of an hour from where it was taken", () => {
    expect(move(call, "minutes", at("2027-03-10", 580), at("2027-03-11", 700))).toBe("2027-03-11 11:30 – 2027-03-11 12:15");
    expect(move(call, "minutes", at("2027-03-10", 580), at("2027-03-10", 586))).toBe("2027-03-10 09:30 – 2027-03-10 10:15");
  });
  test("what fits into a day stays in it", () => {
    expect(move(call, "minutes", at("2027-03-10", 570), at("2027-03-10", 1440))).toBe("2027-03-10 23:15 – 2027-03-11 00:00");
    expect(move(call, "minutes", at("2027-03-10", 615), at("2027-03-10", 0))).toBe("2027-03-10 00:00 – 2027-03-10 00:45");
    const night = entryOf({ start: "2027-03-10T22:00", end: "2027-03-11T02:00" });
    expect(move(night, "minutes", at("2027-03-10", 1380), at("2027-03-10", 1435))).toBe("2027-03-10 23:00 – 2027-03-11 03:00");
  });
  test("keeps its time where the picture has no hours any more", () => {
    expect(move(call, "minutes", at("2027-03-10", 600), at("2027-03-18"))).toBe("2027-03-18 09:30 – 2027-03-18 10:15");
    for (const kind of ["start", "end"] as const)
      expect(pull(kind, "minutes", call, at("2027-03-18"))).toBe("2027-03-10 09:30 – 2027-03-10 10:15");
    expect(said(targetOf({ kind: "new", by: "minutes", from: call.from }, at("2027-03-18"), zone))).toBe(
      "2027-03-10 09:30 – 2027-03-10 09:45",
    );
  });
  test("a task keeps no length and never lands on the next midnight", () => {
    const task = entryOf({ kind: "task", start: "2027-03-10T09:30" });
    expect(move(task, "minutes", at("2027-03-10", 570), at("2027-03-10", 1440))).toBe("2027-03-10 23:45 – 2027-03-10 23:45");
  });
});

describe("an entry beside the quarters of an hour", () => {
  const call = entryOf({ start: "2027-03-10T09:10", end: "2027-03-10T10:50" });
  const taken = at("2027-03-10", 600);
  test("stays where it is when it is put back, and keeps its time on another day", () => {
    for (const minute of [593, 600, 607])
      expect(move(call, "minutes", taken, at("2027-03-10", minute))).toBe("2027-03-10 09:10 – 2027-03-10 10:50");
    expect(move(call, "minutes", taken, at("2027-03-12", 600))).toBe("2027-03-12 09:10 – 2027-03-12 10:50");
  });
  test("stays at every time of the day, over midnight and when the clocks change", () => {
    const changed: string[] = [];
    for (const day of ["2027-03-10", "2027-03-28", "2027-10-31"]) {
      for (let start = 0; start < DAY_MINUTES; start += 7) {
        for (const length of [0, 5, 100, 400]) {
          const two = (value: number) => String(value).padStart(2, "0");
          const time = (minute: number) =>
            `${keyOfDay(dayOfKey(day) + dayOfMinute(minute))}T${two(Math.floor((minute % DAY_MINUTES) / 60))}:${two(minute % 60)}`;
          const entry = entryOf(length ? { start: time(start), end: time(start + length) } : { start: time(start), kind: "task" });
          for (const kind of length ? (["move", "start", "end"] as const) : (["move"] as const)) {
            const [from, to] = [600, 600 + (start % 15) - 7];
            const hold = {
              kind,
              by: "minutes" as const,
              entry,
              length: lengthOf(entry),
              offset: offsetIn(entry, kind, "minutes", at(day, from)),
            };
            const now = targetOf(hold, at(day, to), zone);
            if (!sameTimes(entry, now)) changed.push(`${kind} ${said(entry)} by ${to - from}: ${said(now)}`);
          }
        }
      }
    }
    expect(changed).toEqual([]);
  });
  test("goes to the quarters from there", () => {
    expect(move(call, "minutes", taken, at("2027-03-10", 608))).toBe("2027-03-10 09:15 – 2027-03-10 10:55");
    expect(move(call, "minutes", taken, at("2027-03-10", 592))).toBe("2027-03-10 09:00 – 2027-03-10 10:40");
  });
  test("keeps an end that is put back, wherever the handle was taken", () => {
    for (const grip of [643, 650, 656]) {
      expect(pull("end", "minutes", call, at("2027-03-10", grip), at("2027-03-10", grip))).toBe("2027-03-10 09:10 – 2027-03-10 10:50");
      expect(pull("end", "minutes", call, at("2027-03-10", grip - 10), at("2027-03-10", grip))).toBe("2027-03-10 09:10 – 2027-03-10 10:45");
    }
    expect(pull("start", "minutes", call, at("2027-03-10", 555), at("2027-03-10", 553))).toBe("2027-03-10 09:10 – 2027-03-10 10:50");
    expect(pull("start", "minutes", call, at("2027-03-10", 543), at("2027-03-10", 553))).toBe("2027-03-10 09:00 – 2027-03-10 10:50");
  });
  test("shorter than a quarter, or close to midnight, it stays as well", () => {
    const short = entryOf({ start: "2027-03-10T23:50", end: "2027-03-10T23:58" });
    const late = at("2027-03-10", 1432);
    expect(move(short, "minutes", late, late)).toBe("2027-03-10 23:50 – 2027-03-10 23:58");
    expect(pull("end", "minutes", short, late, late)).toBe("2027-03-10 23:50 – 2027-03-10 23:58");
    expect(pull("start", "minutes", short, late, late)).toBe("2027-03-10 23:50 – 2027-03-10 23:58");
    const early = entryOf({ start: "2027-03-10T00:05", end: "2027-03-10T00:35" });
    expect(move(early, "minutes", at("2027-03-10", 5), at("2027-03-10", 1440))).toBe("2027-03-10 23:30 – 2027-03-11 00:00");
    const night = entryOf({ start: "2027-03-10T22:10", end: "2027-03-11T02:20" });
    expect(move(night, "minutes", at("2027-03-11", 60), at("2027-03-11", 62))).toBe("2027-03-10 22:10 – 2027-03-11 02:20");
    expect(pull("end", "minutes", night, at("2027-03-11", 136), at("2027-03-11", 138))).toBe("2027-03-10 22:10 – 2027-03-11 02:20");
  });
});

describe("another length", () => {
  const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
  test("follows the pointer in whole days and keeps one", () => {
    expect(pull("end", "days", fair, at("2027-03-16"))).toBe("2027-03-10 00:00 – 2027-03-17 00:00 all day");
    expect(pull("end", "days", fair, at("2027-03-01"))).toBe("2027-03-10 00:00 – 2027-03-11 00:00 all day");
    expect(pull("start", "days", fair, at("2027-03-08"))).toBe("2027-03-08 00:00 – 2027-03-13 00:00 all day");
    expect(pull("start", "days", fair, at("2027-03-20"))).toBe("2027-03-12 00:00 – 2027-03-13 00:00 all day");
  });
  test("a bar with times keeps both of them", () => {
    const trip = entryOf({ start: "2027-03-10T14:00", end: "2027-03-12T10:00" });
    expect(pull("end", "days", trip, at("2027-03-14"))).toBe("2027-03-10 14:00 – 2027-03-14 10:00");
    expect(pull("end", "days", trip, at("2027-03-09"))).toBe("2027-03-10 14:00 – 2027-03-10 14:15");
    expect(pull("start", "days", trip, at("2027-03-13"))).toBe("2027-03-12 09:45 – 2027-03-12 10:00");
  });
  test("goes in quarters of an hour, keeps one, and ends with its day", () => {
    const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
    expect(pull("end", "minutes", call, at("2027-03-12", 719))).toBe("2027-03-10 09:30 – 2027-03-10 12:00");
    expect(pull("end", "minutes", call, at("2027-03-10", 0))).toBe("2027-03-10 09:30 – 2027-03-10 09:45");
    expect(pull("end", "minutes", call, at("2027-03-10", 1440))).toBe("2027-03-10 09:30 – 2027-03-11 00:00");
    expect(pull("start", "minutes", call, at("2027-03-10", 1200))).toBe("2027-03-10 10:00 – 2027-03-10 10:15");
    expect(pull("start", "minutes", call, at("2027-03-10", 0))).toBe("2027-03-10 00:00 – 2027-03-10 10:15");
  });
  test("an end at midnight counts to the day before it", () => {
    const late = entryOf({ start: "2027-03-10T22:00", end: "2027-03-11T00:00" });
    expect(pull("end", "minutes", late, at("2027-03-10", 1380))).toBe("2027-03-10 22:00 – 2027-03-10 23:00");
  });
});

describe("a new one", () => {
  const fresh = (hold: Hold, to: Aim) => said(targetOf(hold, to, zone));
  test("covers the days in either direction", () => {
    const hold: Hold = { kind: "new", by: "days", day: dayOfKey("2027-03-17") };
    expect(fresh(hold, at("2027-03-23"))).toBe("2027-03-17 00:00 – 2027-03-24 00:00 all day");
    expect(fresh(hold, at("2027-03-15"))).toBe("2027-03-15 00:00 – 2027-03-18 00:00 all day");
  });
  test("covers the time in either direction within its day", () => {
    const hold: Hold = { kind: "new", by: "minutes", from: dayOfKey("2027-03-17") * DAY_MINUTES + 600 };
    expect(fresh(hold, at("2027-03-19", 652))).toBe("2027-03-17 10:00 – 2027-03-17 10:45");
    expect(fresh(hold, at("2027-03-17", 601))).toBe("2027-03-17 10:00 – 2027-03-17 10:15");
    expect(fresh(hold, at("2027-03-17", 550))).toBe("2027-03-17 09:00 – 2027-03-17 10:15");
    expect(fresh(hold, at("2027-03-17", 1440))).toBe("2027-03-17 10:00 – 2027-03-18 00:00");
  });
  test("from outside it takes the whole day, or its length from a time on", () => {
    const hold: Hold = { kind: "incoming", minutes: 45, task: false };
    expect(fresh(hold, at("2027-03-17"))).toBe("2027-03-17 00:00 – 2027-03-18 00:00 all day");
    expect(fresh(hold, at("2027-03-17", 608))).toBe("2027-03-17 10:15 – 2027-03-17 11:00");
    expect(fresh(hold, at("2027-03-17", 1440))).toBe("2027-03-17 23:15 – 2027-03-18 00:00");
    expect(fresh({ ...hold, task: true }, at("2027-03-17", 608))).toBe("2027-03-17 10:15 – 2027-03-17 10:15");
  });
  test("one hour begins on the half hour and stays in its day", () => {
    const day = dayOfKey("2027-03-17") * DAY_MINUTES;
    expect(said(oneHour(day + halfHour(629), zone))).toBe("2027-03-17 10:00 – 2027-03-17 11:00");
    expect(said(oneHour(day + halfHour(1439), zone))).toBe("2027-03-17 23:00 – 2027-03-18 00:00");
    expect(said(oneHour(dayOfKey("2027-03-28") * DAY_MINUTES + 150, zone))).toBe("2027-03-28 03:00 – 2027-03-28 04:00");
  });
});

test("Alt and an arrow move by a day, a week or a quarter of an hour", () => {
  const call = entryOf({ start: "2027-03-10T09:30", end: "2027-03-10T10:15" });
  const press = (key: string, hours = false, end = false) => {
    const next = nudged(call, key, { hours, end, length: lengthOf(call) }, zone);
    return next && said(next);
  };
  expect(press("ArrowRight")).toBe("2027-03-11 09:30 – 2027-03-11 10:15");
  expect(press("ArrowUp")).toBe("2027-03-03 09:30 – 2027-03-03 10:15");
  expect(press("ArrowUp", true)).toBe("2027-03-10 09:15 – 2027-03-10 10:00");
  expect(press("ArrowDown", true, true)).toBe("2027-03-10 09:30 – 2027-03-10 10:30");
  expect(press("ArrowLeft", true, true)).toBeUndefined();
  const fair = entryOf({ start: "2027-03-10", end: "2027-03-13" });
  expect(said(nudged(fair, "ArrowDown", { hours: true, end: false, length: lengthOf(fair) }, zone)!)).toBe(
    "2027-03-17 00:00 – 2027-03-20 00:00 all day",
  );
});

test("one hour is a real one in the nights in which the clock changes", () => {
  const at = (name: string, day: string, minute: number) => said(oneHour(dayOfKey(day) * DAY_MINUTES + minute, createZone(name)));
  for (const [name, day] of [
    ["Europe/Berlin", "2027-03-28"],
    ["America/New_York", "2027-03-14"],
    ["Pacific/Auckland", "2027-09-26"],
  ] as const) {
    expect(at(name, day, 60)).toBe(`${day} 01:00 – ${day} 03:00`);
    expect(at(name, day, 90)).toBe(`${day} 01:30 – ${day} 03:30`);
    expect(at(name, day, 120)).toBe(`${day} 03:00 – ${day} 04:00`);
  }
  // the clock shows the hour from 2 to 3 twice
  expect(at("Europe/Berlin", "2027-10-31", 90)).toBe("2027-10-31 01:30 – 2027-10-31 02:30");
  expect(at("Europe/Berlin", "2027-10-31", 150)).toBe("2027-10-31 02:30 – 2027-10-31 03:30");
  // in Greenland the last hour of a Saturday is missing, and in Lebanon the first one of a Sunday
  expect(at("America/Nuuk", "2027-03-27", 1410)).toBe("2027-03-27 22:00 – 2027-03-28 00:00");
  expect(at("Asia/Beirut", "2027-03-27", 1410)).toBe("2027-03-27 23:00 – 2027-03-28 01:00");
  const quarterAt = (day: string, minute: number) => {
    const from = dayOfKey(day) * DAY_MINUTES + Math.floor(minute / 15) * 15;
    return said(targetOf({ kind: "new", by: "minutes", from }, { day: dayOfKey(day) }, zone));
  };
  expect(quarterAt("2027-03-28", 110)).toBe("2027-03-28 01:45 – 2027-03-28 03:00");
  expect(quarterAt("2027-10-31", 170)).toBe("2027-10-31 02:45 – 2027-10-31 03:00");
});

describe("the night in which an hour is missing", () => {
  const press = (entry: Entry, key: string, { end = false, length = lengthOf(entry) } = {}) => {
    const next = nudged(entry, key, { hours: true, end, length }, zone);
    return next && said(next);
  };
  const saturday = entryOf({ start: "2027-03-27T01:30", end: "2027-03-27T02:30" });
  const sunday = entryOf({ start: "2027-03-28T01:30", end: "2027-03-28T03:00" });
  test("an end in it goes behind it, and the length comes back on another day", () => {
    const there = "2027-03-28 01:30 – 2027-03-28 03:00";
    expect(move(saturday, "days", at("2027-03-27"), at("2027-03-28"))).toBe(there);
    expect(move(saturday, "minutes", at("2027-03-27", 100), at("2027-03-28", 100))).toBe(there);
    expect(press(saturday, "ArrowRight")).toBe(there);
    const back = "2027-03-27 01:30 – 2027-03-27 02:30";
    for (const [by, minute] of [["days"], ["minutes", 100]] as const) {
      const hold = { kind: "move", by, entry: sunday, length: 60, offset: offsetIn(sunday, "move", by, at("2027-03-28", minute)) } as const;
      expect(said(targetOf(hold, at("2027-03-27", minute), zone))).toBe(back);
      expect(said(targetOf(hold, at("2027-03-28", minute), zone))).toBe(there);
    }
    expect(press(sunday, "ArrowLeft", { length: 60 })).toBe(back);
  });
  test("the arrows go on before it", () => {
    const early = entryOf({ start: "2027-03-28T03:00", end: "2027-03-28T04:00" });
    expect(press(early, "ArrowUp")).toBe("2027-03-28 01:45 – 2027-03-28 03:00");
    expect(press(sunday, "ArrowUp", { end: true })).toBe("2027-03-28 01:30 – 2027-03-28 01:45");
    expect(press(entryOf({ start: "2027-03-28T01:45", end: "2027-03-28T03:00" }), "ArrowUp", { end: true })).toBeUndefined();
  });
  test("a pulled edge keeps a quarter of an hour that is really there", () => {
    expect(pull("start", "minutes", sunday, at("2027-03-28", 175))).toBe("2027-03-28 01:45 – 2027-03-28 03:00");
    expect(pull("end", "minutes", entryOf({ start: "2027-03-28T01:50", end: "2027-03-28T04:00" }), at("2027-03-28", 0))).toBe(
      "2027-03-28 01:50 – 2027-03-28 03:05",
    );
  });
  test("something from outside is as long as it says", () => {
    const hold: Hold = { kind: "incoming", minutes: 45, task: false };
    expect(said(targetOf(hold, at("2027-03-28", 90), zone))).toBe("2027-03-28 01:30 – 2027-03-28 03:15");
  });
  test("whatever is done, both ends are times that exist, and what the clock says is what is saved", () => {
    const wrong: string[] = [];
    for (const [name, day] of [
      ["Europe/Berlin", "2027-03-28"],
      ["Europe/Berlin", "2027-10-31"],
      ["America/New_York", "2027-03-14"],
      ["Australia/Lord_Howe", "2027-10-03"],
      // here the hour that is missing begins or ends with the day
      ["America/Nuuk", "2027-03-27"],
      ["Asia/Beirut", "2027-03-28"],
    ] as const) {
      const zone = createZone(name);
      const midnight = dayOfKey(day) * DAY_MINUTES;
      const check = (what: string, entry: Entry | undefined, times: Times | undefined) => {
        if (!times) return;
        const saved = timesOf(times, zone);
        const real = (saved.end.getTime() - saved.start.getTime()) / 60_000;
        const read = [zone.wallOf(saved.start.getTime()), zone.wallOf(saved.end.getTime())];
        if (read[0] !== times.from || read[1] !== times.to || real <= 0)
          wrong.push(`${name}: ${what}${entry ? ` ${said(entry)}` : ""} gives ${said(times)}, ${real} minutes`);
      };
      const change = zone.changeOn(dayOfKey(day))!.from - midnight;
      const starts = [-DAY_MINUTES, 0].flatMap((day) => [-100, -75, -50, -30, -15, -10, 0, 20, 45, 60, 65].map((at) => day + change + at));
      for (const start of starts) {
        for (const length of [15, 60, 135, 1500]) {
          const [from, to] = [new Date(zone.instantOf(midnight + start)), new Date(zone.instantOf(midnight + start + length))];
          if (from >= to) continue;
          const entry = readEntry({ id: "a", title: "A", start: from, end: to }, zone)!;
          for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
            for (const end of [false, true]) check(`${key} ${end}`, entry, nudged(entry, key, { hours: true, end, length }, zone));
          }
          for (const kind of ["move", "start", "end"] as const) {
            for (const day of [-1, 0, 1]) {
              const aim = { day: dayOfMinute(midnight) + day };
              const taken = { day: entry.first, minute: entry.from - entry.first * DAY_MINUTES };
              const days: Hold = { kind, by: "days", entry, length, offset: 0 };
              check(`${kind} to day ${day} of`, entry, targetOf(days, aim, zone));
              const minutes: Hold = {
                kind,
                by: "minutes",
                entry,
                length,
                offset: kind === "move" ? offsetIn(entry, kind, "minutes", taken) : 0,
              };
              for (const minute of [-90, -30, -15, 10, 60, 80].map((at) => Math.min(DAY_MINUTES, Math.max(0, change + at))))
                check(`${kind} to ${day}, ${minute} of`, entry, targetOf(minutes, { ...aim, minute }, zone));
            }
          }
        }
      }
      for (let minute = 0; minute <= DAY_MINUTES; minute += 15) {
        const aim = { day: dayOfKey(day), minute };
        for (const minutes of [15, 45, 90])
          check(`${minutes} from outside at ${minute}`, undefined, targetOf({ kind: "incoming", minutes, task: false }, aim, zone));
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});
