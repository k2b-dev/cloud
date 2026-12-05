### A table column that wraps cut its text after three lines

- **What happened:** A `Table` column with `wrap`, such as a note or a description, showed three lines and hid the rest without a sign. The rule for names and titles says that a long text wraps between words and is never cut.
- **Root cause:** The rule for `.k2-cell-line[data-wrap]` in `packages/ui/src/v2/v2.css` clamped the line to three lines (`line-clamp: 3` with `overflow: hidden`). The skill named the stop as a gap instead of a rule of the primitive.
- **Error class:** A cap on lines in a primitive that exists to show the whole text. The cap hides words where the rule says to show them, and a port has no way to undo it.
- **Guard:** `packages/ui/src/v2/table-wrap.browser.test.ts` renders a note far longer than three lines, one word wider than the column, and a short note at 1440 and 390 px in Chromium and WebKit. It checks word by word that each word which fits on a line stays whole, that no text leaves its line or its row, and that the cell beside it keeps its first line.
