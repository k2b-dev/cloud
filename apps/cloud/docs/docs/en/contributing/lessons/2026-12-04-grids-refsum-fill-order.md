### Derived values must wait for their schema dependencies

- **What happened:** Adding a child table and a reference sum to an existing parent in one schema change failed on SQLite and rsql.
- **Root cause:** The side-column helper mixed DDL with its fill statement. The fill read the child table before the planner created it.
- **Error class:** A schema backfill runs before its dependencies exist.
- **Guard:** The shared engine schema-change suite covers both creating and extending a side table, with the existing parent before the new child. It checks initial sums, subsequent child writes, unchanged parent history and engine verification on SQLite and rsql. Another case lists a formula before its new reference sum and checks get and page reads over existing child values. These formulas are computed on read from the side table. Side-column fills run after all DDL and before other backfills.
