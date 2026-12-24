### Virtualizing a list of conversations moved its text and dividers

- **What happened:** Switching from a regular list to a virtual list changed the vertical position of both lines and shortened each divider.
- **Root cause:** A virtual row with a lead drew the divider in an extra grid track. A regular row used its bottom border.
- **Error class:** A rendering optimization changes the geometry of the content.
- **Guard:** `virtual-list.browser.test.ts` compares the two text positions and the bottom border of a virtual row with `fullDividers` against the same row in a regular list on desktop and phone.
