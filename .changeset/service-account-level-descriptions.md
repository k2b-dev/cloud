---
"@k2b/cloud": minor
---

`<ServiceAccounts>` takes `levelDescriptions`: a sentence of your own about what a program can do with View, Edit or Manage. Use it if the usual sentence is not true in your application, for example because Edit only reads there. The dialog also shows it where nobody can choose a level: for an account that can only be read, and, if the type has only one level, for a new account and for one that has this level already. Without it nothing changes: the cards keep their usual sentences, and where nobody can choose, only "Access" stands below the level.

`anchor` is the `id` of the section, for a link that leads to it.

The dialog with a new API key says "It belongs here" about the account, and no longer that it works only there. Somebody can share more with the account later.
