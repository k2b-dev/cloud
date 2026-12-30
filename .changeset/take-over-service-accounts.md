---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

If your application created API keys for its objects with `createResourceApiToken()`, call `takeOverServiceAccounts()` from `@k2b/cloud` in its setup. Until then nobody can use these keys, and no administrator can end the wait. The function gives every valid key an account of its own, whose access is the lower of the old grant and the old scopes. It needs the declaration `serviceAccounts` at the type of the object, the old name of the type, and for every old ID the ID of today. After the takeover, an account has access only at its own object, and it can still enter its own application. Every other grant is removed, and the update notes have a query that finds these accounts before the update. `serviceAccounts.getByResource()` and `getOrCreateResourceBound()` no longer find an account that was taken over, so a key that you still create the old way gets an account of its own. With thousands of keys the first start can take minutes, and a restart meanwhile does no harm. Without the call, the application starts as before, but the old keys stay refused.

An old key that could write only through a public share can only read after the takeover, and needs a permission of its own at the object. Every old key can read what is public, also one whose scopes opened nothing.

If an object is gone or in the trash, its accounts from before the changeover and their keys are deleted, as when somebody deletes an object today. This also holds for accounts that are disabled or have no valid key. An account that was created since then stays, because its key works. This happens 10 minutes after the application has started and holds up neither this start nor another application. The log says right after the start how many accounts will end: if this number cannot be right, stop the application within the 10 minutes, and nothing is deleted. Your lookup must throw if it cannot know whether an object is there, because a wrong `null` ends the keys of an object for good. It must also find an object by its ID of today, if somebody created a key under the old type with this ID. If several of your types had the same old name, take all of them over in the same start: an account is deleted if none of these lookups knows its object. Only the backup from before the update brings them back, and an object that somebody restores later needs new keys. The update notes have a query that finds these accounts before the update. If your applications have separate database roles, this needs one more grant from the update notes.

If an administrator enables or disables an account at the moment when its application takes it over, the answer is now `409`. Each key then has an account of its own, so check them and try again.

Removing access no longer waits until another removal somewhere else in Cloud is finished.

Before you update, look up the scheduled mails that somebody planned with an API key, also with a personal one. Mail refuses most of them after the update and puts them back into the drafts. The update notes have the query.
