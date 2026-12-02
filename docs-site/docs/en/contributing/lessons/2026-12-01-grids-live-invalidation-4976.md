### A record event must not invalidate a schema preview

- **What happened:** A record save refetched a configuration screen and dismissed its open schema-change preview.
- **Root cause:** The base subscription refetched its whole screen for every event, including events unrelated to its schema.
- **Error class:** Unscoped live invalidation performs reads per message and resets unrelated interaction state.
- **Guard:** `frontend/v2/restore-live.browser.test.ts` sends a record event with a schema dialog open, verifies no data reads and an intact dialog, and checks the advanced replay cursor after reconnect. Screens refetch for restore events; settings and configuration also refetch for schema changes. Snapshot resync remains a covering read.
