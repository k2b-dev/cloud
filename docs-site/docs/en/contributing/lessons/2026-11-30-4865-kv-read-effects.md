### Read helpers must preserve retry eligibility

- **What happened:** Reading Code key-value state issued a schema write, so a later failure could not retry automatically.
- **Root cause:** Lazy table initialization used `db.exec` before `kv.get` and `kv.list`. The database bridge correctly records every write as an Action, which is a retry boundary.
- **Error class:** Hidden write effects in read APIs.
- **Guard:** The kv unit tests require query-only reads and no table creation for absent reads. The signed bridge integration test completes a failed schedule after reading kv and requires it to return to the queue.
