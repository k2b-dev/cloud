### Trash removal must not create another copy of its contents

- **What happened:** Trash and purge markers duplicated a record snapshot in the audit. Backup restoration and cleanup did not consult holds, and a timeout during base purge could escape as an internal error. Delete text still described irreversible removal or promised a fixed retention period.
- **Root cause:** Lifecycle markers reused the stored snapshot, while backup operations and transport copy had not adopted the trash contract. Group references also reached a name resolver that handled only accounts.
- **Error class:** A lifecycle change incompletely updates adjacent storage, audit, access and presentation paths.
- **Guard:** Shared SQLite/rsql tests assert metadata-only lifecycle markers. Integration covers Postgres purge audit, hold refusal and cleanup preservation, a timed-out storage deletion with retryable state, and group resolution in one statement. Product text and OpenAPI describe the implemented trash behavior.
