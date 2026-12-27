import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { defineCalendarPart } from "./calendar.browser-harness";

await defineCalendarPart({
  file: import.meta.path,
  suite: () => import("./calendar-colors-choice.browser-suite"),
  child: "SPACES_CALENDAR_BROWSER_CHILD",
  title: `the calendar colors behave in ${browserName}`,
  budget: 180000,
});
