### A trash-route fixture inherited another suite's connection identity

- **What happened:** The Grids trash HTTP integration file passed in a shared shard but failed its base-purge test when run alone, because the Code-owner event binding could not be found.
- **Root cause:** The fixture selected a test database and set the Grids process identity without initializing the platform connection identity as Grids. Another suite supplied that identity in a passing shard; Code-owner deletion reads the connection identity.
- **Error class:** Test-order dependence through shared platform initialization.
- **Guard:** The fixture explicitly initializes Grids connections and asserts `connections().appId` through the public `@k2b/cloud` export before exercising routes. Run `trash-routes.integration.test.ts` in isolation to verify that its seven tests need no earlier suite; disabling the Bun transpiler cache also rules out stale module state. The `boundaries` rule keeps application tests from importing platform internals.
