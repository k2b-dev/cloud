### A late filter response cancelled the change to another view

- **What happened:** Selecting a new tab in a Space could leave the original list open with its new filter.
- **Root cause:** While the new tab loaded, the previous pane remained on screen. Its pending query could still replace the address, which cancelled the tab change.
- **Error class:** A superseded query commits history.
- **Guard:** `view-navigation.behavior.test.tsx` delays both reads and releases the filter first. It checks that the filter request stopped, the old address stayed in place until the table arrived and no extra read started.
