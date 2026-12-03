### Keep file lifecycle metadata with the stored content

- **What happened:** Upload cleanup needed an explicit hash, and unused published attachments had no bounded collection path. Filename decoding also differed between JavaScript and SQLite.
- **Root cause:** Chunk storage had no upload catalog or indexed history references, while the reference format had no shared decoder.
- **Error class:** A durable object lacks the lifecycle metadata required for bounded maintenance.
- **Guard:** Stage upload metadata atomically, page collection by hash, preserve indexed live and audit references, and share filename constraints between the decoder and generated SQL. The SQLite/rsql file suite pins maintenance turns and tests expiry, paging, retained history, preview installation and parser parity.
