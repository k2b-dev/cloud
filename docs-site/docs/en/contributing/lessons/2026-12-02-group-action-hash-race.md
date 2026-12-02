### A test read the URL before a same-document jump had settled

- **What happened:** the group action test pressed Enter on "Show workshops" and read the hash at once. On a CI runner it still saw "#people" from the previous case, which blocked a release run.
- **Root cause:** Playwright's `page.url()` follows navigation events, so it can trail a fragment jump inside the same document. The test also kept the previous case's hash, so a stale value looked like a wrong one.
- **Error class:** a test that reads a value an asynchronous event updates, without waiting for it, and without resetting the state the previous case left.
- **Guard:** `group-action.browser.test.ts` clears the hash before each case, waits until `location.hash` is the expected fragment, and then asserts it. Every assertion stays, and no timeout was raised.
