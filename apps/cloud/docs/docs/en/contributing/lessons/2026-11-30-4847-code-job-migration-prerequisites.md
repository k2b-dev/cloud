### Runner fixtures need the prerequisites of their migrations

- **What happened:** The chat mailbox integration suite failed during setup before it could check runner fencing.
- **Root cause:** Adding a saved-version foreign key to Code jobs made the jobs migration depend on `code.versions`. The mailbox fixture still created only an empty Code schema.
- **Error class:** Test migration prerequisites drift after a shared schema gains a dependency.
- **Guard:** The mailbox integration suite runs the real Auth and Code migrations before the jobs migration, then checks polling, cancellation, expiry, generation fencing and SQL budgets.
