---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** The account with which an app itself signs in gets nothing through shares and uses only what is public. Sharing something with it is refused with `ACCOUNT_ONLY_SIGNS_APP_IN`. If your app does work that needs access, create an account for that work with `ensureManagedServiceAccount()` and share the target with it.
