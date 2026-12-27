---
"@k2b/cloud": minor
---

The app ID `files` now belongs to a built-in application that is being built and not released yet. Did you build an app of your own with the ID `files`? It keeps running for now, but give it another ID before you install the Cloud release that brings the new Files. Look at five things:

- **Database schema:** rename a schema `files`. While it is still there, the new Files does not start. It says so and leaves your data as it is.
- **Stored objects:** copy them to the new name before you start your app with the new ID. Otherwise it no longer finds its documents and images, and nothing warns you.
- **Access and approvals:** what people allowed your app to do stays with the ID `files` and would count for the new Files. This includes the list of who can use the app, which apps may read its mail, background permissions, API keys, and approvals that Assistant remembered. Move or end them before you install the release.
- **Queues and schedules:** they belong to the old ID too. Your app cannot open them with its new ID until you give them the new owner.
- **Package name:** an app with another ID that declares `package: "files"` no longer starts. It says `Package "files" is reserved for its built-in application`. Choose another package name and copy the objects.

App keys, settings, domains, Assistant Skills, and rsql databases also belong to the ID. Follow the steps in [Give your own app another ID](https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#give-your-own-app-another-id) in their order.

New for app developers: `isManagerEntry` and `ManagerCandidate` can also be imported from `@k2b/cloud/server`, so a server can tell which access entries manage a resource without loading browser code.
