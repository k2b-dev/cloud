### Check workflow results instead of the planner's index choice

- **What happened:** Unrelated pull requests failed the workflow observability integration test when PostgreSQL chose another valid index.
- **Root cause:** Disabling sequential scans did not force one index; several indexes served the query on a small fixture table.
- **Error class:** Planner-dependent test assertions.
- **Guard:** The observability integration test checks ordered top-level results across two applications, application filtering, the total, and the two-statement budget through the public timeline API. It does not assert an optimizer decision.
