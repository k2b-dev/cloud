### Preserve typed errors and resumable file maintenance

- **What happened:** An insufficient maintenance budget exposed the required size only in prose, metadata writes to missing tables threw an untyped error, and concurrent preview column upgrades could fail after another opener had already added the column.
- **Root cause:** Error information and cold-upgrade checks were treated as single-caller implementation details.
- **Error class:** A maintenance boundary loses structured refusal details or mistakes completed concurrent work for a failed upgrade.
- **Guard:** Return the required budget in `file_budget.details.bytes`, refuse unknown metadata tables with `GridsDbError`, and confirm the exact preview column exists after a failed addition. This catalog check also handles rsql's redacted duplicate-column errors. The shared SQLite/rsql suites cover both column races, unrelated upgrade failures, partial upload discard, and an extra staged block before publication. Lifecycle methods land together with their read, write, and restore enforcement; this file-maintenance slice exposes no base-trash marker.
