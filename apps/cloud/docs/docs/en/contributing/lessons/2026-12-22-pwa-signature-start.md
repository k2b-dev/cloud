### A signature could scroll the page instead of leaving a stroke

- **What happened:** Starting a stroke just beside the signature field in the iPad preview moved the page and left the drawing empty.
- **Root cause:** Only the inset SVG claimed the first contact. The browser could start a scroll before the finger reached the field.
- **Error class:** A gesture starts outside the element that owns it.
- **Guard:** The PWA browser tests start a stroke eight pixels from the screen edge, draw downwards, and verify both strokes and the unchanged scroll position. They also check that the accepted drawing survives a canceled edit.
