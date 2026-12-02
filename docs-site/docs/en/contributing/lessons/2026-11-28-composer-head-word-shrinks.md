### The word "An" in the composer's head shrank letter by letter

- **What happened:** At 390 px, the `@k2b/editor` Composer head showed "An" broken into single letters next to a long recipient (Mail #4614).
- **Root cause:** The head is a flex row, and every part an app puts there (a symbol, the word "An", the recipient) could shrink below its words. The short word gave way as much as the long recipient.
- **Error class:** In a flex row of a label and a value, the label shrinks too, because nothing says which part gives way.
- **Guard:** The composer's head keeps every part at its width and lets only the last part before its end (the recipient) shrink and be cut with "…". `composer-head.browser.test.ts` checks this at 390 px in Chromium and WebKit, and finds the parts by their words, so it holds for any markup.
