### A query created inside a computation was rebuilt on every change

- **What happened:** The #5080 audit of `@k2b/stdlib/solid` found that `query.create()` and `query.createInfinite()` read their source and `enabled` state at creation without `untrack`. When they were created inside a computation, that computation subscribed to the query's source. Every source change then ran the computation again and built a new query with a new request, instead of letting the query follow the change itself.
- **Root cause:** The start state was read in the caller's tracking scope. A component body does not track, so the usual call site hid the problem.
- **Error class:** A reactive primitive reads its inputs during creation and leaks those reads into the caller's tracking scope.
- **Guard:** `query.test.ts` in `packages/stdlib` creates a query inside `createComputed`, changes its source and `enabled` state, and expects one creation and one load per source.
