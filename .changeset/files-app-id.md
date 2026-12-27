---
"@k2b/cloud": minor
---

The app ID `files` now belongs to a built-in application that is being built and not released yet. Did you build an app of your own with the ID `files`? It keeps running. Give it another ID before you install the Cloud release that brings the new Files, because two apps cannot share one. An app with another ID that declares `package: "files"` no longer starts. It says `Package "files" is reserved for its built-in application`; choose another package name. New for app developers: `isManagerEntry` and `ManagerCandidate` can also be imported from `@k2b/cloud/server`, so a server can tell which access entries manage a resource without loading browser code.
