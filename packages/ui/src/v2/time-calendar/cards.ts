import type { Day } from "./days";
import type { Entry } from "./entries";
import { type Placed, placeInLanes } from "./lanes";

/** Height of an entry's row and from one row to the next, and where the first begins under a day's number. */
export const ROW_HEIGHT = 20;
export const ROW_PITCH = 22;
export const ROWS_TOP = 28;

/** Lanes that fit under the number of a day in a week of this height. */
export const rowsIn = (weekHeight: number): number => Math.max(1, Math.floor((weekHeight - 30) / ROW_PITCH));

/** One entry with a time on a day of cards. `lines` 0 is the flat row: a time and a title. */
export type CardItem = {
  readonly entry: Entry;
  readonly top: number;
  readonly height: number;
  readonly lines: 0 | 1 | 2;
  readonly place: boolean;
};

export type CardDay = { readonly items: readonly CardItem[]; readonly hidden: number; readonly moreTop: number };

export type CardPlan = {
  /** The same text means the same picture for the same entries, so the week need not be drawn again. */
  readonly key: string;
  /** Too full for cards: draw the week with `planRow` and this many rows. */
  readonly rows?: number;
  readonly bars: readonly Placed[];
  readonly days: readonly CardDay[];
};

/** Lines a title needs in a width, at most two. The words are measured by the caller, so this counts without a document. */
export const titleLines = (title: string, width: number, measure: (text: string) => number): 1 | 2 => {
  let used = 0;
  for (const word of title.split(" ")) {
    const wide = measure((used ? " " : "") + word);
    if (used && used + wide > width) return 2;
    used += wide;
  }
  return used > width ? 2 : 1;
};

/** Px that the lock or an icon takes beside the title of a card. */
export const besideTitle = ({ event }: Entry): number => (event.busy || event.icon ? 18 : 0);

type Form = { height: number; lines: 0 | 1 | 2; place: boolean };

/**
 * A week of cards. Each day chooses the roomiest form in which all its entries fit: the title on up to two lines with
 * time and place, on one line, without the place, then flat rows, and only then "+n more". A task takes no time, so it is
 * always a flat row.
 */
export const planCards = (
  entries: readonly Entry[],
  start: Day,
  size: { weekHeight: number; columnWidth: number },
  measure: (text: string) => number,
  omitted?: readonly number[],
): CardPlan => {
  const room = size.weekHeight - ROWS_TOP - 4;
  const rows = Math.max(1, Math.floor((room + 2) / ROW_PITCH));
  const { placed: bars, lanes } = placeInLanes(
    entries.filter((entry) => entry.bar),
    start,
  );
  const days = Array.from({ length: 7 }, (_, column) => ({
    lanes: bars.reduce((most, bar) => (bar.from <= column && bar.to >= column ? Math.max(most, bar.lane + 1) : most), 0),
    timed: entries.filter((entry) => !entry.bar && entry.first === start + column),
    omitted: omitted?.[column] ?? 0,
  }));
  if (lanes > rows || days.some((day) => day.lanes + (day.timed.length + day.omitted > 0 ? 1 : 0) > rows)) {
    return { key: `rows ${rows}`, rows, bars: [], days: [] };
  }
  const width = size.columnWidth - 22;
  const flat: Form = { height: ROW_HEIGHT, lines: 0, place: false };
  const forms: ((entry: Entry) => Form)[] = [
    (entry) => {
      const [lines, place] = [titleLines(entry.title, width - besideTitle(entry), measure), !!entry.event.lines?.[0]];
      return { height: 7 + 16 * (lines + 1 + (place ? 1 : 0)), lines, place };
    },
    (entry) => ({ height: 7 + 16 * (entry.event.lines?.[0] ? 3 : 2), lines: 1, place: !!entry.event.lines?.[0] }),
    () => ({ height: 39, lines: 1, place: false }),
  ];
  const planned = days.map((day): CardDay & { form: number } => {
    const top = ROWS_TOP + day.lanes * ROW_PITCH;
    const free = room - day.lanes * ROW_PITCH;
    // entries that are still missing would push the cards away when they arrive, so such a day is flat from the start
    const fits = (shape: (entry: Entry) => Form) =>
      day.timed.reduce((sum, entry) => sum + (entry.task ? flat : shape(entry)).height + 3, -3) <= free;
    // The least form first: on a full day no title has to be measured then.
    const form = day.omitted || !fits(forms.at(-1)!) ? -1 : forms.findIndex(fits);
    const all = form >= 0 || (day.timed.length * ROW_PITCH - 2 <= free && !day.omitted);
    const count = all ? day.timed.length : Math.min(day.timed.length, Math.floor((free + 2) / ROW_PITCH) - 1);
    let y = top;
    const items = day.timed.slice(0, count).map((entry): CardItem => {
      const shape = form < 0 || entry.task ? flat : forms[form]!(entry);
      const item = { entry, top: y, ...shape };
      y += shape.height + (form < 0 ? 2 : 3);
      return item;
    });
    return { items, hidden: day.timed.length - count + day.omitted, moreTop: y, form };
  });
  return { key: `cards ${planned.map((day) => `${day.form}:${day.items.length}`).join()}`, bars, days: planned };
};
