### Validate imported files before installation and revoke exports with their source

- **What happened:** Import verification required an installed host database, preventing isolated worker validation. Deleting a source base left stored export chunks and live worker tokens.
- **Root cause:** Local SQLite rebuilding and host installation shared one operation, while directory deletion did not account for durable transfers.
- **Error class:** A durable operation outlives its authority or exposes a partial result.
- **Guard:** `rebuildImport` rebuilds, indexes and verifies local files, copies and recomputes one row at a time, and closes both SQLite handles in `finally` before returning the output path. The integrity suite checks its result and handle lifetime. The base-directory integration suite checks that denied deletions preserve exports and successful deletions expire ready and running exports in the directory transaction.
