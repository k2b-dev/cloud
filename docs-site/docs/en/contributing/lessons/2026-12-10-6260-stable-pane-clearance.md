### Conditional details and trailing content keep their layout room

- **What happened:** Opening a configuration field changed the sidebar mode at 1024 px. A save bar after a nested split could cover a field following the split.
- **Root cause:** The conditional editor registered as an ordinary pane instead of using the declared detail reservation. The shared clearance transfer matched splits with trailing content as well as panes containing only a split and save bar.
- **Error class:** Layout space depends on transient children or transfers to a child that does not contain all affected content.
- **Guard:** The configuration browser suite checks sidebar geometry through open and close at 1024 px. The shared bar-room suite checks hidden-to-visible transitions, full-height seams, and the final control after a nested split.
