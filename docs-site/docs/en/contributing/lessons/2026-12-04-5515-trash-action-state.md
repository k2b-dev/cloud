### Trash actions must reflect committed removal intents

- **What happened:** An interrupted draft removal still offered restoration, confirming removal spun the restore control, and removing a focused row lost keyboard focus.
- **Root cause:** The view omitted the durable purge intent, two operations shared one mutation, and the list only anchored scrolling.
- **Error class:** Interaction state diverges from durable domain state and the control that owns the action.
- **Guard:** Trash HTTP integration tests pin the pending state and RECORD_PURGING refusal. Chromium and WebKit tests pin continuation, operation-specific progress and focus on the next row, previous row or empty list.
