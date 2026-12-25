### A test filter that matched nothing reported a passed run

- **What happened:** `bun run test --filter <name>` with a mistyped or old name ended with "All 0 test suites passed" and exit code 0. A documentation page showed three such commands.
- **Root cause:** The runner narrowed the suites by each filter and never asked whether a filter had matched anything.
- **Error class:** A selection by name that finds nothing counts as success.
- **Guard:** `scripts/run-tests.ts` ends the run when any `--filter` matches no suite of the selected kind, and `scripts/run-tests.test.ts` runs the runner with such filters.
