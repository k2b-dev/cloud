### Board dots ignored the option's own colour

- **What happened:** The Grids board coloured each column's dot and phone strip chip by the option's position in a fixed palette, while the card's status menu already showed the option's own colour. One option had two colours on the same screen.
- **Root cause:** The board kept its own position-based tone after options gained their own colours, and no test compared the colours that the head, the strip and the menu render.
- **Error class:** A second colour source for the same option.
- **Guard:** The board browser test reads the computed dot colour in each column head, in the phone strip and in the card's menu, and expects the colour that the field defines for that option, or grey for an option without one.
