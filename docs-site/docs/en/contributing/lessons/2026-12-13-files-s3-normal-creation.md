### Verify storage through its normal creation path

- **What happened:** Existing S3 bindings worked, while ordinary local home and group creation still selected Filegate and required Linux identities.
- **Root cause:** The S3 integration fixture inserted its binding directly. It never reached the account-event, first-access or administrator creation paths.
- **Error class:** Backend integration verified only with manually prepared state.
- **Guard:** `packages/filesv2/src/service/s3-provisioning.integration.test.ts` creates real local account and group records, provisions through the Files service, uploads and downloads bytes, checks denied access and membership revocation, and exercises failed, concurrent and repeated creation without adopting legacy data.
