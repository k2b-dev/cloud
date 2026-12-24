### Shared text readiness left its mutexes unprepared

- **What happened:** The first document admission or snapshot acquisition created a NATS stream even after the application awaited the shared text log's readiness.
- **Root cause:** `sharedText.ready()` prepared the topic and lifecycle store but never declared its lazy writer and admission mutexes. Cloud could only prepare resources already declared by the application.
- **Error class:** A readiness boundary leaves its own lazy request dependencies unprepared.
- **Guard:** `ready()` now awaits both owned mutexes. A real NATS integration test meters `STREAM.CREATE` after readiness and requires the first writer and admission operations to create no stream. The guard fails on the previous implementation. Applications keep using the public readiness boundary.
