### The Grids query settings kept a failed read for the whole process

- **What happened:** After the old Grids backend was deleted, the bounded query test moved next to a test file that drops its own database. Its first read of the Grids query settings failed, and every later SQL console request in the same certification process answered 500.
- **Root cause:** `getQuerySettings` in `packages/grids/src/v2/query-settings.ts` cached the settings promise per process, also when it rejected, and `getQueryAdmission` in `packages/grids/src/api/query-admission.ts` cached the admission built from it the same way. In a running Grids one failed read, for example while Postgres restarts, would have answered every SQL console and query admission with the same error until the process restarted.
- **Error class:** A per-process cache that stores a rejected promise, so one transient failure becomes permanent.
- **Guard:** `query-settings.test.ts` and `query-admission.test.ts` each fail a first read and expect the next call to read again and the successful result to be kept. `bounded-query.integration.test.ts` uses a database of its own, so it no longer depends on which file ran before it.
