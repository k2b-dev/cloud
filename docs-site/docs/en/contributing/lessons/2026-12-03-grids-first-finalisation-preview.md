### Preview the first finalisation against existing sequence values

- **What happened:** Enabling finalisation could show no violations in the preview and then fail when an existing record already held a sequence value.
- **Root cause:** Preview removed the finalisation rule because its state and stamp columns did not exist yet, also losing the check on the existing sequence column.
- **Error class:** A dry run drops an invariant together with state that has not been installed.
- **Guard:** Draft-mode preview checks the existing sequence field without reading future state columns. Shared SQLite and rsql suites and a permission-aware service integration test assert the affected IDs and the same rejection on save.
