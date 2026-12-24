import { type DateContext, dates } from "@k2b/stdlib";
import type { DatePreset, DateRangeValue } from "@k2b/ui";
import { addCalendarDays, localNow } from "@/presentation/item-templates";
import { spaceMessages } from "../../../messages";
import { itemFormMessages } from "./messages";

const pickerContext = (dateConfig?: DateContext): DateContext => ({ weekStartsOn: 1, ...dateConfig });

const dateKey = (date: Date | string, dateConfig?: DateContext) => dates.formatDateKey(date, pickerContext(dateConfig));

export const datePart = (value: string, dateConfig?: DateContext): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : dateKey(value, dateConfig);

export const instantFromLocalDateTime = (date: string, time: string, dateConfig?: DateContext): string => {
  const value = `${date}T${time}`;
  if (dateConfig?.timeZone) {
    return dates.zonedDateTimeToInstant(value, dateConfig.timeZone, { disambiguation: "compatible" });
  }
  return new Date(value).toISOString();
};

export const allDayStart = (date: string, dateConfig?: DateContext): string => instantFromLocalDateTime(date, "00:00", dateConfig);

export const allDayEnd = (date: string, dateConfig?: DateContext): string => {
  const nextDay = dates.addDays(dates.parseCalendarDate(date, pickerContext(dateConfig)), 1, pickerContext(dateConfig));
  return allDayStart(dateKey(nextDay, dateConfig), dateConfig);
};

const dateOnlyEndKey = (end: string, dateConfig?: DateContext): string => {
  const context = pickerContext(dateConfig);
  const endDate = new Date(end);
  const endKey = dateKey(endDate, context);
  const dayStart = dates.startOfDay(endDate, context);
  if (endDate.getTime() !== dayStart.getTime()) return endKey;
  return dateKey(dates.addDays(dates.parseCalendarDate(endKey, context), -1, context), context);
};

export const dateOnlyRange = (start: string, end: string, dateConfig?: DateContext): DateRangeValue => ({
  start: start ? dateKey(start, dateConfig) : null,
  end: end ? dateOnlyEndKey(end, dateConfig) : null,
});

export type DayPreset = { value: string; label: string };

/**
 * The next days people mean most, as quick values under a date in the person's zone. A name that falls on a day an
 * earlier name already has is left out: on a Thursday, tomorrow is the Friday.
 */
export const dayPresets = (
  locale: string,
  timeZone: string,
): Partial<Record<"today" | "tomorrow" | "friday" | "nextMonday", DayPreset>> => {
  const { t } = itemFormMessages.resolve([locale]);
  const today = localNow(new Date(), timeZone).date;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const tomorrow = { value: addCalendarDays(today, 1), label: t.tomorrow };
  const friday = { value: addCalendarDays(today, (5 - weekday + 7) % 7), label: t.friday };
  const nextMonday = { value: addCalendarDays(today, (1 - weekday + 7) % 7 || 7), label: t.nextMonday };
  return {
    today: { value: today, label: t.today },
    tomorrow,
    friday: friday.value === today || friday.value === tomorrow.value ? undefined : friday,
    nextMonday: nextMonday.value === tomorrow.value ? undefined : nextMonday,
  };
};

/** The time a deadline starts with when someone adds one; a deadline without a time lasts the whole day. */
export const DEADLINE_DEFAULT_TIME = "17:00";

/** Deadline presets name whole days, so a preset never adds a time. */
export const deadlinePresets = (dateConfig?: DateContext): DatePreset<string | null>[] => {
  const { t } = spaceMessages.resolve(dateConfig?.locale ? [dateConfig.locale] : []);
  const context = pickerContext(dateConfig);
  const todayDate = dates.today(context);
  const tomorrowDate = dates.addDays(todayDate, 1, context);
  const weekStart = dates.startOfWeek(todayDate, context);
  const friday = dates.addDays(weekStart, 4, context);
  return [
    { label: t.today, value: dateKey(todayDate, context) },
    { label: t.tomorrow, value: dateKey(tomorrowDate, context) },
    { label: t.endOfWeek, value: dateKey(friday, context) },
  ];
};
