### A short table left a gap below its footer

- **What happened:** A footer aligned with the bottom of its pane still sat hundreds of pixels above the bottom of the workspace on a phone.
- **Root cause:** A stacked split sized both panes to their content even when the second one moved into a drawer.
- **Error class:** A child aligns correctly inside a container that no longer fills its available space.
- **Guard:** `pane-bar-foot.browser.test.ts` measures the footer against the workspace before and after the browser takes over. It checks a short and a scrolling table on a phone and in a narrow desktop split.
