### A termination signal does not confirm lock release

- **What happened:** An unrelated change failed the Files integration guard because an ended transaction still held its history-table lock immediately after cleanup returned (#5022).
- **Root cause:** The one-argument `pg_terminate_backend` confirms that PostgreSQL sent the termination signal. Backend exit and lock release can finish after that response and even after the client observes its connection error.
- **Error class:** Acknowledging cancellation before the resource owner finishes cleanup.
- **Guard:** `scripts/fixtures/lingering-test-work.integration.test.ts` checks server-side lock release immediately after the shared fixture returns, with multiple transactions and advisory locks. The Files activity regression checks its table lock at the same boundary. The fixture uses PostgreSQL's bounded termination wait and fails if a backend remains alive.
