### Calendar entries ignored the option's own colour

- **What happened:** The Grids calendar coloured each entry and its legend by the option's position in a fixed palette, while the option's chip in the table showed the colour the field defines. The same option had two colours across views.
- **Root cause:** The calendar kept its position palette after options gained their own colours, and its tests checked the legend's words but not its colours.
- **Error class:** A second colour source for the same option.
- **Guard:** The views unit test expects the field's colour for an entry and the legend (grey without one), and the real calendar browser test reads the legend's marks, the week entries' accents and the agenda's dots against the option colours.
