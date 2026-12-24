### Check contact book access after taking the book lock

- **What happened:** A pending change to book access could still succeed after another manager removed or lowered the caller’s grant.
- **Root cause:** The request checked the grant before waiting for the book lock. The transaction checked the last manager but did not read the caller’s grant again.
- **Error class:** A permission check made before a lock wait can be stale when the write runs.
- **Guard:** `packages/contacts/src/api/access-last-manager.integration.test.ts` queues changes behind the same book lock. It expects 403 when the caller loses Admin and 409 when a current manager would remove the last manager.
