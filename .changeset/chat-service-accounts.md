---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

In an ordinary chat, its access entries alone decide what a service account reads and writes. In the discussions of an application, that application decides. A person can add their own service account with rights of its own to a chat that they manage; it pauses while they do not manage it. Whoever manages a chat can also add the account of another chat or of an object of another application, such as a Space, with Edit at most. An account of an app gets at most Edit in a chat. Guests still add no service account. When it opens a chat that it may not read, the account of an object gets `404` instead of `403`. Accounts of the organization all behave the same in mentions and notifications, and a deleted service account keeps its name in the messages. A message that a person and their programs with all their rights send with the same key, in the same way, appears once. `@k2b/cloud/server` exports the SQL conditions `organizationAccountSql`, `ownAccountOfPersonSql`, `accountOfObjectSql` and `signInAccountOfAppSql`, and `resolveHistoryActors` takes a transaction as its third argument.
