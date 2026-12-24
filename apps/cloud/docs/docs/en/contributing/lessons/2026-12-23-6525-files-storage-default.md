### A new backend must not take over an existing installation at an upgrade

- **What happened:** The first version of local Files storage in object storage used the default bucket as soon as one was connected. On an installation that keeps its files on Filegate and has a bucket for another application, new accounts would have got a store with a lower file size limit and another backup, although nobody had decided it.
- **Root cause:** The presence of a connection was read as the decision to use it. The documentation described the change, but no setting asked for it.
- **Error class:** A detected capability changes behavior without the operator's choice.
- **Guard:** `newLocalRoot` in `packages/filesv2/src/service/s3-root.ts` keeps a connected Filegate until the Files setting `cloud.newStorage` says otherwise. `s3-provisioning.integration.test.ts` provisions with both stores connected and the setting absent, and connects Filegate to an installation that already has storage in the bucket.
