import { expect, test } from "bun:test";
import { dayOfKey, monthOfDay } from "./days";
import { readEntry } from "./entries";
import { type TitledPicture, titleOf } from "./title";
import type { TimeCalendarEvent } from "./types";
import { wordsFor } from "./words";
import { createZone } from "./zone";

const zone = createZone("Europe/Berlin");
const day = dayOfKey;
const [de, en, gb] = [wordsFor("de"), wordsFor("en"), wordsFor("en-GB")];

test("days and spans leave out what both ends share", () => {
  expect([de, en, gb].map((words) => words.date(day("2027-03-17")))).toEqual([
    "Mi, 17. März 2027",
    "Wed, March 17, 2027",
    "Wed, 17 March 2027",
  ]);
  const span = (from: string, to: string) => [de, en, gb].map((words) => words.span(day(from), day(to)));
  expect(span("2027-03-15", "2027-03-21")).toEqual(["15.–21. März 2027", "March 15–21, 2027", "15–21 March 2027"]);
  expect(span("2027-03-29", "2027-04-04")).toEqual(["29. März – 4. April 2027", "March 29 – April 4, 2027", "29 March – 4 April 2027"]);
  expect(span("2026-12-28", "2027-01-03")).toEqual([
    "28. Dezember 2026 – 3. Januar 2027",
    "December 28, 2026 – January 3, 2027",
    "28 December 2026 – 3 January 2027",
  ]);
});

test("short months stay whole where they are short anyway", () => {
  expect(de.shortMonths.join(" ")).toBe("Jan Feb März Apr Mai Juni Juli Aug Sep Okt Nov Dez");
  expect(en.shortMonths.join(" ")).toBe("Jan Feb Mar Apr May June July Aug Sep Oct Nov Dec");
  expect([de.shortWeekdays[0], de.shortWeekdays[1], en.shortWeekdays[1]]).toEqual(["So", "Mo", "Mon"]);
});

test("times follow the clock of the language, also at midnight and noon", () => {
  const at = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  expect([de.time(at("09:05")), en.time(at("09:05")), en.time(at("00:00")), en.time(at("12:00")), gb.time(at("15:30"))]).toEqual([
    "09:05",
    "9:05 AM",
    "12 AM",
    "12 PM",
    "15:30",
  ]);
  expect([de.time(1440), en.narrowTime(at("21:30")), en.narrowTime(at("21:00"))]).toEqual(["00:00", "9:30", "9 PM"]);
  expect([de.times(570, 660), en.times(570, 660), en.times(660, 780), en.times(1380, 1440)]).toEqual([
    "09:30–11:00",
    "9:30–11 AM",
    "11 AM – 1 PM",
    "11 PM – 12 AM",
  ]);
});

test("an entry says when it is, with the times the clock really shows", () => {
  const when = (event: Omit<TimeCalendarEvent, "id" | "title">, words = de) =>
    words.when(readEntry({ id: "a", title: "A", ...event }, zone)!);
  expect(when({ start: "2027-03-17T09:00", end: "2027-03-17T10:30" })).toBe("Mi, 17. März 2027, 09:00–10:30");
  expect(when({ start: "2027-03-17T22:00", end: "2027-03-18T00:00" })).toBe("Mi, 17. März 2027, 22:00–00:00");
  expect(when({ start: "2027-03-17T22:00", end: "2027-03-18T01:30" })).toBe("Mi, 17. März, 22:00 – Do, 18. März, 01:30");
  expect(when({ start: "2027-03-17" })).toBe("Mi, 17. März 2027");
  expect(when({ start: "2027-03-17", end: "2027-03-20" })).toBe("17.–19. März 2027 · 3 Tage");
  expect(when({ start: "2027-03-17T09:00" }, en)).toBe("Wed, March 17, 2027, 9 AM");
  expect(when({ start: "2027-10-31T00:45:00Z", end: "2027-10-31T01:15:00Z" })).toBe("So, 31. Oktober 2027, 02:45–02:15");
  expect(when({ kind: "task", start: "2027-03-17T09:00" })).toBe("fällig Mi, 17. März 2027, 09:00");
});

test("the title has a shorter form for every width, and the arrows say where they lead", () => {
  const title = (picture: TitledPicture, words = de) => titleOf(picture, words, 1);
  expect(title({ kind: "day", from: day("2027-03-17") }).forms).toEqual([
    ["Mittwoch, 17. März 2027", "KW 11"],
    ["Mi, 17. März 2027", "KW 11"],
    ["Mi, 17. März 2027", ""],
  ]);
  expect(title({ kind: "week", from: day("2026-12-28") }, en).forms[0]).toEqual(["December 28, 2026 – January 3, 2027", "Week 53"]);
  const weeks = title({ kind: "weeks", from: day("2027-01-25"), weeks: 3 });
  expect(weeks.forms).toEqual([
    ["25. Januar – 14. Februar 2027", "KW 4–6"],
    ["25. Januar – 14. Februar 2027", ""],
    ["25. Jan – 14. Feb 2027", ""],
  ]);
  expect([weeks.previous, weeks.next]).toEqual(["Vorige 3 Wochen", "Nächste 3 Wochen"]);
  expect(title({ kind: "month", month: monthOfDay(day("2027-12-01")) }).forms[0]).toEqual(["Dezember 2027", ""]);
  const from = day("2027-03-29");
  expect(title({ kind: "phone-week", from, day: day("2027-03-31") }).forms[0]).toEqual(["März 2027", "KW 13"]);
  expect(title({ kind: "phone-week", from, day: day("2027-06-01") }).forms[0]).toEqual(["April 2027", "KW 13"]);
});
