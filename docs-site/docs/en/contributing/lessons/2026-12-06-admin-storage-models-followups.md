### Admin summaries must preserve partial results and failure causes

- **What happened:** Storage checks lost their cause, usage labels confused packages with application IDs, and model-class cost totals appeared complete when some calls had no cost. Bucket listings could outlive their request, and restarts repeated schema-locking statements.
- **Root cause:** Checks persisted only a step, labels used the wrong identity, SQL sums ignored null costs, native S3 listing provided no request cancellation, and startup DDL did not check the catalog first.
- **Error class:** Lossy administrative summaries, unbounded request work, and unconditional startup DDL.
- **Guard:** Storage failure sanitization and persistence tests, package-name tests, mixed-cost and exact 14-day boundary integration tests, the existing SSR SQL meter pins, listing cancellation and deadline tests, and `startup-ddl-locks` with a no-op migration test under held table locks.
