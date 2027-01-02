import { expect, test } from "bun:test";
import { endWhen, KEY_VALIDITIES, type KeyTime, keyEndLine, keyEndMark, usedWhen, validUntil } from "./key-time";
import { accountLastUsed } from "./last-used";
import { serviceAccountMessages } from "./messages";

const { t } = serviceAccountMessages.resolve(["en"]);
const at = (now: string, timeZone = "Europe/Berlin") => ({ t, locale: "en", now: new Date(now), timeZone });
const key = (expiresAt: string, more: Partial<KeyTime> = {}): KeyTime => ({
  state: "active",
  createdAt: "2027-01-01T08:00:00Z",
  expiresAt,
  lastUsedAt: null,
  ...more,
});

test.each([
  ["at 00:15 of the next day", "2027-03-10T10:00:00Z", "2027-03-10T23:15:00Z", "Ends tomorrow"],
  ["later on the same day", "2027-03-10T10:00:00Z", "2027-03-10T22:45:00Z", "Ends today"],
  ["a quarter of an hour later, on the next day", "2027-03-10T22:50:00Z", "2027-03-10T23:05:00Z", "Ends tomorrow"],
  // In Berlin the clocks go forward on 28 March 2027 and back on 31 October 2027.
  ["at noon after a day of 23 hours", "2027-03-27T11:00:00Z", "2027-03-28T10:00:00Z", "Ends tomorrow"],
  ["at the start of the day after one of 23 hours", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z", "Ends tomorrow"],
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
  expect(keyEndMark({ ...key(""), expiresAt: null }, now)).toBeNull();
  expect(keyEndMark(key("2027-03-10T09:59:00Z", { state: "expired" }), now)).toEqual({ label: "Key ended", status: "bad" });
});

test("the last use is today, yesterday or on a day of the person", () => {
  const now = at("2027-03-28T22:10:00Z");
  // 00:10 on 29 March, after the day with 23 hours.
  expect(usedWhen("2027-03-28T22:05:00Z", now)).toBe("today at 00:05");
  expect(usedWhen("2027-03-27T23:30:00Z", now)).toBe("yesterday at 00:30");
  expect(usedWhen("2027-03-27T22:30:00Z", now)).toBe("on Mar 27, 2027");
});

test("each choice ends this long after the moment it is counted from, in this order", () => {
  const now = new Date("2027-03-10T10:00:00Z");
  const end = (validity: (typeof KEY_VALIDITIES)[number]) => validUntil(validity, { now, day: "2027-03-12", timeZone: "UTC" });
  expect(KEY_VALIDITIES.map((validity) => [validity, end(validity)])).toEqual([
    ["15m", "2027-03-10T10:15:00.000Z"],
    ["1h", "2027-03-10T11:00:00.000Z"],
    ["30", "2027-04-09T10:00:00.000Z"],
    ["90", "2027-06-08T10:00:00.000Z"],
    ["365", "2028-03-09T10:00:00.000Z"],
    ["date", "2027-03-12T23:59:59.999Z"],
    ["never", null],
  ]);
});

test.each([
  ["east of UTC", "Asia/Tokyo", "2027-03-12", "2027-03-12T14:59:59.999Z"],
  ["west of UTC", "America/New_York", "2027-03-12", "2027-03-13T04:59:59.999Z"],
  ["a day of 23 hours", "Europe/Berlin", "2027-03-28", "2027-03-28T21:59:59.999Z"],
  ["a day of 25 hours", "Europe/Berlin", "2027-10-31", "2027-10-31T22:59:59.999Z"],
  // In Santiago the clocks go back from 24:00 to 23:00, and forward from 00:00 to 01:00.
  ["a day whose last hour comes twice", "America/Santiago", "2027-04-03", "2027-04-04T03:59:59.999Z"],
  ["a day before a skipped midnight", "America/Santiago", "2027-09-04", "2027-09-05T03:59:59.999Z"],
  // In Nuuk the clocks went from 23:00 to 00:00 in March 2024, so that day had no 23:59.
  ["a day without its last hour", "America/Nuuk", "2024-03-30", "2024-03-31T00:59:59.999Z"],
])("a key until a day works through it: %s", (_, timeZone, day, end) => {
  const until = validUntil("date", { now: new Date("2024-01-01T00:00:00Z"), day, timeZone });
  expect(until).toBe(end);
  // It says that day in the zone of the person, never the next one.
  expect(endWhen("2024-01-01T00:00:00Z", end, { locale: "en", timeZone })).toBe(
    new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(day)),
  );
});

