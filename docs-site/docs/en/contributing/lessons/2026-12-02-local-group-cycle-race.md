### Concurrent nesting edits must share a transaction lock

- **What happened:** Two administrators could concurrently add opposite local group edges. Both edits succeeded and left a cycle.
- **Root cause:** The recursive cycle check and the insert ran without a common transaction lock. Each edit could miss the other's uncommitted edge.
- **Error class:** Check-then-write race across concurrent transactions.
- **Guard:** `localGroups.addMember` holds one PostgreSQL transaction advisory lock across the check and insert. The check uses a fresh read-committed statement after the lock wait; caller-supplied frozen snapshots fail closed. Focused integration tests hold the first edge uncommitted while attempting the reverse, verify rollback and frozen snapshots, and check human and machine HTTP 400 responses with a committed failure audit. Direct SQL and older application binaries do not participate in this application lock protocol.
