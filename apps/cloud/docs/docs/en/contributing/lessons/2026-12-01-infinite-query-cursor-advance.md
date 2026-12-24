### An infinite query loaded the same page forever

- **What happened:** The #5080 audit of `@k2b/stdlib/solid` found that `query.createInfinite()` accepted a page whose next cursor was the cursor it was loaded with. Every `loadMore()` appended the same page again and `hasMore()` stayed true, so a list that loads near its end would request the same page without end. A rebuild after an invalidation loaded the same page once for every loaded page.
- **Root cause:** The query trusted `getNextCursor()`. Each island was asked to reject a repeated cursor itself, and the new v2 virtual list (#5075) had built its own guard for this.
- **Error class:** A shared primitive leaves a safety rule to every consumer, so one forgotten consumer turns a server bug into an unbounded request loop.
- **Guard:** `query.test.ts` in `packages/stdlib` checks that a repeated cursor fails `loadMore()` and a rebuild with `error()`, keeps the last-good pages, and still accepts empty pages whose cursor advances.
