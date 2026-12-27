import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { defineCalendarPart } from "./calendar.browser-harness";

await defineCalendarPart({
  file: import.meta.path,
  suite: () => import("./calendar-month-selection.browser-suite"),
  child: "SPACES_CALENDAR_MONTH_BROWSER_CHILD",
  title: `the month view selects days and creates over a range in ${browserName}`,
  budget: 240000,
});
