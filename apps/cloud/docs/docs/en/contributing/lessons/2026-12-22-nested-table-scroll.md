### Measure the visible rows in the pane that scrolls

- **What happened:** A large Grids overview rendered all 200 table links on a wide screen. Only a few rows were visible.
- **Root cause:** Columns below a summary grew to the height of their content. Their overflow setting made a virtual list measure that full height as its window.
- **Error class:** A nested scroll container hides the actual viewport from a virtual list.
- **Guard:** The split layout test visits the first and last of 400 rows inside a shared scroll area. The Grids test checks the mounted links, group labels and last destination at three widths.
