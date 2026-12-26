import { type CardPlan, planCards, ROW_HEIGHT, ROW_PITCH, ROWS_TOP, titleLines } from "./cards";
import type { Day } from "./days";
import type { Entry } from "./entries";
import { type Placed, planRow } from "./lanes";

/** One entry as a week of the band draws it, in the cell of its first day there. */
export type WeekItem = {
  readonly entry: Entry;
  /**
   * `bar` covers its days with a tint, `line` is a dot or a ring with time and title, `card` has its title, its time and
   * its place below each other, and `flat` is a card without room for that.
   */
  readonly form: "bar" | "line" | "card" | "flat";
  /** Px from the upper edge of the week. */
  readonly top: number;
  readonly height: number;
  /** Days it covers in this week, and whether it goes on before and after it. */
  readonly days: number;
  readonly before: boolean;
  readonly after: boolean;
  /** Only a card: the lines of its title, and whether its place shows. */
  readonly lines: number;
  readonly place: boolean;
  /** Only the first picture: it shows in a week with room for at least this many rows. */
  readonly rows?: number;
};

/** "+n more". Only the first picture has several per day, each for the weeks with room for so many rows. */
export type WeekMore = { readonly count: number; readonly top: number; readonly rows?: readonly [least: number, most: number] };

export type WeekDay = {
  readonly items: readonly WeekItem[];
  readonly more: readonly WeekMore[];
  /** Only the first picture of a day of cards: the lanes above them, and the heights of a week from which all lines show. */
  readonly flow?: { readonly lanes: number; readonly wrapped: number; readonly placed: number };
};

/** How a week is drawn. Two weeks with the same `key` and the same entries look alike. */
export type WeekForm =
  | { readonly key: string; readonly kind: "rows"; readonly rows: number }
  | { readonly key: string; readonly kind: "cards"; readonly weekHeight: number; readonly columnWidth: number; readonly first?: boolean }
  /** The height is not known yet, on the server: the style sheet chooses what fits. */
  | { readonly key: string; readonly kind: "any" };

export const rowsForm = (rows: number): WeekForm => ({ key: `rows ${rows}`, kind: "rows", rows });
export const cardsForm = (weekHeight: number, columnWidth: number, first = false): WeekForm => ({
  key: `cards ${weekHeight} ${columnWidth} ${first}`,
  kind: "cards",
  weekHeight,
  columnWidth,
  first,
});
export const anyForm: WeekForm = { key: "any", kind: "any" };

export type WeekPlan = {
  /** The same text means the same picture for the same entries, so nothing is drawn again. */
  readonly key: string;
  readonly days: readonly WeekDay[];
};

/** More rows than the first picture ever needs to tell apart: from here on all of them count as this many. */
export const MOST_ROWS = 14;

const isBar = (entry: Entry) => entry.bar && !entry.task;

const rowItem = ({ entry, from, to, lane, before, after }: Placed): WeekItem => ({
  entry,
  form: isBar(entry) ? "bar" : "line",
  top: ROWS_TOP + lane * ROW_PITCH,
  height: ROW_HEIGHT,
  days: to - from + 1,
  before: entry.bar && before,
  after: entry.bar && after,
  lines: 1,
  place: false,
});

const NOTHING: readonly WeekMore[] = [];

const rowsPlan = (entries: readonly Entry[], start: Day, rows: number, omitted: readonly number[]): WeekDay[] => {
  const { shown, hidden, moreLane } = planRow(entries, start, rows, 7, omitted);
  return hidden.map((count, column) => ({
    items: shown.filter((item) => item.from === column).map(rowItem),
    more: count > 0 ? [{ count, top: ROWS_TOP + moreLane * ROW_PITCH }] : NOTHING,
  }));
};

/**
 * The week for every height at once: each entry knows from how many rows on it shows, and every number of rows has its
 * own "+n more". So shown and counted are all of them, whatever the height turns out to be.
 */
