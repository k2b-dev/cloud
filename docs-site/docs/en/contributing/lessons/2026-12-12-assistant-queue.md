### Queued messages need a known destination

- **What happened:** Editing could lose a message or replace newer work. Failed reads looked empty.
- **Root cause:** The completion used the active chat and assumed the draft and queue were unchanged.
- **Error class:** Stale asynchronous state and missing read errors.
- **Guard:** The queue behavior test switches chats during removal. The workspace browser test fails the queue read and retries before submission.
