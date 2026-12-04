### Record identifiers outlive their rows

- **What happened:** Deleting the highest Grids record or recreating its table allowed the next insert to reuse its ID and mix two records' history.
- **Root cause:** SQLite allocated an ID from the live table while the audit retained identifiers for removed records.
- **Error class:** A durable identifier is allocated from state with a shorter lifetime.
- **Guard:** Inserts allocate above both the live and audit maxima in the same statement. The shared schema-change suite checks deletion and table recreation against SQLite and rsql, including unchanged history for the original ID.
