### Speed test figures ran out of their columns

- **What happened:** At window widths such as 768 and 1024 px, "3900 Mbit/s" ran into the next column, and the hint beside the terminal stood in a strip about 100 px wide.
- **Root cause:** The layout changed only at a pane width of 600 px, although four columns beside the 340 px side hold four digits only from about 890 px. The browser tests looked at 390 and 1440 px, on either side of the broken range.
- **Error class:** A layout limit that no one measured against the longest content, and tests at two comfortable widths.
- **Guard:** The pane's browser test walks its widths from 320 to 1440 px with fixed readings of up to four digits and fails when a figure leaves its column or the hint gets a strip.
