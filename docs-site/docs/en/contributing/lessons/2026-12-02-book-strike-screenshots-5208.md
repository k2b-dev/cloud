### Comparing two screenshots byte for byte read a raster rounding as a strike (#5208)

- **What happened:** "Im Zitat offen" counted as struck in the Book test of the info boxes on pull requests that do not touch Book (1440 px, Chromium).
- **Root cause:** The test took one screenshot with the strikes and one without and compared the files. The first screenshot after the port scrolled to the entry rounds the corners of its checkbox by one step in one colour channel (26 pixels, at most 1 of 255); the next one, with no style changed, does not. On the test VM two screenshots in a row differed in 10 of 12 page loads, without any strike.
- **Error class:** Two pictures taken one after the other differ, and the test names the one change it made as the reason.
- **Guard:** `book-page.browser.test.ts` takes the picture with the strikes before and after the one without; only when these two agree does the third one decide, else it takes all three again. A picture compared with another in a test needs such a control.
