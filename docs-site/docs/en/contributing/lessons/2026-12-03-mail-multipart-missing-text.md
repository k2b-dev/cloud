### A complete HTML message had no text for the CLI or search

- **What happened:** `cld mail cat` kept printing “Body not loaded yet” for messages with an exact stored source and one HTML part, even though hydration was complete.
- **Root cause:** MailParser does not derive text from HTML inside `multipart/alternative` when the plain-text alternative is absent or empty. Mail persisted that incomplete text projection as complete, and complete messages never entered hydration again. Sanitized fixtures reproduce this state; the affected production messages were not accessed.
- **Error class:** A successful parser result was mistaken for a complete consumer projection, and a terminal success state blocked repair.
- **Guard:** `packages/mail/src/service/message-multipart.integration.test.ts` checks source-to-reader text, parts and indexing across folded headers, boundary forms, line endings and nested related parts, plus bounded legacy repair, failed-source retry and the healthy-read SQL budget. `packages/mail/src/cli.test.ts` checks failed, empty and retried text reads.
