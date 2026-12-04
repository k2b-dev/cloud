### A record read must not shrink its value budget with table width

- **What happened:** A 215 KiB text value saved successfully, but reading or finalising its wide record failed with `sql_limit_exceeded`.
- **Root cause:** RSQL divides its SQLite value budget by the number of result columns; `SELECT *` reduced that budget below the saved field's size.
- **Error class:** Write and read representations apply incompatible resource limits to the same value.
- **Guard:** The shared SQLite/RSQL regression reads and finalises a wide record containing the original large text. The engine returns the record as one JSON result column while retaining the bounded store response.
