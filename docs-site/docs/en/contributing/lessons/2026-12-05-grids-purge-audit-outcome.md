### A cancelled purge left only its authorization in the audit

- **What happened:** A later preservation decision cancelled a pending record purge while its audit still showed only the earlier allowed decision.
- **Root cause:** Phase one committed the authorization audit; phase two removed a refused intent without recording the refusal.
- **Error class:** A durable authorization decision outlives a cancelled operation without a terminal audit outcome.
- **Guard:** The retention integration test commits a fixture Hold between purge phases and asserts one denial with its reason, the preserved draft and safe replay. Policy-change tests cover refusal and rollback of intent cancellation when the denial audit fails.
