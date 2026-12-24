### Unbounded cleanup can hide a failed test

- **What happened:** An integration shard failed, but its cleanup ran until the job timeout. The job ended as cancelled and its test log could not be retrieved.
- **Root cause:** Steps with `always()` had no step timeout and printed complete container logs. The job timeout cancelled the whole job while cleanup was still running.
- **Error class:** Unbounded failure diagnostics and cleanup obscure the original failure.
- **Guard:** The `ci-cleanup-timeouts` repository check requires a positive step timeout on every workflow step conditioned on `always()` or `failure()`, including compound conditions. Cleanup and diagnostic steps tolerate errors and print bounded container logs.
