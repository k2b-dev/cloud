### A short delivery lock needs a short retry

- **What happened:** A second delivery or schema change could postpone a pending record event until the 30-second safety sweep.
- **Root cause:** `SKIP LOCKED` treated ordinary contention like a long restore, then put the base into the slow failure retry set.
- **Error class:** A nonblocking lock sends transient contention to a slow recovery path.
- **Guard:** The delivery contention integration tests in `packages/grids/src/v2/bases.integration.test.ts` require delivery within one second, both after a short competing publication and after the lock wait expires. Delivery waits at most 200 ms for the lock and retries pending contention after 100 ms; shutdown cancels its retry timers.
