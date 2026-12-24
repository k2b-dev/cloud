### A bounded delete picks its batch once

- **What happened:** The retention of AI usage deleted 1001 rows where its batch is 1000. The test for it failed now and then, in pull requests that had nothing to do with it.
- **Root cause:** `DELETE … WHERE id IN (SELECT … LIMIT 1000 FOR UPDATE SKIP LOCKED)` lets Postgres choose a plan that runs the subquery once per row. Each run skips the rows that are already deleted and takes a further batch.
- **Error class:** A limit in a subquery whose number of runs the query planner decides.
- **Guard:** The batch is chosen in a `WITH … AS MATERIALIZED` part, which Postgres runs once. `quotas.integration.test.ts` checks that one of 1001 rows remains.
