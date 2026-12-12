### Panel actions should describe their destination

- **What happened:** The panel presented a remaining count as a total, omitted sources from the folded count and hid the history focus ring. An alarm's lone date at a row's end read as "30.1 1.".
- **Root cause:** The panel summed overlapping groups and overrode the shared focus indicator. The date used tabular figures, which give each "1" a full figure's width.
- **Error class:** Misleading derived counts and lost keyboard focus.
- **Guard:** Panel tests check both collapsed controls and per-tab counts. A browser test measures the keyboard-only, inset and rounded viewport outline, and reads the alarm date's proportional figures.
