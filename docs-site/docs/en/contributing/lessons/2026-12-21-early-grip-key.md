### A separator ignored the first arrow key while loading

- **What happened:** Pressing an arrow key on a server-rendered separator before the browser loaded the control left the column at its original width.
- **Root cause:** The initial handler prevented the browser's default action and passed the same event to the control after loading. The control correctly ignored events that another handler had claimed.
- **Error class:** A deferred interaction mistakes its own cancellation for another handler's decision.
- **Guard:** `attach.browser.test.ts` holds the module back. It checks that composition, shortcuts, and previously handled keys stay with their owners and that a valid arrow key moves the focused separator exactly once.
