### A reaction Retry keeps the item that failed

- **What happened:** After navigating to another item, Retry could send the failed reaction to that item. Hiding the reaction row could silence an in-flight failure while the detail stayed open; queued notices could also outlive the detail.
- **Root cause:** The Retry callback read changing props instead of capturing its original target. Toast cleanup belonged to the conditional reaction row rather than the detail, and dropping handles left notices queued in the v2 rail.
- **Error class:** Async feedback loses its original identity or belongs to the wrong UI lifetime.
- **Guard:** `packages/spaces/test/item-reactions.behavior.test.tsx` changes targets before and after a failed PUT and checks the retried item ID. Through the real detail, it starts an event reaction, switches to a generated occurrence that hides the row, fails the PUT, and retries the original event. A shared Workspace rail test queues more than three failures, closes the owner, and checks that queued and late failures leave no Retry notice.
