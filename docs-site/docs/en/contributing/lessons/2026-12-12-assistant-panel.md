### Panel actions should describe their destination

- **What happened:** The panel presented a remaining count as a total, omitted sources from the folded count and hid the history focus ring.
- **Root cause:** The panel summed overlapping groups and overrode the shared focus indicator.
- **Error class:** Misleading derived counts and lost keyboard focus.
- **Guard:** Panel tests check both collapsed controls and per-tab counts. A browser test measures the focused viewport outline.
