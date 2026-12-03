### Bound rebuilt import data as well as its source

- **What happened:** A SQLite input within its upload budget could produce a larger output while rebuilding search indexes and derived tables, before storage installation applied its quota.
- **Root cause:** Import validation checked only the input file size; the SQLite destination had no page limit.
- **Error class:** A bounded input expands into an unbounded derived artifact.
- **Guard:** The destination sets max_page_count from the byte budget and page size before creating tables, disables journaling for disposable private scratch data, and reports output exhaustion as import_too_large. The shared SQLite/rsql integrity suite drops the source search index, rebuilds with a non-page-aligned budget, checks the output bound and closed handles, and verifies a fresh retry against the untouched input.
