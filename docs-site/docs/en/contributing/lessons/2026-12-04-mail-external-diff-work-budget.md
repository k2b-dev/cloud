### Shared draft editing must budget work rather than scheduler pauses

- **What happened:** A small signature or template edit on a shared Mail draft could be refused when a busy device paused the thread. The proposal remained recoverable, but acceptance depended on device load.
- **Root cause:** A synchronous character diff counted elapsed wall time, including preemption, against a one-frame timeout.
- **Error class:** A local work budget mistakes scheduler delay for algorithmic complexity.
- **Guard:** A real two-device WebSocket/Postgres/NATS integration test stalls the device’s diff clock, merges both external edits, verifies durable content and pins zero SQL for edits and delivery. Bounded-work tests cover 4 Ki, 64 Ki and 2 Mi inputs, adversarial replacements and Unicode boundaries; client and browser tests retain explicit proposal recovery after a compile failure.
