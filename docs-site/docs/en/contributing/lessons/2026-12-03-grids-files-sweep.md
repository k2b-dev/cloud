### Give bounded cleanup operations a lifecycle owner

- **What happened:** Unfinished Grids uploads and unused published attachments had cleanup operations but no recurring caller, so they kept consuming base quota.
- **Root cause:** The file engine bounded deletion and protected references, but the application runtime never scheduled either maintenance operation.
- **Error class:** A durable object's cleanup API has no recurring lifecycle owner.
- **Guard:** A Sync scheduler starts and stops with Grids. Integration tests exercise the hourly registration and restart, preserve a recent claim and an audit-referenced file, remove staging older than 48 hours, and pin the PostgreSQL statement budget with `sql-meter.ts`. Focused guards cover byte-limited progress, directory pages, per-base failures and cancellation.
