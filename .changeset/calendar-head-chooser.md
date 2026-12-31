---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The calendar over all Spaces starts at the top of the page. The button "Calendars" and the row with the next event are gone. A filter icon in the head of the calendar, left of "Today", opens the same choice of calendars. It says how many are chosen, and carries the mark of a filter while the choice differs from the default. When you remove the last calendar, the head and the open menu stay, so you can choose another one at once. The menu also says which calendar is not complete.

`TimeCalendar` in `@k2b/ui/v2` has two new options: `headControls` is a place in its head for a control of the page, and `instead` stands in place of the days while there is nothing to show. `Menu` has two as well: `marked` for a choice that differs from the usual one, and `onOpenChange`.
