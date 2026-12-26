import { expect, test } from "bun:test";
import { type Day, dayOfKey, keyOfDay } from "./days";
import { type Entry, readEntry } from "./entries";
import { guessWidth } from "./text-width";
import { anyForm, cardsForm, MOST_ROWS, planWeek, rowsForm, type WeekDay } from "./week-plan";
import { createZone } from "./zone";

const berlin = createZone("Europe/Berlin");
const START = dayOfKey("2027-03-08");
/** The same made-up week for the same seed: bars that also begin before it or end after it, tasks and appointments. */
const week = (seed: number, count: number): Entry[] => {
  let state = seed;
  const next = (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
  return Array.from({ length: count }, (_, at) => {
    const id = `e${at}`;
    const title = ["Round", "A talk with the workshop", "A rather long title that needs two lines"][next(3)]!;
    const on = START + next(7);
    if (next(3) === 0) {
      const first = START - 3 + next(9);
      return { id, title, start: keyOfDay(first), end: keyOfDay(Math.max(START, first) + 1 + next(9)) };
    }
    const hour = String(7 + next(12)).padStart(2, "0");
    const task = next(4) === 0;
    return {
      id,
      title,
      start: `${keyOfDay(on)}T${hour}:00`,
      ...(task ? { kind: "task" as const } : { end: `${keyOfDay(on)}T${hour}:45` }),
      lines: next(2) ? ["Hall 4"] : [],
    };
  }).flatMap((event) => readEntry(event, berlin) ?? []);
};

const covers = (entry: Entry, day: Day) => entry.first <= day && entry.until >= day;
/** Per day the entries that show and what is counted beside them. */
const seen = (days: readonly WeekDay[], rows?: number) => {
  const items = days.flatMap((day, column) => day.items.map((item) => ({ ...item, column })));
  return days.map((day, column) => ({
    shown: items
      .filter((item) => item.column <= column && item.column + item.days > column && (rows === undefined || rows >= (item.rows ?? 0)))
      .map((item) => ({ id: item.entry.id, top: item.top, bottom: item.top + item.height }))
      .sort((a, b) => a.top - b.top),
    more: day.more.filter((more) => rows === undefined || !more.rows || (rows >= more.rows[0] && rows <= more.rows[1])),
  }));
};

const OMITTED = [0, 2, 0, 0, 5, 0, 0];

test("every height shows or counts each entry of a day, and nothing lies on something else", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const entries = week(seed, 4 + 3 * seed);
    const forms = [
      ...Array.from({ length: MOST_ROWS }, (_, at) => rowsForm(at + 1)),
      ...[180, 230, 300, 420].flatMap((height) => [cardsForm(height, 90), cardsForm(height, 180)]),
    ];
    for (const form of forms) {
      seen(planWeek(entries, START, form, guessWidth, OMITTED).days).forEach(({ shown, more }, column) => {
        const all = entries.filter((entry) => covers(entry, START + column)).length + OMITTED[column]!;
        const counted = more.reduce((sum, { count }) => sum + count, 0);
        expect({ seed, form: form.key, column, all: shown.length + counted }).toEqual({ seed, form: form.key, column, all });
        const lowest = shown.reduce((edge, { id, top, bottom }) => {
          expect({ seed, form: form.key, id, free: top >= edge }).toEqual({ seed, form: form.key, id, free: true });
          return bottom;
        }, 0);
        for (const { top } of more) expect(top).toBeGreaterThanOrEqual(lowest);
      });
    }
  }
});

test("the first picture is, for every number of rows, the one that the browser draws for it", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const entries = week(seed, 4 + 3 * seed);
    const first = planWeek(entries, START, anyForm, guessWidth, OMITTED).days;
    for (let rows = 1; rows <= MOST_ROWS; rows++) {
      const later = seen(planWeek(entries, START, rowsForm(rows), guessWidth, OMITTED).days);
      const early = seen(first, rows).map(({ shown, more }) => ({ shown, more: more.map(({ count, top }) => ({ count, top })) }));
      expect({ seed, rows, days: early }).toEqual({ seed, rows, days: later });
    }
  }
});
