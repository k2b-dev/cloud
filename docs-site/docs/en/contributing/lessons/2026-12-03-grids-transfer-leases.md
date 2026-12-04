### A transfer must renew its lease throughout a long stage

- **What happened:** An installation longer than its claim deadline could restart repeatedly without publishing the imported base.
- **Root cause:** Claim renewal ran only between stages, and stale recovery had no takeover limit. Synchronous SQLite work also prevented timers and cancellation requests from running.
- **Error class:** A background stage outlives a lease that only checkpoints renew.
- **Guard:** Independent Postgres and NATS heartbeats, stage-derived deadlines, bounded stale takeovers, and a separate Bun subprocess for validation and rebuilding. Rebuilding works from files one row at a time; uploads and installation stream instead of holding a full base buffer. A slow-install integration test runs reconciliation after the lease would otherwise expire; subprocess tests cover cancellation, scratch cleanup and the production bundle.
