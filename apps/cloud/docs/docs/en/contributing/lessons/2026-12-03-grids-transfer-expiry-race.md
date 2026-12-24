### Expiry recovery must recheck the selected transfer

- **What happened:** Expiry recovery could overwrite an import's completed state or discard chunks after its expiry had been extended.
- **Root cause:** Recovery selected candidates before its transaction, then updated each candidate by ID without checking its current status or expiry.
- **Error class:** A background cleanup applies a stale candidate selection to mutable state.
- **Guard:** A conditional update rechecks the selected status and expiry. Chunk deletion runs only when that update succeeds, in the same transaction. Integration tests hold a database row lock, wait for the expiry update, then commit a concurrent completion or expiry extension before releasing the lock.
