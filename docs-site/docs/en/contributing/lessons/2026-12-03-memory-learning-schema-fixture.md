### Memory learning tests must install their own schema dependencies

- **What happened:** The memory-learning integration file failed when run
  alone against a fresh database.
- **Root cause:** Its setup ran only the AI migration, which requires Core's
  Events outbox. A previously migrated shared database masked that dependency.
- **Error class:** A database fixture depends on schema and rows left by
  other suites.
- **Guard:** The file owns an empty disposable database, migrates Auth,
  Audit, Settings and Logging, installs the platform outbox with `installLiveOutbox`,
  then migrates AI. Its existing learning cases run against that database
  and cleanup closes the pool before dropping it. Global candidate queries
  cannot pick up another suite's turns. Production code and test deadlines
  stay unchanged.
