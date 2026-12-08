### A linked status lead was cut with room to spare

- **What happened:** A `StatusRow` lead with `href` ended with "…" although hundreds of pixels were free; its "›" had no type role, and the row clipped 4 px of the link above and below.
- **Root cause:** The link takes 4 px of target on each side with a negative margin, so its place is 8 px narrower than its box; `max-width: 100%` took those 8 px from the words. The lead clipped its overflow, and with it the target and the focus ring.
- **Error class:** A box grown by negative margins is limited to the width of its place without them.
- **Guard:** `number-links.browser.test.ts` draws linked leads with room at 1440 and 390 px in both engines and runs the layout check; before, only a lead too long for its row was drawn.
