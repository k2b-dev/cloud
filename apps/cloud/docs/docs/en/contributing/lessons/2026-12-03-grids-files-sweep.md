### Give bounded cleanup operations a lifecycle owner

- **What happened:** Unfinished Grids uploads and unused published attachments had cleanup operations but no recurring caller, so they kept consuming base quota.
- **Root cause:** The file engine bounded deletion and protected references, but the application runtime never scheduled either maintenance operation.
- **Error class:** A durable object's cleanup API has no recurring lifecycle owner.
- **Guard:** A Sync scheduler starts and stops with Grids. Integration tests exercise registration, restart and stop during provisioning, preserve recent activity, claims and audit references, remove uploads idle longer than the engine's shared lifetime, and pin the PostgreSQL statement budget with `sql-meter.ts`. Further guards cover resumed uploads, cleanup after lowering the file limit within the base budget, slot-based rotation under repeated interruption, byte-limited progress, pages, per-base failures and cancellation.
