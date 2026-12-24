### A virtual list in WebKit came back to the wrong row after a search closed

- **What happened:** In Mail, closing a search should bring the conversation list back to its stored place (row 120).
  In WebKit, the list stopped near row 41 instead. Chromium was not affected. The two Mail tests for this case
  failed in WebKit on every head of #6020 before anyone noticed.
- **Root cause:** A restore step in `packages/ui/src/v2/behavior/virtual.ts` sets the stored offset. It then draws the
  new window and keeps the scroller's `scrollTop` for `sync` to put back. While the window is written anew, WebKit
  clamps `scrollTop` to a height in between. The step therefore kept the clamped value, not the one it set, and
  `sync` put that value back.
- **Error class:** An offset is read back from the scroller in the middle of a DOM rewrite and then treated as the
  intended position.
- **Guard:** The restore step now keeps the offset it set, as the row-keeping effect beside it already did. The two
  "a search that closes" tests in `packages/mail/src/frontend/mail-v2.browser.test.ts` run in the WebKit shards of
  `gate`.
