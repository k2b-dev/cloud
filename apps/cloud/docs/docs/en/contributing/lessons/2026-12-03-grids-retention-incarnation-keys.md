### Reused table names cannot inherit retention settings

- **What happened:** A removed Grids table's replacement could inherit its policy and holds because both used the reusable table name as their key.
- **Root cause:** A display and route identifier stood in for the lifetime of the protected contents.
- **Error class:** Reused identifiers transfer protection or permission to unrelated contents.
- **Guard:** Policies and holds bind to `(base_id, table_id)` using the engine's incarnation UUID. Mutations validate the active UUID under the base lock. Integration tests remove and recreate a namesake, reject stale writes and verify independent policy selection after backup restore. UUID cursors and hold filters preserve the same identity without per-row engine reads.
