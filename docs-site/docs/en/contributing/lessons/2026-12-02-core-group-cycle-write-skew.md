### Concurrent nesting changes need a database cycle guard

- **What happened:** Two local group writers could each pass the application's cycle check and then insert opposite nesting edges.
- **Root cause:** The check read the graph without serializing structural writers. Neither transaction had to see the other's new edge before committing.
- **Error class:** A check followed by a write allows write skew across a shared graph invariant.
- **Guard:** Core group triggers serialize structural writes with a transaction-scoped row update, reject cycles and maintain inherited paths atomically. `packages/core/src/migrate/core/group-closure.integration.test.ts` checks opposite concurrent edges, multirow cycles, stale repeatable-read snapshots, rollback, deletion and truncation. Seeded differential tests compare memberships, permissions and Code policy ancestry with the previous recursion and compare the maintained closure with a full rebuild.
