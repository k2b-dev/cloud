### Audit attribution follows the request identity

- **What happened:** A request made by a service account could attribute a Grids v2 change to the person whose grants authorized it.
- **Root cause:** The engine actor was derived from `accessSubject` instead of `actor` in record, schema and restore writes.
- **Error class:** Authorization subject and execution identity are conflated at a storage boundary.
- **Guard:** The v2 finalization integration suite uses different request and authorization identities and checks stored stamps and history attribution. The shared conversion now accepts only `RequestActor`.
