### The ui v2 suite outgrew its weight while its shard stayed green

- **What happened:** the unit shard of a pull request stopped at its 20-minute budget during `@k2b/ui v2`. The parent branch had passed on a faster runner, so the last change looked like the cause.
- **Root cause:** on `main`, `@k2b/ui v2` already ran 855 to 961 seconds against a weight of 672.8. That is above the cap of 810 seconds for one suite, but the cap reads the committed weight. The pull request added 28 seconds and its runner was 1.25 times slower than the parent's.
- **Error class:** a CI shard grows toward its job limit behind a stale weight (#4386, #4684).
- **Guard:** the 16 slowest files of menus, overlays, heads and form controls run as `@k2b/ui v2-controls`, and both weights come from four measured merge-queue runs. The existing check fails a unit suite weighted above 810 seconds, and a shard names each suite above 1.2 times its weight. Act on that warning before the next large test file lands. The budgets are unchanged.
