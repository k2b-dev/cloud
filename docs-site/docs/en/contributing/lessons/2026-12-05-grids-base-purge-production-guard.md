### Permanently deleting a Grids base always failed in production

- **What happened:** The Grids v2 trash offered "Delete permanently" for a base, but every attempt ended with `PURGE_GUARD_UNAVAILABLE` (503), "Removal is currently unavailable". Only a purge that the maintenance sweep resumed could finish.
- **Root cause:** The process start bound only the backup guard as the base guard, and it refuses every target except backup restore and cleanup. The trash and route tests installed a guard that always allows, so no test ran a base purge through the binding production uses.
- **Error class:** A test replaces the production binding of a guard, so the real path is never exercised.
- **Guard:** The start binds the guards through `installRetentionGuards`, and the runtime test pins it. The retention and trash route integration tests call the same function and purge a base through it: with holds, with periods of current and removed tables, and without either. Run against the previous binding, all four tests fail with 503. Guards that always allow remain only in tests of purge mechanics such as intents, storage failures and paging.
