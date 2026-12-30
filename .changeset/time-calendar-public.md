---
"@k2b/ui": minor
---

`TimeCalendar` in `@k2b/ui/v2` is a new calendar for planning. People zoom from a day with its hours over weeks and months to a year without losing the day they look at, and roll on without an end. A list shows what comes next, and on a phone a small month stands above the events of the chosen day.

- An application turns on what people may change with a callback for each: create, move, stretch, copy and check off. A change shows at once, and goes back with a reason when the server refuses it. Moving and stretching offer Undo.
- When a dialog, a menu or a panel of the page closes and nothing else has the focus, it goes back to the event where it stands now. After a right click on a free day or hour it goes back there.
- Swiping between weeks and rolling through the months run smoother in a page with a lot around the calendar.
- Days that are still loading or did not load say so instead of looking free.
- `onCommandsChange` hands the page the commands of the calendar with their keys, such as Today, Go to and New event.
