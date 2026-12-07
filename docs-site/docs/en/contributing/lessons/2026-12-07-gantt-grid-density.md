### A time grid must adapt to its rendered density

- **What happened:** Long project timelines looked like a solid grey surface.
- **Root cause:** Daily hairlines and weekend shading repeated faster than the available pixels could separate them.
- **Error class:** A repeated visual scale ignores its rendered density.
- **Guard:** The Gantt layout browser test covers three-week, nine-month and five-year projects, checks day/week/month modes at different track widths, excludes weekend shading from coarse modes, and checks readable labels and the pinned today marker. Week and month labels start inside their interval; header and body share the same boundary lines. Month labels show the year at the first label and in January.
