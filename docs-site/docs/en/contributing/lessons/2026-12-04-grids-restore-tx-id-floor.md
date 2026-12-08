### Restore reservations must protect caller SQL too

- **What happened:** Restore-floor tests exercised the insert helper, while caller-SQL tests exercised deletion and table recreation. Their combination was not covered.
- **Root cause:** Separate tests did not prove that installing a floor in a backup without audit or reservations also protects direct transaction inserts. The existing engine guard already enforces this contract.
- **Error class:** Independent regression tests leave a lifecycle and write-path combination untested.
- **Guard:** The shared schema-change suite runs on SQLite and rsql: restored reservations reject explicit historical and unsafe automatic IDs, roll back preceding writes and audit, preserve actor context and floors, and permit fresh IDs through caller SQL and the helper.
