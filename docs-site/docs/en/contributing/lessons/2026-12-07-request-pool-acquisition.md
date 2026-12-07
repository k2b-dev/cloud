### A statement timeout does not bound a wait for a pool connection

- **What happened:** A request query remained queued after disconnect and beyond both its connection and statement timeout. Releasing the exhausted pool then executed it.
- **Root cause:** Plain queries used the native pool queue without propagating the request signal or bounding the wait. Connection timeout applies to connecting, while statement timeout starts after acquisition.
- **Error class:** A bounded operation leaves an earlier resource-acquisition queue unbounded.
- **Guard:** `request-sql-pool.integration.test.ts` exhausts shared and owned pools and proves bounded overload, cancellation without late writes, native Promise compatibility, background isolation, streaming behavior and unchanged SQL counts. `request-sql-app.integration.test.ts` exercises API, CLI-through-API and SSR overload through `app.start()`, plus the gateway's public-storage entrypoint. The existing request-budget integration test retains its two-statement pin with acquisition protection enabled.
