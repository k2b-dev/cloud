### Grouping disappeared from a narrow list

- **What happened:** On a phone, people had to open the filter sheet to change grouping. The receipt count occupied part of the search input. The editable table also lost its column menu at tablet widths.
- **Root cause:** The examples put grouping at the end of the bar, which folds below 768 pixels. The editable table used a different layout that folded at the width of the browser.
- **Error class:** A responsive layout hides a frequent action or forces it to compete with typed text.
- **Guard:** `receipt-table.browser.test.ts` checks the touch targets, text, count, and grouping at three widths. `editable-table.browser.test.ts` checks the same line at phone and tablet widths. `describe.test.ts` checks that the column menu belongs to the filter bar.
