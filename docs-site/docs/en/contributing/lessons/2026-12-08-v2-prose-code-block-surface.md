### A long line in a v2 code block made the whole page scroll sideways

- **What happened:** In v2 `Prose`, a fenced code block was plain text without a surface of its own, and a line longer than the column (a JSON payload, a URL) pushed the page wider than the screen. At 390 px a 190-character line made the page about 1480 px wide, so the whole screen scrolled sideways.
- **Root cause:** The v2 stylesheet gave Prose's `pre` the mono face but no surface and no overflow. A `pre` keeps its lines, so its content set the width of the page.
- **Error class:** A block that keeps its lines without wrapping (`white-space: pre`) has no scroller of its own, so its longest line widens the page instead of the block.
- **Guard:** `packages/ui/src/v2/prose-code.browser.test.ts` renders a code block with a 200-character line at 390 and 1440 px and needs the page as wide as the screen, the block scrolling, the code surface, and inline code unchanged.
