---
"@k2b/cloud": minor
---

`isAccountOfObject(account)` from `@k2b/cloud/services` says whether a service account belongs to one object or to an app.

`accountsAppService.group.member.add()` and `remove()` take every `RequestActor` as `actor`. They refuse the actor of a person with `403`. For a person, pass `userId`, `uid` and `roles`.
