### Read account projections at the committed boundary

- **What happened:** Account transitions now clear their provider projection, and sign-in derives scope and profile from committed memberships.
- **Root cause:** Manual demotion duplicated provider-transition cleanup, while sign-in derived its result before acquiring the account lock. Policy membership selection and the provider lifecycle were maintained separately.
- **Error class:** A derived projection is read before a serialized update or outlives the source that owns it.
- **Guard:** `users-projection.integration.test.ts` checks transition cleanup, immediate sign-in for new accounts and the session SQL budget. `sync-identity.integration.test.ts` exercises a full sync committing while sign-in waits and the keep-profile transition after a group edit. `policy.integration.test.ts` checks provider filtering and single and batch SQL budgets.
