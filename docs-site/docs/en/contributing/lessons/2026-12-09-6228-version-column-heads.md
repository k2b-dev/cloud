### Keep a column selector inside its pane head

- **What happened:** The version selector spanned the list and detail, leaving the divider and the selected version head below the tab line.
- **Root cause:** A toolbar outside the split owned the selector, while application sections supplied the detail heading and spacing.
- **Error class:** A column control placed in a shared ancestor changes the geometry of adjacent columns.
- **Guard:** Assistant browser tests measure the selector within the list, the divider against the tab line, and the detail head against the pane top at 1440 px, and keep the default selection behind the list at 390 px. The same tests keep the list scroller above its reserved pane foot, reject visible row overlap, and keep the full note inside the footer at both widths. Pane browser tests cover default and explicit selection, fixed feet, and Back at both widths.
