### A namespace reservation was mistaken for successful provisioning

- **What happened:** Code could accept a temporary RSQL namespace reservation as an already-created database, while Grids classified it as a SQL failure.
- **Root cause:** Code accepted every provisioning 409 as success, and both adapters treated RSQL's new reservation conflict as an ordinary SQL error.
- **Error class:** HTTP status conflates domain conflicts with retryable contention.
- **Guard:** `packages/cloud/src/services/rsql.test.ts` checks the shared failure classifier; `packages/core/src/code/database-client.test.ts` distinguishes existing namespaces from failed provisioning; `packages/grids/src/engine/rsql-store.test.ts` checks temporary failures across namespace and query operations. The public application database example uses the same classifier.
