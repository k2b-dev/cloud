import { besideTitle, type CardPlan, planCards, ROW_HEIGHT, ROW_PITCH, ROWS_TOP } from "./cards";
import type { Day } from "./days";
import type { Entry } from "./entries";
import { type Placed, placeInLanes, planRow } from "./lanes";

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
  /** Only the first picture: it shows in a week with room for at least this many rows, and lower than this for cards. */
  readonly rows?: number;
  readonly below?: number;
  /** Only the first picture: the row of an entry where its week is too low for cards at all. */
  readonly low?: boolean;
};

/** "+n more". Only the first picture has several per day, each for the weeks with room for so many rows. */
export type WeekMore = {
  readonly count: number;
  readonly top: number;
  readonly rows?: readonly [least: number, most: number];
  readonly below?: number;
};

/**
 * A day of cards in the first picture, while nobody knows the height of a week or the width of a day. The style sheet
 * chooses between these cards and the rows of the same entries, and what the cards show.
 */
export type FirstCards = {
  readonly items: readonly WeekItem[];
  readonly top: number;
  /** The height of a week from which the cards fit, and from which their places do as well. */
  readonly fits: number;
  readonly placed: number;
  /** Guessed widths of the titles with what stands beside them: one that is wider than its card needs a second line. */
  readonly titles: readonly number[];
};

export type WeekDay = {
  readonly items: readonly WeekItem[];
  readonly more: readonly WeekMore[];
  readonly cards?: FirstCards;
};

/** How a week is drawn. Two weeks with the same `key` and the same entries look alike. */
export type WeekForm =
  | { readonly key: string; readonly kind: "rows"; readonly rows: number }
  | { readonly key: string; readonly kind: "cards"; readonly weekHeight: number; readonly columnWidth: number }
  /** The size is not known yet, on the server: the style sheet chooses what fits. */
  | { readonly key: string; readonly kind: "any"; readonly cards: boolean };

export const rowsForm = (rows: number): WeekForm => ({ key: `rows ${rows}`, kind: "rows", rows });
export const cardsForm = (weekHeight: number, columnWidth: number): WeekForm => ({
  key: `cards ${weekHeight} ${columnWidth}`,
  kind: "cards",
  weekHeight,
  columnWidth,
});
export const anyForm = (cards: boolean): WeekForm => ({ key: `any ${cards}`, kind: "any", cards });

/** How a week is drawn right now: its first `days` days in `form`, and the others still as before. */
export type WeekLook = { readonly form: WeekForm; readonly days: number; readonly last?: WeekForm };
export const sameLook = (a: WeekLook, b: WeekLook): boolean =>
  a.form.key === b.form.key && a.days === b.days && a.last?.key === b.last?.key;

export type WeekPlan = {
  /** The same text means the same picture for the same entries, so nothing is drawn again. */
  readonly key: string;
  readonly days: readonly WeekDay[];
};

/** Rows that the first picture tells apart in a week without cards. A higher one counts as this high. */
export const MOST_ROWS = 14;
/** The least height of a week with room for so many rows. */
const heightOf = (rows: number) => 30 + ROW_PITCH * rows;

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

const cardDays = (plan: CardPlan): WeekDay[] =>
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
    return { items: [...bars, ...timed], more: day.hidden > 0 ? [{ count: day.hidden, top: day.moreTop }] : NOTHING };
  });

/**
 * A week of cards for every height at once. A day whose cards fit shows them, and a lower one the rows of the same entries,
 * as `planCards` decides once the height is known.
 */
