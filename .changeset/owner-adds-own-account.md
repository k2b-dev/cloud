---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `createAccess()` now answers `ACCOUNT_NOT_AVAILABLE` with status 403 for a service account that does not exist or is disabled, instead of 404. If your application handles that 404, handle the new code instead. For a person or a group that does not exist, the answer is still 404.

Only you can add your own service account to an object or to the list of who may use an app. Everybody else who manages access there gets the same answer as for an account that does not exist. They see on the list whose account it is and can remove its entry. At an object they can also change its level to View or Edit. An account that acts with all your rights gets no entry of its own, because it reaches what you reach. The preview before you share a Skill gives the same answer as the share itself.

In the terminal, `access grant` and `access set` find your own service accounts by name or ID, and `access list` shows who owns an account, and it says how many entries of service accounts of objects and apps it leaves out. `access set --access-id` makes a paused entry of your own account count again if you manage access in another way now. If Cloud refuses a service account, `cld` says in English or German what you can do. The list of who may use an app names the reason too. If you change who may use a model, the entries that you keep stay as they are.

For application authors: if you pass `resourceAccess` to `createAccess()` or `renewAccess()`, also pass the `accessSubject` of the request as `requestedBy`. `AccessEntry.serviceAccountOwnerName` names the owner of an account, and `GET /api/accounts/entities` takes `service_account_owner=me` for the caller's own accounts.
