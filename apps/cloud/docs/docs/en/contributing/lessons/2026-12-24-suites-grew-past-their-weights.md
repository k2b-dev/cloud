### Suites grew past their weights and the shard filled up

- **What happened:** The unit shard with `@k2b/cloud-app-notebooks rest` took 15.8 to 19.2 minutes in the merge queue, with a budget of 20. One slower runner would have removed a green pull request from the queue.
- **Root cause:** The suite was planned at 527 seconds and took 648 to 855. One of its files builds the whole app, and 55 of the 70 seconds of that build went into compressing one file after the other. Nobody refreshed the table, because the importer took the slowest of the selected runs: one slow runner made twelve suites look three to six times as long as they are.
- **Error class:** Stale aggregate timing hides suite growth and exhausts a shared execution budget.
- **Guard:** The importer takes the median of the selected runs, so a refresh is safe with a slow run among them. The five suites above or next to the 810-second cap are split, and so is the WebKit file above its target. The runner test that counts every file exactly once now covers `packages/cloud` and the documentation too. The build compresses one file per core.
