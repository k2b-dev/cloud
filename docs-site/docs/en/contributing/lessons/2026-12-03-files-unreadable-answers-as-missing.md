### Every answer about an unreadable entry follows the listing's rule

- **What happened:** Reads of a FreeIPA entry that a person may not read did not all follow the rule of the folder listings, which leave such entries out.
- **Root cause:** The rule lived in the listings; the per-path read checks in `packages/filesv2/src/service/index.ts` and `trash-lifecycle.ts`, and the listing cursors, answered on their own.
- **Error class:** A visibility rule enforced in one reader of a resource and not in the other ways the same resource answers (read checks, continuations).
- **Guard:** `files.integration.test.ts` checks that reading an unreadable and a missing entry answers alike, and that a folder that may not be passed refuses both alike; `trash-lifecycle.test.ts` does the same for the trash, its restore and a resumed restore; `browsing.test.ts`, `trash-lifecycle.test.ts`, `discussion-capabilities.test.ts` and `sharing.integration.test.ts` check that a cursor opens only for its listing and reader and not when changed.
