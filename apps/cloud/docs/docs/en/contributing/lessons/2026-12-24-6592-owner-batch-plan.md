### A plan check named one index and never saw the table read as a whole

- **What happened:** The Grids test "fifty owners cost one grouped statement" failed in the merge queue for a documentation change (#6592). It looked for `base_access_pkey` in the query plan, and PostgreSQL had chosen the other index on `grids.base_access`.
- **Root cause:** The test compared the plan's text on a table of 50 rows, where all plans cost about the same, so the statistics of the moment decided. The text also said nothing about how the index was used: the plan of the red run walked it from end to end, and the check would have accepted the same walk over the primary key.
- **Error class:** A test asserts a planner choice without setting the data and statistics that choice depends on.
- **Guard:** The test adds 500 bases of another person, runs `ANALYZE`, and switches off the joins that read whole tables. Then every read of `grids.bases` and `grids.base_access` must have an index condition, with either index. It fails without an index and with an index walked as a whole, on PostgreSQL 15 and 17. No repository rule: whether a plan depends on its statistics shows only in the plan.
