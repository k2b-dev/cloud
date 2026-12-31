---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

If your application created API keys for its objects with `createResourceApiToken()`, call `takeOverServiceAccounts()` from `@k2b/cloud` in its setup. Until then nobody can use these keys, and no administrator can end the wait. The function gives every valid key an account of its own, whose access is the lower of the old grant and the old scopes. It needs the declaration `serviceAccounts` at the type of the object, the old name of the type, and for every old ID the ID of today. After the takeover, an account has access only at its own object, and it can still enter its own application. Every other grant is removed, and the update notes have a query that finds these accounts before the update. `serviceAccounts.getByResource()` and `getOrCreateResourceBound()` no longer find an account that was taken over, so a key that you still create the old way gets an account of its own. With thousands of keys the first start can take minutes, and a restart meanwhile does no harm. Without the call, the application starts as before, but the old keys stay refused.

An old key that could write only through a public share can only read after the takeover, and needs a permission of its own at the object. Every old key can read what is public, also one whose scopes opened nothing.

If an object is gone or in the trash, its accounts go on waiting and their keys stay refused. The application starts all the same. As soon as it is ready, its log says how many such accounts from before the changeover there are, or why Cloud cannot know it: one of the takeovers failed. If several of your types had the same old name, take all of them over in the same start. Once somebody restores the object, the next start of the application takes the accounts over. The update notes have a query that finds these accounts before the update.

If an administrator enables or disables an account at the moment when its application takes it over, the answer is now `409`. Each key then has an account of its own, so check them and try again.

Removing access no longer waits until another removal somewhere else in Cloud is finished.

Before you update, look up the scheduled mails that somebody planned with an API key, also with a personal one. Mail refuses most of them after the update and puts them back into the drafts. The update notes have the query.
