### Name observed suite overruns without failing a passing suite

- **What happened:** Two merge groups exhausted unit shard 9 during Notes after Accounts and Spaces had passed. Accounts took up to 336.0 seconds against a weight of 163.5; Spaces up to 835.1 against 504.8. The split and measured weights landed separately.
- **Root cause:** The planning guard in `run-tests.test.ts` compared the 810-second cap only with stored weights. It could not see actual elapsed time above that cap. The existing relative-drift warning did not name the planning cap.
- **Error class:** A stale planning weight hides a suite whose observed duration can exhaust later suites' shard budget.
- **Guard:** A warning names each successful sharded unit suite above the planning cap, with its elapsed time, the cap and a refresh hint. It does not change the exit code or stop the shard: Spaces varied from 557.1 to 835.1 seconds across measured runners. One exact-once file coverage test covers UI, Spaces and Notebooks, including behavior tests and bracketed routes; literal directory names are escaped in ignore-glob checks. No budgets, timeouts, limits, split scripts or weights change here.
