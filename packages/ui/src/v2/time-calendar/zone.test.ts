import { expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import { DAY_MINUTES, dayOfKey, keyOfDay } from "./days";
import { createZone, readTime } from "./zone";

const at = (key: string, time = "00:00") => dayOfKey(key) * DAY_MINUTES + Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const text = (minute: number) => {
  const day = Math.floor(minute / DAY_MINUTES);
  const rest = minute - day * DAY_MINUTES;
  return `${keyOfDay(day)} ${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
};

const ZONES = [
  "Europe/Berlin",
  "America/New_York",
  "America/St_Johns",
  "America/Santiago",
  "America/Sao_Paulo",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Asia/Beirut",
  "Australia/Lord_Howe",
  "Pacific/Apia",
  "Pacific/Chatham",
  "Africa/Casablanca",
  "UTC",
];

test("every zone goes both ways like the shared date helper, on both sides of each change of the clocks", () => {
  for (const name of ZONES) {
    const zone = createZone(name);
    for (let day = dayOfKey("2027-01-01"); day < dayOfKey("2028-01-01"); day++) {
      for (const minute of [0, 30, 95, 125, 150, 185, 720, 1439]) {
        const wall = day * DAY_MINUTES + minute;
        // Of a double time the first counts. The helper refuses a missing one; the calendar takes the end of the gap.
        const wanted = dates.zonedDateTimeToInstant(text(zone.existing(wall)).replace(" ", "T"), name, { disambiguation: "earlier" });
        const instant = zone.instantOf(wall);
        if (instant !== new Date(wanted).getTime()) throw new Error(`${name} ${text(wall)}: ${new Date(instant).toISOString()}`);
        if (zone.wallOf(instant) !== zone.existing(wall)) throw new Error(`${name} ${text(wall)}`);
      }
    }
  }
});

test("the missing and the double hour come from the length of the day, whatever they are in that zone", () => {
  const change = (name: string, key: string) => {
    const found = createZone(name).changeOn(dayOfKey(key));
    return found && [found.kind, text(found.from).slice(11), text(found.to).slice(11)].join(" ");
  };
  expect(change("Europe/Berlin", "2027-03-28")).toBe("missing 02:00 03:00");
  expect(change("Europe/Berlin", "2027-10-31")).toBe("double 02:00 03:00");
  expect(change("Europe/Berlin", "2027-03-29")).toBeUndefined();
  expect(change("Australia/Lord_Howe", "2027-10-03")).toBe("missing 02:00 02:30");
  expect(change("Australia/Lord_Howe", "2027-04-04")).toBe("double 01:30 02:00");
  // In these zones the day itself begins an hour late.
  expect(change("America/Sao_Paulo", "2018-11-04")).toBe("missing 00:00 01:00");
  expect(change("Asia/Beirut", "2027-03-28")).toBe("missing 00:00 01:00");
  // And in these it ends an hour early.
  for (const name of ["America/Nuuk", "America/Scoresbysund"]) {
    expect(change(name, "2027-03-27")).toBe("missing 23:00 00:00");
    expect(change(name, "2027-03-28")).toBeUndefined();
  }
  expect(change("Asia/Tokyo", "2027-03-28")).toBeUndefined();
});

test("in every zone a day is as much shorter or longer than 24 hours as its change of the clocks says", () => {
  const wrong: string[] = [];
  for (const name of Intl.supportedValuesOf("timeZone")) {
    const zone = createZone(name);
    for (let day = dayOfKey("2027-01-01"); day < dayOfKey("2028-01-01"); day++) {
      const found = zone.changeOn(day);
      const length = (zone.instantOf((day + 1) * DAY_MINUTES) - zone.instantOf(day * DAY_MINUTES)) / 60_000;
      const other = found ? (found.to - found.from) * (found.kind === "missing" ? -1 : 1) : 0;
      if (length !== DAY_MINUTES + other) wrong.push(`${name} ${keyOfDay(day)}`);
    }
  }
  expect(wrong).toEqual([]);
});

test("a time in the missing hour begins behind it, and the first of a double hour counts", () => {
  const zone = createZone("Europe/Berlin");
  expect(text(zone.existing(at("2027-03-28", "02:30")))).toBe("2027-03-28 03:00");
  expect(text(zone.existing(at("2027-03-28", "03:00")))).toBe("2027-03-28 03:00");
  const early = createZone("America/Nuuk");
  expect(text(early.existing(at("2027-03-27", "22:59")))).toBe("2027-03-27 22:59");
  expect(text(readTime("2027-03-27T23:30", early)!.minute)).toBe("2027-03-28 00:00");
  expect(new Date(zone.instantOf(at("2027-10-31", "02:30"))).toISOString()).toBe("2027-10-31T00:30:00.000Z");
});

test("times are read in the calendar's zone, never in the one of the device", () => {
  const zone = createZone("America/New_York");
  const read = (value: Date | string) => {
    const time = readTime(value, zone);
    return time && `${text(time.minute)}${time.dayOnly ? " day" : ""}${time.instant === undefined ? "" : " exact"}`;
  };
  expect(read("2027-03-10")).toBe("2027-03-10 00:00 day");
  expect(read("2027-03-10T09:30")).toBe("2027-03-10 09:30");
  expect(read("2027-03-10T09:30:15.5")).toBe("2027-03-10 09:30");
  expect(read("2027-03-10T09:30Z")).toBe("2027-03-10 04:30 exact");
  for (const value of ["2027-03-10T09:30:00+01:00", "2027-03-10 09:30:00.25+01", "2027-03-10T04:00-0430"])
    expect(read(value)).toBe("2027-03-10 03:30 exact");
  expect(read(new Date("2027-03-10T09:30Z"))).toBe("2027-03-10 04:30 exact");
  for (const value of ["", "soon", "2027-02-30", "2027-03-10T25:00", "2027-03", new Date(Number.NaN)]) expect(read(value)).toBeUndefined();
});
