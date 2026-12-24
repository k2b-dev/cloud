### Retryable uploads must not block new imports for their full retention period

- **What happened:** Failed or cancelled imports could fill a person's transfer storage budget and prevent a new import for seven days.
- **Root cause:** Creation counted retained reservations but had no way to reclaim retryable transfers before their scheduled expiry.
- **Error class:** Retained retry state exhausts a bounded storage budget without an admission-time reclamation path.
- **Guard:** Integration tests in `packages/grids/src/v2/transfers.integration.test.ts` cover oldest-first expiry and chunk deletion, failed transfers, owner isolation, preservation when reclamation cannot admit the new import, exports without reclamation, and concurrent starts limited by storage. SQL metering pins the same 20-statement admission cost for one or eight reclaimed files, including one bulk expiry update and one chunk deletion. A row-lock test protects newer files outside the needed prefix. Creation and retry share the owner lock; early and scheduled expiry share the conditional update and transactional chunk deletion.
