### Reassurance obscures the recovery action

- **What happened:** Pulse and Mail error messages repeated that input or the current view was preserved, making the recovery instruction harder to find.
- **Root cause:** Failure messages combined their diagnosis and next action with redundant reassurance about state already visible on the screen.
- **Error class:** Reassurance without a decision or action.
- **Guard:** Existing Mail composer, note-save and folder-switch behavior tests assert the shortened failure messages while still checking retained input and working retries. Convention: state the failure and recovery action; keep data-loss, storage-location, privacy and operation-scope information when it affects a decision.
