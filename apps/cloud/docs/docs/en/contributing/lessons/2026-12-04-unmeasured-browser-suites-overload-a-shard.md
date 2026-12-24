### Unmeasured browser suites overloaded a WebKit shard

- **What happened:** Merge-group WebKit shard 6 exhausted its unchanged twenty-minute budget after two browser suites took 271.3 and 403.2 seconds.
- **Root cause:** Both suites lacked measured weights and were placed together using the 11.3-second median estimate. Their actual cost displaced the remaining suites beyond the shard budget.
- **Error class:** A scheduler balances work using estimates that miss newly added expensive tasks.
- **Guard:** The existing runner warning identifies unmeasured suites that exceed their estimate; refresh weights from completed CI runs when adding browser suites. The shared planner checks the resulting shard loads against the existing eleven-minute WebKit target. This change imports maxima from both a failed run and a full green run, rather than relying only on successful observations.
