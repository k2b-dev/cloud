### A list that walks with the keyboard takes the focus itself and hands it to its row

- **What happened:** A test pressed ArrowDown on a v2 `List` with `getByRole("listbox").press("ArrowDown")`, and
  nothing moved. A script's `list.focus()` also left the focus on the page body, so the next arrow key reached no
  row. Tab into the list or a click on a row worked, as did every way of reaching a `Menu`.
- **Root cause:** The list moves with a roving tabindex on its rows, but the list element itself could not take
  the focus. Focusing it, as Playwright's `press` does first, focused nothing.
- **Error class:** A composite widget whose keys live on its parts can only be reached through those parts;
  a focus aimed at the widget itself is silently lost.
- **Guard:** `list-keys.browser.test.ts` presses ArrowDown on a tree and a listbox, focuses a third list by script,
  checks that each hands the focus to its stop, and checks that Tab still skips the list element itself. The
  test fails against the earlier `content.tsx`. A click and a tap on a group's head in a scrolled pane keep every
  scroll offset, while the focus goes to the stop and the arrows go on from there: a hand-on that scrolled moved the
  place being read.
