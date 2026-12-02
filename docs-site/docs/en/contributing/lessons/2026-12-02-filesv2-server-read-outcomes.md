### Preserve failed server reads and report failed refreshes

- **What happened:** Files administration retried a failed initial activity read during hydration. A version-list refresh could fail silently while older versions remained visible.
- **Root cause:** A failed server snapshot was represented as missing query input, and the versions view rendered its error only when it had no rows.
- **Error class:** Hydration loses the server read outcome; retained data hides a failed refresh.
- **Guard:** Files browser and behavior tests assert that a failed SSR activity read waits for explicit retry, successful initial snapshots make no hydration request, later loads use the current row count, and version read failures remain visible. The v2-data-pattern check prevents manual busy state beside raw transports.
