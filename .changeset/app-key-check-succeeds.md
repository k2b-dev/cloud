---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

`cld admin apps migration status --strict` can succeed again: Core accepts each app's signed key probe, and the Code runner no longer counts as a missing app. For an app without a live instance, the text output says what to do.
