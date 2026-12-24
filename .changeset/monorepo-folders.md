---
"@k2b/cloud-product": patch
---

The Cloud repository has a new folder structure: the applications are in `apps/cloud/services`, the `cld` CLI is in `apps/cloud/cli`, and the documentation is in `apps/cloud/docs`. Application names, images, routes, settings and volumes stay the same. If you copy `compose.prod.yml` into a deployment folder, copy `apps/cloud/services/runner/seccomp.json` to the same relative path.
