### A missing attack target cannot prove access denial

- **What happened:** Pulse's read-access integration matrix failed on a fresh ClickHouse server with unknown-table code 60 instead of access-denied code 497 for `system.query_log`.
- **Root cause:** ClickHouse creates the optional query-log table when it first flushes a logged query. The attack fixture neither produced and flushed that query nor checked that the target existed.
- **Error class:** An authorization test depends on an unprepared target and confuses setup state with the permission boundary.
- **Guard:** Both consumers of the attack matrix explicitly log a bounded admin query, flush `query_log`, and require an admin read of the target before testing restricted users. The integration precondition fails on the old fixture on a fresh server; the full matrix still requires access-denied code 497 and retains its widened-grant negative control.
