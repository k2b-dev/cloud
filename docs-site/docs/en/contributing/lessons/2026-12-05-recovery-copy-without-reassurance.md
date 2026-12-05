### Reassurance obscures the recovery action

- **What happened:** Pulse and Mail error messages repeated that input or the current view was preserved, making the recovery instruction harder to find.
- **Root cause:** Failure messages combined their diagnosis and next action with redundant reassurance about state already visible on the screen.
- **Error class:** Reassurance without a decision or action.
- **Guard:** Existing recovery tests verify retained input and working retries, including the composer and reply recovery flows. Collaboration and logo tests preserve the hints needed to choose safely; the SQL controller test keeps Assistant failure text separate from its retry action. Convention: keep recovery facts that prevent an unnecessary takeover or lost edits, and tell people to copy entries before closing an unsaved form.
