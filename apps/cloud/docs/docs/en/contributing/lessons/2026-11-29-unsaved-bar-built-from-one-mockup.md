### The UnsavedBar was built from one mockup, not from the approved settings frames

- **What happened:** The first `UnsavedBar` (#4654) was a dark bar reading "1 Änderung". The approved settings frames (Spaces v6, the v2 parts board) show a light card with a warning dot and "**1 change** not saved". W3 found the gap when the Spaces settings adopted the bar.
- **Root cause:** The bar followed the one mockup at hand (Gustav's settings, which drew it dark), and nobody checked it against the other frames that already showed the same part.
- **Error class:** A shared primitive was taken from one consumer's mockup instead of from every approved frame that draws it, so the default looked right for one app and wrong for the rest.
- **Guard:** `unsaved-bar.browser.test.ts` pins the look of the approved frames at 1440 and 390 px: the bar's surface is the pane's surface, the dot has the warning colour, the count is bold before "nicht gespeichert", and the count is never cut. A primitive's default comes from all approved frames that show it; the pull request shows the side by side.
