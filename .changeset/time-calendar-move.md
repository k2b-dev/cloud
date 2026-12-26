---
"@k2b/ui": minor
---

People can now move events in `TimeCalendar` of `@k2b/ui/v2`. They drag an event to another day or time, pull its ends to change its length, and drop a copy with Alt. On free days and hours they draw a new event with the pointer. At the edge the calendar rolls on, and Escape puts everything back. An event stands at its new place at once, others can be moved while it is saved, and "Undo" or Ctrl+Z takes a change back. Alt and the arrow keys do the same from the keyboard. An application turns each of these on with its callback: `onMove`, `onResize`, `onCopy` and `onCreate`. `controller.dragIn` lets people drag things from a list beside the calendar into it.
