### A readiness guard covered pull requests but left nightly and release races

- **What happened:** Review of the CI database-readiness fix found the same socket-based probes and direct SQL calls in nightly and release workflows. The guard checked only the pull-request workflow and missed multiline shell and Compose commands.
- **Root cause:** The guard's file selection and command matching covered only the examples that prompted the fix. Readiness timeouts also discarded the connection error needed to diagnose failures.
- **Error class:** A shared guard covers one execution path while equivalent callers bypass it.
- **Guard:** The `ci-postgres` rule scans every workflow and recognizes quoted multiline scripts and Compose exec calls. All manual PostgreSQL waits and SQL use `.github/psql.sh`; focused tests cover cross-workflow findings, command forms, and retention of the last failed probe's stderr.
