---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** The account with which an app itself signs in gets nothing through shares and uses only what is public. Sharing something with it is refused with `ACCOUNT_ONLY_SIGNS_APP_IN`. If your app does work that needs access, create an account for that work with `ensureManagedServiceAccount()` and share the target with it. The search for people, groups, and service accounts does not find the account with which an app signs in; administrators get it with `sign_in_accounts_of_apps=true`. The note at a paused entry, on the page about who may enter an app and in `cld`, is the same text for every service account. The access lists of AI models, Projects and Skills return `atRest: true` for a paused entry, and their pages show the same note. When sharing is refused, the pages and Files say why.
