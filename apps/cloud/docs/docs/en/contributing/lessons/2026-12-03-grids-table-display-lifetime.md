### Remove table display settings with their owning table

- **What happened:** Removing and recreating a table could reuse the removed table's display settings.
- **Root cause:** Table removal deleted `grids_views` rows but retained the `display:<table>` entry in `grids_meta`.
- **Error class:** Dependent metadata outlives the domain object that owns it.
- **Guard:** The schema change deletes the exact display key in the table-removal transaction. The shared SQLite/rsql schema suite verifies removal, recreation and preservation of other display keys. Trusted metadata writes use the engine's actor/schema/retired-generation frame; tests cover atomic rollback, context cleanup and the absence of record-audit entries.