const anyCards = (entries: readonly Entry[], start: Day, measure: (text: string) => number, omitted: readonly number[]): WeekDay[] => {
  const bars = entries.filter((entry) => entry.bar);
  const { placed, lanes: all } = placeInLanes(bars, start);
  const days = omitted.map((lacking, column) => {
    const timed = entries.filter((entry) => !entry.bar && entry.first === start + column);
    const lanes = placed.reduce((most, bar) => (bar.from <= column && bar.to >= column ? Math.max(most, bar.lane + 1) : most), 0);
    const top = ROWS_TOP + lanes * ROW_PITCH;
    const height = (of: (entry: Entry) => number) =>
      timed.reduce((sum, entry) => sum + 3 + (entry.task ? ROW_HEIGHT : 7 + 16 * of(entry)), top + 4 - 3);
    // Entries that are still missing would push the cards away when they arrive, so such a day has rows from the start.
    const fits = timed.length > 0 && !lacking ? height(() => 2) : undefined;
    const withPlaces = height((entry) => (entry.event.lines?.[0] ? 3 : 2));
    return { timed, lanes, top, fits, placed: withPlaces, waiting: timed.length + lacking, more: [] as WeekMore[] };
  });
  // A week with fewer rows than this has no cards at all, but the rows of any low week.
  const enough = Math.max(1, all, ...days.map(({ lanes, waiting }) => lanes + (waiting > 0 ? 1 : 0)));
  const cardsFrom = heightOf(enough);
  const lowFrom = new Map<Entry, number>();
  let low: readonly Placed[] = [];
  for (let rows = 1; rows < enough; rows++) {
    const { shown, hidden, moreLane } = planRow(entries, start, rows, 7, omitted);
    // The last of them shows everything that any lower one does.
    low = shown;
    for (const { entry } of shown) if (!lowFrom.has(entry)) lowFrom.set(entry, rows);
    hidden.forEach((count, column) => {
      if (count > 0) days[column]!.more.push({ count, top: ROWS_TOP + moreLane * ROW_PITCH, rows: [rows, rows] });
    });
  }
  const single = { height: ROW_HEIGHT, days: 1, before: false, after: false } as const;
  return days.map(({ timed, lanes, top, fits, placed: places, waiting, more }, column) => {
    const below = fits === undefined ? undefined : Math.max(fits, cardsFrom);
    for (let rows = enough; rows < lanes + waiting; rows++) {
      const count = Math.min(timed.length, rows - lanes - 1);
      more.push({ count: waiting - count, top: top + count * ROW_PITCH, rows: [rows, rows], below });
    }
    // What the calendar has not received is counted however high the week is.
    const lacking = waiting - timed.length;
    if (lacking > 0) more.push({ count: lacking, top: top + timed.length * ROW_PITCH, rows: [Math.max(enough, lanes + waiting), 1000] });
    return {
      items: [
        ...placed.filter((bar) => bar.from === column).map((bar) => ({ ...rowItem(bar), rows: enough })),
        ...low
          .filter((item) => item.from === column)
          .map((item) => ({ ...rowItem(item), rows: lowFrom.get(item.entry), below: cardsFrom, low: true })),
        ...timed.map((entry, at): WeekItem => {
          const form = entry.task ? "line" : "flat";
          // The last row that fits is for "+n more", unless this is the last entry.
          const rows = Math.max(enough, lanes + (at === timed.length - 1 && !lacking ? at + 1 : at + 2));
          return { ...single, entry, form, top: top + at * ROW_PITCH, lines: 0, place: false, rows, below };
        }),
      ],
      more,
      ...(below !== undefined && {
        cards: {
          items: timed.map((entry): WeekItem => ({ ...single, entry, form: entry.task ? "line" : "card", top: 0, lines: 2, place: true })),
          top,
          fits: below,
          placed: places,
          titles: timed.filter((entry) => !entry.task).map((entry) => Math.round(measure(entry.title) + besideTitle(entry))),
        },
      }),
    };
  });
};

/** What a week shows. `measure` gives the width of words in a card. */
export const planWeek = (
  entries: readonly Entry[],
  start: Day,
  form: WeekForm,
  measure: (text: string) => number,
  omitted: readonly number[],
): WeekPlan => {
  if (form.kind === "any") {
    return { key: form.key, days: form.cards ? anyCards(entries, start, measure, omitted) : anyPlan(entries, start, omitted) };
  }
  if (form.kind === "rows") return { key: form.key, days: rowsPlan(entries, start, form.rows, omitted) };
  const plan = planCards(entries, start, form, measure, omitted);
  if (plan.rows !== undefined) return { key: plan.key, days: rowsPlan(entries, start, plan.rows, omitted) };
  return { key: `${plan.key} ${form.columnWidth}`, days: cardDays(plan) };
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
    a.rows === b.rows &&
    a.below === b.below);
