---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `@k2b/cloud` no longer knows kinds of service accounts. `ServiceAccount` and `ServiceAccountSchema` have no `kind` and no `delegatedUserId` any more, and `owner`, `access` and `managedBy` are always there. Ask `isOrganizationAccount()`, `isAccountOfObject()`, `isCodeAccount()`, `isOwnAccountOfPerson()` or `actsForPersonId()` from `@k2b/cloud/services` about an account, and `auth.getCaller(c)` or `requestCaller(authority)` from `@k2b/cloud/server` about a caller.

These exports are gone: `userFromActor`, `getUserBackedActor`, `expectUserBackedActor`, `serviceAccountUsesOwnGrants`, `serviceAccountMayHoldCredentials`, `serviceAccountAccess`, `isAgentServiceAccountKind` with the entry point `@k2b/cloud/contracts/service-account-kinds`, `STANDALONE_SERVICE_ACCOUNT_KINDS`, `ServiceAccountKindSchema` of `@k2b/cloud/contracts`, and the types `ServiceAccountKind` and `StandaloneServiceAccountKind`. `serviceAccounts.createStandalone()` takes no `kind`, and `serviceAccountCredentials.listOverview()` has the filter `owner` instead of `serviceAccountKind`. The page "Deprecations and migrations" names the replacement for each of them under "Service accounts have no kind".

Nobody gets more or less access, and Cloud still reads what an older version stored. Build your application with the same major version of `@k2b/cloud` as Core: one that was built with an older version refuses the new answer about the account of a Code.
