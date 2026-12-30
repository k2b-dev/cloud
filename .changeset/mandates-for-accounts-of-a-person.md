---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A mandate can now act with a service account that has all rights of its person. A call with it may do what the person may do, within the policy of the mandate, and the history names both, such as "Anna via Night work". Only the person who owns the account creates, widens and resumes such a mandate, and only in Core. Administrators and the application that owns the work can pause, narrow and revoke it. `GET /api/me/mandates` also lists these mandates to the person.

When the person is locked or expires, or when the account is disabled, Cloud pauses the mandate and writes the reason to the audit log. After an unlock it stays paused until the person resumes it. Mandates that name a person directly and API keys work again after an unlock, as before.

`Mandate` has the new field `personId`: the person whose rights count, or `null`. In a call under such a mandate, `actor.scopes` is empty and `actor.unscoped` is `true`. If your application stores a caller for later work, store the level that `actorCredentialScopeCeiling()` from `@k2b/cloud/server` returns, because an empty list later allows nothing. No page and no route creates or resumes such a mandate yet.
