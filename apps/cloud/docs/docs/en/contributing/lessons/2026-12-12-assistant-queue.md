### Queued messages need a known destination

- **What happened:** Editing could lose a message or replace newer work. Failed reads looked empty.
- **Root cause:** The completion used the active chat and assumed the draft and queue were unchanged. After a lost answer the list on the page decided what had become of the message.
- **Error class:** Stale asynchronous state and missing read errors.
- **Guard:** The queue behavior test switches chats during removal and loses its answer: the entry's receipt decides, for its own chat. The workspace browser test fails the queue read and retries before submission.
