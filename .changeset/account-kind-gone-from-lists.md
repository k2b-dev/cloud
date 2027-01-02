---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Lists say whose account a service account is, and no longer its kind. `serviceAccountKind`, `serviceAccountKinds` and the address parameter `service_account_kinds` are gone from access entries, members, pickers, `GET /api/identity`, the limits for AI costs, the query `code.owner.account`, and the search for people and accounts. Read `serviceAccountOwner` with `organization`, `person`, `object` or `code`. An account that acts with all rights of its person has `serviceAccountAccess: "owner"` beside it. In `GET /api/accounts/entities` both are always there, and `kind` and `delegatedUserId` of a service account are gone.

- **Search:** Use `service_account_owner=organization` for the accounts of the organization. An administrator gets the accounts of personal API keys with `personal_account_access=owner`. The search ignores the old parameter.
- **Components:** `PermissionEditor`, `PrincipalPicker` and `EntitySearch` have no prop `serviceAccountKinds` any more. `PrincipalPicker` takes `serviceAccountOwner="organization"` or `personalAccountAccess="owner"`.
- **`cld`:** An installed `cld` goes on working. Until you update its plugins, `access list` calls every service account `service account` and no longer leaves out the accounts of objects. The column `HANDLE` of `access search-principals` shows the handle of an account now, or nothing.

The documentation page "Deprecations and migrations" names each field and prop with its replacement.
