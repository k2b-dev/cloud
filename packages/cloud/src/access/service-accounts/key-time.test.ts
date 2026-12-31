import { expect, test } from "bun:test";
import { type KeyTime, keyEndMark, usedWhen } from "./key-time";
import { serviceAccountMessages } from "./messages";

const { t } = serviceAccountMessages.resolve(["en"]);
const at = (now: string, timeZone = "Europe/Berlin") => ({ t, locale: "en", now: new Date(now), timeZone });
const key = (expiresAt: string, more: Partial<KeyTime> = {}): KeyTime => ({ state: "active", expiresAt, lastUsedAt: null, ...more });

test.each([
  ["at 00:15 of the next day", "2027-03-10T10:00:00Z", "2027-03-10T23:15:00Z", "Ends in 1 day"],
  ["later on the same day", "2027-03-10T10:00:00Z", "2027-03-10T22:45:00Z", "Ends today"],
  ["a quarter of an hour later, on the next day", "2027-03-10T22:50:00Z", "2027-03-10T23:05:00Z", "Ends in 1 day"],
  // In Berlin the clocks go forward on 28 March 2027 and back on 31 October 2027.
  ["at noon after a day of 23 hours", "2027-03-27T11:00:00Z", "2027-03-28T10:00:00Z", "Ends in 1 day"],
  ["at the start of the day after one of 23 hours", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z", "Ends in 1 day"],
  ["late on a day of 25 hours", "2027-10-30T22:00:00Z", "2027-10-31T22:30:00Z", "Ends today"],
  ["less than 30 times 24 hours later", "2027-03-10T10:00:00Z", "2027-04-09T09:59:00Z", "Ends in 30 days"],
])("a key that ends %s is marked by the calendar of the person", (_, now, expiresAt, label) => {
  expect(keyEndMark(key(expiresAt), at(now))).toEqual({ label, status: "warn" });
});

test("the same end is another day in another time zone", () => {
  expect(keyEndMark(key("2027-03-10T23:15:00Z"), at("2027-03-10T10:00:00Z", "America/New_York"))?.label).toBe("Ends today");
});

test("an end in 30 times 24 hours, none, and one that the clock of the device sees as over have no mark", () => {
  const now = at("2027-03-10T10:00:00Z");
  for (const end of ["2027-04-09T10:00:00Z", "2027-03-10T09:59:00Z"]) expect(keyEndMark(key(end), now)).toBeNull();
  expect(keyEndMark({ state: "active", expiresAt: null, lastUsedAt: null }, now)).toBeNull();
  expect(keyEndMark(key("2027-03-10T09:59:00Z", { state: "expired" }), now)).toEqual({ label: "Key ended", status: "bad" });
});

test("the last use is today, yesterday or on a day of the person", () => {
  const now = at("2027-03-28T22:10:00Z");
  // 00:10 on 29 March, after the day with 23 hours.
  expect(usedWhen("2027-03-28T22:05:00Z", now)).toBe("today at 00:05");
  expect(usedWhen("2027-03-27T23:30:00Z", now)).toBe("yesterday at 00:30");
  expect(usedWhen("2027-03-27T22:30:00Z", now)).toBe("on Mar 27, 2027");
});
