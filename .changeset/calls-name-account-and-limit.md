---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Update Core and all applications together. A call that Core signs for an application has two new forms, and an application with an older `@k2b/cloud` refuses both. If an application is older than Core, the caller gets the error `APP_UPDATE_REQUIRED`. It names the application and says that it must be updated together with Core, and the log of Core says the same. All other calls work as before between old and new versions. Nothing in Cloud uses the new forms yet, so an update of this version alone changes nothing that people see.

- An account that has all rights of a person can act beside the session of this person in the browser or the Cloud app. The application checks the rights of the person, and its history reads "Anna Berger via Gustav". Such a call cannot agree to an approval, create or change a key, or get a sign-in.
- A call under a mandate can carry the limit of the sign-in from which its work came, a program with OAuth or a key. The work then may do no more than that sign-in, in every application and through every further call.

If your application uses `@k2b/cloud`: you need no code for the protection. `auth.getCaller(c)` and `requestCaller()` have a new field `signInLimit`, which is null without a limit. Add it where you build a `RequestCaller` in your own tests.
