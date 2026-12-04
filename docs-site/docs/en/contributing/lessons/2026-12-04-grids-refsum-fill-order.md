### Derived values must wait for their schema dependencies

- **What happened:** Adding a child table and a reference sum to an existing parent in one schema change failed on SQLite and rsql.
- **Root cause:** The side-column helper mixed DDL with its fill statement. The fill read the child table before the planner created it.
- **Error class:** A schema backfill runs before its dependencies exist.
- **Guard:** The shared engine schema-change suite covers both creating and extending a side table, with the existing parent before the new child. It checks initial sums, subsequent child writes, unchanged parent history and engine verification on SQLite and rsql. Side-column fills use the existing backfill phase after all DDL.
