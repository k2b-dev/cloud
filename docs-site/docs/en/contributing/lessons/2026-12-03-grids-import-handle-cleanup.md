### Import validation owns its temporary databases

- **What happened:** Grids base imports left the temporary source and rebuilt SQLite databases open after success or failure.
- **Root cause:** Validation allocated native database handles without a corresponding cleanup scope.
- **Error class:** Native resources survive a bounded operation.
- **Guard:** Each temporary database closes in a `finally` block. The shared integrity suite checks cleanup after success, invalid metadata, rejected records and a failed destination import on both hosts.
