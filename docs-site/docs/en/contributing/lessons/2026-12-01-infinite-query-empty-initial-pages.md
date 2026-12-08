### An infinite query with zero initial pages stayed empty

- **What happened:** The #5080 audit of `@k2b/stdlib/solid` found that `query.createInfinite()` treated `initial: { pages: [] }` as a complete snapshot. It never loaded the first page, and `hasMore()` was false. A server handler that writes `pages: first ? [first] : []` would show an empty list for good.
- **Root cause:** Any `initial` with a matching source suppressed the first load, also when it carried no page and therefore no cursor.
- **Error class:** An empty value of an optional input has a second meaning ("loaded, nothing there") that the caller did not intend.
- **Guard:** `query.test.ts` in `packages/stdlib` checks that zero initial pages load the first page and keep paging.
