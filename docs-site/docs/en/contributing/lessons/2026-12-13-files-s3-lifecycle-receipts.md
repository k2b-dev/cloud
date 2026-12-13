### Follow the stored backend through lifecycle operations

- **What happened:** Files could read an existing S3 binding, but administrator lifecycle operations selected the configured Filegate root and required filesystem ACLs. A directory could appear missing on the wrong backend.
- **Root cause:** Backend dispatch covered ordinary file access without covering directory administration. A separate commit for a tree effect and its receipt would also leave an ambiguous outcome after a crash.
- **Error class:** Backend-specific lifecycle assumptions and non-atomic effect receipts.
- **Guard:** `packages/filesv2/src/service/s3-lifecycle.integration.test.ts` checks backend preservation, administrator denial, rollback on receipt failure, retry after audit failure, root-lock contention, and a fixed SQL statement budget for archival of growing subtrees. S3 lifecycle writes lock their operation and commit the receipt in the same transaction as the tree change.
