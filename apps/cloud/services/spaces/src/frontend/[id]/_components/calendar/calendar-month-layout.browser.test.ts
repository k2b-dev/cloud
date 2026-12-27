import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { defineCalendarPart } from "./calendar.browser-harness";

await defineCalendarPart({
  file: import.meta.path,
  suite: () => import("./calendar-month-layout.browser-suite"),
  child: "SPACES_CALENDAR_MONTH_BROWSER_CHILD",
  title: `the month view lays out long events, crowded days and its filter row in ${browserName}`,
  budget: 240000,
});
