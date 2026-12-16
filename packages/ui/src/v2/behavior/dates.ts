/**
 * Calendar dates from core, for v2 parts that lay out days themselves (`Calendar` and `DatePicker view="weeks"`):
 * the same week start (a tag's `-u-fw-`, the locale's week info, its region), day arithmetic and names that core's
 * calendar uses, so a grid of our own and core's grids never disagree. Dates are ISO date keys ("2026-11-25").
 */
export {
  addDays,
  addMonths,
  firstDayOfWeek,
  formatDate,
  formatDateRange,
  isISODate,
  monthGrid,
  startOfWeek,
  todayDate,
  weekday,
  weekdayNames,
} from "@ui-sdk/core/date";
