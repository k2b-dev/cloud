### A test shrank the draft storage of the suites beside it

- **What happened:** A Mail integration suite that ran beside another one on the same NATS server failed with "Document storage is full". Alone, every suite passed ([#6859](https://github.com/k2b-dev/cloud/issues/6859)).
- **Root cause:** The full-log test looked for its stream by the `sync.id` metadata alone. Each run has its own Sync namespace, but the id is the same in all of them. The test therefore shrank every draft log on the server and restored only the last one it had found.
- **Error class:** A test changes a resource on a shared server that it found by a name other runs use too.
- **Guard:** Convention, no automated check: take stream names from `resources()` of the own Sync instance (`natsNames`), or compare `sync.namespace` as well as `sync.id`, before a test updates, purges, or deletes a stream. The full-log test now does the former.
