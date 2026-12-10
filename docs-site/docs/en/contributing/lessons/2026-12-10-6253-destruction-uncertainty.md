### Retrying a removal must preserve an unresolved outcome

- **What happened:** A removal with a lost completion could appear pending after retry, even when the row was already gone. A queue outage or later refusal could preserve that misleading result.
- **Root cause:** Retry reset every unfinished item, and a refusal replaced the previous unknown outcome without checking evidence of completion.
- **Error class:** Losing uncertainty across asynchronous retries.
- **Guard:** The destruction-job integration test preserves unknown outcomes across unavailable submission, cancellation and a later refusal, then resolves the outcome through the existing purge receipt. A separate regression stops later items after Manage is revoked between steps.
