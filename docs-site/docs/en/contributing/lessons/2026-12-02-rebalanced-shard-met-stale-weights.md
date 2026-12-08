### A split suite moved two stale suites into one shard

- **What happened:** after `@k2b/ui v2` was split, the new plan put `@k2b/cloud-app-accounts` and `@k2b/cloud-app-spaces` into one unit shard. Both run about twice as long as their weights, so the shard used its 20 minutes and two merge groups failed in `@k2b/notes-site`.
- **Root cause:** accounts ran 336 seconds against a weight of 163.5, and spaces 826 to 835 seconds against 504.8, which is above the 810-second cap for one suite. The warnings named both suites, but their weights stayed, and they had stood in different shards until the plan changed.
- **Error class:** a CI shard grows toward its job limit behind a stale weight (#4386, #4684, #5152).
- **Guard:** both weights come from measured runs, and spaces runs as a `calendar` and a `rest` part. The runner test covers the parts of spaces. Before a split changes the plan, read the suites the shards already warn about: each suite above 1.2 times its weight is a candidate for the next overrun.
