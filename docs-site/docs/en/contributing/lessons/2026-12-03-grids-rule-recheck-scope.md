### Recheck only tables whose constraints can change

- **What happened:** Editing one table scanned records in every other table during schema preview and commit. The record-error OpenAPI schema also rejected list-row positions that the engine decoder accepts.
- **Root cause:** The schema planner queued every existing table for validation, and the transport limit drifted from the decoder's one-million-row bound.
- **Error class:** Unbounded work over unaffected data and transport validation drift.
- **Guard:** A shared SQLite and rsql regression checks preview and commit SQL independently for changed-table validation and absence of unrelated scans. An HTTP integration assertion pins the generated OpenAPI row maximum to 1,000,000.
