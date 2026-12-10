### Configuration actions disappear with the editor at tablet widths

- **What happened:** At 900 px, field creation remained available while the configuration editor and its save bar were hidden.
- **Root cause:** Moving the configuration head into Pane.head kept its actions outside the wideOnly content. The field menu relied on an unrelated 600 px container rule to disappear.
- **Error class:** A head action remains available after the content needed to complete its operation is hidden.
- **Guard:** The configuration browser suite checks the field menu, editor and save controls at 900 px, then confirms field creation is available again at desktop width. The menu uses the shared wideOnly contract.
