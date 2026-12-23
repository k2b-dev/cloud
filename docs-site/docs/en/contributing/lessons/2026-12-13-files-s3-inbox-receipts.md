### Public S3 inboxes could receive bytes but failed at commit

- **What happened:** A visitor uploaded a segment to an S3 inbox and received `upload_uncertain` when committing it.
- **Root cause:** Reconciliation treated an empty Filegate address as a storage change even for an S3 root that needs no Filegate server.
- **Error class:** Applying one storage backend's identity requirements to every upload receipt.
- **Guard:** `s3-inbox.integration.test.ts` covers segment upload, retries, revocation and mismatched receipts. `sharing.integration.test.ts` keeps legacy Filegate reservations unresolved when the original address is missing.
