### Measure new browser flows before trusting their shard estimate

- **What happened:** WebKit shard 29 reached its 20-minute execution limit with green tests in run 46636488428 (#5014).
- **Root cause:** Two new suites shared a shard at the 11.5-second median estimate but took 352.8 seconds (Assistant) and 296.8 seconds (Spaces). The current catalog had 85 suites without measurements. The drift warning ignored unmeasured suites and held other warnings until the shard finished, hiding the cause when a later suite exhausted its budget.
- **Error class:** Unmeasured large suites silently overloading a balanced test shard.
- **Guard:** Refresh browser weights from seven recent CI runs, including the red run. The existing capacity and assignment tests enforce the refreshed plan. The runner now warns immediately when a green suite exceeds its actual planning weight by more than 20%, including median estimates for new suites; a regression test covers that case. The testing guide requires refreshing those observations before queueing. The 11-minute planning target, 20-minute execution limit and per-test deadlines stay unchanged.
