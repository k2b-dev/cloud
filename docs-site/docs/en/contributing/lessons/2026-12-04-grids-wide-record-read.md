### A record read must not shrink its value budget with table width

- **What happened:** A 215 KiB text value saved successfully, but reading or finalising its wide record failed with `sql_limit_exceeded`.
- **Root cause:** RSQL divides its SQLite value budget by the number of result columns; `SELECT *` reduced that budget below the saved field's size.
- **Error class:** Write and read representations apply incompatible resource limits to the same value.
- **Guard:** Shared SQLite/RSQL regressions read and finalise the original large text, exercise the supported field limit including nulls and nested values, and page through history snapshots over 512 KiB. Records and history use one JSON result column. The field limit reserves the actual system and finalization columns within the store's column budget; create, import and restore reject oversized schemas. The bounded store response and read-round-trip pin remain in place.
