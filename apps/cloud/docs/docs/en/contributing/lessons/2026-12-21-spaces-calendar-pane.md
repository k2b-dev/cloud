### Calendar filters overlapped the view selector in a narrow pane

- **What happened:** Opening task details beside the calendar could hide part of the filter control. The date and other actions could run into each other.
- **Root cause:** Toolbar controls followed the width of the window even when a sidebar or a task used much of that width.
- **Error class:** A responsive layout measures a different surface from the one that contains its controls.
- **Guard:** `calendar-colors-head.browser-suite.ts` resizes the pane inside a desktop window. It checks the date, keyboard focus, active filter, control bounds and filter dialog. It also checks weeks with no events across the year boundary.
