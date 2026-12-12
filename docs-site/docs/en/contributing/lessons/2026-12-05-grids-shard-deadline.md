### A shard deadline can look like a browser crash

- **What happened:** Grids tiles tests lost their browser during navigation or layout measurement in two unrelated CI runs.
- **Root cause:** The unit shard reached its 20-minute execution limit and the runner terminated its descendants, including Chromium. Stale Files and Grids suite weights had placed more measured work on the shard than its plan showed. The browser errors followed the termination annotation within milliseconds.
- **Error class:** Stale test weights hide shard overload behind a downstream browser failure.
- **Guard:** No new automated freshness check, because source-only planning cannot observe runner wall time and runtime variation alone must not fail passing tests. The existing over-20% suite-drift warning already identified Files; maintainers must refresh those measurements with `scripts/test-weights.ts`. Existing planning tests check the resulting shard assignment, and the unchanged 20-minute limit stops overload. Check its termination annotation before diagnosing a closed page as a browser crash.
