/** One entry of a month week row, with its first and last day as `YYYY-MM-DD` keys. */
export type MonthEntry<T> = {
  item: T;
  /** The entry's first day, which may lie before the row. */
  firstKey: string;
  /** The entry's last day, which may lie after the row. */
  lastKey: string;
  /** All-day and multi-day entries are bars that keep a lane; the others stack in their day below the bars. */
  bar: boolean;
};

/** The part of a bar inside one week row, from `startColumn` to `endColumn`, both inclusive. */
export type MonthBar<T> = {
  item: T;
  startColumn: number;
  endColumn: number;
  lane: number;
  /** The entry began before this row: the bar's start is torn. */
  continuesBefore: boolean;
  /** The entry goes on after this row: the bar's end is torn. */
  continuesAfter: boolean;
};

export type MonthWeekLayout<T> = {
  bars: MonthBar<T>[];
  /** Per column, the entries that are not bars, in the order the row lists them. */
  singles: T[][];
};

/**
 * Lays one week row out. Each bar is one piece over the days it covers in the row and keeps one lane on all of them,
 * so a long entry never moves between its days: bars that start earlier come first, a longer bar before a shorter one
 * with the same start, and otherwise the row's own order decides. Every lane is the lowest one free on all its days.
 */
export const layoutMonthWeek = <T>(dayKeys: readonly string[], entries: readonly MonthEntry<T>[]): MonthWeekLayout<T> => {
  const singles: T[][] = dayKeys.map(() => []);
  const first = dayKeys[0];
  const last = dayKeys[dayKeys.length - 1];
  if (!first || !last) return { bars: [], singles };
  // Day keys sort as text, so the first day at or after a key is its column.
  const column = (key: string) => {
    const index = dayKeys.findIndex((dayKey) => dayKey >= key);
    return index < 0 ? dayKeys.length - 1 : index;
  };
  const pieces: Omit<MonthBar<T>, "lane">[] = [];
  for (const entry of entries) {
    if (entry.lastKey < first || entry.firstKey > last || entry.firstKey > entry.lastKey) continue;
    if (!entry.bar) {
      const index = dayKeys.indexOf(entry.firstKey);
      if (index >= 0) singles[index]!.push(entry.item);
      continue;
    }
    pieces.push({
      item: entry.item,
      startColumn: column(entry.firstKey),
      endColumn: entry.lastKey >= last ? dayKeys.length - 1 : column(entry.lastKey),
      continuesBefore: entry.firstKey < first,
      continuesAfter: entry.lastKey > last,
    });
  }
  const ordered = pieces
    .map((piece, order) => ({ piece, order }))
    .sort(
      (left, right) =>
        left.piece.startColumn - right.piece.startColumn ||
        right.piece.endColumn - right.piece.startColumn - (left.piece.endColumn - left.piece.startColumn) ||
        left.order - right.order,
    );
  const lanes: MonthBar<T>[][] = [];
  const bars = ordered.map(({ piece }) => {
    const overlaps = (other: MonthBar<T>) => other.startColumn <= piece.endColumn && other.endColumn >= piece.startColumn;
    let lane = lanes.findIndex((taken) => !taken.some(overlaps));
    if (lane < 0) lane = lanes.push([]) - 1;
    const bar = { ...piece, lane };
    lanes[lane]!.push(bar);
    return bar;
  });
  return { bars, singles };
};

/** What one day cell of a week row draws: its entries from row `top` on, and how many it counts as "+N" below them. */
export type MonthCellFit<T> = {
  /** The first row below the bars drawn over this day. */
  top: number;
  shown: T[];
  hidden: number;
};

export type MonthWeekFit<T> = {
  /** The bars drawn whole; a bar that does not fit on one of its days is counted on each of them instead. */
  bars: MonthBar<T>[];
  cells: MonthCellFit<T>[];
};

/**
 * Fits a week row into cells that have room for `capacity` rows each. A cell whose entries all fit draws them all;
 * otherwise it gives its last row to "+N", which counts every entry of the day that is not drawn, hidden bars and
 * host-omitted entries included. `omitted` holds one count per column; only positive integers count.
 * A bar is drawn only when it fits on every day it covers, so it is never cut off by a count.
 */
export const fitMonthWeek = <T>(layout: MonthWeekLayout<T>, capacity: number, omitted: readonly number[] = []): MonthWeekFit<T> => {
  const room = Math.max(0, Math.floor(capacity));
  const limits = layout.singles.map(() => room);
  let bars = layout.bars;
  let cells: MonthCellFit<T>[] = [];
  // Limits only ever drop from the capacity by one, so this settles after at most one pass per day.
  for (let pass = 0; pass <= limits.length; pass++) {
    bars = layout.bars.filter((bar) => {
      for (let day = bar.startColumn; day <= bar.endColumn; day++) if (bar.lane >= (limits[day] ?? 0)) return false;
      return true;
    });
    let changed = false;
    cells = layout.singles.map((singles, day) => {
      const covers = (bar: MonthBar<T>) => bar.startColumn <= day && day <= bar.endColumn;
      const top = bars.reduce((rows, bar) => (covers(bar) ? Math.max(rows, bar.lane + 1) : rows), 0);
      const shown = singles.slice(0, Math.max(0, (limits[day] ?? 0) - top));
      const hiddenBars = layout.bars.filter((bar) => covers(bar) && !bars.includes(bar)).length;
      const count = omitted[day] ?? 0;
      const hidden = singles.length - shown.length + hiddenBars + (Number.isInteger(count) && count > 0 ? count : 0);
      if (hidden > 0 && limits[day] === room && room > 0) {
        limits[day] = room - 1;
        changed = true;
      }
      return { top, shown, hidden };
    });
    if (!changed) break;
  }
  return { bars, cells };
};

