### Advance deferred refreshes after their current work settles

- **What happened:** The collection burst test failed in CI while waiting for a stable discovery read after manually invoking a captured timer (#5044).
- **Root cause:** Capturing the deferred timer proves it was scheduled, not that the current refresh finished. The test could invoke the callback while that refresh was still active, coalescing into another deferred pass that its one-shot callback shortcut never advanced.
- **Error class:** A manually invoked timer callback bypasses the scheduler and races unfinished asynchronous work.
- **Guard:** The collection burst case uses a fixed clock, waits for each published access event to be consumed, and drains queued promise work before advancing the deferred deadline. It asserts no discovery before the deadline, bounded burst work, a stable read after it, and subsequent event delivery without closing the socket. The real timer registration remains intact; no timeout or production behavior changes.
