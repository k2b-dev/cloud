### An earlier error log entered a later SQL budget

- **What happened:** A Mail socket test that expected zero SQL counted an insert into `logging.entries` from an earlier failed document read.
- **Root cause:** The logger starts database persistence asynchronously. The process-wide SQL meter opened its next window before that write reached Postgres.
- **Error class:** Unfinished asynchronous work crosses a measurement boundary and is attributed to the next operation.
- **Guard:** The shared SQL-meter integration test emits an error immediately before a window and requires that only the measured query is counted, with the log persisted. A log emitted inside the window must still count. The meter drains preceding log writes before windows and pool rebinding, and drains measured writes before closing each window. The shared-draft startup migration pins its unchanged 908 migration statements and its one existing completion-log INSERT separately, for a complete total of 909.
