---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

The account of a personal agent can act beside the session of its person, as the account of a personal key can. Spaces, Notebooks, Venue, Pulse, Files and the skills in Core then give it exactly what its person may do. Until now they refused it. No screen uses such a call yet.

If your application uses `@k2b/cloud`: `actsForPersonId(account)` from `@k2b/cloud/services` returns the person whose rights a service account uses, or null. Ask it instead of `account.kind === "user_delegated"`, because the account of a personal agent has no kind.
