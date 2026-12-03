### Reserve identities across database generations and SQL entry points

- **What happened:** Restoring a Grids backup could give a new record the ID of a record created after that backup. Direct SQL inserts could also reuse a deleted record's ID, mixing history and event references.
- **Root cause:** Allocation consulted only the restored file's audit, and the lifetime rule lived in the convenience insert method rather than the generated database constraints.
- **Error class:** A durable identity depends on a replaceable snapshot or one writer's implementation.
- **Guard:** Before switching generations, restore carries the fenced generation's maximum record ID and previous reservation into the new file. A generated BEFORE INSERT trigger rejects identity reuse from SQL. Shared SQLite and rsql tests cover deletion, table recreation, guard installation and export/import; service integration tests cover repeated restores, tables absent from the backup, stale updates and event order.
