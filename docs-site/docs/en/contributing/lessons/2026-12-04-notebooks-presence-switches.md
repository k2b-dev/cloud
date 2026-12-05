### A late presence snapshot broke the fast-switch test

- **What happened:** The reader presence integration test intermittently timed out after three fast note switches, including on unrelated UI changes.
- **Root cause:** The preceding watch could announce its participant through `notes.presence.changed` before sending its own `notes.presence.snapshot`. The test then recorded that late snapshot alongside the three new watch replies and required exactly three snapshots forever.
- **Error class:** A live update is mistaken for completion of an independent request, so a valid late reply breaks an exact event-count assertion.
- **Guard:** `packages/notebooks/src/ws-reader-presence.integration.test.ts` holds the preceding join after its real presence write until the NATS change reaches the reader. It then queues the switches and releases the join, forcing the late snapshot. The assertion checks the final three ordered replies and verifies Alice's visibility to Bob and the absence of the abandoned note's lease, without increasing the timeout.
