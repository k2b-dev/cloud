### Changing one destination restyled an entire list

- **What happened:** Switching folders changed the destinations of the visible links. A single link update took around 18 ms in a Chromium trace, even with a virtual list.
- **Root cause:** A relational CSS selector tested the `href` attribute of a linked figure. Retargeting an unrelated link invalidated ancestors of that row. The style only needed to know whether the figure was a link.
- **Error class:** A high-frequency attribute change triggers document-wide style work.
- **Guard:** `number-links.browser.test.ts` checks that the styles use no direct `href` attribute test in `:has()`. It also verifies keyboard access, clipping and target sizes. Use `:any-link` when only the presence of a link matters.
