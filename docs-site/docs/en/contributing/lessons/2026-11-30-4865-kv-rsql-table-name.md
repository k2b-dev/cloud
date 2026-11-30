### Check database helpers against the storage backend

- **What happened:** The key-value helper worked in local SQLite but RSQL rejected its table with `sql_forbidden`.
- **Root cause:** RSQL reserves names beginning with an underscore. The helper had selected `__code_kv` without exercising its lazy creation against RSQL.
- **Error class:** Storage backend contract mismatch.
- **Guard:** The helper uses `code_kv`, reserved by the Code SDK, and the RSQL integration test exercises creation, reads, pagination and export through the generated SDK.
