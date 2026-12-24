---
"@k2b/cloud": patch
---

The build and preload scripts look for an application in `apps/cloud/services/<APP_ID>` when `APP_DIR` is not set. Projects outside the Cloud repository set `APP_DIR`, as before.
