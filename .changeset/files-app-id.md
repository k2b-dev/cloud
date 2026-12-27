---
"@k2b/cloud": minor
---

The app ID `files` and the package name `files` are now reserved for a built-in application that is being built and not released yet.

- **Your own app has the ID `files`:** it keeps running for now. Give it another ID before you install the Cloud release that brings the new Files. The steps for that will be in the documentation before that release.
- **Your own app has another ID and declares `package: "files"`:** it no longer starts. It says `Package "files" is reserved for its built-in application`. Choose another package name and move the objects as described in [Application registration prerequisite](https://cloud.k2b.dev/en/docs/operations/object-store#application-registration-prerequisite).

New for app developers: `isManagerEntry` and `ManagerCandidate` can also be imported from `@k2b/cloud/server`, so a server can tell which access entries manage a resource without loading browser code.
