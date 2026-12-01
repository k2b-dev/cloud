### A v2 Section skipped a heading level under the page's h1

- **What happened:** Grids' first v2 base pages failed axe's `heading-order` check: every v2 `Section` headed itself with `h3`, and no v2 part draws an `h2`, so a section came straight after the page's `h1`.
- **Root cause:** The `Section` heading level was fixed in its markup instead of following where the section stands: on a page under the `h1`, in a `Dialog` under its `h2` title, or in a pane whose own head names its thing with an `h2`.
- **Error class:** A shared primitive that fixes a document-structure value (a heading level) its placement decides.
- **Guard:** `server-markup.test.ts` pins `h2` on a page, `h3` inside a dialog's level and `h3` with `level={3}`. Notebooks' details, whose panel head is an `h2`, pass `level={3}`. The tests of Notebooks and Tools that read a section's heading follow the level.
