### Check upgrades from the preceding deployment, including queued work

- **What happened:** Splitting the import core from the transfer follow-up exposed an existing transfer table without the follow-up's dispatch, reservation and actor columns.
- **Root cause:** `CREATE TABLE IF NOT EXISTS` initializes an empty database but never adds columns to a deployed table. Fresh migration and idempotency tests alone miss that upgrade boundary.
- **Error class:** A valid intermediate deployment cannot start its successor or resume its durable work.
- **Guard:** Add columns explicitly, initialize reservations and owner dispatch for retained transfers, and preserve input chunks. Keep an unknown historical actor UID absent instead of deriving it from the access subject. The migration integration test recreates the preceding column boundary, checks the resulting schema against a fresh installation, verifies reservation amounts and preserved chunks, and repeats migration without changing those results.
