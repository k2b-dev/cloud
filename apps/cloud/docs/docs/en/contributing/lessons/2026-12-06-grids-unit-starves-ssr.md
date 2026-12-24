### A closed browser can be the victim of an earlier oversized suite

- **What happened:** A navigation test in SSR reported a closed page after the shard runner stopped its browser at the shared 20-minute deadline.
- **Root cause:** Grids ran before SSR and spent 1150.1 seconds against its stale 692.3-second weight. The same adjacency already existed in a green main run, where Grids took 977.3 seconds. Its monolithic unit command exceeded the 810-second planning cap and left too little time for SSR.
- **Error class:** A stale, indivisible suite consumes a shared deadline and makes the following test look flaky.
- **Guard:** `scripts/run-tests.test.ts` now includes Grids in its exact-once file-coverage and test-part exclusion checks. The existing suite-cap and shard-target tests check the refreshed partition weights. Read the runner's deadline and pace notices before treating the test interrupted at shutdown as the cause; include completed suites from failed jobs when refreshing weights.
