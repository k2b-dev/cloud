### Cancellation must wait for synchronous SQLite work to stop

- **What happened:** Cancelling a rebuild could release its transfer slot while SQLite continued working, allowing later rebuilds to overlap.
- **Root cause:** Bun's worker termination returned immediately while a synchronous SQLite statement continued running.
- **Error class:** A cancellation request is mistaken for completed resource cleanup.
- **Guard:** Rebuilding runs in a subprocess. Abort and timeout send SIGKILL, and the caller waits for process exit before releasing its lease or deleting files. A test aborts during one long SQLite statement and verifies that the process is gone before the rebuild call returns. Startup also sweeps a bounded number of private orphan files while preserving active owners and unrelated files.
