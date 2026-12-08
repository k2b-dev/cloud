### A test read the address before the link had landed

- **What happened:** `virtual group action at 390, grid=false` failed once in CI with an empty hash where `#group-2` was expected, and passed on rerun and on the test VM. The test pressed Enter on a group head's link and read `page.url()` straight away.
- **Root cause:** `keyboard.press` returns when the key events are sent, not when the link's navigation has changed the address. On a busy runner the read came first.
- **Error class:** A browser test asserts the result of a navigation that a key or click started without waiting for it.
- **Guard:** The test waits with `page.waitForURL((url) => url.hash === href)` before it compares, as `data-table-focus.browser.test.ts` does. A check of an address after a press waits for the address first.
