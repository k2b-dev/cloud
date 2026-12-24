### Validate rule references against the columns that enforce them

- **What happened:** A check on a reference sum or a formula calculated on read passed schema preview, then applying it failed with a SQL error on SQLite and rsql.
- **Root cause:** Rule validation accepted numeric field types without checking whether the record table stored those fields. Generated checks referenced columns that did not exist.
- **Error class:** A valid domain identifier does not imply a stored column in the enforcing representation.
- **Guard:** Schema validation refuses non-stored rule references with code `schema` and the field identifier. Shared SQLite/rsql regressions cover preview and apply, preserve the stored schema and prove ordinary writes still work. Parser cases cover emptiness, nested conditions and numeric expressions, while keeping stored formulas and list sums valid.
