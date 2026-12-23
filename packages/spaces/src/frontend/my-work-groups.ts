import { type DateContext, dates } from "@k2b/stdlib";
import { deadlineDayKey, isDateOnlyDeadline } from "@/presentation/deadline";
import type { WorkRow } from "./overview-rows";

export type GroupKey = "overdue" | "today" | "week" | "later";

/** One row of My work: the item, its day in the reader's time zone, and where it stands against now. */
export type WorkEntry = {
  item: WorkRow;
  event: boolean;
  /** The calendar day (YYYY-MM-DD), null without a date. */
  day: string | null;
  /** The moment it starts or is due (ms), null for a whole day or no date. */
  at: number | null;
  /** Today only: it ended (or was due) before now, so the row goes quiet. */
  past: boolean;
  /** Overdue only: how many days late. */
  late: number;
};
export type WorkGroup = { key: GroupKey; entries: WorkEntry[]; day?: string };

const DAY = 86_400_000;
const dayNumber = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / DAY;

/**
 * My work as the mockup orders it: Overdue first, then today as a timeline (whole-day entries on top, then by time),
 * the rest of this week, and later (no date last). The server and the browser group the same rows for the same `now`,
 * so both render the same list.
 */
export const groupWork = (items: readonly WorkRow[], now: string, context: DateContext): WorkGroup[] => {
  const ctx: DateContext = { weekStartsOn: 1, ...context };
  const today = dates.formatDateKey(now, ctx);
  const todayN = dayNumber(today);
  const nowMs = Date.parse(now);
  const start = ctx.firstDayOfWeek ?? ctx.weekStartsOn ?? 1;
  const weekEnd = todayN + ((start + 6 - new Date(todayN * DAY).getUTCDay() + 7) % 7);
  const groups: Record<GroupKey, WorkEntry[]> = { overdue: [], today: [], week: [], later: [] };
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.space}/${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const event = item.starts !== undefined;
    let day = item.starts ? dates.formatDateKey(item.starts, ctx) : item.due ? deadlineDayKey(item.due, ctx) : null;
    if (day && day < today && item.ends && dates.formatDateKey(new Date(Date.parse(item.ends) - 1), ctx) >= today) day = today;
    const at = item.allDay
      ? null
      : item.starts
        ? Date.parse(item.starts)
        : item.due && !isDateOnlyDeadline(item.due)
          ? Date.parse(item.due)
          : null;
    const n = day === null ? null : dayNumber(day);
    const end = item.ends ? Date.parse(item.ends) : at;
    const entry: WorkEntry = { item, event, day, at, past: false, late: 0 };
    if (n === null) groups.later.push(entry);
    else if (n < todayN) groups.overdue.push({ ...entry, late: todayN - n });
    else if (n === todayN) groups.today.push({ ...entry, past: end !== null && end <= nowMs });
    else if (n <= weekEnd) groups.week.push(entry);
    else groups.later.push(entry);
  }
  const byDay = (a: WorkEntry, b: WorkEntry) =>
    (a.day ?? "9999") < (b.day ?? "9999") ? -1 : (a.day ?? "9999") > (b.day ?? "9999") ? 1 : (a.at ?? 0) - (b.at ?? 0);
  groups.overdue.sort(byDay);
  groups.today.sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
  groups.week.sort(byDay);
  groups.later.sort(byDay);
  return (["overdue", "today", "week", "later"] as const)
    .filter((key) => groups[key].length > 0)
    .map((key) => ({ key, entries: groups[key], ...(key === "today" ? { day: today } : {}) }));
};

/** Where the now line stands in today's entries: before the first one that starts after now (the end when none does). */
export const nowIndex = (entries: readonly WorkEntry[], now: string): number => {
  const nowMs = Date.parse(now);
  const next = entries.findIndex((entry) => entry.at !== null && entry.at > nowMs);
  return next === -1 ? entries.length : next;
};
