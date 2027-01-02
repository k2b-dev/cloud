---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Every service account now also says who owns it, whose rights it uses, and which application looks after it. Cloud reads these facts at every sign-in, and the database refuses an account whose old and new description contradict each other. These facts alone change no key, no right and no page. Core adds the new columns at its first start, and the new applications read them, so keep to the order in the update notes. `ServiceAccount` in `@k2b/cloud` has the new fields `owner`, `access` and `managedBy`, and they are always there.
