### A silent packed-consumer child exhausted a unit shard

- **What happened:** The UI packed-consumer check made no visible progress for over 293 seconds after the UI tests passed, until the shard exhausted its budget. Green checks took about 10 seconds.
- **Root cause:** The UI command wrapper called `Bun.spawnSync` without a timeout. Any stuck child could block the entire check; the CI log does not establish which command or network operation stalled.
- **Error class:** A child process without a deadline consumes its parent's entire execution budget.
- **Guard:** A real hanging-child test requires a native timeout and forced kill before launching, then checks the named timeout failure. Companion tests preserve partial output and distinguish ordinary failures. UI pack and smoke commands use the existing 120-second CI install bound; UI installation reuses the shared bounded install policy and its stall-only retry tests. No shard budget or dependency-age policy changes.
