### Keep validation context through every error boundary

- **What happened:** Record writes lost the rule name and configured message when a generated database rule rejected them, leaving callers without structured field or list-row context.
- **Root cause:** The storage decoder stopped at the first Grids code, the HTTP adapter retained only the generic error fields, and named checks did not retain the fields referenced while compiling their conditions.
- **Error class:** Transport conversion discards domain validation context.
- **Guard:** Generated rule errors carry stable identifiers, the distinct fields referenced by a named check and bounded list positions. The decoder, permission-aware service and HTTP response preserve them, and the service selects the configured rule message from its checked schema. SQLite, rsql, service and authenticated HTTP tests cover the full path, unchanged records and malformed or oversized lists.
