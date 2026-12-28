---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Every service account now also says who owns it, whose rights it uses, and which application looks after it. Cloud reads these facts at every sign-in, and the database refuses an account whose old and new description contradict each other. Keys, rights and pages stay as they are. When you update, stop all applications and start Core before the others: Core adds the new columns once, and the new applications read them. `ServiceAccount` in `@k2b/cloud` has the new optional fields `owner`, `access` and `managedBy`.
