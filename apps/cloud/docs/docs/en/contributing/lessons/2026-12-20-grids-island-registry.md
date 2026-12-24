### Grids navigation loaded island IDs from another test

- **What happened:** All seven page navigation scenarios failed during certification even though the same file passed alone.
- **Root cause:** Earlier tests compiled the same page modules with a different server transform. Cached modules then referenced islands absent from the navigation fixture’s browser build.
- **Error class:** A process reuses transformed modules across incompatible build contexts.
- **Guard:** A dedicated process owns the page swap contract. `verification-phases.test.ts` checks that this file runs alone, that each file runs once and that the browser work stays outside the database job.
