# Data: load and change

One way for every v2 island that reads or writes server data. It comes from
`@k2b/stdlib/solid` and the v2 `Button`; the rule `v2-data-pattern` flags a
hand-made busy signal beside a raw `fetch`/`$post`, and a query without
`initial` or `enabled`. Full contract and examples:
[Keep server-backed island state current](/en/docs/frontend/server-backed-island-state).

| You need | Use |
| --- | --- |
| data the page shows when it opens | the server loads it; the island gets it as `query.create({ source, initial: { source, data }, load })` |
| data that only an interaction asks for (a dialog, a detail inside the island) | `query.create({ …, enabled: () => open() })` |
| a long list that grows | `query.createInfinite({ source, initial: { source, pages: [firstPage] }, loadPage, getNextCursor })`, given as `paging` to `VirtualList` or `Table virtual` (next release) |
| a change: save, delete, run | `mutation.create({ mutation: (vars, { abortSignal }) => … })` bound to `<Button mutation={m} action={() => m.mutate(vars)}>` |
| a form | `mutation.create({ mutation: (_: void, { abortSignal }) => … })` reads the fields; `onSubmit` calls `m.mutate()`; `<Button type="submit" mutation={m}>` |
| a change that shows at once | `optimistic.create` from `@k2b/stdlib/solid`, its `onError` offering `failure.retry()` |

## First picture

- The server fills every initial table, list, record and figure. No island
  starts with a client fetch, and no first paint shows a loading state.
- `initial.source` equals the query's first `source()`, so hydration does
  not fetch again.
- A server read that failed is passed as failed (for example `null`), and
  the island shows `Failed` with its retry. It does not fetch by itself:
  keep the query off with `enabled` until the person presses Retry. An
  infinite query with `initial: { pages: [] }` loads its first page.

## Later loads

- A load whose result is not on screen yet shows placeholders in the shape
  of that result. That covers another filter, source or page, a refresh
  the person asked for, a retry of data that never loaded, and a detail
  opening:
  `Table loading={{ rows, lines }}`, `Facts loading`, or `Loading` in the
  row shape, with `rows` the count on screen now. Nothing moves when the
  data comes.
- A refresh that only confirms what is on screen keeps the content mounted:
  after the person's own save, on a timer, or after a live invalidation.
  Focus and open menus stay.
- "Load more" adds placeholder rows after the loaded rows, never in their
  place.
- An empty result keeps its empty state during a load. Never guess a
  page-size count of placeholders.

## Failed loads

- Data that never loaded: `Failed` stands where the data would stand.
  That includes another filter, search, range or page that failed: rows
  of the old one are not its result and must not stand under it.
- Content of the same source that stays (a failed refresh, confirming read or
  "load more"): the compact `Notice` strip with a retry, above the
  content, or after the last row for "load more". Never `Failed`
  beside kept rows or fields.
- The strip stays until a read works, also while its retry runs, and
  its height does not change. Nothing on the page moves. Its retry is
  not disabled while it runs (a disabled focused button loses focus,
  and `refresh()` joins a running call). Only a
  "load more" retry appends placeholder rows.
- Derive it; do not keep a signal for it:

  ```tsx
  const readFailed = createMemo<boolean>(
    (failed) => Boolean(items.error()) || (items.refreshing() && failed),
    false,
  );
  // the data of the current source, else nothing (`load` returns its source with the data)
  const shown = () => (items.data()?.source === source() ? items.data() : undefined);
  <Show when={shown() && readFailed()}>
    <Notice tone="bad" title={t().refreshTitle} actions={[{ label: t().retry, icon: "refresh", onClick: () => void items.refresh() }]}>
      {t().refreshText}
    </Notice>
  </Show>
  ```

## Changes

- The bound Button is busy while the call runs and takes no second press.
  Each failure shows one toast with "Erneut versuchen".
  - `failed="Nicht gespeichert"` sets the sentence, and
    `failed={(error) => error.message}` shows the server's words.
  - `failed={false}` keeps a fixable error at its place (a field error, a
    `Notice`).
  - Do not toast again in `onError`.
  - Retry repeats the failed call with its variables. Bind the intent as
    variables (`mutate({ id })`), a snapshot nothing changes later; never
    read the current selection inside the mutation.
  - A form's save is the exception: its mutation belongs to the form, takes
    no variables, reads and checks the fields when it runs. Retry then sends
    the newer edits instead of overwriting them. After a success it closes only
    when the fields still say what was sent.
  - Put what follows a success in `onSuccess`: code behind
    `await mutate()` does not run after a retry.
- Only a success closes an editor or clears a draft, in `onSuccess`,
  which does not run after its page left. `dropped`, `aborted` and `superseded` keep the input.
- A row's deed that runs on its own (delete, revoke, download) gets one
  mutation per row id, created with `mutation.keyed((id) => …)` in the
  list's component (created once per id, under the list's owner).
  A list re-renders its rows when their objects change; a mutation made
  in the row's render would start over and forget the running call.
  Rows run in parallel as before.
- Rows may share one mutation only when one call at a time is right,
  such as a reorder. Only the pressed button is busy and reports, and
  Retry repeats that row. A press on another row while one runs is
  dropped without a word.
- A mutation that ends by leaving the page (`location.assign`, a reload)
  stays loading until the page is gone. After starting the navigation,
  return a promise that never settles, so the form stays locked.
- Ask before the work (`confirm`, a dialog) and only then call `mutate()`,
  so nothing is busy while the question is open.
- After a successful change, `invalidate()` or `refresh()` the query that
  shows it; this is a quiet refresh (see above).
