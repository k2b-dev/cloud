### Opening a converted Grids base with an older reader changed its storage layout

- **What happened:** An older process opened a converted base successfully but changed its file layout back to version 3 and created an empty table for the file blocks.
- **Root cause:** The older reader treated any layout other than version 3 as an incomplete installation. It wrote the installation marker before reading the records.
- **Error class:** A stale reader starts an incompatible migration.
- **Guard:** New and converted bases reject the first write of the old installer. The portable export removes this guard when it restores the embedded blocks. The tests in `file-migration.test.ts` exercise both creation paths, check the original bytes after a rejected write, and reopen the portable export.