const anyPlan = (entries: readonly Entry[], start: Day, omitted: readonly number[]): WeekDay[] => {
  const least = new Map<Entry, number>();
  const more: WeekMore[][] = Array.from({ length: 7 }, () => []);
  let last: readonly Placed[] = [];
  for (let rows = 1; rows <= MOST_ROWS; rows++) {
    const plan = planRow(entries, start, rows, 7, omitted);
    last = plan.shown;
    for (const { entry } of plan.shown) if (!least.has(entry)) least.set(entry, rows);
    plan.hidden.forEach((count, column) => {
      if (count > 0) {
        more[column]!.push({ count, top: ROWS_TOP + plan.moreLane * ROW_PITCH, rows: [rows, rows === MOST_ROWS ? 1000 : rows] });
      }
    });
  }
  return more.map((counts, column) => ({
    items: last.filter((item) => item.from === column).map((item) => ({ ...rowItem(item), rows: least.get(item.entry) })),
    more: counts,
  }));
};

const cardDays = (plan: CardPlan, entries: readonly Entry[], start: Day, linesOf?: (title: string) => number): WeekDay[] =>
  plan.days.map((day, column) => {
    const bars = plan.bars.filter((bar) => bar.from === column).map(rowItem);
    const timed = day.items.map(
      ({ entry, top, height, lines, place }): WeekItem => ({
        entry,
        form: lines > 0 ? "card" : entry.task ? "line" : "flat",
        top,
        height,
        days: 1,
        before: false,
        after: false,
        lines,
        place,
      }),
    );
    const more = day.hidden > 0 ? [{ count: day.hidden, top: day.moreTop }] : NOTHING;
    if (!linesOf || !timed.some((item) => item.form === "card")) return { items: [...bars, ...timed], more };
    const lanes = plan.bars.reduce((most, bar) => (bar.from <= column && bar.to >= column ? Math.max(most, bar.lane + 1) : most), 0);
    const above = ROWS_TOP + lanes * ROW_PITCH + 4;
    const all = entries.filter((entry) => !entry.bar && entry.first === start + column);
    const placeLines = (entry: Entry) => (entry.event.lines?.[0] ? 1 : 0);
    const height = (lines: (title: string) => number) =>
      all.reduce((sum, entry) => sum + 3 + (entry.task ? ROW_HEIGHT : 7 + 16 * (lines(entry.title) + 1 + placeLines(entry))), above - 3);
    return {
      // The style sheet takes the second line and the place away again where the week is too low for them.
      items: [...bars, ...timed.map((item) => (item.form === "card" ? { ...item, lines: 2, place: true } : item))],
      more,
      flow: { lanes, wrapped: height(linesOf), placed: height(() => 1) },
    };
  });

/** What a week shows. `measure` gives the width of words in a card. */
export const planWeek = (
  entries: readonly Entry[],
  start: Day,
  form: WeekForm,
  measure: (text: string) => number,
  omitted: readonly number[],
): WeekPlan => {
  if (form.kind === "any") return { key: form.key, days: anyPlan(entries, start, omitted) };
  if (form.kind === "rows") return { key: form.key, days: rowsPlan(entries, start, form.rows, omitted) };
  const plan = planCards(entries, start, form, measure, omitted);
  if (plan.rows !== undefined) return { key: plan.key, days: rowsPlan(entries, start, plan.rows, omitted) };
  const key = `${plan.key} ${form.columnWidth}${form.first ? " first" : ""}`;
  const linesOf = (title: string) => titleLines(title, form.columnWidth - 22, measure);
  return { key, days: cardDays(plan, entries, start, form.first ? linesOf : undefined) };
};

export const sameItem = (a: WeekItem, b: WeekItem): boolean =>
  a === b ||
  (a.entry === b.entry &&
    a.form === b.form &&
    a.top === b.top &&
    a.height === b.height &&
    a.days === b.days &&
    a.before === b.before &&
    a.after === b.after &&
    a.lines === b.lines &&
    a.place === b.place &&
    a.rows === b.rows);
