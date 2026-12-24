### Exercise operation policies at the HTTP entry

- **What happened:** Two HTTP operations stopped accepting credentials that were supported before a permission refactor.
- **Root cause:** Adapter parity tests covered the operation policies but missed which policy each route selected.
- **Error class:** Transport wiring selects a different policy from its domain operation.
- **Guard:** HTTP regressions exercise the real routes, permission adapter and database mutations for browser and phone credentials. They check both accepted and denied operations and pin one grant statement per successful entry.
