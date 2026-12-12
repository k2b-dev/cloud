### A PostgreSQL liveness probe passed before the CI database existed

- **What happened:** The Mail BM25 job failed before its tests with a missing-database error and removed an unrelated pull request from the merge queue.
- **Root cause:** A Unix-socket `pg_isready` probe accepted the image's temporary init server before `CREATE DATABASE`. Supplying `-d` does not make `pg_isready` validate that database's existence.
- **Error class:** Server liveness substituted for target-database readiness.
- **Guard:** `.github/psql.sh` requires a successful `SELECT 1` over TCP against the exact database within the existing 60-second budget, then runs SQL once. The `ci-postgres` rule routes CI's manual PostgreSQL waits and SQL calls through this helper; helper tests cover retries, timeout and SQL failure propagation.
