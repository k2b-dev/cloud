### A reaction Retry keeps the item that failed

- **What happened:** After navigating to another item, Retry could send the failed reaction to that item. Queued reaction toasts could also outlive the detail that owned them.
- **Root cause:** The Retry callback read changing component props instead of capturing its original target. The port dropped old toast handles without dismissing the notices queued by the v2 rail.
- **Error class:** Async actions lose their original identity or outlive their UI owner.
- **Guard:** `packages/spaces/test/item-reactions.behavior.test.tsx` changes the detail target before and after a failed PUT, then checks the retried item ID. A shared Workspace rail test queues more than three failures, closes the detail, and checks that queued and late failures leave no Retry notice.
