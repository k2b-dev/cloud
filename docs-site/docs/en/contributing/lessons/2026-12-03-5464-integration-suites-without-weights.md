### Integration suites without a measured weight overloaded a shard

- **What happened:** The `integration (2)` shard of a pull request gate ran out of its 20-minute budget with every test passing (#5464, seen on #5455). Two new slow suites, `emergency-methods` (about 92 s) and `admin-scope-review` (about 46 s), had no entry in `scripts/test-weights.json`. On main, 148 integration suites had none.
- **Root cause:** The shard plan counts a suite without a weight at the median of the table. Nothing tied a new integration suite to a refresh of the weights, so the table fell behind as suites were added and split.
- **Error class:** A planner that falls back to an average for unmeasured work hides slow new work until a budget fails without a failing test.
- **Guard:** Check: `test-weights` under `scripts/checks/` fails when an integration suite that the shards run has no weight, and names the refresh command. The weights were refreshed from three full merge-queue runs and the slow run of #5455, and the full integration matrix follows the planner's recommendation of 7 shards.