test("a day that is missing or over in the zone of the person has no end", () => {
  // 00:30 on 11 March in Tokyo, and still 10 March in New York.
  const now = new Date("2027-03-10T15:30:00Z");
  expect(validUntil("date", { now, day: "", timeZone: "Asia/Tokyo" })).toBeUndefined();
  expect(validUntil("date", { now, timeZone: "Asia/Tokyo" })).toBeUndefined();
  expect(validUntil("date", { now, day: "2027-03-10", timeZone: "Asia/Tokyo" })).toBeUndefined();
  expect(validUntil("date", { now, day: "2027-03-11", timeZone: "Asia/Tokyo" })).toBe("2027-03-11T14:59:59.999Z");
  expect(validUntil("date", { now, day: "2027-03-10", timeZone: "America/New_York" })).toBe("2027-03-11T04:59:59.999Z");
});

test("a day in the past is refused before a key is requested", () => {
  const now = new Date("2027-03-10T15:30:00Z");
  const until = (day: string) => validUntil("date", { now, day, timeZone: "Europe/Berlin" });
  const refused = [
    "2027-03-09",
    "0000-01-01",
    "0001-01-01",
    "0027-03-12",
    "1-12-31",
    "27-03-12",
    "999-01-01",
    "2027-3-12",
    "2027-02-30",
    "2028-13-01",
    "2028-00-10",
    "2028-03-00",
    "someday",
  ];
  expect(refused.map((day) => [day, until(day)])).toEqual(refused.map((day) => [day, undefined]));
  expect(until("2027-03-10")).toBe("2027-03-10T22:59:59.999Z");
  expect(until("2028-02-29")).toBe("2028-02-29T22:59:59.999Z");
});

test.each([
  ["a quarter of an hour after it was made", "2027-03-10T10:15:00Z", "Key until Mar 10, 2027, 11:15"],
  ["a minute less than a day after it", "2027-03-11T09:59:00Z", "Key until Mar 11, 2027, 10:59"],
  ["a day after it", "2027-03-11T10:00:00Z", "Key until Mar 11, 2027"],
])("the line of a key that ends %s", (_, expiresAt, line) => {
  const made = { createdAt: "2027-03-10T10:00:00Z" };
  expect(keyEndLine(key(expiresAt, made), at("2027-03-10T10:00:00Z"))).toBe(line);
});

test("a short key that has ended says when", () => {
  const over = key("2027-03-10T09:00:00Z", { createdAt: "2027-03-10T08:00:00Z", state: "expired" });
  expect(keyEndLine(over, at("2027-03-10T10:00:00Z"))).toBe("Key ended on Mar 10, 2027, 10:00");
});

test("a key that ends in ten minutes is marked for today, or for tomorrow just before midnight", () => {
  const short = { createdAt: "2027-03-10T10:00:00Z" };
  expect(keyEndMark(key("2027-03-10T10:10:00Z", short), at("2027-03-10T10:00:00Z"))?.label).toBe("Ends today");
  expect(keyEndMark(key("2027-03-10T23:05:00Z", short), at("2027-03-10T22:55:00Z"))?.label).toBe("Ends tomorrow");
});

test.each(["America/New_York", "Asia/Tokyo"])("the last day that a request can carry, and none after it, in %s", (timeZone) => {
  const now = new Date("2027-03-10T10:00:00Z");
  const until = (day: string) => validUntil("date", { now, day, timeZone });
  // A year of four digits is all that the server reads.
  expect(until("9999-12-30")).toStartWith("9999-12-3");
  // The second one is what `+1` on the last day gives.
  for (const day of ["9999-12-31", "10000-01-01"]) expect(until(day)).toBeUndefined();
  expect(until("0001-01-01")).toBeUndefined();
});

test("a list that the server renders first counts the days from that render", () => {
  const used = (now: string) =>
    accountLastUsed("2026-11-26T07:12:00.000Z", { locale: "en", timeZone: "Europe/Berlin", now: new Date(now) });
  expect(used("2026-11-26T22:59:00.000Z")).toBe("Last used today at 08:12");
  expect(used("2026-11-26T23:01:00.000Z")).toBe("Last used yesterday at 08:12");
});
