import { dayOfKey, keyOfDay } from "../src/v2/time-calendar/days";
import type { TimeCalendarEvent } from "../src/v2/time-calendar/types";

/** Made-up events around March 2027 for the browser tests of the time calendar. Their times are those of its zone. */

const FIRST = dayOfKey("2027-03-08");
const day = (offset: number) => keyOfDay(FIRST + offset);

const days = (id: string, title: string, from: number, to: number, tone: TimeCalendarEvent["tone"], place?: string): TimeCalendarEvent => ({
  id,
  title,
  start: day(from),
  end: day(to + 1),
  tone,
  ...(place && { lines: [place] }),
});
const timed = (
  id: string,
  title: string,
  on: number,
  from: string,
  to: string,
  tone: TimeCalendarEvent["tone"],
  place?: string,
): TimeCalendarEvent => ({
  id,
  title,
  start: `${day(on)}T${from}`,
  end: `${day(to < from ? on + 1 : on)}T${to}`,
  tone,
  ...(place && { lines: [place] }),
});

/** A shop's spring: some empty days, one very full one, and bars over several weeks. */
export const shopEvents = (): TimeCalendarEvent[] => [
  ...Array.from({ length: 12 }, (_, week) =>
    timed(`start-${week}`, "Wochenstart", 7 * (week - 5), "09:00", "09:30", "blue", "Kleiner Saal"),
  ),
  days("photos", "Fotos für das Sommerheft", -13, -11, "red", "Am Hafen"),
  days("count", "Zählung im Lager", -6, -4, "zinc", "Lager 2"),
  days("holidays", "Ferien", 3, 9, "emerald"),
  days("offers", "Angebote einholen", 1, 2, "amber"),
  days("print", "Druckdaten fertig", 11, 11, "red"),
  days("fair", "Messe im Norden mit einem langen Namen", 16, 20, "violet", "Halle 4"),
  timed("stand", "Gespräch über den Stand auf der Messe", 1, "10:00", "11:30", "blue", "Kleiner Saal"),
  timed("suppliers", "Lieferanten vergleichen", 1, "10:30", "11:15", "amber"),
  timed("press", "Pressetext lesen", 1, "11:00", "12:00", "violet"),
  timed("pallets", "Abholung der Paletten", 1, "13:30", "14:15", "zinc", "Rampe 1"),
  timed("costs", "Kalkulation für den Herbst", 2, "09:30", "11:00", "amber"),
  timed("printer", "Gespräch mit der Druckerei", 2, "16:00", "16:30", "red", "Telefon"),
  timed("sketch", "Stand skizzieren", 3, "13:00", "15:30", "blue", "Werkstatt"),
  timed("night", "Lieferung am Abend", 4, "22:30", "01:00", "cyan", "Rampe 1"),
  timed("tour", "Rundgang durch das Lager", 5, "09:30", "10:15", "zinc", "Lager 2"),
  timed("lunch", "Mittag mit allen", 5, "12:30", "13:30", "emerald", "Küche"),
  timed("choice", "Bilder auswählen", 5, "13:00", "14:30", "violet"),
];

/** Events that open: some with an address, on the 12th, the 15th and the 23rd, and more on the 16th than a day can show. */
export const openingEvents = (): TimeCalendarEvent[] => [
  ...shopEvents(),
  ...["12", "15", "23"].map((day) => ({ id: `link ${day}`, title: "Lieferung", start: `2027-03-${day}T08:00`, href: `#${day}` })),
  ...Array.from({ length: 9 }, (_, nr) => ({ id: `full ${nr}`, title: `Voll ${nr}`, start: "2027-03-16" })),
];

/** Everything an event can say with a sign. */
export const signEvents = (): TimeCalendarEvent[] => [
  { id: "open-task", title: "Rechnung prüfen", start: `${day(3)}T14:00`, kind: "task", tone: "amber" },
  { id: "late-task", title: "Plakate bestellen", start: `${day(1)}T09:00`, kind: "task", tone: "blue" },
  { id: "done-task", title: "Raum buchen", start: `${day(0)}T10:00`, kind: "task", tone: "emerald", done: true },
  { id: "day-task", title: "Steuer abgeben", start: day(4), kind: "task", tone: "red" },
  { id: "series", title: "Runde am Mittag", start: `${day(2)}T12:00`, end: `${day(2)}T12:30`, tone: "cyan", repeats: true },
  { id: "busy", title: "Belegt", start: `${day(3)}T09:00`, end: `${day(3)}T10:00`, busy: true },
  {
    id: "tagged",
    title: "Anruf",
    start: `${day(4)}T11:00`,
    end: `${day(4)}T11:30`,
    color: "#e0a100",
    dots: ["#2563eb", "#16a34a", "#dc2626", "#000000"],
    flag: { label: "Wichtig", high: true },
  },
];

/** Many events on every day, as many as `count` over eleven weeks. */
export const manyEvents = (count: number): TimeCalendarEvent[] =>
  Array.from({ length: count }, (_, at) => {
    const on = Math.floor(at / (count / 75)) - 35;
    const hour = 7 + (at % 4) * 2;
    const two = (value: number) => String(value).padStart(2, "0");
    return timed(
      `t${at}`,
      `Termin ${at}`,
      on,
      `${two(hour)}:00`,
      `${two(hour + 1)}:30`,
      (["blue", "amber", "red", "emerald"] as const)[at % 4],
      `Halle ${at % 5}`,
    );
  });
