### Compatibility projections must follow changes made by earlier triggers

- **What happened:** An older account writer changed only `provider`; its compatibility trigger changed `source` and administrator fields, but a projection trigger restricted to `UPDATE OF source, is_admin` did not run. A later source conversion could leave an older reader with stale administrator membership.
- **Root cause:** PostgreSQL selects column-specific UPDATE triggers from the statement's target columns. A BEFORE trigger changing another column does not add that column to the statement.
- **Error class:** Mixed-version writers bypass a derived access projection.
- **Guard:** The account projection uses an unrestricted UPDATE trigger with an OLD/NEW value predicate. `account-admins-rollout.integration.test.ts` runs the actual provider-only legacy statements against a migrated database with the installed live triggers, checks both source conversions, and verifies that the administrator population is preserved during backfill.
