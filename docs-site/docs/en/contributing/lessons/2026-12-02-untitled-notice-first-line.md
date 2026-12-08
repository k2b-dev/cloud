### An untitled notice aligned its sign with an empty grid row

- **What happened:** An untitled v2 `Notice` put its text above its sign and deed. A wrapped message aligned the sign with the paragraph or the phone's deed instead of its first line.
- **Root cause:** The sign and deed spanned two grid rows while the text occupied only the first. The band's minimum height stretched an empty second row.
- **Error class:** A layout keeps the track spans of an optional heading after that heading is absent.
- **Guard:** Untitled notices use one text track. The sign and adjacent deeds align with its first line; a phone deed below the text has its own track. `notice-alignment.browser.test.ts` checks all four tones, band and inset, short and wrapped text, with and without signs and deeds at 1440 and 390 px in Chromium and WebKit. Existing demo-screen pins protect titled notices.
