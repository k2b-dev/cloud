### A calendar described more time than it had loaded

- **What happened:** The agenda called a short overnight continuation a whole day. The header could describe today using another range. Planning in the tray required a pointer.
- **Root cause:** The views relied on the original start and page clock, and dragging owned the only path to a plan.
- **Error class:** Time and interaction assumptions leaked into the displayed result.
- **Guard:** The agenda checks local day boundaries across a clock change. The calendar render test covers incomplete ranges and a tray browser test schedules by keyboard without changing the deadline.
