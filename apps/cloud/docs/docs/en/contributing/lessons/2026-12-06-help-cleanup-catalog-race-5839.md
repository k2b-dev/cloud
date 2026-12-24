### Recheck a retired schema through the catalog after waiting

- **What happened:** Two simultaneous Help cleanup calls failed with PostgreSQL `3F000` after one had already dropped the schema, on both native-only and BM25-enabled servers.
- **Root cause:** The second transaction acquired the advisory lock after the first committed, but `to_regnamespace()` still used a stale positive namespace cache entry. Reading `pg_namespace` directly applies pending catalog invalidations before deciding whether DDL is needed.
- **Error class:** A migration trusts a stale catalog cache after advisory serialization.
- **Guard:** `packages/core/src/migrate/core/remove-help-schema.integration.test.ts` runs two cleanup calls concurrently and requires both to succeed with the schema absent. The BM25 CI job also runs the file against the extension image and verifies all three BM25 indexes exist before cleanup and are gone afterward. The rollback test creates its own survivor schema and passes when selected alone.
