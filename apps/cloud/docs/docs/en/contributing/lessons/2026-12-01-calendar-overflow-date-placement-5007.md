### Keep a day's overflow beside its date

- **What happened:** A week heading's overflow count sat at the far end of the day column and appeared to belong to the following day.
- **Root cause:** A flexible heading consumed the available width before its sibling overflow button. Review screenshots also loaded Plex before the classic styles, which reset the font tokens.
- **Error class:** Spatial grouping that assigns a control to the wrong item.
- **Guard:** The overflow suite checks containment, a small gap after the date, unchanged date positions, and unchanged header heights at desktop and phone widths in LTR and RTL. Visual fixtures must load the shipped styles before Plex, explicitly load the required faces, and verify the computed font before capture.
