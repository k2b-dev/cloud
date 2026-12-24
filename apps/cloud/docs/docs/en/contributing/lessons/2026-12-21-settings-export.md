### The settings import failed in an installed Cloud application

- **What happened:** An application outside the workspace could not import `readStates` or `invalidateSettingsCache` from the documented `@k2b/cloud/services/settings` path.
- **Root cause:** The wildcard export resolved to a directory. The workspace found its index, but the installed package needed the path to the file.
- **Error class:** A workspace hides a missing public entry point.
- **Guard:** `scripts/check-cloud-packed-consumer.ts` installs the tarballs in a fresh project. The project imports both functions, reads a setting and invalidates its cache against disposable services.
