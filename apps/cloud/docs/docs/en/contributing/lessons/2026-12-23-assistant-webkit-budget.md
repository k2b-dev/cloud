### One Assistant browser file used almost the entire WebKit budget

- **What happened:** Two merge queue runs exceeded the 20-minute test budget with no failing tests.
- **Root cause:** The runner assigns whole files to shards. One file took 1,177 seconds in WebKit, more than twice its recorded weight of 547.5 seconds.
- **Error class:** A single test file outgrew the time available to its shard.
- **Guard:** Keep chat, Code and navigation in separately scheduled files. When refreshing the weights with `bun scripts/test-weights.ts`, compare each file with the 11-minute WebKit planning target. Split an oversized file before adding more shards.
