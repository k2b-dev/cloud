---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Before you update, rebuild every application that does not come with Cloud. Core works only with applications that were built with this release of `@k2b/cloud`. The author updates `@k2b/cloud`, which brings both version numbers, sets `protocolVersion: 3` in `defineCapabilities(...)` and builds the application again. After the update, **Administration → Apps** and `cld admin apps list` name every running application that still needs a version built with this release.

Until then, the application's own pages stay reachable, but its capabilities appear nowhere, and Core answers `503` to calls to it and to calls with its own sign-in, with a mandate or from its workloads, with the new code `APP_UPDATE_REQUIRED`. Code gets `app_update_required`. Calls work again when the new version starts, and nobody has to approve anything again. Events wait and then follow by themselves, unless Cloud has cleaned them up after 30 days.

The check of who may read the place of an event now also counts the service accounts with rights of their own that people created for themselves, whenever such an account may read the place.

`hasOtherProtocolVersion()` from `@k2b/cloud/capabilities/server` says whether an application in the registry has other protocol versions than this release.
