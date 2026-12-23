### One unmeasured suite tilted the integration shards

- **What happened:** One integration shard needed 17 to 19 minutes in six of nine runs, while the others mostly needed 11 to 15. On a pull request, a shard on a runner 2.5 times slower than usual then reached the 20-minute budget with every finished test green.
- **Root cause:** The Mail account job suite takes 199 seconds, but it had no measurement, so the plan counted it as 11 seconds. Fifty-nine integration suites were missing from the table, and the shard's warning did not lead to a refresh.
- **Error class:** A plan built on estimates keeps its error until somebody measures.
- **Guard:** The integration weights are measured again from five recent runs, and seven shards now need 14.3 minutes at most. Nothing new can catch this before a run, because a suite's time is unknown until CI has run it. The shard's warning names the suite and its real time: refresh the table when it says more than ten times the estimate. The slow run is left out, because it slowed every suite of one shard alike and says nothing about their weights.
