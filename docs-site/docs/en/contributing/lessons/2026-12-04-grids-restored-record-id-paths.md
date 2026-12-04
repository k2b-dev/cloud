### Record reservations must survive every generation and write path

- **What happened:** Restoring an older backup could let SQLite allocate an ID already used by the replaced generation, making a stale record link identify a different record.
- **Root cause:** A snapshot contains its own rows and audit history, not the IDs issued after that snapshot. Testing the allocator alone does not prove that restore, import, copy and caller transactions preserve its reservation.
- **Error class:** A local identifier allocator forgets identities issued outside the restored snapshot.
- **Guard:** Keep the existing monotonic record floor across the restore switch and enforce it in both the one-statement allocator and the BEFORE INSERT trigger. An integration test restores a real older backup, checks explicit and implicit caller-transaction refusals without side effects, then starts concurrent record creation. Shared SQLite and RSQL suites verify imported and duplicated floors, concurrent allocation, valid fresh caller IDs and live duplicate errors. Preserve the existing one-statement insert pin. Table incarnations identify table lifetimes; they do not replace record-ID reservations.
