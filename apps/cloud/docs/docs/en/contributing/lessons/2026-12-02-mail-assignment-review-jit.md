### Assignment reviews compile more than they read

- **What happened:** Reviewing 20 assignment replacements takes about 100 ms even with flat groups.
- **Root cause:** Correlated membership scans inflate the query's estimated cost past PostgreSQL's JIT threshold. Compilation dominates execution.
- **Error class:** Repeated scans of shared reachability results trigger expensive query compilation on a small request.
- **Guard:** `assignment-review-reader.integration.test.ts` checks the real query plan against the production JIT threshold, pins one SQL statement, and checks nested-group, removed-membership and service-account access results.
