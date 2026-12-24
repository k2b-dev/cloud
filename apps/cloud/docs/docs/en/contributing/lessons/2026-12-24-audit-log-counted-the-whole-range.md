### The audit log read its whole range on every load

- **What happened:** Every load of the audit page counted all entries of the chosen time range, and every later page read all entries before it. On a log of a million entries in 90 days, the count took 90 ms for 30 days and 260 ms for 90 days, and page 201 took another 90 ms. Both grew every day. An entry that arrived between two pages also pushed the last entry of one page onto the next.
- **Root cause:** The page used the read of the API, which promises an exact total and page numbers. That needs a full `COUNT(*)` and an `OFFSET`. The statement budget passed, because it counts statements and not the entries they read.
- **Error class:** Unbounded read behind a bounded page: the page shows 100 entries, but its cost follows the size of the table.
- **Guard:** `packages/cloud/src/services/audit/browse.integration.test.ts` reads the plans of both statements on 120,000 entries and limits how many entries they read, for 30 days, ten years and no range at all. `activity-data.integration.test.ts` opens the page, adds entries and requires that the next page, a reload, and back show the same events.
