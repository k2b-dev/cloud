### A retry of an infinite query started two requests

- **What happened:** When #5075 bound the v2 virtual list to `query.createInfinite()`, a retry after a failed page started two requests instead of one. The list loads the next page whenever it is idle and has no error.
- **Root cause:** `loadMore()` cleared `error()` before it marked its request as active and before it set `loadingMore()`. For a moment the query looked idle without an error, so a computation that reacts to that state called `loadMore()` again and started a second request.
- **Error class:** A state change that consumers watch is written in several steps, and a consumer reacts to an in-between state that should never be visible.
- **Guard:** `query.test.ts` in `packages/stdlib` retries a failed page with a computation that loads whenever the query is idle without an error, and expects exactly two requests. The test fails on the old code with three requests.
