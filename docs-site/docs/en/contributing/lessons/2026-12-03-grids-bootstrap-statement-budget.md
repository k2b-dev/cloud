### Bound private database initialization by the transport's transaction limit

- **What happened:** Adding engine-owned file tables and guards pushed the invoice base bootstrap past RSQL's 100-statement limit; larger schemas could already exceed that transport limit.
- **Root cause:** Bootstrap submitted every generated statement as one transaction, although the schema contract allows multiple tables and generated guards.
- **Error class:** A bounded transport receives an unbounded generated initialization batch.
- **Guard:** New private bases initialize in batches of at most 100 statements and write their usable format/schema marker last. The shared SQLite/rsql file suite creates and reopens a 12-table base; the full engine suite exercises the invoice schema with file guards.
