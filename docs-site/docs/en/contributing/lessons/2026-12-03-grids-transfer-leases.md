### A transfer must renew its lease throughout a long stage

- **What happened:** An installation longer than its claim deadline could restart repeatedly without publishing the imported base.
- **Root cause:** Suspected: claim renewal ran only between stages, and stale recovery had no takeover limit. Synchronous SQLite work also prevented timers and cancellation requests from running.
- **Error class:** A background stage outlives a lease that only checkpoints renew.
- **Guard:** Independent Postgres and NATS heartbeats, stage-derived deadlines, bounded stale takeovers, and a separate Bun worker for validation and rebuilding. A slow-install integration test runs reconciliation after the lease would otherwise expire; worker tests cover cancellation and the production bundle.
