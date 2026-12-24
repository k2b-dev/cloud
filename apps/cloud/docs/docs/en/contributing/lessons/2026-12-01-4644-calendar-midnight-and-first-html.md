### A calendar page must keep date ordering, payload and startup work bounded

- **What happened:** An all-day event disappeared between source pages when local midnight repeated. Completing
  a busy week's read also increased the initial calendar props from 143,769 to 840,552 bytes, and new indexes
  blocked writers during startup.
- **Root cause:** PostgreSQL chose the later ambiguous midnight while the public date contract chose the earlier
  one; a cursor prefilter then excluded the stored start. The page carried surrounding weeks and detail-only
  fields. Startup built performance indexes synchronously.
- **Error class:** A continuation uses a different date interpretation than its projection; a complete server read
  grows hydration data beyond what is drawn; optional performance work holds startup and writers.
- **Guard:** `calendar-source.integration.test.ts` pages the two Havana events across the repeated midnight.
  `calendar-source-page.test.ts` requires unordered singles B, C, A to cut to A, B and resume at B.
  `pages.integration.test.ts` pins initial props and statements. The lean projection omits detail-only fields;
  per-day truncation remains unavailable because Calendar derives overflow counts only from supplied entries.
  `migrate.integration.test.ts` holds a writer while migration returns and calendar reads succeed, then verifies
  both background indexes. The `concurrent-index-builds` and `startup-ddl-locks` rules guard the startup mechanism.
