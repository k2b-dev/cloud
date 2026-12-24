### Route access descriptions can wrap

- **What happened:** A Code routes table overflowed its pane at 1440 pixels when a long title and path appeared beside the German access description.
- **Root cause:** The access cell inherited a one-line table style, so its text forced the table wider than the pane.
- **Error class:** Localized table content inherits an unbounded minimum width from `white-space: nowrap`.
- **Guard:** The access column has room for a two-line description and can wrap. The existing Assistant browser test keeps its maximum-length path/title fit assertion and row-height checks at 1440 pixels; it runs under WebKit without relaxing those assertions.
