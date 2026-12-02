### A second test read the URL before a same-document jump had settled

- **What happened:** the test for current cells failed in a merge group with an empty hash after Enter on a link to `#open`. It was the same race as the group action test a few hours earlier.
- **Root cause:** Playwright's `page.url()` follows navigation events, so it can trail a fragment jump inside the same document. The test read it at once.
- **Error class:** a test that reads a value an asynchronous event updates, without waiting for it.
- **Guard:** the test waits until the document's own hash is the expected fragment, and asserts that. The fix of the first race did not look for the same pattern in the other tests; a search for hash reads through `page.url()` found only this one in the v2 tests. The date picker and filter bar tests read search parameters that way.
