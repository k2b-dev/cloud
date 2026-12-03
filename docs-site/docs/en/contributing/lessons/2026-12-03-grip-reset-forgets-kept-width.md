### Putting a grip back to its default kept the default as the person's width

- **What happened:** A `Pane.Split` or `Table` with `persist` keeps a dragged width in a cookie, so the next page renders it from the server. Enter or a double click on the grip put the column back to its default, but wrote that default into the cookie. The page then kept today's default as if the person had chosen it, and a later change of the default never reached them.
- **Root cause:** `useGrip` handled a reset as an ordinary change (`onChange(reset)`), so every keeper stored it like a drag.
- **Error class:** A reset is recorded as a choice, so state that should fall back to a default is pinned to its current value.
- **Guard:** Test: `persist-widths.browser.test.ts` drags a pane and a column, reloads, puts the pane back by a double click and the column by Enter, and expects the defaults, a cookie with no kept widths and the defaults after the next reload, for an island and for a server frame. It fails without `onReset`. Convention: a grip that keeps its width passes `onReset`, which puts the default back and forgets the kept width.
