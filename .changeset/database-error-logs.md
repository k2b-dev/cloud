---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Logs, traces, failed jobs, and the console now name the code, the table, and the constraint of a database error, and no longer the values of the row. A PostgreSQL message that can quote a value is replaced by the name of its condition, such as `invalid_text_representation`. Applications pass the error itself to `logger()`; `errorText(error)` and `errorStack(error)` from `@k2b/cloud/services` return the same as text, and `databaseFailure(error)` adds only database errors to a log entry. Failure texts that people read stay as they were. The trace of a failed Sync pump also keeps its text, which can quote a value. Container output can still hold values, because the runtime prints some errors by itself, such as one that ends a streamed answer in development mode.
