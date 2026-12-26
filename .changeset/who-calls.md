---
"@k2b/cloud": minor
---

An application can ask who calls with `auth.getCaller(c)`, or with `requestCaller(authority)` in a capability, where `authority` is the one of its context. It names the acting account with its name and picture, the person whose rights apply, the original sign-in with its limit and its end, the application that passed the request on, and the lasting order behind it. `person` is null for every account with rights of its own. These facts stay the same when one application asks another. Existing fields such as `actor` and `accessSubject` keep working, and nobody gains or loses a right.
