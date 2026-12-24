### Validate immutable manifests once for page discovery

- **What happened:** Managed overview loaded full manifests for every candidate even though it returned only page links.
- **Root cause:** Shared read-time validation restored parity but repeatedly loaded immutable permission evidence.
- **Error class:** Recomputing a small read projection from a large immutable snapshot.
- **Guard:** Store the versioned TypeScript-validated page derivation at version insertion. Both readers select only that column; SQL-meter tests pin the overview to two statements without manifest reads. Upgrade tests cover active-version priority, pre-column versions, outdated derivations, committed progress, key-share compatibility, invalid markers and snapshot immutability. A derivation snapshot requires a format version bump when validation or selection changes. Drain pending work immediately, then retry at the retention cadence; run DDL helpers on the pool so they bound lock waits and retries.
