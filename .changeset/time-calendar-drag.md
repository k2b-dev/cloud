---
"@k2b/ui": minor
---

People can now change events in `TimeCalendar` of `@k2b/ui/v2`. They drag an event to another day or time, pull its ends, and drop a copy with Alt. A drag, a double click, the "+" of a day, the keyboard or a held finger creates one, and a small window asks for its title. An event stands at its new place at once, others can be moved while it is saved, and "Undo" or Ctrl+Z takes a change back. A right-click shows the actions of the application on an event, and creating and opening on a free day or hour. Nothing typed into the window gets lost until someone presses Escape. An application turns each of these on with its callback: `onMove`, `onResize`, `onCopy`, `onCreate`, `eventMenu` and `freeMenu`.
