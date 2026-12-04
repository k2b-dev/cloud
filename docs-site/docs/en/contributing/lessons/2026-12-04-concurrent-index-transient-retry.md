### Retry transient failures of background index builds

- **What happened:** A concurrent AI sidebar index build could lose a startup deadlock to Assistant's foreign-key migration. Queries continued without the index until Core restarted.
- **Root cause:** The builder retried a busy build but treated PostgreSQL deadlocks (`40P01`) and unavailable locks (`55P03`) as terminal failures. Removing the invalid index did not schedule another attempt in the running process.
- **Error class:** A background optimization treats transient lock contention as a permanent loss of performance.
- **Guard:** `concurrent-index-transient.integration.test.ts` injects real PostgreSQL errors during an index scan and invalid-index cleanup, requires a valid replacement index after a transient failure, and checks that repeated deadlocks stop after three attempts with no invalid index or pending retry. A permanent SQL error still fails after one attempt. A paused retry must leave a one-connection pool available for resume work. Retries keep the existing table lease and use two pauses of one and two migration lock-wait windows (2 s and 4 s), waiting for background work to resume before retrying.
