### Folding a folder group moved the other settings

- **What happened:** The labels above the group moved eight pixels sideways when the folder list became short enough to fit.
- **Root cause:** WebKit accepted a stable scrollbar gutter but reserved space for the custom scrollbar only while the panel overflowed.
- **Error class:** A change in content height also changes the width of unrelated controls.
- **Guard:** The settings dialog test compares the usable width of a long and a short panel. The Mail folder test compares the positions of rows above a collapsed group.
