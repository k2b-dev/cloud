### Cancellation must wait for synchronous SQLite work to stop

- **What happened:** Cancelling a rebuild could release its transfer slot while SQLite continued working, allowing later rebuilds to overlap.
- **Root cause:** Bun's worker termination returned immediately while a synchronous SQLite statement continued running.
- **Error class:** A cancellation request is mistaken for completed resource cleanup.
- **Guard:** Rebuilding runs in a subprocess. Abort and timeout send SIGKILL, and the caller waits for process exit before releasing its lease or deleting files. Tests abort and time out during one long SQLite statement and verify that the process is gone before the rebuild call returns. Timeout and subprocess failure have separate codes, retain retry and never report failed file validation; warnings retain bounded stderr and exit diagnostics. Startup sweeps old private files by modification time and process start, rather than a PID that containers can reuse. A regression uses an old file bearing the current PID and preserves fresh files and symlinks.
