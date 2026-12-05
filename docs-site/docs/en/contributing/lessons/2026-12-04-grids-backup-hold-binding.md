### Check the same backup selection that cleanup removes

- **What happened:** Holds need to cover restore and backup cleanup through the production runtime.
- **Root cause:** A guard contract needs a runtime binding and an object selection that matches the protected operation.
- **Error class:** Authorization and mutation use different content scopes or transactions.
- **Guard:** A runtime test pins the backup-only binding alongside the separate schema and record bindings. Integration tests exercise active and released base/table Holds, unrelated and historical incarnations, incomplete attribution, an unbound guard, and a Hold writer waiting for cleanup. Cleanup checks and removes the same bounded selection under the base lock and one deadline. The backup binding keeps base purge closed and preserves the separate record-retention decision.
