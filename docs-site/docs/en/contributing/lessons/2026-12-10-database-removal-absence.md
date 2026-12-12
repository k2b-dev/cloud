### Database removal needs an explicit absence result

- **What happened:** An endpoint 404 could complete a database deletion job and clear its placement even though the database still existed.
- **Root cause:** Removal accepted every HTTP 404 instead of requiring the namespace-specific error code.
- **Error class:** A transport status substitutes for domain completion evidence.
- **Guard:** Retention integration tests exercise the real adapter against namespace absence, endpoint and table 404 responses, and other failures. Only HTTP 404 with `namespace_not_found` completes the job, records completion, and clears placement. Grids removal tests enforce the same distinction.
