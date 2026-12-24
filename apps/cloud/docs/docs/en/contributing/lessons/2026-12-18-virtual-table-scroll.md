### Keep the scroll position restored after a virtual table mounts

- **What happened:** Returning from attachments to the notes table briefly showed the right row, then jumped to the top.
- **Root cause:** While virtual rows moved, the list saved a scroll offset of zero. A queued microtask wrote it back after navigation restored the previous position.
- **Error class:** A deferred layout correction overwrote a newer scroll position.
- **Guard:** Only restore positive offsets to compensate for a temporary reduction in scroll height. The browser tests in `virtual-table-body.browser.test.ts` and `page-swap.browser.test.ts` check a scroll immediately after a row update and the visible note after Back.
