### Private import candidates survive their transfer's retry window

- **What happened:** Orphan collection could delete a private database while an import was installing or publishing it. Rebuilding a quota-sized file also multiplied its size in resident buffers and complete row arrays.
- **Root cause:** Collection recognized only published base IDs, and import rebuilt and serialized an in-memory SQLite database while retaining all copied rows.
- **Error class:** A bounded durable workload loses its lifetime or memory budget at an intermediate stage.
- **Guard:** One bounded directory lookup also protects non-expired import target IDs in uploading, queued, running, failed and cancelled states. The directory integration suite checks protection and expiry. File-backed rebuilding iterates copied and recomputed rows; the transfer lane measures peak RSS for a quota-sized import.
