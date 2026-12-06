### Delayed announcements outlived their document

- **What happened:** Loading older Code runs queued a screen reader announcement that later failed with `document is not defined`, failing an unrelated test in CI.
- **Root cause:** The v2 announcer stored pending news in a module-global queue and used a global timer. Its delayed callback looked up the current global document after the originating document had closed.
- **Error class:** Deferred DOM work escaping its document lifetime.
- **Guard:** `packages/ui/test/v2-announce.behavior.test.ts` closes a document during its announcement burst and verifies that pending news neither runs after closure nor reaches a replacement document. Existing announcement browser tests preserve delivery across Workspace removal within one document.
