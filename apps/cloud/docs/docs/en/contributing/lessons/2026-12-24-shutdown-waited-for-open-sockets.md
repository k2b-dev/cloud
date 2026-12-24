### An application waited 30 seconds for sockets it had not closed

- **What happened:** While a browser tab held a live WebSocket open, a stopping application used up its whole 30-second HTTP limit. Containers with a shorter stop time were killed before they released leases and left the registry.
- **Root cause:** Shutdown awaited `server.stop()` first and closed the sockets in the cleanup after it. Bun's stop waits for open WebSockets, so the wait could only end at the limit. A socket whose handshake ended during the shutdown, and one of an application without an access declaration, was never registered for closing.
- **Error class:** Shutdown order: a step waits for something that only a later step releases.
- **Guard:** `packages/cloud/src/_internal/define-app.shutdown.test.ts` starts a real application process, opens four kinds of real sockets and one long request, sends SIGTERM, and requires close code 1012, the finished response, the order of the cleanup steps, and an exit in a third of the limit.
