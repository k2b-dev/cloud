### Recover install fences independently of version markers

- **What happened:** A stale opener could commit its installation fence after another opener finished, then crash. Later opens saw the installed version and left every writer fenced. An older replica could also change the table set without maintaining its incarnation catalog.
- **Root cause:** Installation recovery depended only on the version marker, and schema changes assumed every replica updated the new catalog.
- **Error class:** A committed marker is mistaken for completion of concurrent or mixed-version work.
- **Guard:** Open checks outstanding identity, trash and file fences and resumes their idempotent installation. A schema trigger refuses table-set changes that do not match the active catalog. Trash and file installers reread the schema after committing their fence, before generating triggers. SQLite and rsql regression cases simulate a late-fence crash and older replicas' add/remove transactions, plus stale-schema trash/file installation. Uploaded catalogs always remain partial; only the current catalog under the lock determines identity, and restoring an owned backup can reactivate its UUID.
