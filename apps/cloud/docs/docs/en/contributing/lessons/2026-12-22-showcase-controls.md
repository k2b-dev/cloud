### Long sets of example states crowded the preview controls

- **What happened:** The article example squeezed a long row of states between its view tabs and device buttons. The line chart could extend beyond the page on a narrow phone.
- **Root cause:** Each example chose its own controls and wrapping rules for the space between the tabs and device buttons.
- **Error class:** A shared toolbar leaves the width of a variable set of options to each caller.
- **Guard:** The topic, chart, and showcase browser tests check a single state menu, the space on both sides, the phone layout down to 320 pixels, and keyboard focus after a retry.
