### A key pressed before the frame loaded changed the page but not what it keeps

- **What happened:** Enter on the sidebar's seam in an island worked before the chunk with the frame's behavior arrived. The sidebar narrowed, but the workspace cookie and the page's mark kept the old state, so a reload undid it. In WebKit, the same chunk's parts mounted inside a `ResizeObserver` callback, which the browser reports as a resize loop.
- **Root cause:** The seam changed the attribute itself while the function that tells the page was still missing, and nothing told the page later. The observer loaded and mounted observers of its own in its own turn.
- **Error class:** An interaction that works before its late part loads loses the effect the late part owns.
- **Guard:** `attach.browser.test.ts` holds the frame's chunk back, presses Enter on the seam, and expects the page to hear the change once the island's frame and the page's entry are there. `nav-rail.browser.test.ts` runs in WebKit and fails on every page error.
