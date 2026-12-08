### Follow the generation before delivering a restored base

- **What happened:** Record delivery could keep reading the original object after a restore switched the base to another generation. Pending changes could be skipped, new writes could reuse old change numbers, and open screens could stay stale.
- **Root cause:** Delivery opened the base ID directly instead of resolving the directory placement. Restore did not drain pending audit rows before switching, garbage collection did not distinguish a committed drain from its cursor acknowledgement, and screens had no subscription to the restore signal.
- **Error class:** A durable outbox and its event identities do not follow a resource generation switch.
- **Guard:** The restore delivery integration tests in `packages/grids/src/v2/bases.integration.test.ts` cover write–restore–write ordering with monotonic change numbers, a stalled unpublished write, a lost cursor acknowledgement without a failed restore or GC leak, and a copy-time backlog over one delivery turn. The engine suite covers the audit floor through bulk conversion; `frontend/v2/restore-live.browser.test.ts` covers refetches without a page reload or lost drafts.
