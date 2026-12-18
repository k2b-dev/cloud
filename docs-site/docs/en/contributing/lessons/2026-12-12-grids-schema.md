### apply only reviewed schema changes and preserve display edits

- **What happened:** Show removal consequences, all conversions and the actual backup decision. Bind confirmation to the checked draft and version, keep the dialog busy during a write, and guard display edits immediately. Allow configuring sums and list columns, keep the field list flat and highlight rule exceptions.
- **Root cause:** The dialog reduced a preview to one conversion and saved a fresh draft. Column controls were missing and the display guard started only after a failed save.
- **Error class:** Stale confirmation and incomplete editing state
- **Guard:** Store and browser tests cover multiple conversions, removal, editing during preview, creating a numeric column for a sum, the immediate unsaved state and the full-height divider.
