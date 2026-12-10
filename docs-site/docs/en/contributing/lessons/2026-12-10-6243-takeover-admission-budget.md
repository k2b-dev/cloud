### Bound admission after detaching request work

- **What happened:** Starting a takeover could wait indefinitely for a database connection, leaving no switch ID to follow and preventing the task from draining.
- **Root cause:** The task tracker detached the request's SQL acquisition deadline before the claim opened an ordinary transaction.
- **Error class:** A lifecycle handoff removed the caller's limits without supplying workload-owned limits.
- **Guard:** A source-route integration test fills a one-connection pool, checks a recoverable 503 and completed maintenance/shutdown drains before releasing it, then verifies that no claim or takeover starts later. A source-switch test holds the claim's row lock and checks the transaction deadline and unchanged lease. Both use the platform's bounded PostgreSQL transaction through its supported service export.
