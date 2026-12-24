### Sort batch keys in the same types the cursor compares

- **What happened:** Core's JSONB startup repair intermittently skipped audit metadata rows, failing the batch integration test (#5026).
- **Root cause:** `SELECT id::text AS id ... ORDER BY created_at, id` resolved the sort key to the text output alias, while the keyset cursor compared native bigint IDs. At equal timestamps, `100` sorted before `98`; advancing a numeric cursor past `100` skipped the lower IDs. Automatic identity values made the test depend on whether earlier inserts had reached a digit boundary.
- **Error class:** Keyset pagination uses different types for sorting and cursor comparison because an output alias shadows a source column.
- **Guard:** The repair qualifies both native source columns in its sort and cursor predicate. The integration fixture explicitly inserts IDs 98–105 at the same timestamp with two-row batches, asserting all rows are inspected, both valid objects are repaired, malformed originals survive, and startup remains idempotent. This fixture catches the mismatch independently of sequence state; no retries, deadlines, or indexes change.
