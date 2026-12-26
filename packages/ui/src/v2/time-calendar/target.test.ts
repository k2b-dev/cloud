import { expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, dayOfMinute, keyOfDay } from "./days";
import { halfHour, oneHour, quarter, type Times } from "./target";
import { createZone } from "./zone";

const zone = createZone("Europe/Berlin");
const clock = (minute: number) => {
  const rest = minute - dayOfMinute(minute) * DAY_MINUTES;
  return `${keyOfDay(dayOfMinute(minute))} ${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
};
const said = ({ from, to }: Times) => `${clock(from)} – ${clock(to)}`;

test("one hour begins on the half hour and stays in its day", () => {
  const day = dayOfKey("2027-03-17") * DAY_MINUTES;
  expect(said(oneHour(day + halfHour(629), zone))).toBe("2027-03-17 10:00 – 2027-03-17 11:00");
  expect(said(oneHour(day + halfHour(1439), zone))).toBe("2027-03-17 23:00 – 2027-03-18 00:00");
  expect(said(oneHour(dayOfKey("2027-03-28") * DAY_MINUTES + 150, zone))).toBe("2027-03-28 03:00 – 2027-03-28 04:00");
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
  const quarterAt = (day: string, minute: number) => said(quarter(dayOfKey(day) * DAY_MINUTES + minute, zone));
  expect(quarterAt("2027-03-28", 110)).toBe("2027-03-28 01:45 – 2027-03-28 03:00");
  expect(quarterAt("2027-10-31", 170)).toBe("2027-10-31 02:45 – 2027-10-31 03:00");
});
