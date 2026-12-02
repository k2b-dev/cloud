### A reload moved Book's reading position by 5 px when the fonts arrived late

- **What happened:** In CI's WebKit the test "a reload returns to where the reader was" read 1195 px instead of 1200 px. The page saved the moved position, so a reader drifted a little further with every reload.
- **Root cause:** Book put the saved position back while the fallback font stood. When IBM Plex arrived, the text above the port's edge became 5 px shorter, and the browser's scroll anchoring moved the port with the fallback font's line. The test passed whenever the fonts arrived first, so its result followed the speed of the runner.
- **Error class:** A pixel position is put back before the layout it was measured in, and the browser corrects the difference on its own.
- **Guard:** `pauseBookAnchoring` turns the port's anchoring off until the fonts are there, for at most three seconds, and gives it back when the page goes. `book-page.browser.test.ts` holds one font back until the page is live and still expects exactly 1200 px; without the pause it is red with 1195 px in WebKit. `book-reading-position.behavior.test.ts` covers a stalled font and leaving the page.
