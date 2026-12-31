---
"@k2b/cloud-product": patch
---

The gateway no longer closes a download after ten seconds in which the person takes no bytes, for example on a slow line. It waits up to four minutes. A large upload is no longer cut off either while the application needs longer than ten seconds to store the first part.
