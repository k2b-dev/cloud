---
"@k2b/ui": minor
---

People can now create events in `TimeCalendar` of `@k2b/ui/v2`. A double click, the "+" of a day, a finger that holds still, the menu or the keyboard opens a small window that asks for the title. The new event stands there at once, also while the application saves it. Nothing typed into the window gets lost until someone presses Escape. A right-click shows the actions of the application on an event, and creating and opening on a free day or hour. An application turns each of these on with its callback: `onCreate`, `eventMenu` and `freeMenu`. Moving an event, changing its length and drawing a new one with the pointer do not work yet.
