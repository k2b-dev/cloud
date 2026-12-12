### The Spaces calendar offered a drop the server was sure to refuse

- **What happened:** In a Space's day view, every task in the row below the day could be dragged into free time. A task with an estimated duration or a work claim could not be planned. The server refused the drop, and the toast showed its English sentence without saying what to do (#1701).
- **Root cause:** Planning gives the task a time slot. The server refuses that while the task is claimed or carries an estimate (`service/items.ts`, `update`). The tray offered the drag without checking either.
- **Error class:** An interface that offers an action the server is sure to refuse, so the person learns the rule only from a failure.
- **Guard:** `taskTrayPlanBlock` in `calendar/tray.ts` states the server's two refusals. The tray offers no drag for such a task and says why on its row. A drop the server still refuses reads the task again, and the toast says what to do first. Four tests cover it:
  - `tray.test.ts` checks the rule;
  - `claim-assignment.integration.test.ts` checks both refusals and the plain plan in the service;
  - `calendar-days.browser-suite.ts` drags a blocked task, which plans nothing;
  - the same suite drops a task claimed in the meantime, which gets the toast.

  Both browser tests fail with main's tray and calendar.
