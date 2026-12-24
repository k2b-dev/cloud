### A Compact Header Moved When Its Action Gained Focus

- **What happened:** Hovering over the secondary action in the mail reader shifted the adjacent buttons by eight pixels. Keyboard focus caused the same shift.
- **Root cause:** A rule styled the idle secondary button with ten pixels of padding on each side. Hover and focus restored the compact default of six pixels.
- **Error class:** A visual state changes the dimensions of a control and moves nearby targets.
- **Guard:** The mail reader browser test compares the width and position of the controls at rest, on hover and on keyboard focus. It also checks the secondary fill and the gap between controls.
