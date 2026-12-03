### Native test clients need the runtime binding and lifecycle together

- **What happened:** `useUnitClients()` replaced the runtime module process-wide, and the module-mock check missed replacements inside imported test helpers. A regression test also showed that platform teardown did not close fixture clients installed before startup.
- **Root cause:** The helper replaced exported SQL and Redis handles without updating the runtime's private lifecycle flag. Replacing the module again in cleanup did not give those handles the native startup/teardown contract. The check matched only unindented, top-level calls in test files.
- **Error class:** Process-wide module replacement hidden in shared test helpers, with inconsistent resource lifecycle.
- **Guard:** Unit fixtures and startup now use the same internal native binding. The lifecycle regression checks teardown before startup, restoration of existing handles, and subsequent startup and teardown. `module-mocks` follows relative imports from shared test files and checks nested calls, including `.test-fixture` helpers; explicit child branches and standalone child fixtures retain their isolation boundary.
