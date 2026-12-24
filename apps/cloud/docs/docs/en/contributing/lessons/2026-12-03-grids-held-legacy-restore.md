### A legacy restore must not replace the identity protected by a hold

- **What happened:** Restoring a backup without a complete incarnation catalog could backfill fresh table UUIDs while an active hold still referred to the previous UUID.
- **Root cause:** Restore accepted unknown provenance without considering table holds under its base lock.
- **Error class:** Replacing protected identities detaches retained protection from restored contents.
- **Guard:** Backup restore checks active table holds and refuses incomplete target provenance with `BACKUP_IDENTITY_UNKNOWN` before copying or publishing. This check protects against unknown incarnation identities; a complete catalog that omits a held incarnation still needs the later retention enforcement guard. Integration tests cover missing and partial catalogs, release and retry, and preservation of the live generation on refusal.
