### Rate-limit tests must control the database clock that owns the window

- **What happened:** The Cloud Login push integration test accepted its 31st Action wake-up instead of limiting it during the gate for #5105.
- **Root cause:** The 98 ms request sequence crossed 05:20:00 UTC, a five-minute boundary. Each counter statement used PostgreSQL `now()` in its own transaction, correctly resetting the fixed-window counter before the assertion.
- **Error class:** A real-time window changes between fixture creation and validation.
- **Guard:** Both rate-limit integration cases use `withRateWindow()`: their real HTTP route requests share one transaction and therefore one PostgreSQL transaction timestamp. Subscriptions are committed first so the normal background delivery worker still sees them. Production counters, retries and deadlines stay unchanged.
