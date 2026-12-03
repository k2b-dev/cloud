### Two answers told an unreadable entry apart from a missing one

- **What happened:** Below a folder the person may read, Files answered a FreeIPA entry they may not read with 403 and a missing one with 404, and folder listing cursors carried Filegate's own continuation in plain base64.
- **Root cause:** `authorizedPath` in `packages/filesv2/src/service/index.ts` kept the leaf permission refusal as `forbidden`, while the listings already left such entries out; `browsing.ts` and the trash encoded their cursors without sealing them.
- **Error class:** A rule about what a person may see, applied to one answer of a resource but not to its other answers (status codes, cursors).
- **Guard:** `files.integration.test.ts` checks that an unreadable and a missing entry answer alike below a readable folder and alike below one that may not be passed; `browsing.test.ts` and `trash-lifecycle.test.ts` check that cursors are sealed, bound to their listing, and do not open when changed.
