### Lists read the access entries of every application

- **What happened:** The lists of Contacts, Pulse, Venue and Spaces took 45 to 120 ms in an installation with 300,000 access entries, for a person with a single one. A page of 1,000 notebooks took more than a minute.
- **Root cause:** `buildAccessPrincipalCondition` joins five ways to an entry with `OR`. PostgreSQL uses the indexes of `auth.access` only if every way has one. The groups were a subquery, which has none, and the way for everybody signed in did not repeat the words of its partial index. PostgreSQL therefore read the whole table, in some plans once per resource.
- **Error class:** Data-sized work on a hot path.
- **Guard:** `otherPeoplesEntries()` in `scripts/fixtures/access-plans.ts` fills `auth.access` with 300,000 entries of other people and reports every statement of a list that reads more than a tenth of them, from the plan that PostgreSQL ran. Contacts, Files, Notebooks, Pulse, Spaces and Venue have such a test. `access-condition.integration.test.ts` compares the condition with the one before for every kind of entry, a denial in each place, and random people, groups and entries.
