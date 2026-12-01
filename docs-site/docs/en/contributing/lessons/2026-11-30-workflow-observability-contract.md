### Check completed workflow indexes instead of the planner's choice

- **What happened:** Unrelated pull requests failed the workflow observability integration test because its plan did not name the expected index.
- **Root cause:** The test did not await the migration's background index builds and expected a particular optimizer choice. Disabling sequential scans does not force one of several usable indexes on a small fixture table.
- **Error class:** Planner-dependent test assertions.
- **Guard:** The observability integration test awaits background builds, then checks both required indexes' validity and full definitions in the PostgreSQL catalog. Removing an index or changing its keys or predicate fails this guard. It also checks ordered top-level results across two applications, application filtering, the total, and the two-statement budget through the public timeline API, independently of optimizer decisions.
