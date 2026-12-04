### Recover install fences independently of version markers

- **What happened:** A stale opener could commit its installation fence after another opener finished, then crash. Later opens saw the installed version and left every writer fenced. An older replica could also remove a table without closing its incarnation.
- **Root cause:** Installation recovery depended only on the version marker, and table creation assumed every remover updated the new catalog.
- **Error class:** A committed marker is mistaken for completion of concurrent or mixed-version work.
- **Guard:** Open checks outstanding identity, trash and file fences and resumes their idempotent installation. Table creation closes an orphan incarnation in its schema transaction under the service's base lock. SQLite and rsql regression cases simulate a late-fence crash and an older replica's real removal transaction. Uploaded catalogs always remain partial; only the current catalog under the lock determines identity, and restoring an owned backup can reactivate its UUID.
