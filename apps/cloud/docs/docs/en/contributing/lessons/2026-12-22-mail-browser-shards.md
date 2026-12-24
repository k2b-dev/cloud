### Keep the mailbox and composer independently schedulable

- **What happened:** A WebKit shard ran out of time while testing table expansion. The mailbox suite had already taken 733.2 seconds, more than the planning target for one shard.
- **Root cause:** Scheduling treated the mailbox as one 230.5-second file. New tests for composing, replying and reading drafts could only run on that same worker.
- **Error class:** A growing browser suite exceeds the capacity of an individual test shard.
- **Guard:** The mailbox and composer now run as separate suites with the same fixtures. A comparison of test names and counts covered all 171 cases. The initial weights split the observed WebKit time by each group's share of the original local run. The runner checks the shard budget and reports suites that outgrow their estimates.
