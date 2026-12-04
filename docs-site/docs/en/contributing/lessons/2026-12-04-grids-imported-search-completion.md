### Derived search indexes need fresh storage provenance after import

- **What happened:** An imported Grids base remained searchable, but RSQL refused storage completion with `fts_residue`, including imports of protected exports.
- **Root cause:** Importing executable search segments does not establish how their older contents were stored. Opting in after import cannot replace those segments.
- **Error class:** A derived index carries unverified storage history across a copy boundary.
- **Guard:** Recreate derived search tables under FTS protection on the unpublished import copy and require storage completion before publication, including resumed publication. Remove and restore dependent search triggers in the same transaction: RSQL validates the schema after each DDL statement, so every intermediate schema must also be valid. Derive batching from the existing transaction limit. Integration tests preserve records, searchable list values, audit images and table identities; a refused completion keeps the destination private and retryable. Never bypass storage residue checks or use an index rebuild to erase retained domain history.
