### A failed server read is also an initial query result

- **What happened:** Some Core queries retried failed server reads immediately after hydration. Later reads kept old content visible or replaced it with placeholders of an unrelated size.
- **Root cause:** A missing successful SSR snapshot was treated as permission to load on mount, and query activity was not connected to the result's loading presentation.
- **Error class:** Hydration loses the server's read outcome; subsequent reads lose the result's shape.
- **Guard:** Core browser tests assert no hydration GET for successful and failed SSR reads, explicit retry after an SSR failure, stable table height and the current list row count during refresh. Interaction-only queries declare `enabled`. Shared List/Row, Prose and SkillDiff geometry gaps remain tracked by #5101 and #5096.
