### A time grid must adapt to its rendered density

- **What happened:** Long project timelines looked like a solid grey surface.
- **Root cause:** Daily hairlines and weekend shading repeated faster than the available pixels could separate them.
- **Error class:** A repeated visual scale ignores its rendered density.
- **Guard:** The Gantt layout browser test covers three-week, nine-month, five-year and sixty-year projects, short first and last months, and a sampled year change without January. It checks day/week/month modes at different track widths, excludes weekend shading from coarse modes, and checks readable labels and the pinned today marker. Labels must fit before the next visible label and the track edge; header and body share all calendar boundaries. Month labels show the year at the first visible label and whenever its year changes, independently for wide and phone layouts.
