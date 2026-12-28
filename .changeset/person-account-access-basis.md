---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** A query of an application that uses `buildAccessPrincipalCondition()`, `buildAccessPrincipalPermission()` or `buildAccessPrincipalTierConditions()` must now name the columns `basis_id` and `basis_inherited` as `basisId` and `basisInherited`. `ServiceAccount.kind` can be `null`. When you update, stop all applications and start Core before the others. If your applications have separate database roles, run `GRANT SELECT ON auth.service_accounts TO <role>` for each of them after the new Core has started.

Cloud now knows an account of a person that may do less than the person. It reaches only the objects to which the person added it, and what is public. Each of its permissions rests on the permission through which the person manages the object, and it stops counting with the next request when the person loses that, or when the object moves to a place that the person does not manage. It counts again when the person gets it back. If the person is locked, expired or deleted, the account cannot sign in, and work that it left behind does not run. Only the owner finds the account in a search. The audit log and the history of an object name the owner and the account, such as "Anna via Backup script". There is no dialog yet to create such an account.

For application authors: `serviceAccounts.createOwnOfPerson()` creates the account. `createAccess()` takes the entries of the object as `resourceAccess`, inherited ones apart, `renewAccess()` gives an entry at rest a new basis, `accessAtRest()` and `AccessEntry.atRest` say which entries do not count now, and `buildAccessServiceAccountCondition()` answers for a query over accounts. If objects inherit entries, a condition also names the entries that apply now as `resourceAccessIds`. `serviceAccounts.isActive()` says whether an account may still act, for work that was stored before. The documentation page "Agents" explains all of them.
