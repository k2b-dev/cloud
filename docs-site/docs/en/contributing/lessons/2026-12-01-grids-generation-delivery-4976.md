### Follow the generation before delivering a restored base

- **What happened:** Record delivery could keep reading the original object after a restore switched the base to another generation. Pending changes could be skipped, and new writes could reuse old event identities.
- **Root cause:** Delivery opened the base ID directly instead of resolving the directory placement. Restore did not drain pending audit rows before switching, and garbage collection did not inspect the delivery cursor.
- **Error class:** A durable outbox and its event identities do not follow a resource generation switch.
- **Guard:** The restore delivery integration tests in `packages/grids/src/v2/bases.integration.test.ts` cover write–restore–write ordering, stalled delivery with one restore event, and retention until the retired audit cursor drains.
