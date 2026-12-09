### A list's failed end cut its message off in a narrow pane

- **What happened:** In the version history of Notebooks (a list pane of 260 to 320 px), a next page that failed showed "Weitere Einträge konnten nicht geladen werden." beside "Erneut versuchen" at the list's end. The words wrapped to four lines, but the end kept the height of one status line, so the message and its button stood past their box and the last lines were cut off at the pane's foot (#6131).
- **Root cause:** The failure at a virtual list's end had a fixed height: `.k2-state` in the end had `height: var(--k2-h-status)` (`packages/ui/src/v2/v2.css`), and the end itself took the engine's estimate as its `height` (`virtual-list.tsx`, `content.tsx`). Both assumed that the message fits one line beside its button.
- **Error class:** A box with words in it has a fixed height that assumes one line. In a narrow place or another language, the words wrap and leave the box.
- **Guard:**
  - The failure and the end now take that height as a minimum (`min-height`). The end is the list's last box, so a taller end moves nothing that the engine positions, and the engine needs no measurement of it.
  - Below a pane width of 360 px, Retry stands under the words, so the failure stays no taller than the three loading rows it replaces.
  - `virtual-list.browser.test.ts` checks a list and a table in a 320 px pane with the German words, in Chromium and WebKit: the message and Retry stand whole inside the end and in view, and the end is no taller than the loading rows. A check at 1440 px confirms that the status height stays where the words fit one line.
  - A box that holds words gets a `min-height`, not a `height`.
