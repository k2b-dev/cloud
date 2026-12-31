---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

In Chat, the list of members alone decides what a service account reads, writes and hears about. A person can add their own service account with rights of its own to a chat that they manage; it pauses while they do not manage it. Accounts of the organization all behave the same in mentions and notifications, and a deleted service account keeps its name in the messages. The same request sent in the browser and by a program with all rights of the person appears once. `@k2b/cloud/server` exports the SQL conditions `organizationAccountSql`, `ownAccountOfPersonSql`, `accountOfObjectSql` and `signInAccountOfAppSql`, and `resolveHistoryActors` takes a transaction as its third argument.
