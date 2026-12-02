### A titled notice put its deed below the title line

- **What happened:** A titled v2 `Notice` showed its adjacent deed 4 px below the title centre.
- **Root cause:** The deed spanned two grid rows while the title occupied only the first.
- **Error class:** Related cells use different track spans, so centring them does not align their contents.
- **Guard:** The deed aligns with the first title line using opposite block margins whose sum stays zero, preserving its grid contribution and the notice height, including when the title wraps. Phone deeds below the text retain their placement. `notice-alignment.browser.test.ts` checks every tone, band and inset, with and without a sign, in Chromium and WebKit. The full Fibel screen suite guards the approved notice heights.
