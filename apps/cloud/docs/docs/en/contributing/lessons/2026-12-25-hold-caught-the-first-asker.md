### A held answer stopped the page instead of the step under test

- **What happened:** The browser test of "Write large" in Mail waited 30 seconds for the caret in the large window and failed. This happened in two CI runs on one day. The message read like a lost caret, but the window had never opened.
- **Root cause:** The reply box and the large window open a shared draft with the same request. The test held that request after the draft was saved. On a slow runner the box had not asked yet, so the test held the box's own request. The box waits for that answer before it opens the window.
- **Error class:** A test holds a request that more than one part of the page makes, at a moment when it does not know who asks next.
- **Guard:** `writeOpenReply` in `mail-first-keystrokes.browser.test.ts` holds the box's request from the start and lets it go before the test holds the window's. When the caret does not arrive, the message names the element that has the focus and counts the large windows. No repository rule, because a rule cannot tell which parts of a page share a request.
