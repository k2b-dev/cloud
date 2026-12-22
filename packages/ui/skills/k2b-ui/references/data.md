# Data: how loads and changes show

The parts take the state of a `query` or a `mutation` of `@k2b/stdlib/solid`
and draw it. The `stdlib` skill owns those primitives. In a Cloud
application, the `cloud-ui` skill owns when and how an island loads and
changes data; this page owns only what the screen shows.

| State | Part |
| --- | --- |
| a list that loads in pages | the infinite query as `paging` on `VirtualList` or `Table` |
| a change: save, delete, run | `<Button mutation={m} action={() => m.mutate(vars)}>` |
| a form | `<Button type="submit" mutation={m}>`; `onSubmit` calls `m.mutate()` |
| a change that shows at once | `optimistic.create`, its `onError` offering `failure.retry()` |

An infinite query without a first page takes `initial: { source, pages: [] }`.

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
- An empty result keeps its empty state during a load, with the words of
  the search it belongs to, not of the one on its way. Never guess a
  page-size count of placeholders.

## Failed loads

- Data that never loaded: `Failed` stands where the data would stand.
  That includes another filter, search, range or page that failed: rows
  of the old one are not its result and must not stand under it.
- A next page that failed under `paging`: `VirtualList` and `Table` draw
  `Failed` with its retry after the last row themselves. Do not add a
  second report.
- Gap: an infinite query has one `error()` for a failed next page and a
  failed refresh. While another page exists, the list draws its `Failed`
  row for a failed refresh too: the one case where `Failed` stands beside
  kept rows. That retry calls `loadMore()`. A next page that then arrives
  extends the old result and clears `error()`, but the refresh has not
  run again and `stale()` stays true. `stale()` is also true for an
  invalidation that waits, and `error()` for a failed next page alone.
  For an infinite query the screen therefore shows the `Notice` strip,
  with `refresh()` as its retry, only from a refresh of the result on
  screen that it saw fail, until a refresh works:

  ```tsx
  // `shown()` is the source the kept pages answer (each page carries it, as in the `VirtualList` example)
  const refresh = createMemo<{ source?: Filter; running: boolean; failed: boolean }>(
    (last) => {
      const source = shown();
      const running = q.refreshing();
      const ended = last.running && !running && source === props.filter;
      return {
        source,
        running,
        // another result on screen starts clean; a read of the shown source that ended decides; later pages keep it
        failed: source !== last.source ? false : ended ? q.error() !== null : last.failed,
      };
    },
    { running: false, failed: false },
  );
  // the strip shows while `refresh().failed` holds
  ```

  A next page that failed without such a refresh stays with the paging
  control alone.
- Content of the same source that stays after a failed refresh or
  confirming read, and a failed "load more" that the application draws
  itself: the compact `Notice` strip with a retry, above the content, or
  after the last row for "load more". The application never puts `Failed`
  beside kept rows or fields.
- The strip stays until a read works, also while its retry runs, and
  its height does not change. Nothing on the page moves. Its retry is
  not disabled while it runs (a disabled focused button loses focus,
  and `refresh()` joins a running call).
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

- The bound `Button` is busy while the call runs and takes no second press.
  Each failure shows one toast with a retry that repeats the failed call
  with its variables.
  - `failed="Nicht gespeichert"` sets the sentence, and
    `failed={(error) => error.message}` shows the server's words.
  - `failed={false}` keeps a fixable error at its place (a field error, a
    `Notice`).
  - Do not toast again in `onError`.
  - Put what follows a success in `onSuccess`: code behind
    `await mutate()` does not run after a retry.
- Only a success closes an editor or clears a draft, in `onSuccess`.
  `onSuccess` also runs after its page left; set `abortOnCleanup: true`
  when the follow-up belongs only to the mounted owner. `dropped`,
  `aborted` and `superseded` keep the input.
- A form closes after a success only when the fields still say what was
  sent.
- Rows that share one mutation: only the pressed button is busy and
  reports, and a press on another row while one runs is dropped without a
  word. Rows that act on their own take `mutation.keyed()`.
- A row of a windowed list can leave the window while its call runs. Its
  button is gone then, and a button that mounts after the call settled
  reports nothing. Such a row sets `failed={false}`, and the list's
  component reports the failure once, in `onError` of the keyed mutation
  (a toast, or a `Notice` above the list).
- `UnsavedBar` takes the draft as saved when `onSave` resolves with
  anything but `false`. `false` keeps the draft without an error, and a
  throw keeps the bar with the reason. `mutate()` resolves `"error"` for
  a failed request and does not throw. With a mutation, `onSave` must
  throw unless the outcome is `"success"`. As every form save, the
  mutation takes no variables and reads and checks the fields each time
  it runs, also on a retry:

  ```tsx
  const save = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const value = draft.value();
      if (!valid(value)) throw new Error(t().invalid);
      await writeSettings(value, abortSignal);
    },
  });
  <UnsavedBar
    draft={draft}
    onSave={async () => {
      if ((await save.mutate()) !== "success") throw save.error() ?? new Error(t().notSaved);
    }}
  />
  ```

  The bar is the one report: bind no `Button` to that mutation.
- A mutation that ends by leaving the page (`location.assign`, a reload)
  stays loading until the page is gone. After starting the navigation,
  return a promise that never settles, so the form stays locked.
- Ask before the work (`confirm`, a dialog) and only then call `mutate()`,
  so nothing is busy while the question is open.
