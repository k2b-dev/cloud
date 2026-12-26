import { expect, test } from "bun:test";
import { DAY_MINUTES, dayOfKey, dayOfMinute, keyOfDay } from "./days";
import { halfHour, oneHour, type Times } from "./target";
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
