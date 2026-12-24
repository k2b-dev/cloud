### Tile chips stayed grey and calendar dots kept their light tone on a dark page

- **What happened:** The choice chip on a Grids tile was always grey, although the tiles mockup puts it in the option's colour and a table shows the same option in its colour. The calendar's legend and agenda dots drew an option's light hex on a dark page too, where zinc reached only 2.37:1 against the surface.
- **Root cause:** The tile model knew only fixed tones (`warn`, `bad`, `ok`, `neutral`) and the views always sent `neutral`. The calendar hands a hex to the `@k2b/ui` calendar, which lightens it there itself, and Grids reused that hex for its own dots instead of the option's token.
- **Error class:** A colour source that ignores the option's own colour or the theme.
- **Guard:** The views browser test reads the tile chip's colour in light and dark and the legend and agenda dots on a dark page; the views unit test expects a tile's choice to carry its option's palette name; the display tab test expects the preview entry's token. The last copy of the old position palette (`CHOICE_COLORS`) is gone, so no view can pick it up again.
