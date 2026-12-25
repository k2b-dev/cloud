### A marked row stood between two lines

- **What happened:** An open or chosen row had its tint and a quiet line above and below it, so it read as a box in a box. Some places had already removed the lines (rows under a finger, rows of a table with selection), others had not.
- **Root cause:** Each list, table, virtual list and phone form drew its own row line in a fixed colour. A state that takes the line away had to name every one of them, and each new kind of row was forgotten once.
- **Error class:** One visual rule is written once per component, so a state changes some of the components only.
- **Guard:** All row lines read one variable, `--k2-row-edge`. A marked row and the row before it make it transparent, so the line keeps its place and nothing moves. In a long list the marked row covers the line above it instead, because a question about the next row slows scrolling down. `packages/ui/src/v2/row-separators.browser.test.ts` marks rows in ten kinds of list and table at 1440 and 390 px, light and dark, and compares every line and box with the unmarked state. This replaces the rule of the lesson "Tinted rows lost their dividers": tinted rows now have no dividers on purpose.
