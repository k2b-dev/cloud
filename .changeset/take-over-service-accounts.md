---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

If your application created API keys for its objects with `createResourceApiToken()`, call `takeOverServiceAccounts()` from `@k2b/cloud` in its setup. Until then nobody can use these keys, and no administrator can end the wait. The function gives every valid key an account of its own, whose access is the lower of the old grant and the old scopes. It needs the declaration `serviceAccounts` at the type of the object, the old name of the type, and for every old ID the ID of today. Grants that the account had at other objects stay only with the key that was used last. `serviceAccounts.getByResource()` and `getOrCreateResourceBound()` no longer find an account that was taken over, so a key that you still create the old way gets an account of its own. With thousands of keys the first start can take minutes, and a restart meanwhile does no harm. Without the call, the application starts as before, but the old keys stay refused.

An API key of an object now only reads what is public, also when the public share allows Edit or Manage. So an old key that could write only through a public share can only read after the takeover, and needs a permission of its own at the object. Every old key can read what is public, also one whose scopes opened nothing. Before you update, find the public shares that allow more than View with the query in the update notes.

If an object is gone or in the trash, the takeover deletes its accounts with their keys, also if a key still had access to another object. Before you update, restore the objects in the trash whose keys you still need. The only way back is the backup. The last line in the log says how many accounts it deleted for this reason.

Before you update, look up the scheduled mails that somebody planned with an API key, also with a personal one. Mail refuses most of them after the update and puts them back into the drafts. The update notes have the query.
