import { type DateContext, dates } from "@k2b/stdlib";
import type { ItemGroupBy, SpaceColumn, SpaceItem, SpaceTag } from "@/contracts";
import { deadlineDayKey, formatDeadline } from "@/presentation/deadline";
import { spaceMessages } from "../../messages";

export type ItemListGroup = {
  key: string;
  label: string;
  icon?: string;
  color?: string;
  meta?: string;
};

/** Events use their start, tasks use their deadline. */
export const getEffectiveSchedule = (item: SpaceItem): string | null => (item.startsAt && item.endsAt ? item.startsAt : item.deadline);

/**
 * The day (YYYY-MM-DD) an item stands under in the schedule: a task's due day, an event's first day. An event that began
 * earlier and still runs on `today` stands under today. An end at midnight belongs to the day before. The service groups
 * its pages by the same day (`itemListSql`).
 */
export const scheduleDay = (item: SpaceItem, today: string, dateConfig?: DateContext): string | null => {
  const schedule = getEffectiveSchedule(item);
  if (!schedule) return null;
  const day = deadlineDayKey(schedule, dateConfig);
  if (day >= today || !item.startsAt || !item.endsAt) return day;
  return dates.formatDateKey(new Date(Date.parse(item.endsAt) - 1), dateConfig) >= today ? today : day;
};

/** The next seven days have a group each (mockup v6, frame "list"); every day after them stands in one "Later". */
const DAYS_OWN_GROUP = 7;

/** The first day of "Later", as a day key (YYYY-MM-DD) in the reader's zone. */
const laterFromKey = (dateConfig?: DateContext, today = dates.today(dateConfig)) =>
  dates.formatDateKey(dates.addDays(today, DAYS_OWN_GROUP, dateConfig), dateConfig);

/**
 * How many items a group holds, by the server's counts per group key (a page shows only some): "Later" adds up the
 * days it holds.
 */
export const groupCount = (key: string, groupCounts: Record<string, number> | undefined, dateConfig?: DateContext) => {
  if (!groupCounts) return undefined;
  if (key !== "later") return groupCounts[key];
  const from = `date:${laterFromKey(dateConfig)}`;
  return Object.entries(groupCounts).reduce((sum, [day, count]) => (day.startsWith("date:") && day >= from ? sum + count : sum), 0);
};

const groupBySchedule = (items: SpaceItem[], dateConfig?: DateContext) => {
  const groups: ItemListGroup[] = [];
  const itemsByGroup: Record<string, SpaceItem[]> = {};
  if (!items.length) return { groups, itemsByGroup };

  const { t } = spaceMessages.resolve(dateConfig?.locale ? [dateConfig.locale] : []);
  const today = dates.today(dateConfig);
  const todayKey = dates.formatDateKey(today, dateConfig);
  const tomorrowKey = dates.formatDateKey(dates.addDays(today, 1, dateConfig), dateConfig);
  const laterKey = laterFromKey(dateConfig, today);

  // The list shares its day boundaries. Only format a heading for the first item of each group.
  const heading = (key: string, day: string): ItemListGroup => {
    if (key === "none") return { key, label: t.noDate, icon: "ti-calendar-off", color: "#9ca3af" };
    if (key === "past-events") return { key, label: t.pastEvents, icon: "ti-history", color: "#6b7280" };
    if (key === "overdue") return { key, label: t.overdue, icon: "ti-alert-triangle", color: "#ef4444" };
    if (key === "later") return { key, label: t.later, icon: "ti-calendar" };
    if (day === todayKey) return { key, label: t.today, icon: "ti-sun", meta: formatDeadline(day, dateConfig, { now: today }) };
    if (day === tomorrowKey) return { key, label: t.tomorrow, icon: "ti-sunrise", meta: formatDeadline(day, dateConfig, { now: today }) };
    return {
      key,
      label: dates.formatWeekdayLong(new Date(day + "T12:00:00Z"), { ...dateConfig, timeZone: "UTC" }),
      icon: "ti-calendar",
      meta: formatDeadline(day, dateConfig, { weekday: false, now: today }),
    };
  };

  for (const item of items) {
    const day = scheduleDay(item, todayKey, dateConfig) ?? "";
    let key = "none";
    if (day && day < todayKey && !item.completedAt) key = item.startsAt && item.endsAt ? "past-events" : "overdue";
    else if (day) key = day >= laterKey ? "later" : `date:${day}`;
    const group = itemsByGroup[key];
    if (group) group.push(item);
    else {
      groups.push(heading(key, day));
      itemsByGroup[key] = [item];
    }
  }

  const groupOrder = (key: string) => (key === "overdue" ? 0 : key === "past-events" ? 1 : key === "later" ? 3 : key === "none" ? 4 : 2);
  groups.sort((a, b) => groupOrder(a.key) - groupOrder(b.key) || a.key.localeCompare(b.key));
  return { groups, itemsByGroup };
};

export function groupItems(
  items: SpaceItem[],
  groupBy: ItemGroupBy,
  columns: SpaceColumn[],
  tags: SpaceTag[],
  dateConfig?: DateContext,
): { groups: ItemListGroup[]; itemsByGroup: Record<string, SpaceItem[]> } {
  const { t } = spaceMessages.resolve(dateConfig?.locale ? [dateConfig.locale] : []);
  const priorityGroups: ItemListGroup[] = [
    { key: "urgent", label: t.urgent, icon: "ti-alert-circle", color: "#ef4444" },
    { key: "high", label: t.high, icon: "ti-arrow-up", color: "#f97316" },
    { key: "medium", label: t.medium, icon: "ti-minus", color: "#eab308" },
    { key: "low", label: t.low, icon: "ti-arrow-down", color: "#3b82f6" },
    { key: "none", label: t.noPriority, icon: "ti-circle", color: "#6b7280" },
  ];
  const itemsByGroup: Record<string, SpaceItem[]> = {};

  switch (groupBy) {
    case "none":
      return { groups: [{ key: "all", label: "" }], itemsByGroup: { all: items } };
    case "column": {
      const groups = columns.map((column) => ({
        key: column.id,
        label: column.name,
        color: column.color || "#6b7280",
      }));
      for (const column of columns) itemsByGroup[column.id] = [];
      for (const item of items) itemsByGroup[item.columnId]?.push(item);
      return { groups, itemsByGroup };
    }
    case "priority":
      for (const group of priorityGroups) itemsByGroup[group.key] = [];
      for (const item of items) itemsByGroup[item.priority ?? "none"]?.push(item);
      return { groups: priorityGroups, itemsByGroup };
    case "tag": {
      const groups: ItemListGroup[] = [
        ...tags.map((tag) => ({ key: tag.id, label: tag.name, color: tag.color })),
        { key: "none", label: t.noTag, icon: "ti-tag-off", color: "#6b7280" },
      ];
      for (const tag of tags) itemsByGroup[tag.id] = [];
      itemsByGroup.none = [];
      for (const item of items) {
        if (!item.tags || item.tags.length === 0) itemsByGroup.none?.push(item);
        else for (const tag of item.tags) itemsByGroup[tag.id]?.push(item);
      }
      return { groups, itemsByGroup };
    }
    case "deadline":
      return groupBySchedule(items, dateConfig);
    default:
      return { groups: [], itemsByGroup: {} };
  }
}
