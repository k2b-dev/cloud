### New-object defaults must not block cleanup of existing data

- **What happened:** Lowering the storage quota for newly created Grids bases could strand larger, unused files in older bases during every scheduled cleanup pass.
- **Root cause:** The worker capped its maintenance byte budget with `grids.v2_base_bytes`, although existing bases retain their own storage quota. A stored file larger than the new default therefore raised `file_budget` forever.
- **Error class:** A creation default is incorrectly treated as a limit on existing resources.
- **Guard:** Cleanup may retry once with the engine's exact `requiredBytes` for already stored blocks. A unit guard reproduces the failure after lowering the new-base default, and an integration guard cleans a file larger than the valid one-MiB new-base minimum. Existing SQL statement pins remain unchanged.
