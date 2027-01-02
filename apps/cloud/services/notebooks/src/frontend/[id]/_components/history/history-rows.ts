import type { HistoryPage, HistoryRow } from "../../../../service/note-history";

/** Every row once, newest first. What the note reads like now is known from the newest page alone. */
export const rowsOf = (pages: readonly Pick<HistoryPage, "rows">[], held: HistoryRow | null = null): HistoryRow[] => {
  const rows = new Map<string, HistoryRow>();
  for (const [index, page] of pages.entries())
    for (const row of page.rows) {
      if (rows.has(row.key) || (index > 0 && !row.versionId)) continue;
      rows.set(row.key, index > 0 && row.current ? { ...row, current: false } : row);
    }
  const list = [...rows.values()];
  if (!held || rows.has(held.key)) return list;
  const at = Date.parse(held.at);
  const place = list.findIndex((row) => !row.current && Date.parse(row.at) <= at);
  list.splice(place < 0 ? list.length : place, 0, { ...held, current: false });
  return list;
};

/** The held later pages that still join the newest ones, or null when there is a gap between them. */
export const keepRows = <Page extends Pick<HistoryPage, "rows">>(
  fresh: readonly Page[],
  held: readonly Page[],
  joined: boolean,
): readonly Page[] | null => {
  if (joined) return held;
  const last = fresh.at(-1)?.rows.at(-1)?.key;
  const from = held.findIndex((page) => page.rows.some((row) => row.key === last));
  return from < 0 ? null : held.slice(from);
};

/** What tells two drawings of a row apart: the newest version says under its title that it is the newest. */
export const drawnId = (row: Pick<HistoryRow, "key" | "current">): string => `${row.key}${row.current ? "*" : ""}`;

export type HistoryDay = { day: string; rows: HistoryRow[] };

/** The rows by day, as the reader's time zone has it. */
export const daysOf = (rows: readonly HistoryRow[], dayOf: (at: string) => string): HistoryDay[] => {
  const days: HistoryDay[] = [];
  for (const row of rows) {
    const day = dayOf(row.at);
    const known = days.find((one) => one.day === day);
    if (known) known.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
};

/** The row whose time is nearest to `at`. */
export const nearestRow = (rows: readonly HistoryRow[], at: string): HistoryRow | undefined => {
  const distance = (row: HistoryRow) => Math.abs(Date.parse(row.at) - Date.parse(at));
  return rows.reduce<HistoryRow | undefined>((best, row) => (best && distance(best) <= distance(row) ? best : row), undefined);
};
