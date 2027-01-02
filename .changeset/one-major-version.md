---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Before you update, rebuild every application that does not come with Cloud. Core works only with applications that were built with the same major version. The author updates `@k2b/cloud`, which brings both version numbers, sets `protocolVersion: 3` in `defineCapabilities(...)` and builds the application again. After the update, **Administration → Apps** and `cld admin apps list` name every running application that still needs a version built with this release.

Until then, the own pages of such an application stay reachable, but its capabilities appear nowhere, and calls to it or from it get `503` with the new code `APP_UPDATE_REQUIRED`. Code gets `app_update_required`. Events wait. Everything works again when the new version starts, and nobody has to approve anything again.

Events about an object now also reach the service accounts that people created for themselves, as long as the account and its person have access.

`hasOtherMajorVersion()` from `@k2b/cloud/capabilities/server` says whether an application in the registry was built with another major version.
