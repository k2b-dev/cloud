### The page outline reported a shortened Back link as a layout error

- **What happened:** The phone layout test for a long Space name was disabled. The outline reported a cut label even though the link stayed inside the bar and kept its full name.
- **Root cause:** The outline allowed a shortened link only beside a heading. A pane with its own heading uses the same link on a separate line.
- **Error class:** A layout check depends on the presence of a second heading.
- **Guard:** `primitives.browser.test.ts` checks the link with and without that heading. The outline must still flag a missing title, a clipped label without an ellipsis or a label squeezed to one pixel. The Spaces test checks every item layout, including long names on a narrow phone.
