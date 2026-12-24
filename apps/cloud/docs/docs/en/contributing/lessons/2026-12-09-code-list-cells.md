### Words in the Code list's last-run column ran into the runs' bars

- **What happened:** In Gustav's Code list at 1440 px, "Letzter Lauf unbekannt" ran into the bars of "Läufe, 30 Tage" beside it, also on main. At 1024 px "Noch kein Lauf." did the same, and the 30 bars (119 px) were wider than their own column and reached the pages column.
- **Root cause:** Every cell of the list is `white-space: nowrap` in a fixed table, with no rule for content wider than its column. The last-run column is sized for a date, and the bars had a fixed width.
- **Error class:** A fixed-width table cell whose content has no wrap or cut rule, so longer content spills into the next column instead of staying in its own.
- **Guard:** Words in place of a date wrap in their column (`.cp-last`), a date stays on one line, and the bars narrow with their column down to 1 px. An Assistant browser test at 1440 and 1024 px measures every text and mark of the worst list against its own cell, after the clipping of the cell's parts, and fails on any that reaches past it.
