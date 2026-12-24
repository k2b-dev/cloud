### A vertical stroke moved the signature sheet

- **What happened:** Drawing with a mouse in a narrow window moved the signing surface and canceled the stroke.
- **Root cause:** The sheet took pointer capture from the drawing surface as soon as the pointer moved vertically. Disabling dismissal still allowed the sheet to move.
- **Error class:** A parent drag gesture takes over a child's continuous input.
- **Guard:** `signature.browser.test.ts` draws a vertical stroke with a mouse in a tablet viewport without touch emulation. It checks the sheet position during the stroke and the accepted drawing after release.