/** Lane height and gap of the month entries, in rem; the stylesheet reads both from the grid's custom properties. */
export const MONTH_LANE_REM = 1.25;
export const MONTH_LANE_GAP_REM = 0.125;
/**
 * Maximum lanes the first month picture can draw (including an overflow lane); shorter cells draw fewer.
 * The most rows a cell is planned for. The stylesheet holds one container query per count up to this one, at the
 * height `monthLanesHeight` gives; a taller cell draws as this many rows.
 */
export const MONTH_MAX_LANES = 16;

/** The height, in rem, that `rows` lanes need with their gaps: the least room a cell has when it shows that many. */
export const monthLanesHeight = (rows: number): number => rows * MONTH_LANE_REM + Math.max(0, rows - 1) * MONTH_LANE_GAP_REM;

/** Custom properties of one drawn piece: per row count where it differs from all rows, hidden or on another row. */
export type MonthStyle = Record<string, string>;

export type MonthWeekPlan<T> = {
  /** Every bar of the row in its lane (`--k2b-month-row`), hidden for the row counts where it does not fit. */
  bars: (MonthBar<T> & { style: MonthStyle })[];
  cells: {
    singles: { item: T; style: MonthStyle }[];
    /** "+N" for the row counts that need it: its row, and one count per group of row counts with the same N. */
    more: { style: MonthStyle; counts: { count: number; style: MonthStyle }[] } | null;
  }[];
};

/**
 * Plans a week row for every row count a cell can have, so the server's picture is final: the stylesheet picks the
 * row count from the cell's own height with container queries, and nothing is measured. Each piece is drawn once; for
 * a row count with fewer rows than all entries need, `fitMonthWeek` decides, and the piece carries
 * `--k2b-month-d{n}` (its display) and `--k2b-month-r{n}` (its row) where that differs from drawing every entry.
 * "+N" is hidden unless such a count needs it, and its text for row count n carries `--k2b-month-n{n}`.
 */
export const planMonthWeek = <T>(layout: MonthWeekLayout<T>, omitted: readonly number[] = []): MonthWeekPlan<T> => {
  const top = layout.singles.map((_, day) =>
    layout.bars.reduce((rows, bar) => (bar.startColumn <= day && day <= bar.endColumn ? Math.max(rows, bar.lane + 1) : rows), 0),
  );
  const needed = Math.max(0, ...layout.singles.map((singles, day) => top[day]! + singles.length));
  // Host-omitted entries need "+N" even in the tallest cells; otherwise every entry fits from `needed` rows on.
  const hasOmitted = layout.singles.some((_, day) => Number.isInteger(omitted[day]) && omitted[day]! > 0);
  const fits = Array.from({ length: hasOmitted ? MONTH_MAX_LANES + 1 : Math.min(needed, MONTH_MAX_LANES + 1) }, (_, rows) =>
    fitMonthWeek(layout, rows, omitted),
  );
  const bars = layout.bars.map((bar) => {
    const style: MonthStyle = { "--k2b-month-row": String(bar.lane) };
    fits.forEach((fit, rows) => {
      if (!fit.bars.includes(bar)) style[`--k2b-month-d${rows}`] = "none";
    });
    return { ...bar, style };
  });
  const cells = layout.singles.map((singles, day) => {
    const planned = singles.map((item, index) => {
      const row = top[day]! + index;
      const style: MonthStyle = { "--k2b-month-row": String(row) };
      fits.forEach((fit, rows) => {
        const cell = fit.cells[day]!;
        if (index >= cell.shown.length) style[`--k2b-month-d${rows}`] = "none";
        else if (cell.top + index !== row) style[`--k2b-month-r${rows}`] = String(cell.top + index);
      });
      return { item, style };
    });
    const style: MonthStyle = {};
    const counts = new Map<number, MonthStyle>();
    fits.forEach((fit, rows) => {
      const cell = fit.cells[day]!;
      if (cell.hidden === 0 || rows === 0) return;
      style[`--k2b-month-d${rows}`] = "flex";
      style[`--k2b-month-r${rows}`] = String(cell.top + cell.shown.length);
      const count = counts.get(cell.hidden) ?? {};
      count[`--k2b-month-n${rows}`] = "contents";
      counts.set(cell.hidden, count);
    });
    return {
      singles: planned,
      more: counts.size ? { style, counts: [...counts].map(([count, countStyle]) => ({ count, style: countStyle })) } : null,
    };
  });
  return { bars, cells };
};
