import { EDGE, PHONE_EDGE } from "./measures";

/** Room around the months of a year, and between them. The style sheet has the same numbers. */
const ACROSS = 32;
const DOWN = 12;
const LOOSE_DOWN = 22;
const ABOVE = 4;
const BELOW = 16;
/** The name of a month and its weekdays. */
const MONTH_HEAD = 44;
const LOOSE_ROW = 28;
const LOOSE_MONTH = MONTH_HEAD + 6 * LOOSE_ROW;
/** The least room for a day, and the largest mark around its number. */
const LEAST = { width: 23, height: 19 };
const MOST_ROW = 56;
const MOST_MARK = 32;

/** How a year fills its place. All lengths are px. */
export type YearSize = {
  /** Months beside each other. */
  readonly columns: number;
  /** The height of a week. */
  readonly rowHeight: number;
  /** The mark around a number: always even, so that the number stands in its middle. */
  readonly mark: number;
  /** The height of a whole year. */
  readonly page: number;
  /** Twelve months do not fit at once: the years roll freely instead of turning like pages. */
  readonly loose: boolean;
};

/** The arrangement with the largest days that fits the height exactly, or one that rolls. */
export const yearSize = (width: number, height: number, phone: boolean): YearSize => {
  const inside = width - 2 * (phone ? PHONE_EDGE : EDGE);
  const dayWidth = (columns: number) => (inside - (columns - 1) * ACROSS) / columns / 7;
  let best: { columns: number; width: number; height: number } | undefined;
  for (const columns of phone ? [] : [2, 3, 4, 6]) {
    const rows = 12 / columns;
    const month = Math.floor((height - ABOVE - BELOW - (rows - 1) * DOWN) / rows);
    const day = { columns, width: dayWidth(columns), height: Math.floor((month - MONTH_HEAD) / 6) };
    if (day.width < LEAST.width || day.height < LEAST.height) continue;
    if (!best || Math.min(day.width, day.height) > Math.min(best.width, best.height)) best = day;
  }
  const mark = (day: { width: number; height: number }) => 2 * Math.floor(Math.min(day.width, day.height, MOST_MARK) / 2);
  if (best) return { columns: best.columns, rowHeight: Math.min(best.height, MOST_ROW), mark: mark(best), page: height, loose: false };
  const columns = width >= 1040 ? 4 : width >= 620 ? 3 : width >= 330 ? 2 : 1;
  return {
    columns,
    rowHeight: LOOSE_ROW,
    mark: mark({ width: dayWidth(columns), height: LOOSE_ROW }),
    page: ABOVE + (12 / columns) * (LOOSE_MONTH + LOOSE_DOWN),
    loose: true,
  };
};

/** Where a month stands in a year that rolls freely, from the upper edge of the year. */
export const looseMonth = ({ columns }: YearSize, month: number): { top: number; bottom: number } => {
  const top = ABOVE + Math.floor(month / columns) * (LOOSE_MONTH + LOOSE_DOWN);
  return { top, bottom: top + LOOSE_MONTH };
};
