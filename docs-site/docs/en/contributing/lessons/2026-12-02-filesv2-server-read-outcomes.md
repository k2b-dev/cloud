### Preserve failed server reads and report failed refreshes

- **What happened:** Files administration retried a failed initial activity read during hydration. A version-list refresh could fail silently while older versions remained visible. Sharing one mutation across independent download or revoke buttons also dropped a second action while the first was running.
- **Root cause:** A failed server snapshot was represented as missing query input, the versions view rendered its error only when it had no rows, and independent rows shared one mutation's concurrency limit.
- **Error class:** Hydration loses the server read outcome; retained data hides a failed refresh; a shared mutation silently drops independent actions.
- **Guard:** Files browser and behavior tests assert that a failed SSR activity read waits for explicit retry, successful initial snapshots make no hydration request, later loads use the current row count, pagination uses the last page's count, and version read failures remain visible. Browser tests hold two downloads or revocations open and require two requests. The v2-data-pattern check prevents manual busy state beside raw transports.
