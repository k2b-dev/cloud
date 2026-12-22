### Retry stopped working after Back failed to open a mailbox

- **What happened:** Returning to another mailbox could fail once and leave a Retry action that did nothing.
- **Root cause:** Restoring the confirmed URL aborted the failed traversal. Its own abort handler then invalidated the retry. Reusing the failed link also left the next attempt tied to an expired signal.
- **Error class:** A navigation invalidates its own recovery path.
- **Guard:** `mail-v2.browser.test.ts` fails one mailbox read with HTTP 503, retries the same history entry and goes Forward again. The test checks the address and the visible mailbox throughout.
