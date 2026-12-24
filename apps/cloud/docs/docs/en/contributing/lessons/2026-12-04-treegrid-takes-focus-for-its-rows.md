### A treegrid takes the focus itself and hands it to its row

- **What happened:** A test pressed ArrowDown on a v2 `Table` with `tree` through
  `getByRole("treegrid").press("ArrowDown")`, and nothing moved. A script's `table.focus()` also left the focus on
  the page body. Tab into the table or a click on a row worked.
- **Root cause:** The treegrid moves with a roving tabindex on its rows, but the table element itself could not take
  the focus. Focusing it, as Playwright's `press` does first, focused nothing. A `List` had the same gap.
- **Error class:** A composite widget whose keys live on its parts can only be reached through those parts;
  a focus aimed at the widget itself is silently lost.
- **Guard:** `tree.browser.test.ts` presses ArrowDown on the treegrid, focuses it by script while its stop row stands
  far outside the drawn window, checks that a press on a column head hands the focus to a drawn stop and scrolls
  nothing, and checks that the table itself is no Tab stop. The test fails against the earlier `content.tsx`.
- **Also learned:** a JSX event handler chosen by a signal (`onFocus={tree() ? handler : undefined}`) is read once,
  by the component around it, which then makes the whole table again when the signal changes. That moved a focus
  hand-on in `table-expand.browser.test.ts` to the wrong row. Handlers stand always and read the signal when they run.
