### Offline SQL compilation needs an initialized client

- **What happened:** Seven Grids query compiler and template tests failed with "sql used before platform start" when no test infrastructure was configured. The same failures reproduced on main.
- **Root cause:** The infrastructure preload initializes platform clients only when a test target is configured. Grids also constructs native SQL fragments in offline tests, so its client remained the pre-start placeholder.
- **Error class:** A test omits the initialization needed by an offline operation.
- **Guard:** The Grids preload initializes the platform against the shared fixture's closed loopback targets when no infrastructure is configured. The existing SQL compiler and template tests exercise fragment construction without opening a connection; integration suites retain their explicit targets.
