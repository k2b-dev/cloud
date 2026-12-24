### Scrolling separated the column titles from the table header

- **What happened:** As the record header scrolled away, some column titles covered rows and others left a gap above the first group.
- **Root cause:** The table fixed the entire header to the scroll area. The pane still moved individual cells, and only virtual groups followed the pane.
- **Error class:** A sticky surface and its contents use different reference points.
- **Guard:** `head-away.browser.test.ts` scrolls a grid and a virtual table in both directions at two widths. It compares all column titles and the header background with the visible edge of the pane and checks which group the pointer hits just below it.
