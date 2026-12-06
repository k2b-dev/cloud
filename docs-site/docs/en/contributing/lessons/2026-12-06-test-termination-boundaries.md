### Cleanup needs its own deadline and current resource ownership

- **What happened:** Review of #5850 found that Bun's default five-second hook timeout could hide the fixture's own timeout diagnostic, and a PID reused by another database could receive a stale termination request.
- **Root cause:** The outer watchdog and the inner deadline used the same duration even though their clocks started separately. The termination statement trusted an earlier PID snapshot without rechecking the database.
- **Error class:** A watchdog masking its task's failure; stale resource ownership at a destructive operation.
- **Guard:** The cleanup hook allows ten seconds around the fixture's unchanged five-second deadline (the eight-backend VM regression measured at most 1,224.74 ms). `scripts/fixtures/lingering-test-work.integration.test.ts` checks that a backend whose current database differs from its stale snapshot survives. Termination and the failure recheck both require PID and database membership.
