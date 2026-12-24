### Advance the deadline clock without racing filesystem latency

- **What happened:** The local-write approval regression test failed when real filesystem work exceeded its 50 ms deadline on a busy runner.
- **Root cause:** A wall-clock sleep modeled approval latency while the same short deadline also measured unrelated filesystem latency.
- **Error class:** Scheduler-dependent deadline tests.
- **Guard:** The local-move and local-write tests advance a fake timer clock through approval while keeping real file operations. They assert no active deadline during approval, two full-budget deadline schedules, completion, file contents, and timer cleanup. Real timers are restored in a finally block.
