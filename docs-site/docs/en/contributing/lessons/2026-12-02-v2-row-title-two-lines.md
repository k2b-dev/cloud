### Row titles grew without a limit or broke normal words

- **What happened:** Long titles of one- and two-line Rows grew without a limit or broke normal words.
- **Root cause:** Ordinary titles used unlimited wrapping with `overflow-wrap: anywhere`.
- **Error class:** Inconsistent text overflow rules across variants of one component.
- **Guard:** `row-title.browser.test.ts` measures the two-line cap, word boundaries, the unchanged one-line title of a three-line Row, and full hints at desktop, tablet and phone widths; `server-markup.test.ts` pins the full accessible name and hint before hydration.
