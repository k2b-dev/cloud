---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** A query of an application that uses `buildAccessPrincipalCondition()`, `buildAccessPrincipalPermission()` or `buildAccessPrincipalTierConditions()` must now name the column `basis_id` as `basisId`. `ServiceAccount.kind` can be `null`. When you update, start Core before the other applications.

Cloud now knows an account of a person that may do less than the person. It reaches only the objects to which the person added it, and what is public. Each of its permissions rests on the permission through which the person manages the object, and it stops counting with the next request when the person loses that. It counts again when the person gets it back. If the person is locked, expired or deleted, the account cannot sign in. Only the owner finds the account in a search. There is no dialog yet to create such an account.

For application authors: `serviceAccounts.createOwnOfPerson()` creates the account. `createAccess()` takes the entries of the object as `resourceAccessIds`, `renewAccess()` gives an entry at rest a new basis, `accessAtRest()` and `AccessEntry.atRest` say which entries do not count now, and `buildAccessServiceAccountCondition()` answers for a query over accounts. The documentation page "Agents" explains all of them.
