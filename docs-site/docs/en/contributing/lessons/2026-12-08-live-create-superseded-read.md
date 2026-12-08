### A live read that a newer read replaced counted as a failure

- **What happened:** A list that follows a live channel through `live.create` retried after 1, 3 and 9 seconds and then showed live updates as stopped when the person changed a filter while a live read ran.
- **Root cause:** `live.create` awaited each `refresh` query's `invalidate()`. A query whose source changes rejects its pending invalidation with an `AbortError`, and `live.create` treated that like a failed read. The new source's read had started after the events arrived, so it covered them.
- **Error class:** A cancellation that is superseded by newer work, handled as a failure of the work.
- **Guard:** `live.create` treats an `AbortError` from a `refresh` read as covered and retries every other error; `live-solid.behavior.test.ts` changes a real query's source during a live read and expects status `"live"` without a retry.
